import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import {
	ensureKiwixServeBackground,
	getWikipediaStatus,
	startWikipediaDownload,
	stopWikipediaDownload,
	type WikipediaVariant,
} from '@/lib/research/dataPlumbing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
	const blocked = rejectUnlessLocalResearch(req);
	if (blocked) return blocked;
	const wikipedia = await getWikipediaStatus();
	return NextResponse.json({ ok: true, wikipedia });
}

export async function POST(req: Request) {
	const blocked = rejectUnlessLocalResearch(req);
	if (blocked) return blocked;

	let body: unknown;
	try {
		body = await req.json();
	} catch {
		return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
	}
	const action =
		body && typeof body === 'object' && !Array.isArray(body)
			? String((body as { action?: string }).action || '')
			: '';
	const variantRaw =
		body && typeof body === 'object' && !Array.isArray(body)
			? (body as { variant?: string }).variant
			: undefined;
	const variant: WikipediaVariant =
		variantRaw === 'nopic' || variantRaw === 'maxi' || variantRaw === 'mini'
			? variantRaw
			: 'mini';

	if (action === 'start' || action === 'resume') {
		const result = startWikipediaDownload(variant);
		if (!result.ok) {
			return NextResponse.json({ ok: false, error: result.error }, { status: 409 });
		}
		const wikipedia = await getWikipediaStatus();
		return NextResponse.json({ ok: true, pid: result.pid, wikipedia });
	}

	if (action === 'stop') {
		const result = stopWikipediaDownload();
		if (!result.ok) {
			return NextResponse.json({ ok: false, error: result.error }, { status: 500 });
		}
		const wikipedia = await getWikipediaStatus();
		return NextResponse.json({ ok: true, wikipedia });
	}

	if (action === 'ensure-serve') {
		ensureKiwixServeBackground();
		// Brief pause so probe can flip if container was already warm.
		await new Promise((r) => setTimeout(r, 1500));
		const wikipedia = await getWikipediaStatus();
		return NextResponse.json({ ok: true, wikipedia });
	}

	return NextResponse.json(
		{ ok: false, error: 'action must be start|resume|stop|ensure-serve' },
		{ status: 400 },
	);
}

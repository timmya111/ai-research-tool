import { NextResponse } from 'next/server';
import { CONFIG_KNOBS } from '@/lib/research/dashboardArchitecture';
import {
	isEditableKnobEnv,
	readKnobOverrides,
	writeKnobOverrides,
	applyKnobOverridesToProcessEnv,
} from '@/lib/research/dashboardKnobOverrides';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
	const blocked = rejectUnlessLocalResearch(req);
	if (blocked) return blocked;
	applyKnobOverridesToProcessEnv();
	const file = readKnobOverrides();
	return NextResponse.json({
		ok: true,
		updatedAt: file.updatedAt,
		overrides: file.overrides,
		editable: CONFIG_KNOBS.filter((k) => isEditableKnobEnv(k.env)).map((k) => k.env),
	});
}

export async function PATCH(req: Request) {
	const blocked = rejectUnlessLocalResearch(req);
	if (blocked) return blocked;

	let body: unknown;
	try {
		body = await req.json();
	} catch {
		return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
	}
	const patchRaw =
		body && typeof body === 'object' && !Array.isArray(body)
			? (body as { overrides?: Record<string, string | null> }).overrides
			: null;
	if (!patchRaw || typeof patchRaw !== 'object') {
		return NextResponse.json({ ok: false, error: 'overrides object required' }, { status: 400 });
	}

	try {
		const file = writeKnobOverrides(patchRaw);
		return NextResponse.json({
			ok: true,
			updatedAt: file.updatedAt,
			overrides: file.overrides,
		});
	} catch (err: unknown) {
		return NextResponse.json(
			{ ok: false, error: err instanceof Error ? err.message : String(err) },
			{ status: 400 },
		);
	}
}

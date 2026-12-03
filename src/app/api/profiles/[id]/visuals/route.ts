import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { getProfile, updateProfileFields } from '@/lib/research/profiles/store';
import {
	extractPdfEmbeddedVisuals,
	mergeVisualsIntoMetadata,
	profileVisualsDir,
	readProfileVisuals,
	visualPublicUrl,
	type ProfileVisual,
} from '@/lib/research/profiles/visuals';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	const profile = getProfile(key);
	if (!profile) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}

	const visuals = readProfileVisuals((profile.metadata || {}) as Record<string, unknown>).map((v) => ({
		...v,
		url: visualPublicUrl(profile.slug || profile.id, v.fileName),
	}));
	return NextResponse.json(
		{ ok: true, profileId: profile.id, slug: profile.slug, visuals },
		{ headers: { 'Cache-Control': 'no-store' } },
	);
}

/**
 * POST { pdfPath } — extract embedded images from a local PDF, OCR with Ollama,
 * attach as profile visuals (associated OCR text for chat visual feedback).
 * Or { visuals: ProfileVisual[] } merge already-built visual records.
 */
export async function POST(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	const profile = getProfile(key);
	if (!profile) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}

	let body: Record<string, unknown> = {};
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		body = {};
	}

	let incoming: ProfileVisual[] = [];
	const pdfPath = String(body.pdfPath || '').trim();
	if (pdfPath) {
		const resolved = path.resolve(pdfPath);
		if (!resolved.startsWith(process.cwd()) && !resolved.includes('/.data/')) {
			return NextResponse.json({ ok: false, error: 'pdfPath must be under the project or .data' }, { status: 400 });
		}
		if (!fs.existsSync(resolved)) {
			return NextResponse.json({ ok: false, error: 'PDF not found' }, { status: 404 });
		}
		incoming = await extractPdfEmbeddedVisuals({
			profileId: profile.id,
			pdfPath: resolved,
			maxImages: Math.min(40, Number(body.maxImages) || 12),
			runOcr: body.runOcr !== false,
		});
	} else if (Array.isArray(body.visuals)) {
		incoming = body.visuals as ProfileVisual[];
	} else {
		return NextResponse.json(
			{ ok: false, error: 'Provide pdfPath or visuals[]' },
			{ status: 400 },
		);
	}

	const meta = mergeVisualsIntoMetadata((profile.metadata || {}) as Record<string, unknown>, incoming);
	updateProfileFields(profile.id, { metadata: meta });
	fs.mkdirSync(profileVisualsDir(profile.id), { recursive: true });

	const visuals = readProfileVisuals(meta).map((v) => ({
		...v,
		url: visualPublicUrl(profile.slug || profile.id, v.fileName),
	}));
	return NextResponse.json({
		ok: true,
		added: incoming.length,
		visuals,
	});
}

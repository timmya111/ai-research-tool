import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { getProfile } from '@/lib/research/profiles/store';
import { profileVisualsDir, readProfileVisuals } from '@/lib/research/profiles/visuals';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string; file: string }> };

function contentTypeFor(fileName: string): string {
	const ext = path.extname(fileName).toLowerCase();
	if (ext === '.png') return 'image/png';
	if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
	if (ext === '.webp') return 'image/webp';
	if (ext === '.gif') return 'image/gif';
	return 'application/octet-stream';
}

export async function GET(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id, file } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	const fileName = path.basename(decodeURIComponent(String(file || '').trim()));
	if (!key || !fileName || fileName !== path.basename(fileName)) {
		return NextResponse.json({ ok: false, error: 'Invalid path' }, { status: 400 });
	}

	const profile = getProfile(key);
	if (!profile) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}

	const visuals = readProfileVisuals((profile.metadata || {}) as Record<string, unknown>);
	const listed = visuals.some((v) => v.fileName === fileName);
	const abs = path.join(profileVisualsDir(profile.id), fileName);
	if (!listed && !fs.existsSync(abs)) {
		return NextResponse.json({ ok: false, error: 'Visual not found' }, { status: 404 });
	}
	if (!fs.existsSync(abs)) {
		return NextResponse.json({ ok: false, error: 'File missing on disk' }, { status: 404 });
	}

	const buf = fs.readFileSync(abs);
	return new NextResponse(buf, {
		status: 200,
		headers: {
			'Content-Type': contentTypeFor(fileName),
			'Cache-Control': 'public, max-age=3600',
			'Content-Length': String(buf.length),
		},
	});
}

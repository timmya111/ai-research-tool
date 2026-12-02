import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Chrome installed PWA id from ~/.local/share/applications/chrome-mnhk…-Default.desktop */
const GOOGLE_MAPS_APP_ID = 'mnhkaebcjjhencmpkapnbdaogjamfbcj';

function resolveChromeBinary(): string {
	const candidates = [
		'/opt/google/chrome/google-chrome',
		'/usr/bin/google-chrome-stable',
		'/usr/bin/google-chrome',
		'google-chrome',
	];
	for (const c of candidates) {
		if (c.startsWith('/') && existsSync(c)) return c;
		if (!c.startsWith('/')) return c;
	}
	return 'google-chrome';
}

const MAPS_DEFAULT_ZOOM = 9;

function buildMapsSearchUrl(query: string): string {
	// Coordinate queries: pin + @zoom (q=&z= is often ignored and opens street-level).
	const coord = query.match(/^([+-]?\d{1,2}\.\d+)\s*,\s*([+-]?\d{1,3}\.\d+)$/);
	if (coord) {
		const lat = Number(coord[1]);
		const lon = Number(coord[2]);
		if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
			return `https://www.google.com/maps/place/${lat},${lon}/@${lat},${lon},${MAPS_DEFAULT_ZOOM}z`;
		}
	}
	return `https://www.google.com/maps?q=${encodeURIComponent(query)}&z=${MAPS_DEFAULT_ZOOM}`;
}

/**
 * Local-only: open the installed Google Maps Chrome app at a place search URL.
 * Reuses the existing Maps app window when Chrome is already running.
 */
export async function POST(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;

	let body: Record<string, unknown> = {};
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return NextResponse.json({ ok: false, error: 'invalid JSON body' }, { status: 400 });
	}

	const rawUrl = String(body.url || '').trim();
	const rawQuery = String(body.query || '').trim();
	let mapsUrl = '';
	if (rawUrl) {
		try {
			const u = new URL(rawUrl);
			if (u.protocol !== 'https:' || !/(^|\.)google\.com$/i.test(u.hostname) || !u.pathname.includes('/maps')) {
				return NextResponse.json({ ok: false, error: 'url must be an https Google Maps link' }, { status: 400 });
			}
			mapsUrl = u.toString();
		} catch {
			return NextResponse.json({ ok: false, error: 'invalid url' }, { status: 400 });
		}
	} else if (rawQuery) {
		mapsUrl = buildMapsSearchUrl(rawQuery);
	} else {
		return NextResponse.json({ ok: false, error: 'query or url required' }, { status: 400 });
	}

	const chrome = resolveChromeBinary();
	try {
		const child = spawn(
			chrome,
			[
				'--profile-directory=Default',
				`--app-id=${GOOGLE_MAPS_APP_ID}`,
				`--app-launch-url-for-shortcuts-menu-item=${mapsUrl}`,
			],
			{
				detached: true,
				stdio: 'ignore',
				env: process.env,
			},
		);
		child.unref();
		return NextResponse.json(
			{ ok: true, appId: GOOGLE_MAPS_APP_ID, url: mapsUrl, chrome },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

import { NextResponse } from 'next/server';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Public base URL for Gemini / external share (Cloudflare tunnel).
 * Written by scripts/run-cloudflare-gemini-tunnel.sh on app start.
 *
 * Quick tunnels rotate hostnames; named tunnels (CLOUDFLARE_TUNNEL_TOKEN +
 * CLOUDFLARE_PUBLIC_BASE) stay static.
 */
function readPublicBase(): {
	baseUrl: string | null;
	mode: string | null;
	lanHttp: string;
	lanHttps: string;
} {
	const lr = path.join(os.homedir(), '.grok', 'long-running-background-tasks');
	const baseFile = path.join(lr, 'cloudflare_public_base_url.txt');
	const modeFile = path.join(lr, 'cloudflare_tunnel_mode.txt');
	let baseUrl: string | null = null;
	let mode: string | null = null;
	try {
		const raw = fs.readFileSync(baseFile, 'utf8').trim();
		if (raw.startsWith('https://') && !raw.includes('(set ') && !raw.includes('(configure ')) {
			baseUrl = raw.replace(/\/$/, '');
		}
	} catch {
		/* missing */
	}
	try {
		mode = fs.readFileSync(modeFile, 'utf8').trim() || null;
	} catch {
		/* missing */
	}
	const envBase = String(process.env.CLOUDFLARE_PUBLIC_BASE || process.env.RESEARCH_PUBLIC_BASE || '')
		.trim()
		.replace(/\/$/, '');
	if (!baseUrl && envBase.startsWith('https://')) baseUrl = envBase;
	return {
		baseUrl,
		mode,
		lanHttp: 'http://192.168.1.146:3333',
		lanHttps: 'https://creater.local',
	};
}

export async function GET() {
	const info = readPublicBase();
	return NextResponse.json({
		ok: true,
		...info,
		profilePathExample: info.baseUrl
			? `${info.baseUrl}/profiles/person/andrew-mountbatten-windsor`
			: null,
		apiPathExample: info.baseUrl
			? `${info.baseUrl}/api/profiles/person%3Aandrew-mountbatten-windsor`
			: null,
		note:
			info.mode === 'quick' || info.mode === 'quick-pending'
				? 'Quick tunnel hostname rotates each start. For a static domain set CLOUDFLARE_TUNNEL_TOKEN + CLOUDFLARE_PUBLIC_BASE (Cloudflare Zero Trust named tunnel).'
				: info.baseUrl
					? 'Public tunnel base for Gemini / external fetchers.'
					: 'No public tunnel URL recorded yet. Wait for ensure-cloudflare-tunnel or set CLOUDFLARE_PUBLIC_BASE.',
	});
}

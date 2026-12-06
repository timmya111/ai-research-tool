import { NextResponse } from 'next/server';

function stripHostPort(host: string): string {
	const raw = host.trim().toLowerCase();
	if (raw.startsWith('[')) {
		const end = raw.indexOf(']');
		if (end > 0) return raw.slice(1, end);
	}
	return raw.replace(/:\d+$/, '');
}

/** IPv4 loopback or RFC1918 (LAN), so other devices on the same network can use the Host IP. */
function isPrivateOrLoopbackIpv4(host: string): boolean {
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (!m) return false;
	const a = Number(m[1]);
	const b = Number(m[2]);
	const c = Number(m[3]);
	const d = Number(m[4]);
	if ([a, b, c, d].some((n) => n > 255)) return false;
	if (a === 127) return true;
	if (a === 10) return true;
	if (a === 192 && b === 168) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	return false;
}

/** True for loopback or private LAN hosts used by local Next + Ollama workflows. */
export function isLocalResearchHost(host: string | null | undefined): boolean {
	const raw = stripHostPort(String(host || ''));
	if (raw === 'localhost' || raw === '[::1]' || raw === '::1') return true;
	return isPrivateOrLoopbackIpv4(raw);
}

/**
 * Block research API routes outside loopback unless ALLOW_LOCAL_AI=1.
 * Keeps the Ollama agent off public deployments by default.
 */
export function rejectUnlessLocalResearch(request: Request): NextResponse | null {
	if (process.env.ALLOW_LOCAL_AI === '1') return null;
	const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
	if (isLocalResearchHost(host)) return null;
	return NextResponse.json(
		{ error: 'AI research tool is available on localhost only' },
		{ status: 403, headers: { 'Cache-Control': 'no-store' } },
	);
}

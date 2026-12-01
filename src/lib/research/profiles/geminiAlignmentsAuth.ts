import { NextResponse } from 'next/server';
import { isLocalResearchHost } from '@/lib/research/guard';

/** Env names accepted for the shareable Gemini alignments token. */
export const GEMINI_ALIGNMENTS_TOKEN_ENVS = [
	'GEMINI_ALIGNMENTS_TOKEN',
	'RESEARCH_GEMINI_TOKEN',
] as const;

export function getGeminiAlignmentsToken(): string {
	for (const key of GEMINI_ALIGNMENTS_TOKEN_ENVS) {
		const v = String(process.env[key] || '').trim();
		if (v) return v;
	}
	return '';
}

export function extractGeminiAlignmentsToken(request: Request, bodyToken?: unknown): string {
	const auth = request.headers.get('authorization') || '';
	const bearer = auth.match(/^Bearer\s+(\S+)/i)?.[1]?.trim();
	if (bearer) return bearer;
	const header =
		request.headers.get('x-gemini-token') ||
		request.headers.get('x-research-gemini-token') ||
		'';
	if (header.trim()) return header.trim();
	try {
		const url = new URL(request.url);
		const q = url.searchParams.get('token');
		if (q && q.trim()) return q.trim();
	} catch {
		/* ignore */
	}
	if (bodyToken != null && String(bodyToken).trim()) return String(bodyToken).trim();
	return '';
}

/**
 * Loopback: always allowed.
 * Off-loopback (tunnel): require RESEARCH_KNOWLEDGE_REMOTE=1 + ALLOW_LOCAL_AI=1
 * (already enforced by rejectUnlessLocalKnowledge), AND a matching share token
 * when GEMINI_ALIGNMENTS_TOKEN / RESEARCH_GEMINI_TOKEN is set.
 *
 * Writes (mutating): always require a configured token when the request is not local.
 */
export function rejectUnlessGeminiAlignmentsAuthorized(
	request: Request,
	opts: { mutating: boolean; bodyToken?: unknown },
): NextResponse | null {
	const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
	const local = isLocalResearchHost(host);
	if (local && !opts.mutating) return null;

	const expected = getGeminiAlignmentsToken();
	const got = extractGeminiAlignmentsToken(request, opts.bodyToken);

	if (opts.mutating && !local) {
		if (!expected) {
			return NextResponse.json(
				{
					ok: false,
					error:
						'Remote triage writes require GEMINI_ALIGNMENTS_TOKEN (or RESEARCH_GEMINI_TOKEN). Set it on the Next process, then pass Authorization: Bearer <token>, X-Gemini-Token, or ?token=.',
				},
				{ status: 403, headers: { 'Cache-Control': 'no-store' } },
			);
		}
		if (got !== expected) {
			return NextResponse.json(
				{ ok: false, error: 'Invalid or missing Gemini alignments token' },
				{ status: 401, headers: { 'Cache-Control': 'no-store' } },
			);
		}
		return null;
	}

	// Non-local reads: if a token is configured, require it (so the share URL is private).
	if (!local && expected) {
		if (got !== expected) {
			return NextResponse.json(
				{
					ok: false,
					error:
						'Invalid or missing Gemini alignments token. Pass Authorization: Bearer <token>, X-Gemini-Token, or ?token=.',
				},
				{ status: 401, headers: { 'Cache-Control': 'no-store' } },
			);
		}
	}

	return null;
}

/** Strip token from nextUrl so docs can show a redacted pattern; caller may re-append. */
export function buildGeminiChunkNextUrl(
	requestUrl: string,
	nextOffset: number,
	limit: number,
	preserveToken: boolean,
): string {
	const u = new URL(requestUrl);
	u.searchParams.set('offset', String(nextOffset));
	u.searchParams.set('limit', String(limit));
	u.searchParams.delete('summary');
	u.searchParams.delete('help');
	if (!preserveToken) u.searchParams.delete('token');
	return u.toString();
}

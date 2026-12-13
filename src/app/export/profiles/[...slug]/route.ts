import { NextResponse } from 'next/server';
import { formatProfileDetailMarkdown } from '@/lib/research/profiles/formatProfileMarkdown';
import { redactPiiIdentifiers } from '@/lib/research/profiles/identifierPrivacy';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { getProfileDetail } from '@/lib/research/profiles/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Ctx = { params: Promise<{ slug: string[] }> };

/**
 * Gemini / LLM-friendly Markdown export for a profile path.
 * Example: /export/profiles/firm/ta-strategic-partners-fund-b-l-p
 * Civil PII is unconditionally masked (no includeSensitive=raw).
 */
export async function GET(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { slug: partsRaw } = await context.params;
	const parts = (partsRaw || []).map((s) => decodeURIComponent(String(s || '').trim())).filter(Boolean);
	if (parts.length < 2) {
		return NextResponse.json(
			{ ok: false, error: 'Use /export/profiles/{type}/{slug-tail}' },
			{ status: 400 },
		);
	}
	const profileSlug = `${parts[0]}:${parts.slice(1).join('-')}`;
	const detail = getProfileDetail(profileSlug);
	if (!detail) {
		return NextResponse.json({ ok: false, error: `Profile not found: ${profileSlug}` }, { status: 404 });
	}
	const safeDetail = {
		...detail,
		identifiers: redactPiiIdentifiers(detail.identifiers || []),
	};
	const body = formatProfileDetailMarkdown(safeDetail, {
		canonicalPath: `/profiles/${parts[0]}/${parts.slice(1).join('/')}`,
	});
	return new NextResponse(body, {
		status: 200,
		headers: {
			'Content-Type': 'text/markdown; charset=utf-8',
			'Cache-Control': 'no-store',
			'X-Robots-Tag': 'noindex',
		},
	});
}

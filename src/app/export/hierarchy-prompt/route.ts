import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/** Neutral copy-paste prompt for any external LLM URL reader. */
export async function GET(request: Request) {
	const url = new URL(request.url);
	const base = (url.searchParams.get('base') || `${url.protocol}//${url.host}`).replace(/\/$/, '');
	const pack = url.searchParams.get('pack') || 'creditex-ice';
	const packUrl = `${base}/export/hierarchy/${pack}`;

	const prompt = `Validate these corporate ownership hierarchies from the research database.

Read this markdown pack in full (trees + owned_by edges + checklist):

${packUrl}

Optional detail cards:
- ${base}/export/profiles/firm/ta-strategic-partners-fund-b-l-p
- ${base}/export/profiles/firm/creditex-group-inc
- ${base}/export/profiles/firm/intercontinental-exchange
- ${base}/export/profiles/firm/ta-associates-inc
- ${base}/export/profiles/firm/ice-mortgage-technology-inc
- ${base}/export/profiles/firm/credittrade-securities-corporation

Follow the checklist in the pack. Return Verdict (PASS / PASS WITH NOTES / FAIL), numbered Issues (slug, problem, fix), and Confirmed correct structures. Be strict: fund vintages ≠ Creditex Schedule A dates; TA historical ownership ends 2008-08-29; Mortgage is sister under ICE only.
`;

	return new NextResponse(prompt, {
		status: 200,
		headers: {
			'Content-Type': 'text/plain; charset=utf-8',
			'Cache-Control': 'no-store',
			'X-Robots-Tag': 'noindex',
		},
	});
}

import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	exportAllCurrentHierarchiesMarkdown,
	normalizeHierarchyNameSlice,
} from '@/lib/research/profiles/exportAllCurrentHierarchies';
import {
	CREDITEX_ICE_HIERARCHY_PACK,
	formatHierarchyValidationMarkdown,
	type HierarchyPackMember,
} from '@/lib/research/profiles/formatHierarchyValidationMd';
import { getProfileDetail } from '@/lib/research/profiles/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

type Ctx = { params: Promise<{ pack: string }> };

const PACKS: Record<string, { title: string; members: HierarchyPackMember[] }> = {
	'creditex-ice': {
		title: 'Creditex / ICE / TA Associates ownership cluster',
		members: CREDITEX_ICE_HIERARCHY_PACK,
	},
	'ta-spf-fund-b': {
		title: 'TA Strategic Partners Fund B focus pack',
		members: CREDITEX_ICE_HIERARCHY_PACK.filter((m) =>
			[
				'firm:ta-associates-inc',
				'firm:ta-associates-spf-l-p',
				'firm:ta-strategic-partners-fund-a-l-p',
				'firm:ta-strategic-partners-fund-b-l-p',
				'firm:ta-ix-l-p',
				'firm:ta-atlantic-and-pacific-v-l-p',
				'firm:ta-investors-ii-l-p',
				'firm:creditex-group-inc',
				'firm:intercontinental-exchange',
				'firm:credittrade-securities-corporation',
				'firm:ice-fi-select',
				'firm:ice-mortgage-technology-inc',
			].includes(m.slug),
		),
	},
};

function inferBase(request: Request): string {
	const url = new URL(request.url);
	const xfProto = request.headers.get('x-forwarded-proto');
	const xfHost = request.headers.get('x-forwarded-host') || request.headers.get('host');
	if (xfHost) {
		const proto = (xfProto || url.protocol.replace(':', '')).replace(/:$/, '');
		return `${proto}://${xfHost}`;
	}
	return `${url.protocol}//${url.host}`;
}

/**
 * Hierarchy Markdown exports.
 *   /export/hierarchy/all              — every current (open) owned_by forest
 *   /export/hierarchy/all?download=1
 *   /export/hierarchy/all?slice=A-F&download=1
 *   /export/hierarchy/all?minChildren=2&limit=100&offset=0
 *   /export/hierarchy/creditex-ice     — curated validation pack
 *   /export/hierarchy/ta-spf-fund-b
 */
export async function GET(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { pack: packRaw } = await context.params;
	const packId = decodeURIComponent(String(packRaw || '').trim()).toLowerCase();
	const url = new URL(request.url);
	const baseUrl = url.searchParams.get('base') || inferBase(request);

	if (
		packId === 'all' ||
		packId === 'current' ||
		packId === 'all-current' ||
		packId === 'a-f' ||
		packId === 'g-m' ||
		packId === 'n-z'
	) {
		const minChildren = Number(url.searchParams.get('minChildren') || '1');
		const maxDepth = Number(url.searchParams.get('maxDepth') || '8');
		const offset = Number(url.searchParams.get('offset') || '0');
		const limitRaw = url.searchParams.get('limit');
		const limit = limitRaw == null || limitRaw === '' ? null : Number(limitRaw);
		const sliceFromPack =
			packId === 'a-f' ? 'A-F' : packId === 'g-m' ? 'G-M' : packId === 'n-z' ? 'N-Z' : null;
		const nameSlice = normalizeHierarchyNameSlice(
			url.searchParams.get('slice') || sliceFromPack || 'ALL',
		);
		const { markdown, stats } = exportAllCurrentHierarchiesMarkdown({
			minDirectChildren: Number.isFinite(minChildren) ? minChildren : 1,
			maxDepth: Number.isFinite(maxDepth) ? maxDepth : 8,
			offset: Number.isFinite(offset) ? offset : 0,
			limit: limit == null || !Number.isFinite(limit) ? null : limit,
			baseUrl,
			nameSlice,
		});
		const download =
			url.searchParams.get('download') === '1' ||
			url.searchParams.get('dl') === '1' ||
			url.searchParams.get('attachment') === '1';
		const filename =
			nameSlice === 'ALL'
				? 'all-current-hierarchies.md'
				: `all-current-hierarchies-${nameSlice}.md`;
		return new NextResponse(markdown, {
			status: 200,
			headers: {
				'Content-Type': 'text/markdown; charset=utf-8',
				'Cache-Control': 'no-store',
				'X-Robots-Tag': 'noindex',
				'X-Hierarchy-Stats': JSON.stringify(stats),
				...(download
					? {
							'Content-Disposition': `attachment; filename="${filename}"`,
						}
					: {}),
			},
		});
	}

	const pack = PACKS[packId];
	if (!pack) {
		return NextResponse.json(
			{
				ok: false,
				error: `Unknown pack: ${packId}`,
				available: [
					'all',
					'current',
					'all-current',
					'a-f',
					'g-m',
					'n-z',
					...Object.keys(PACKS),
				],
			},
			{ status: 404 },
		);
	}

	const details = pack.members.map((member) => ({
		member,
		detail: getProfileDetail(member.slug),
	}));

	const body = formatHierarchyValidationMarkdown({
		packId,
		packTitle: pack.title,
		members: pack.members,
		details,
		baseUrl,
	});

	const download =
		url.searchParams.get('download') === '1' ||
		url.searchParams.get('dl') === '1' ||
		url.searchParams.get('attachment') === '1';

	return new NextResponse(body, {
		status: 200,
		headers: {
			'Content-Type': 'text/markdown; charset=utf-8',
			'Cache-Control': 'no-store',
			'X-Robots-Tag': 'noindex',
			...(download
				? {
						'Content-Disposition': `attachment; filename="${packId}-hierarchy.md"`,
					}
				: {}),
		},
	});
}

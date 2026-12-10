/**
 * Multi-profile ownership hierarchy pack for LLM validators (Gemini, etc.).
 */
import type { FirmOwnershipGroupNode, ProfileDetail, ProfileLink } from '@/lib/research/profiles/types';

export type HierarchyPackMember = {
	slug: string;
	label: string;
	roleInPack: string;
};

/** Creditex / ICE / TA Schedule A cluster — primary validation pack. */
export const CREDITEX_ICE_HIERARCHY_PACK: HierarchyPackMember[] = [
	{ slug: 'firm:ta-associates-inc', label: 'TA Associates', roleInPack: 'PE GP / manager root (1968–)' },
	{ slug: 'firm:ta-associates-spf-l-p', label: 'TA Associates SPF L.P.', roleInPack: 'Direct GP of Strategic Partners Fund A/B' },
	{ slug: 'firm:ta-associates-ix-llc', label: 'TA Associates IX LLC', roleInPack: 'GP of TA IX L.P.' },
	{ slug: 'firm:ta-associates-ap-v-l-p', label: 'TA Associates AP V L.P.', roleInPack: 'Intermediate GP of Atlantic & Pacific V' },
	{ slug: 'firm:ta-ix-l-p', label: 'TA IX L.P.', roleInPack: 'Flagship fund (vintage 2000–2014); Creditex Schedule A 2005-06–2008-08-29' },
	{
		slug: 'firm:ta-atlantic-and-pacific-v-l-p',
		label: 'TA Atlantic and Pacific V L.P.',
		roleInPack: 'Fund vintage 2004–2015; Creditex Schedule A co-investor',
	},
	{ slug: 'firm:ta-investors-ii-l-p', label: 'TA Investors II L.P.', roleInPack: 'Direct GP TA Inc; Creditex Schedule A co-investor' },
	{
		slug: 'firm:ta-strategic-partners-fund-a-l-p',
		label: 'TA Strategic Partners Fund A L.P.',
		roleInPack: 'Sister to Fund B under SPF; Creditex Schedule A',
	},
	{
		slug: 'firm:ta-strategic-partners-fund-b-l-p',
		label: 'TA Strategic Partners Fund B L.P.',
		roleInPack: 'Focus card; SPF GP; Creditex Schedule A 2005-06–2008-08-29',
	},
	{ slug: 'firm:creditex-group-inc', label: 'Creditex Group Inc.', roleInPack: 'CRD 47847 holdco; ICE subsidiary since 2008-08-29' },
	{ slug: 'firm:credittrade-inc', label: 'CreditTrade, Inc.', roleInPack: 'Under Creditex; direct parent of ICE Bonds BD' },
	{
		slug: 'firm:credittrade-securities-corporation',
		label: 'ICE Bonds Securities Corporation',
		roleInPack: 'CRD 123635 active BD',
	},
	{ slug: 'firm:ice-fi-select', label: 'ICE FI Select', roleInPack: 'Portal under Bonds (2020–); post-dates TA exit' },
	{ slug: 'firm:ice-bondpoint', label: 'ICE BondPoint', roleInPack: 'ATS under Bonds (2018–); post-dates TA exit' },
	{ slug: 'firm:ice-tmc', label: 'ICE TMC', roleInPack: 'ATS under Bonds (2018–); post-dates TA exit' },
	{ slug: 'firm:intercontinental-exchange', label: 'Intercontinental Exchange, Inc.', roleInPack: 'NYSE: ICE; sole Creditex parent since 2008-08-29' },
	{
		slug: 'firm:ice-mortgage-technology-inc',
		label: 'ICE Mortgage Technology, Inc.',
		roleInPack: 'Sister under ICE — not under Bonds/Creditex',
	},
	{ slug: 'firm:j-p-morgan-sbic-llc', label: 'J.P. Morgan SBIC, LLC', roleInPack: 'Historical Creditex Schedule A shareholder' },
	{ slug: 'firm:pyramid-ventures-inc', label: 'Pyramid Ventures, Inc.', roleInPack: 'Historical Creditex Schedule A; under Deutsche Bank' },
	{ slug: 'firm:internet-capital-group-icg', label: 'Internet Capital Group (ICG)', roleInPack: '~15% Nov 2006–2008-08-29' },
	{ slug: 'firm:ubs-group-ag', label: 'UBS Group AG', roleInPack: 'Early Creditex strategic backer 2000–2001' },
	{ slug: 'firm:markit', label: 'Markit', roleInPack: 'Adjacent CDS auction partner (not ICE ownership)' },
	{ slug: 'firm:ihs-markit', label: 'IHS Markit', roleInPack: 'Markit successor → S&P Global 2022-02' },
	{ slug: 'firm:s-p-global', label: 'S&P Global', roleInPack: 'Adjacent data cluster root' },
];

const VALIDATION_CHECKLIST = `
## Validation checklist (answer each item)

1. **GP layering:** Is \`TA Associates, Inc.\` → \`TA Associates SPF L.P.\` → Fund A / Fund B correct? Are IX LLC and AP V L.P. correctly interposed for TA IX and Atlantic & Pacific V?
2. **Sister vs parent:** Are the five TA funds co-investors (sisters), not parents/subsidiaries of each other?
3. **Fund vintage vs Schedule A:** Do entity spans (e.g. TA IX **2000–2014**, Fund B **2005–2015**) differ correctly from Creditex Schedule A spans (**2005-06 – 2008-08-29**)?
4. **TA exit:** Does every TA / PE \`owned_by\` into Creditex end on **2008-08-29** (not 2018)?
5. **ICE sole parent:** Is Creditex → ICE open-ended from **2008-08-29** with no competing current PE parent?
6. **ICE Bonds chain:** ICE → Creditex → CreditTrade → ICE Bonds (CRD **123635**) → FI Select / BondPoint / TMC?
7. **Mortgage placement:** Is ICE Mortgage Technology a **sister under ICE**, never under Bonds or Creditex?
8. **Post-2008 venues:** Do FI Select / BondPoint / TMC (2018–2020) appear only as post-exit traversal under Creditex, with TA’s historical link clearly ended in 2008?
9. **Adjacent vs ownership:** Are Markit / IHS Markit / S&P Global linked as data-ecosystem adjacency, not as Creditex/ICE corporate parents?
10. **Errors to flag:** List any inverted owned_by, missing end dates, wrong CRD on FI Select, duplicate parents, or nodes that should be \`business_tie\` instead of \`owned_by\`.

## Output format

Return:
- **Verdict:** PASS / PASS WITH NOTES / FAIL
- **Issues:** numbered list (slug + what is wrong + suggested fix)
- **Confirmed correct:** short bullet list of structures that match the intended model
`.trim();

function treeLines(node: FirmOwnershipGroupNode, prefix: string, isLast: boolean, lines: string[]): void {
	const branch = prefix ? (isLast ? '└── ' : '├── ') : '';
	const years =
		node.startDate || node.endDate ? ` ${node.startDate || ''}–${node.endDate || ''}` : '';
	const role = node.role ? ` — ${node.role}` : '';
	lines.push(`${prefix}${branch}**${node.name}**${years}${role}`);
	const kids = node.children || [];
	const nextPrefix = prefix ? prefix + (isLast ? '    ' : '│   ') : '';
	kids.forEach((k, i) => treeLines(k, nextPrefix, i === kids.length - 1, lines));
}

function formatOwnershipAscii(detail: ProfileDetail): string {
	const og = detail.ownershipGroup;
	if (!og) return '_No ownership group._';
	const lines: string[] = [];
	const rootYears =
		og.root.startDate || og.root.endDate ? ` ${og.root.startDate || ''}–${og.root.endDate || ''}` : '';
	lines.push(`**${og.root.name}**${rootYears}`);
	const subs = og.subsidiaries || [];
	subs.forEach((s, i) => treeLines(s, '', i === subs.length - 1, lines));
	if (!subs.length && og.root.id === detail.profile.id) {
		lines.push('_Solo root (no owned_by children)._');
	}
	return lines.join('\n');
}

function ownedByLines(links: ProfileLink[], focusSlug: string): string[] {
	const out: string[] = [];
	for (const L of links || []) {
		if (L.relationType !== 'owned_by') continue;
		const span = [L.startDate, L.endDate].filter(Boolean).join(' → ') || 'undated';
		out.push(
			`- \`${L.fromSlug}\` → \`${L.toSlug}\` (${span}) — ${(L.roleLabel || '').slice(0, 120)}`,
		);
	}
	if (!out.length) out.push(`- _No owned_by links on ${focusSlug}._`);
	return out;
}

export function formatHierarchyValidationMarkdown(input: {
	packId: string;
	packTitle: string;
	members: HierarchyPackMember[];
	details: Array<{ member: HierarchyPackMember; detail: ProfileDetail | null }>;
	baseUrl?: string;
}): string {
	const base = (input.baseUrl || '').replace(/\/$/, '');
	const lines: string[] = [];
	lines.push(`# Hierarchy validation pack: ${input.packTitle}`);
	lines.push('');
	lines.push(`- **pack id:** \`${input.packId}\``);
	lines.push(`- **generated:** ${new Date().toISOString()}`);
	if (base) lines.push(`- **public base:** ${base}`);
	lines.push('');
	lines.push('## Intended model (short)');
	lines.push('');
	lines.push(
		'1. **TA GP chain:** TA Associates, Inc. → (SPF L.P. | IX LLC | AP V L.P.) → funds; Investors II direct to TA Inc.',
	);
	lines.push(
		'2. **Creditex Schedule A (historical):** Creditex → TA Inc + five funds + JPM SBIC + Pyramid (**2005-06 – 2008-08-29**).',
	);
	lines.push('3. **Current Creditex parent:** Creditex → ICE from **2008-08-29** (sole).');
	lines.push('4. **ICE Bonds:** ICE → Creditex → CreditTrade → Bonds CRD 123635 → FI Select / BondPoint / TMC.');
	lines.push('5. **Mortgage:** ICE → ICE Mortgage Technology (sister to Creditex stack).');
	lines.push('6. **Markit/S&P:** adjacent CDS/data ecosystem, not ICE ownership.');
	lines.push('');
	lines.push('## Pack members');
	lines.push('');
	for (const m of input.members) {
		const path = `/export/profiles/${m.slug.replace(/^([^:]+):/, '$1/')}`;
		const url = base ? `${base}${path}` : path;
		lines.push(`- **${m.label}** (\`${m.slug}\`) — ${m.roleInPack}`);
		lines.push(`  - markdown: ${url}`);
	}
	lines.push('');

	for (const { member, detail } of input.details) {
		lines.push(`---`);
		lines.push('');
		lines.push(`## ${member.label}`);
		lines.push('');
		lines.push(`- **slug:** \`${member.slug}\``);
		lines.push(`- **role in pack:** ${member.roleInPack}`);
		if (!detail) {
			lines.push('');
			lines.push('_Profile not found in DB._');
			lines.push('');
			continue;
		}
		const p = detail.profile;
		lines.push(`- **status:** ${p.status || '?'}`);
		lines.push(`- **entity dates:** ${p.startDate || '?'} → ${p.endDate || 'present'}`);
		lines.push('');
		lines.push('### Ownership / Group tree');
		lines.push('');
		lines.push('```');
		lines.push(formatOwnershipAscii(detail));
		lines.push('```');
		lines.push('');
		lines.push('### owned_by edges (from this card’s links)');
		lines.push('');
		lines.push(...ownedByLines(detail.links || [], member.slug));
		lines.push('');
		const summaryHead = String(p.summary || '')
			.replace(/\r\n/g, '\n')
			.trim()
			.slice(0, 900);
		if (summaryHead) {
			lines.push('### Summary excerpt');
			lines.push('');
			lines.push(summaryHead + (String(p.summary || '').length > 900 ? '…' : ''));
			lines.push('');
		}
	}

	lines.push('---');
	lines.push('');
	lines.push(VALIDATION_CHECKLIST);
	lines.push('');
	return lines.join('\n');
}

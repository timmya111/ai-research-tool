/**
 * Plain-text / Markdown serialization of a profile detail for LLM URL readers
 * (Gemini, etc.) that do not execute the client SPA.
 */
import { redactPiiIdentifiers } from '@/lib/research/profiles/identifierPrivacy';
import type { ProfileDetail } from '@/lib/research/profiles/types';

function clean(s: unknown): string {
	return String(s ?? '')
		.replace(/\r\n/g, '\n')
		.trim();
}

export function formatProfileDetailMarkdown(detail: ProfileDetail, opts?: { canonicalPath?: string }): string {
	const p = detail.profile;
	const lines: string[] = [];
	const path =
		opts?.canonicalPath ||
		`/profiles/${String(p.slug || '')
			.replace(/^([^:]+):/, '$1/')
			.replace(/:/g, '/')}`;

	lines.push(`# ${p.name}`);
	lines.push('');
	lines.push(`- **slug:** \`${p.slug}\``);
	lines.push(`- **type:** ${p.profileType}`);
	if (p.status) lines.push(`- **status:** ${p.status}`);
	if (p.startDate || p.endDate) {
		lines.push(`- **dates:** ${p.startDate || '?'} → ${p.endDate || 'present'}`);
	}
	lines.push(`- **path:** ${path}`);
	lines.push('');

	const summary = clean(p.summary);
	if (summary) {
		lines.push(summary.startsWith('#') || summary.startsWith('###') ? summary : `## Summary\n\n${summary}`);
		lines.push('');
	}

	const aliases = detail.aliases || [];
	if (aliases.length) {
		lines.push('## Aliases');
		for (const a of aliases.slice(0, 40)) {
			lines.push(`- ${a.alias}${a.aliasKind ? ` (${a.aliasKind})` : ''}`);
		}
		lines.push('');
	}

	// Mask-only hard ceiling — never dump raw civil PII into markdown/export.
	const ids = redactPiiIdentifiers(detail.identifiers || []);
	if (ids.length) {
		lines.push('## Identifiers');
		for (const id of ids.slice(0, 40)) {
			lines.push(`- **${id.scheme}:** ${id.value}`);
		}
		lines.push('');
	}

	const locs = detail.locations || [];
	if (locs.length) {
		lines.push('## Locations');
		for (const loc of locs.slice(0, 20)) {
			const bits = [loc.raw, loc.city, loc.state, loc.country].filter(Boolean);
			lines.push(`- ${bits.join(', ')}${loc.role ? ` [${loc.role}]` : ''}`);
		}
		lines.push('');
	}

	const links = detail.links || [];
	if (links.length) {
		lines.push('## Links');
		for (const L of links.slice(0, 80)) {
			const span = [L.startDate, L.endDate].filter(Boolean).join(' → ') || '';
			lines.push(
				`- **${L.relationType}:** ${L.fromSlug || L.fromName} → ${L.toSlug || L.toName}` +
					(span ? ` (${span})` : '') +
					(L.roleLabel ? ` — ${L.roleLabel}` : ''),
			);
		}
		lines.push('');
	}

	const og = detail.ownershipGroup;
	if (og?.subsidiaries?.length || (og && og.root?.id !== detail.profile.id)) {
		lines.push('## Ownership / Group');
		lines.push(`- **root:** ${og.root.name}${og.root.startDate ? ` (${og.root.startDate}–${og.root.endDate || ''})` : ''}`);
		const walk = (nodes: typeof og.subsidiaries, depth: number) => {
			for (const n of nodes || []) {
				const pad = '  '.repeat(depth);
				const years =
					n.startDate || n.endDate ? ` ${n.startDate || ''}–${n.endDate || ''}` : '';
				lines.push(`${pad}- ${n.name}${years}${n.role ? ` — ${n.role}` : ''}`);
				if (n.children?.length) walk(n.children, depth + 1);
			}
		};
		walk(og.subsidiaries || [], 1);
		lines.push('');
	}

	const officers = detail.sharedRegulatoryOfficers || [];
	if (officers.length) {
		lines.push('## Shared Regulatory & Compliance Officers (Non-equity)');
		for (const o of officers) {
			const crd = o.person.crd ? ` (CRD #${o.person.crd})` : '';
			lines.push(
				`- **[${o.roleSummary}]** ${o.person.name}${crd} · 0% Equity · Shared Hub: ${o.sharedFirmDegree} active firms in current dataset`,
			);
		}
		lines.push('');
	}

	const bridges = detail.soleFirmBridges || [];
	if (bridges.length) {
		const isFirm = detail.profile.profileType === 'firm';
		lines.push(isFirm ? `## Single-Node Bridges (${bridges.length})` : '## Sole Firm Bridge');
		for (const b of bridges) {
			const crd = b.person.crd ? ` (CRD #${b.person.crd})` : '';
			if (isFirm) {
				const other = b.firmA.id === detail.profile.id ? b.firmB : b.firmA;
				const otherCrd = other.crd ? ` (CRD #${other.crd})` : '';
				lines.push(
					`- **[SOLE BRIDGE]** ${b.person.name}${crd} · ↔ ${other.name}${otherCrd} (1 shared node in current dataset)`,
				);
			} else {
				const aCrd = b.firmA.crd ? ` (CRD #${b.firmA.crd})` : '';
				const bCrd = b.firmB.crd ? ` (CRD #${b.firmB.crd})` : '';
				lines.push(
					`- **[SOLE BRIDGE]** ${b.person.name}${crd} · ${b.firmA.name}${aCrd} ↔ ${b.firmB.name}${bCrd} (1 shared node in current dataset)`,
				);
			}
		}
		lines.push('');
	}

	const tl = detail.recentTimeline || [];
	if (tl.length) {
		lines.push('## Recent timeline');
		for (const e of tl.slice(0, 40)) {
			const when = e.eventDate || e.endDate || '';
			const title = e.title || e.summary || '';
			lines.push(`- **${when}** — ${String(title).slice(0, 200)}`);
		}
		lines.push('');
	}

	lines.push('---');
	lines.push(`_Exported for LLM readers from AI Research Tool. JSON: \`/api/profiles/${p.id}\`_`);
	lines.push('');
	return lines.join('\n');
}

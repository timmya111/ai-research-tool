/**
 * Deterministic Profiles category-lock ingest.
 * When AI Chat has `[Profiles category: <type> / <Label>]` + paste body,
 * persist into Notes (`save_note`) or the matching profileType tab (`upsert_profile`)
 * before relying on the LLM tool loop — same reliability as /notes.
 */
import { saveResearchNote, countResearchNotes } from '@/lib/research/profiles/notes';
import { upsertProfileTool } from '@/lib/research/profileAlignmentTools';
import { PROFILE_TYPES, type ProfileType } from '@/lib/research/profiles/types';

export type CategoryLockParse = {
	profileType: string;
	label: string;
	body: string;
};

export type CategoryLockIngestItem = {
	kind: 'note' | 'profile';
	ok: boolean;
	name?: string;
	slug?: string;
	id?: string;
	created?: boolean;
	error?: string;
};

export type CategoryLockIngestResult = {
	applied: boolean;
	profileType: string;
	label: string;
	items: CategoryLockIngestItem[];
	toolTrace: Array<{ tool: string; args: Record<string, unknown>; result: unknown }>;
	promptNote: string;
};

const LOCK_RE =
	/^\[Profiles category:\s*([a-z0-9_]+)\s*\/\s*([^\]]+)\]\s*(?:\n|$)/i;

const PROFILE_TYPE_SET = new Set<string>(PROFILE_TYPES as readonly string[]);

export function parseProfilesCategoryLock(question: string): CategoryLockParse | null {
	const raw = String(question || '').trim();
	if (!raw) return null;
	const m = raw.match(LOCK_RE);
	if (!m) return null;
	const profileType = String(m[1] || '')
		.trim()
		.toLowerCase();
	const label = String(m[2] || '').trim();
	let rest = raw.slice(m[0].length);
	// Drop optional Category lock helper lines injected by formatProfileCategoryLock.
	// Note: lock copy uses "profileType;" (semicolon), not "profileType:".
	rest = rest.replace(
		/^(?:Category lock:.*|Notes mode:.*|Prefer that type:.*|Use that exact profileType[;:].*|Do not invent.*)\n?/gim,
		'',
	);
	// Drop any leftover instruction-only lines before real paste body.
	rest = rest
		.split('\n')
		.filter((line) => {
			const s = line.trim();
			if (!s) return true;
			if (/^(Category lock:|Notes mode:|Prefer that type:|Use that exact profileType|Do not invent\b)/i.test(s)) {
				return false;
			}
			if (/^MUST (create|save|update)\b/i.test(s)) return false;
			return true;
		})
		.join('\n');
	let body = rest.replace(/^\n+/, '').trim();
	body = body
		.replace(/^create\s+a\s+profile\s+with\s+this\s+content\s*:?\s*/i, '')
		.replace(/^\/(structures|events|notes?|regions|people|firms|education|nonprofits|facilities|government)\s*[·•\-:]?\s*/i, '')
		.replace(/\n+The user is asking[\s\S]*$/i, '')
		.trim();
	if (!profileType) return null;
	return { profileType, label: label || profileType, body };
}

/** True when body looks like paste content to persist (not a short Q&A under the lock). */
export function looksLikeCategoryPaste(body: string): boolean {
	const t = String(body || '').trim();
	if (t.length < 8) return false;
	const lines = t.split(/\n/).filter((l) => l.trim());
	if (lines.length >= 2) return true;
	if (t.length >= 80) return true;
	if (/\?\s*$/.test(t) && t.length < 160) return false;
	if (
		/^(who|what|when|where|why|how|list|show|find|search|tell|count|how many|which|are there|is there)\b/i.test(
			t,
		) &&
		t.length < 180
	) {
		return false;
	}
	return t.length >= 24;
}

function cleanEntityName(raw: string): string {
	let s = String(raw || '')
		.replace(/^#{1,3}\s+/, '')
		.replace(/^[-*•]\s+/, '')
		.replace(/^\d+[.)]\s+/, '')
		.replace(/^["'`]+|["'`]+$/g, '')
		.trim();
	// Strip chat/UI wrappers before the real entity name.
	s = s
		.replace(/^create\s+a\s+profile\s+with\s+this\s+content\s*:?\s*/i, '')
		.replace(/^\/?(structures|events|notes?|regions|people|firms|education|nonprofits|facilities|government)\s*[·•\-:]?\s*/i, '')
		.trim();
	// "add this profile Zion Lutheran Church (and the surrounding…) developed…"
	const addProf = s.match(
		/^add(?:\s+this)?\s+profile\s+(.+?)(?:\s*\(|\s+developed\b|\s+—|\s+-\s+|\s*:\s*$|$)/i,
	);
	if (addProf?.[1]) s = addProf[1].trim();
	// Drop instruction leftovers / CoT if strip missed them.
	if (
		/^(Use that exact profileType|Category lock:|Notes mode:|MUST create\/update|The user is asking)/i.test(
			s,
		)
	) {
		return '';
	}
	return s.slice(0, 200);
}

/** Strip chat command wrappers from pasted summary bodies. */
export function cleanCategoryPasteSummary(raw: string): string {
	let s = String(raw || '').trim();
	s = s.replace(/^create\s+a\s+profile\s+with\s+this\s+content\s*:?\s*/i, '');
	s = s.replace(/^\/?(structures|events|notes?|regions|people|firms|education|nonprofits|facilities|government)\s*[·•\-:]?\s*/i, '');
	s = s.replace(/^add(?:\s+this)?\s+profile\s+/i, '');
	// Drop trailing leaked CoT blobs.
	s = s.replace(/\n+The user is asking[\s\S]*$/i, '').trim();
	return s;
}

export function splitCategoryEntities(body: string): Array<{ name: string; summary: string }> {
	const text = String(body || '').trim();
	if (!text) return [];

	// Markdown headings as entity boundaries.
	if (/^#{1,3}\s+\S/m.test(text)) {
		const parts = text.split(/(?=^#{1,3}\s+\S)/m).map((p) => p.trim()).filter(Boolean);
		if (parts.length >= 1) {
			return parts
				.map((block) => {
					const lines = block.split('\n');
					const name = cleanEntityName(lines[0] || '');
					const summary = lines.slice(1).join('\n').trim() || block;
					return name ? { name, summary } : null;
				})
				.filter((x): x is { name: string; summary: string } => Boolean(x));
		}
	}

	const allLines = text.split('\n');
	const nonEmpty = allLines.filter((l) => l.trim());
	const bulletLines = nonEmpty.filter(
		(l) => /^[-*•]\s+\S/.test(l.trim()) || /^\d+[.)]\s+\S/.test(l.trim()),
	);
	// Dense bullet/number list → one entity per item.
	if (bulletLines.length >= 2 && bulletLines.length >= Math.ceil(nonEmpty.length * 0.6)) {
		return bulletLines
			.map((l) => {
				const name = cleanEntityName(l.trim());
				return name ? { name, summary: name } : null;
			})
			.filter((x): x is { name: string; summary: string } => Boolean(x));
	}

	// Blank-line separated blocks — only when each block looks like its own titled entity
	// (avoid turning "Title\n\nParagraph…" into two profiles).
	const blocks = text
		.split(/\n\s*\n/)
		.map((b) => b.trim())
		.filter(Boolean);
	const titleLike = (block: string): boolean => {
		const first = cleanEntityName(block.split('\n').find((l) => l.trim()) || '');
		if (!first || first.length > 100) return false;
		if (/[.!?]$/.test(first)) return false;
		return true;
	};
	if (blocks.length >= 2) {
		const allTitleLike = blocks.every(titleLike);
		const shortNameBlocks = blocks.every((b) => {
			const first = cleanEntityName(b.split('\n').find((l) => l.trim()) || '');
			const lines = b.split('\n').filter((l) => l.trim());
			// Name-ish cards: short first line, little body (not title + prose paragraph).
			return first.length <= 80 && lines.length <= 2 && b.length <= 160;
		});
		// 2-block title+paragraph pastes stay one entity; 3+ titled cards or short name lists split.
		const useBlocks =
			(blocks.length >= 3 && allTitleLike) || (allTitleLike && shortNameBlocks);
		if (useBlocks) {
			return blocks
				.map((block) => {
					const lines = block.split('\n').filter((l) => l.trim());
					const name = cleanEntityName(lines[0] || '');
					const summary = lines.slice(1).join('\n').trim() || block;
					return name ? { name, summary } : null;
				})
				.filter((x): x is { name: string; summary: string } => Boolean(x));
		}
	}

	// Single entity: first line as name, full body as summary.
	let first = cleanEntityName(nonEmpty[0] || 'Untitled');
	if (!first) {
		const fromBody = text.match(
			/\badd(?:\s+this)?\s+profile\s+([A-Z][^\n(]{2,120}?)(?:\s*\(|\s+developed\b|\s+—|\s*:)/i,
		);
		first = cleanEntityName(fromBody?.[1] || nonEmpty.find((l) => cleanEntityName(l)) || 'Untitled');
	}
	return [{ name: first || 'Untitled', summary: text }];
}

function resolveLockedProfileType(raw: string): ProfileType | null {
	const t = String(raw || '')
		.trim()
		.toLowerCase();
	if (t === 'notes' || t === 'note') return null;
	if (PROFILE_TYPE_SET.has(t)) return t as ProfileType;
	return null;
}

/**
 * Persist category-lock paste into Notes or the locked profileType tab.
 * No-op when body looks like a short question (agent still answers normally).
 */
export async function ingestCategoryLockPaste(
	question: string,
): Promise<CategoryLockIngestResult | null> {
	const parsed = parseProfilesCategoryLock(question);
	if (!parsed) return null;
	if (!looksLikeCategoryPaste(parsed.body)) {
		return {
			applied: false,
			profileType: parsed.profileType,
			label: parsed.label,
			items: [],
			toolTrace: [],
			promptNote: '',
		};
	}

	const toolTrace: CategoryLockIngestResult['toolTrace'] = [];
	const items: CategoryLockIngestItem[] = [];
	const isNotes = parsed.profileType === 'notes' || parsed.profileType === 'note';

	if (isNotes) {
		const firstLine =
			parsed.body
				.split('\n')
				.map((l) => l.trim())
				.find(Boolean)
				?.slice(0, 120) || 'Untitled note';
		const args = {
			title: firstLine,
			body: parsed.body,
			source: 'chat-category-lock',
		};
		const saved = saveResearchNote(args);
		const result = saved.ok
			? {
					ok: true,
					created: saved.created,
					note: saved.note,
					total: countResearchNotes(),
				}
			: { ok: false, error: saved.error };
		toolTrace.push({ tool: 'save_note', args, result });
		items.push(
			saved.ok
				? {
						kind: 'note',
						ok: true,
						name: saved.note.title,
						id: saved.note.id,
						created: saved.created,
					}
				: { kind: 'note', ok: false, error: saved.error },
		);
		const promptNote = saved.ok
			? `[Category lock auto-ingest]\nSaved note "${saved.note.title}" (id=${saved.note.id}) into the Profiles Notes tab (total=${countResearchNotes()}). Confirm to the user. Do not call save_note again unless updating this note.`
			: `[Category lock auto-ingest]\nFailed to save note: ${saved.error}. Call save_note yourself.`;
		return {
			applied: saved.ok,
			profileType: 'notes',
			label: parsed.label,
			items,
			toolTrace,
			promptNote,
		};
	}

	const profileType = resolveLockedProfileType(parsed.profileType);
	if (!profileType) {
		return {
			applied: false,
			profileType: parsed.profileType,
			label: parsed.label,
			items: [],
			toolTrace: [],
			promptNote: `[Category lock] Unknown profileType=${parsed.profileType}; treat content under that label but do not invent types.`,
		};
	}

	const entities = splitCategoryEntities(parsed.body).slice(0, 40);
	for (const ent of entities) {
		const args = {
			profileType,
			name: ent.name,
			summary: cleanCategoryPasteSummary(ent.summary),
			status: 'active' as const,
			sourceCorpus: 'chat-category-lock',
			createPeerIfMissing: false,
		};
		const ran = await upsertProfileTool(args);
		toolTrace.push({ tool: 'upsert_profile', args, result: ran.result });
		const res = ran.result || {};
		const slug =
			typeof res.slug === 'string'
				? res.slug
				: typeof (res.profile as { slug?: string } | undefined)?.slug === 'string'
					? (res.profile as { slug: string }).slug
					: undefined;
		const id =
			typeof res.id === 'string'
				? res.id
				: typeof (res.profile as { id?: string } | undefined)?.id === 'string'
					? (res.profile as { id: string }).id
					: undefined;
		const created = res.action === 'created' || Boolean(res.created ?? res.isNew);
		items.push({
			kind: 'profile',
			ok: Boolean(ran.ok && res.ok !== false),
			name: ent.name,
			slug,
			id,
			created,
			error: typeof res.error === 'string' ? res.error : ran.ok ? undefined : 'upsert failed',
		});
	}

	const okItems = items.filter((i) => i.ok);
	const failItems = items.filter((i) => !i.ok);
	const slugList = okItems
		.map((i) => (i.slug ? `${i.name} (\`${i.slug}\`)` : i.name))
		.join(', ');
	const promptNote = [
		`[Category lock auto-ingest]`,
		`Persisted ${okItems.length}/${items.length} ${profileType} profile(s) into the ${parsed.label} tab: ${slugList || '(none)'}.`,
		failItems.length
			? `Failed: ${failItems.map((f) => `${f.name}: ${f.error || 'error'}`).join('; ')}.`
			: '',
		`Do NOT re-create these. You may enrich, link, or fill missing fields. Confirm every created/updated slug to the user.`,
	]
		.filter(Boolean)
		.join('\n');

	return {
		applied: okItems.length > 0,
		profileType,
		label: parsed.label,
		items,
		toolTrace,
		promptNote,
	};
}

/** User-visible confirmation after deterministic category-lock ingest (no model rewrite). */
export function formatCategoryLockIngestAnswer(ingest: CategoryLockIngestResult): string | null {
	if (!ingest?.applied || !ingest.items?.length) return null;
	const ok = ingest.items.filter((i) => i.ok);
	const fail = ingest.items.filter((i) => !i.ok);
	if (ingest.profileType === 'notes' || ingest.profileType === 'note') {
		const note = ok[0];
		if (!note) return null;
		return [
			`Saved as a **note** under the Profiles Notes lane.`,
			'',
			note.name ? `**Title:** ${note.name}` : '',
			note.id ? `**Id:** \`${note.id}\`` : '',
			'',
			'Stored in the Notes lane — no profile minted unless the note asked for that.',
		]
			.filter(Boolean)
			.join('\n');
	}
	const lines = [
		`Persisted **${ok.length}/${ingest.items.length}** \`${ingest.profileType}\` profile(s) into the **${ingest.label}** tab:`,
		'',
	];
	for (const item of ok) {
		const slug = item.slug ? ` \`${item.slug}\`` : '';
		const action = item.created ? 'created' : 'updated';
		lines.push(`- **${item.name || 'Untitled'}** (${action})${slug}`);
	}
	if (fail.length) {
		lines.push('', 'Failed:');
		for (const f of fail) {
			lines.push(`- ${f.name || 'Untitled'}: ${f.error || 'error'}`);
		}
	}
	lines.push('', '_Category-lock auto-ingest — no model rewrite._');
	return lines.join('\n');
}

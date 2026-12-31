import {
	assistantMessageText,
	looksLikeLeakedCot,
	DEFAULT_RESEARCH_MODEL,
	normalizeToolCallArguments,
	ollamaChat,
	ollamaChatStream,
	ollamaTags,
	PREFERRED_REASON_MODELS,
	preloadOllamaModel,
	resolveInstalledModel,
	resolveOllamaNumCtx,
	type OllamaChatMessage,
	type OllamaToolCall,
} from '@/lib/research/ollama';
import {
	analyzeSurnameTreeOverlapTool,
	looksLikeSurnameTreeOverlapQuestion,
} from '@/lib/research/surnameTreeOverlap';
import {
	ingestCategoryLockPaste,
	formatCategoryLockIngestAnswer,
} from '@/lib/research/profiles/categoryLockIngest';

/** Questions that benefit from outline → section expand instead of one short free-form pass. */
function wantsStructuredLongSynthesis(question: string): boolean {
	const q = String(question || '');
	if (String(process.env.RESEARCH_SYNTHESIS_SECTIONS || '').trim() === '1') return true;
	return /\b(ownership|subsidiar|org(?:anization)?\s*chart|corporate\s*tree|holding\s*compan|audit|timeline|milestones?|dossier|governance|board|identifiers?|hygiene|diff|CRD|BrokerCheck|FINRA)\b/i.test(
		q,
	);
}

/**
 * Multi-stage synthesis: outline 4–6 sections, expand each, then merge.
 * Yields denser structured output from 8B–14B locals than a single free-form pass.
 */

/** Flat markdown inventory from search_profiles names[] — no model rewrite. */
function formatInventoryAnswerFromToolTrace(
	toolTrace: Array<{ tool: string; args: Record<string, unknown>; result: unknown }>,
): string | null {
	const hits = toolTrace.filter((t) => t.tool === 'search_profiles');
	if (hits.length === 0) return null;

	const sections: string[] = [];
	let anyNames = false;
	const seenQueries = new Set<string>();

	for (const hit of hits) {
		const res = hit.result as Record<string, unknown> | undefined;
		if (!res || typeof res !== 'object') continue;
		const q = String(hit.args?.query || '')
			.trim()
			.toLowerCase();
		const qKey = q || '_';
		if (seenQueries.has(qKey)) continue;
		seenQueries.add(qKey);

		const names = Array.isArray(res.names)
			? res.names.map((n) => String(n || '').trim()).filter(Boolean)
			: [];
		if (names.length === 0) continue;
		anyNames = true;

		const profiles = Array.isArray(res.profiles)
			? (res.profiles as Array<Record<string, unknown>>)
			: [];
		const byName = new Map<string, Record<string, unknown>>();
		for (const p of profiles) {
			const n = String(p.name || '').trim();
			if (n && !byName.has(n)) byName.set(n, p);
		}
		const formatEntry = (name: string) => {
			const p = byName.get(name);
			const start = p?.startDate != null ? String(p.startDate) : '';
			const end = p?.endDate != null ? String(p.endDate) : '';
			const dates = start || end ? ` (${[start || '?', end || '?'].join(' – ')})` : '';
			const loc = p?.primaryLocation ? ` — ${String(p.primaryLocation)}` : '';
			const type =
				p?.profileType != null && String(p.profileType).trim()
					? ` · ${String(p.profileType).replace(/_/g, ' ')}`
					: '';
			const slug = p?.slug ? ` · \`${String(p.slug)}\`` : '';
			return `• **${name}**${dates}${loc}${type}${slug}`;
		};
		const bucketFor = (name: string): string => {
			const p = byName.get(name);
			const loc = String(p?.primaryLocation || '').toLowerCase();
			const type = String(p?.profileType || '').toLowerCase();
			if (type && type !== 'person') return 'References & Notes';
			if (!loc.trim()) return 'Additional Unlocated / Special Entries';
			if (/\b(tx|texas)\b/.test(loc)) return 'Texas Connections';
			if (/\b(ok|oklahoma)\b/.test(loc)) return 'Oklahoma Connections';
			if (/\b(il|illinois)\b/.test(loc)) return 'Illinois Connections';
			return 'Other Locations';
		};
		const bucketOrder = [
			'Texas Connections',
			'Oklahoma Connections',
			'Illinois Connections',
			'Other Locations',
			'Additional Unlocated / Special Entries',
			'References & Notes',
		];
		const buckets = new Map<string, string[]>();
		for (const name of names) {
			const b = bucketFor(name);
			const arr = buckets.get(b) || [];
			arr.push(formatEntry(name));
			buckets.set(b, arr);
		}
		const body: string[] = [];
		for (const label of bucketOrder) {
			const items = buckets.get(label);
			if (!items?.length) continue;
			body.push(`### ${label}`, '', ...items, '');
		}
		const related = Math.max(0, Number(res.relatedAlsoReturned) || 0);
		const truncated = Boolean(res.truncated);
		const footer: string[] = [];
		if (related > 0) {
			footer.push(
				`_Omitted ${related} related FTS hit(s) whose display name did not include the query token._`,
			);
		}
		if (truncated) {
			footer.push(
				`_FTS page was truncated (total=${res.total ?? '?'}); list above is every name-substring match in the returned page._`,
			);
		}
		footer.push('_Geography buckets are soft (from primaryLocation) — not a kinship tree._');
		const title = q
			? `## In-app name matches for “${q}” (${names.length})`
			: `## In-app name matches (${names.length})`;
		sections.push([title, '', ...body, ...footer].join('\n'));
	}

	if (!anyNames) return null;
	return sections.join('\n\n');
}

async function synthesizeInSections(options: {
	model: string;
	numCtx: number;
	question: string;
	draft: string;
	evidenceBlock: string;
}): Promise<string | null> {
	const outlinePrompt = `Question:\n${options.question}\n\nDraft (may be incomplete):\n${options.draft.slice(0, 4000)}\n\nEvidence:\n${options.evidenceBlock.slice(0, 4000)}\n\nList 4–6 concrete section headers for a dense structured answer (e.g. Entity & Identifier Audit, Ownership & Subsidiary Tree, Governance, Chronological Milestones, Guardrails). Reply with ONLY a numbered list of headers, one per line.`;
	let headers: string[] = [];
	try {
		const { message } = await ollamaChat({
			model: options.model,
			numCtx: options.numCtx,
			optionMode: 'extract',
			think: false,
			keepAlive: '10m',
			messages: [
				{
					role: 'system',
					content: 'You plan research-answer outlines. Output only a short numbered list of section headers. No prose.',
				},
				{ role: 'user', content: outlinePrompt },
			],
		});
		headers = assistantMessageText(message)
			.split('\n')
			.map((line) =>
				line
					.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '')
					.replace(/\*\*/g, '')
					.trim(),
			)
			.filter((h) => h.length >= 3 && h.length <= 120)
			.slice(0, 6);
	} catch (err: unknown) {
		console.error('[agent] synthesis outline failed', err);
		return null;
	}
	if (headers.length < 3) return null;

	const sections: Array<{ title: string; body: string }> = [];
	for (const title of headers) {
		try {
			const { message } = await ollamaChat({
				model: options.model,
				numCtx: options.numCtx,
				optionMode: 'synthesis',
				think: false,
				keepAlive: '10m',
				messages: [
					{
						role: 'system',
						content: `You write one dense research section. Use exact IDs, dates, CRDs, and parent/child edges from the evidence. Prefer bullets, ASCII trees, and checklists over vague prose. Do not invent facts absent from the evidence. Section only — no preamble about other sections.`,
					},
					{
						role: 'user',
						content: `Question:\n${options.question}\n\nSection to write: ${title}\n\nDraft context:\n${options.draft.slice(0, 3000)}\n\nEvidence:\n${options.evidenceBlock.slice(0, 5000)}\n\nWrite the "${title}" section now.`,
					},
				],
			});
			const body = assistantMessageText(message).trim();
			if (body) sections.push({ title, body });
		} catch (err: unknown) {
			console.error('[agent] synthesis section failed', title, err);
		}
	}
	if (sections.length < 2) return null;

	try {
		const { message } = await ollamaChat({
			model: options.model,
			numCtx: options.numCtx,
			optionMode: 'synthesis',
			think: false,
			keepAlive: '10m',
			messages: [
				{
					role: 'system',
					content: `You merge section drafts into one final research answer.
Output contract:
1) 2-sentence executive summary
2) Each section with its heading, preserving trees/tables/IDs
3) Resolve conflicts explicitly; prefer tool-backed claims
Do not invent citations or IDs absent from the sections.`,
				},
				{
					role: 'user',
					content: `Question:\n${options.question}\n\nSections:\n${sections
						.map((s) => `## ${s.title}\n${s.body}`)
						.join('\n\n')}\n\nWrite the final merged answer.`,
				},
			],
		});
		const merged = assistantMessageText(message).trim();
		return merged || null;
	} catch (err: unknown) {
		console.error('[agent] synthesis merge failed', err);
		if (sections.length) {
			return sections.map((s) => `## ${s.title}\n\n${s.body}`).join('\n\n');
		}
		return null;
	}
}
import {
	finishOllamaActivity,
	startOllamaActivity,
	updateOllamaActivity,
} from '@/lib/research/ollamaActivity';
import type { CanvasSnapshot } from '@/lib/research/canvasSnapshot';
import { ensureDefaultProject, resolveKnowledgeProjectId } from '@/lib/research/knowledge/projects';
import { formatSnippetsForPrompt, retrieve } from '@/lib/research/knowledge/retrieve';
import {
	runResearchTool,
	selectResearchToolsForQuestion,
} from '@/lib/research/tools';
import {
	RESEARCH_AUTO_MODEL,
	routeResearchModel,
	shouldEscalateHeavyReason,
	shouldHeuristicMulti,
	type ResearchRouteDecision,
	type ResearchWorkerPlan,
} from '@/lib/research/orchestrator';
import { isWikipediaFamilyHost } from '@/lib/research/webSearch';

/** Cap tool JSON fed back into the model so 4k–32k contexts survive large knowledge/fetch dumps. */
const TOOL_RESULT_MAX_CHARS = (() => {
	const n = Number(process.env.RESEARCH_TOOL_RESULT_MAX_CHARS || 8000);
	if (!Number.isFinite(n)) return 8000;
	return Math.max(1500, Math.min(48_000, Math.floor(n)));
})();

/** Whole-session history budget (chars). Older assistant replies are truncated first. */
const SESSION_HISTORY_MAX_CHARS = (() => {
	const n = Number(process.env.RESEARCH_CHAT_HISTORY_MAX_CHARS || 28_000);
	if (!Number.isFinite(n)) return 28_000;
	return Math.max(4_000, Math.min(120_000, Math.floor(n)));
})();

/** Keep the last N turns nearly full; older assistant turns get compressed. */
const SESSION_HISTORY_RECENT_FULL_TURNS = (() => {
	const n = Number(process.env.RESEARCH_CHAT_HISTORY_RECENT_TURNS || 10);
	if (!Number.isFinite(n)) return 10;
	return Math.max(4, Math.min(40, Math.floor(n)));
})();

function webSourceGap(
	toolTrace: Array<{ tool: string; args: Record<string, unknown>; result: unknown }>,
): 'ok' | 'need-nonwiki' | 'need-edge' {
	const consultedWeb = toolTrace.some((t) => t.tool === 'web_search' || t.tool === 'search_wikipedia');
	if (!consultedWeb) return 'ok';
	const nonWikiFetch = toolTrace.some((t) => {
		if (t.tool !== 'fetch_url') return false;
		const url = String(t.args?.url || '');
		return Boolean(url) && !isWikipediaFamilyHost(url);
	});
	if (!nonWikiFetch) return 'need-nonwiki';
	const edgeSearch = toolTrace.some((t) => {
		if (t.tool !== 'web_search') return false;
		return /exception|dispute|official|primary source|-wikipedia|boundary|edge case/i.test(
			String(t.args?.query || ''),
		);
	});
	return edgeSearch ? 'ok' : 'need-edge';
}

function stringifyToolResultForModel(result: unknown): string {
	const full = JSON.stringify(result);
	if (full.length <= TOOL_RESULT_MAX_CHARS) return full;
	const marker = `\n…[truncated ${full.length - TOOL_RESULT_MAX_CHARS} chars for model context; ask a narrower query or URL]`;
	const budget = Math.max(200, TOOL_RESULT_MAX_CHARS - marker.length);
	return `${full.slice(0, budget)}${marker}`;
}

function truncateForHistory(text: string, maxChars: number): string {
	const s = String(text || '').trim();
	if (s.length <= maxChars) return s;
	const marker = `\n…[truncated ${s.length - maxChars} chars]`;
	const budget = Math.max(80, maxChars - marker.length);
	return `${s.slice(0, budget)}${marker}`;
}

/**
 * Keep the full session (until New session) in the prompt, but compress older
 * assistant replies so tools + system prompt still fit. User questions stay intact.
 */
export function compactSessionHistory(
	history: OllamaChatMessage[],
	options?: { maxChars?: number; recentFullTurns?: number },
): OllamaChatMessage[] {
	const maxChars = options?.maxChars ?? SESSION_HISTORY_MAX_CHARS;
	const recentFull = options?.recentFullTurns ?? SESSION_HISTORY_RECENT_FULL_TURNS;
	const cleaned = (Array.isArray(history) ? history : [])
		.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim())
		.map((m) => ({
			role: m.role as 'user' | 'assistant',
			content: String(m.content || '').trim(),
		}));
	if (!cleaned.length) return [];

	const out: OllamaChatMessage[] = cleaned.map((m, i) => {
		const fromEnd = cleaned.length - 1 - i;
		if (m.role === 'user') {
			// Keep questions; only clip extreme pastes.
			return { role: 'user', content: truncateForHistory(m.content, fromEnd < recentFull ? 6_000 : 2_000) };
		}
		const cap = fromEnd < recentFull ? 3_500 : fromEnd < recentFull * 2 ? 1_200 : 500;
		return { role: 'assistant', content: truncateForHistory(m.content, cap) };
	});

	let total = out.reduce((n, m) => n + m.content.length, 0);
	// Drop oldest turns (prefer dropping compressed assistant replies) until under budget.
	while (total > maxChars && out.length > 2) {
		const removed = out.shift();
		if (!removed) break;
		total -= removed.content.length;
		// If we dropped a user turn, also drop the following assistant if orphaned pairing looks odd — keep simple FIFO.
	}
	return out;
}

/**
 * Expand short / referential follow-ups with recent user questions so RAG and
 * tool selection stay on the same subject ("tell me more", "what about him", …).
 */
export function buildFollowUpAwareQuery(question: string, history: OllamaChatMessage[]): string {
	const q = String(question || '').trim();
	if (!q) return q;
	const recentUsers = (Array.isArray(history) ? history : [])
		.filter((m) => m?.role === 'user' && String(m.content || '').trim())
		.map((m) => String(m.content).trim())
		.slice(-5);
	if (!recentUsers.length) return q;

	const short = q.split(/\s+/).filter(Boolean).length <= 14;
	const referential =
		/\b(he|she|they|him|her|them|his|hers|their|it|its|this|that|these|those|same|above|previous|earlier|again|more|continue|also|too)\b/i.test(
			q,
		) ||
		/^(what about|how about|and\b|also\b|tell me more|go on|continue|why\??$|how so|expand|details|same for|compare)\b/i.test(
			q,
		);
	if (!short && !referential) return q;

	const prior = recentUsers.slice(-3).join('\n• ');
	return `${q}\n\n[Conversation subject — recent user questions]\n• ${prior}`;
}

function buildSystemPrompt(
	snapshot?: CanvasSnapshot | null,
	aboutNodeGraph = false,
	workerFocus?: string,
	knowledgeSnippets?: string,
	activeToolNames?: ReadonlySet<string>,
) {
	const has = (tool: string) => !activeToolNames || activeToolNames.has(tool);
	const canvasLine =
		aboutNodeGraph && snapshot && snapshot.nodeCount > 0
			? `The user checked "Question about node graph". Canvas snapshot attached: source=${snapshot.source}, nodes=${snapshot.nodeCount}, links=${snapshot.linkCount}, people=${snapshot.personCount}, firms=${snapshot.firmCount}. Call inspect_canvas_graph first for this question.`
			: aboutNodeGraph
				? 'The user checked "Question about node graph", but no canvas snapshot is attached (or it is empty). Tell them to Connect the live FINRA graph window (or paste snapshot JSON), then ask again.'
				: 'The user did not check "Question about node graph". Do not use inspect_canvas_graph unless they clearly ask about the attached canvas.';

	const focusLine = workerFocus ? `\nWorker focus: ${workerFocus}\n` : '';
	const knowledgeBlock =
		knowledgeSnippets && knowledgeSnippets.trim()
			? `\n${knowledgeSnippets.trim()}\n- Local knowledge snippets are already attached above for this question. Prefer answering from them. Call search_knowledge only for a narrower/refined query, a different project, or when the snippets are clearly insufficient.\n`
			: '';

	const rules: string[] = [
		'- Conversation continuity (critical): Prior user/assistant turns in this chat are the active thread until the user starts a New session. Stay on that subject. Resolve pronouns and vague references (he/she/they/it/this/that/those/the same/more/continue) using the most recent questions and answers. Prefer follow-up tools and entities from that thread over switching topics. Only change subject when the user clearly starts a new one.',
		'- Use tools for facts when the user pastes a URL or asks you to look something up. Do not invent page contents, quotes, or citations.',
		'- Files/images dragged into the ask box are OCR’d or text-extracted and attached as primary evidence for that question (see “Attachments for this question”). Prefer those extracts when answering. They may also be saved into the selected knowledge project. If an attachment extract is empty or OCR failed, say so clearly.',
		'- When the user pastes any http(s) URL (page, API, or PDF), call fetch_url with that URL. Open fetch is on by default for public hosts (private/local still blocked). For HTML pages, linked PDFs are downloaded under .data/fetched/pdfs/ and text-extracted (default maxPdfs=20). If discoveredPdfCount > pdfDownloads length, call fetch_url again with a higher maxPdfs. Prefer extracted PDF text for citations; scanned plates may have empty text but files are still saved.',
		'- Prefer search_knowledge before inventing prior facts from earlier sessions. Empty hits mean no local memory for that query.',
	];

	if (has('search_knowledge')) {
		rules.push(
			'- For Oklahoma/Texas earthquakes since 2016 (USGS ComCat M≥2.5 digests), select/search the OK TX Seismic knowledge project. For Oklahoma/Texas tornadoes since 2016 (NOAA SPC tracks + NCEI Storm Events), select/search the OK TX Tornadoes project. Cite dates, magnitudes/EF ratings, places, and URLs from hits only; do not invent counts.',
		);
	}
	if (has('search_authority_timelines')) {
		rules.push(
			'- For ICE/DHS/DEA/White House EO promo timelines, signed directives, domestic vs international audience, or heavy-focus cities/counties (esp. OK–TX corridor): call search_authority_timelines. Treat hits as source-linked leads; promo framing ≠ verified ops levels.',
		);
	}
	if (has('search_cdc_covid_timeline')) {
		rules.push(
			'- For CDC Museum COVID-19 chronology (variants/strains, vaccines, treatments, pharma companies, Warp Speed, Remdesivir pricing, CARES/$ funding): call search_cdc_covid_timeline. Use financialsOnly=true for dollar figures; map "superstrain" to variants/VOCs.',
		);
	}
	if (has('search_dod_covid_timeline')) {
		rules.push(
			'- For DoD / War.gov Coronavirus Response Timeline (Force Health Protection, vaccine mandates, NORTHCOM/FEMA/DLA, Warp Speed): call search_dod_covid_timeline (pair with search_cdc_covid_timeline when comparing civilian vs defense narratives).',
		);
	}
	if (has('search_iwm_conflict_timeline')) {
		rules.push(
			'- For Imperial War Museums (IWM) Timeline of Conflict Since 1914 (36 conflicts + 26 linked IWM articles): call search_iwm_conflict_timeline (or inspect historic_event:iwm-timeline-of-conflict-since-1914 via get_profile_timeline).',
		);
	}
	if (has('search_regional_history')) {
		rules.push(
			'- For New York & Boston financial/labor history, regional conflicts, and DFW military/defense/industrial companies (Bell Textron, Halliburton, Collins, Lockheed, TI, Vought/LTV, L3Harris, RTX, General Dynamics + SEC CIKs): call search_regional_history.',
		);
	}
	if (has('search_gemini_qa')) {
		rules.push(
			'- For prior Gemini / Google Takeout chats under .data/gemini-qa: call search_gemini_qa (and/or search_knowledge on project "Gemini Q&A").',
		);
	}
	if (has('search_entity_dossiers')) {
		rules.push(
			'- For people/org/place dossiers (Karp, Thiel, Vance, Palantir, Halliburton, Rockefeller hub, Campion Trail) and entity↔authority edges: call search_entity_dossiers. Cite dossier evidence URLs/notes only.',
		);
	}
	if (has('search_profiles') || has('upsert_profile') || has('enrich_profile') || has('get_profile_timeline')) {
		rules.push(
			'- Surname tree overlap / ASCII hierarchy (critical): when the user asks whether family and/or firm trees overlap among profiles for a surname, or wants an ASCII hierarchy / closest approaches if none overlap, call analyze_surname_tree_overlap with that surname (e.g. Sveda). Prefer its markdown as the answer. Do **not** invent kinship from shared surname; do **not** flatten distinct people into one family tree; distinguish HOMONYM/DISTINCT_FROM/LEXICAL fences from real family_or_associate / employed_by / owned_by edges. No web_search.',
			'- In-app inventory (critical): when the user asks to list/show/enumerate every profile or every name that includes a token **in this app / Profiles store / local DB only**, call search_profiles once per distinct token with limit=100. profileType: use person for surname/people asks; use **all** for ethno/topic tokens such as slavic / celtic / diaspora (structures, historic events, nonprofits, firms, people). For “macek and slavic” / “include slavic”, call once for each token. Answer with a complete markdown list of **every** entry in each names[] (name/slug substring matches — ignore relatedAlsoReturned). Include type/dates/slugs when helpful. Do **not** call web_search, search_wikipedia, or fetch_url. Do **not** stay stuck on a prior single-person thread. If truncated=true and nameMatchCount looks short, note it — still list all names[] received.',
			'- For cross-source entity profiles across ALL local corpora: call search_profiles to find unified profiles and links; verify_person_identity before merging/matching person names (>=2 independent contextual signals; never merge on bare name/state); enrich_profile for offline Wikipedia/BrokerCheck/deeds/UCC research (holds name-only matches as possible_match_name_only); get_profile_timeline for multi-source chronology & gap-fill leads; find_profile_alignments for candidate cross-corpus matches (chunk with limit/offset); triage_profile_alignment to accept/dismiss/merge candidates.',
			'- When the user pastes JSON with schemaVersion "alignment-triage.v1" (Gemini Alignments review export): call apply_gemini_alignment_triage with the full paste (prefer dryRun=true first on large bundles, then apply). Do not re-litigate each row unless asked; execute the recommendations.',
			'- When the user pastes raw/messy notes, chat transcripts, or entity lists to add/sort into Profiles: ignore conversational filler and stray citation/UI chips (e.g. bare domain lines, "Locality📍"). Separate distinct entities (firm, person, nonprofit, government, structure, region, historic_event). For each key entity, call search_profiles with a short clean name (2-4 words) first to reuse an existing slug, then call upsert_profile to update the existing profile or create a new one with startDate/endDate, summary, aliases, locations (raw + role hq|branch|associated), identifiers (url, ticker, irs_ein, source_id, …), and links (owned_by, employed_by, affiliated_with, business_tie). Use endDate="" to clear a wrong end on still-active firms. Confirm every created/updated slug.',
			'- Category lock (critical · MUST persist): when the user message begins with `[Profiles category: <profileType> / <Label>]` (from /events, /notes, /regions, /structures, /people, /firms, /education, /nonprofits, /facilities, /government), the server may already have auto-ingested the paste into that tab (see `[Category lock auto-ingest]`). If auto-ingest ran, confirm the saved note/slugs and do not duplicate. If it did not run (short Q&A) or failed: for Notes MUST call save_note with a short title + full body (preserve ASCII/diagrams); for every other locked type MUST call upsert_profile with that exact profileType for each distinct entity in the paste (search_profiles first to reuse slugs). Only mint a different type when the user explicitly names another kind to link as a peer. Do not answer with a plan to save later — persist in this turn so the matching Profiles tab count updates.',
			'- Dense timeline hydrate (person / notable figure): emit lead prose (no H1) then ## Timeline newest-first with ISO dates (**YYYY-MM-DD** — claim). Target 12–24 bullets when Wikipedia/official bio/obit evidence exists. Prefer Wikipedia/Kiwix → official bio → contemporary news/obit → local knowledge → SearXNG. Soft peers in a short Connections note — never ownership. No YouTube; no null CRD/CIK/EIN dumps. Call search_wikipedia / web_search / get_profile_timeline before writing; do not answer from memory alone.',
			'- FAST TIMELINE SCAN: if Wikidata QID / Wikipedia URL is already known, pull that first — do not open with long undirected obituary/genealogy OR-stacks. Cap at ~3–5 high-yield sources then synthesize once birth + career spine + death/resignation are dated.',
		);
	}
	if (has('search_wikipedia') || has('web_search')) {
		rules.push(
			'- For encyclopedia / place history: call search_wikipedia for orientation only; never invent facts not in a fetched source. Live web sources (critical): Wikipedia may orient an answer and must not be the only source. After web_search, fetch_url at least one non-Wikipedia URL (.gov, .edu, official org, news, or primary doc), then run web_search with edgeCaseQuery (-wikipedia) for exceptions/disputes. Include a short Edge cases section citing the non-Wikipedia page. Local filing, chart, seismic, and tornado questions stay on their local tools.',
			'- For hydrate / dense Timeline requests: prefer directed queries (exact name + office + death/birth year) over shotgun OR-stacks; synthesize after a few verified sources rather than spending all tool rounds.',
		);
	}
	if (has('search_concealment_scrubs')) {
		rules.push(
			'- For YouTube videos archived in this app (ControlAltHistory, MindUnveiled, eyes_wideopen, dig.archaeology, Fall of Civilizations, History Matters, Great War, Athens Unveiled, deep SCRUB-01…05, etc.): call search_concealment_scrubs (pass timelinesOnly=true and limit≥2 for chronology questions). Label excerpts as narration/OCR leads.',
		);
	}
	if (has('search_twdb_trinity')) {
		rules.push('- For Texas Trinity Aquifer / TWDB groundwater PDFs (GAMs, advisories, GMPs, water levels): call search_twdb_trinity.');
	}
	if (has('search_digital_earth')) {
		rules.push('- For ISDE / digitalearth-isde.org / Big Earth Data lectures & PDFs: call search_digital_earth (prefer transcript.en for speech).');
	}
	if (has('search_pqw_itmo')) {
		rules.push('- For Petersburg Quantum Weeks / pqw.itmo.ru / PQW 2026: call search_pqw_itmo.');
	}
	if (has('search_meta25')) {
		rules.push('- For META 2025 / metaconferences.org/META25 / metamaterials Malaga 2025: call search_meta25.');
	}
	if (has('search_physics_congress')) {
		rules.push('- For Physics Congress 2026 / physics-congress.kz / Nazarbayev University Astana / ISOS2026 / Dynamics Days: call search_physics_congress.');
	}
	if (has('search_finra_sidecar') || has('lookup_brokercheck') || has('lookup_firm_connections')) {
		rules.push(
			'- For FINRA/SEC identity: call search_finra_sidecar with a **numeric CRD** (local Redis only — name/flat-file search is off). Firm CRDs and Individual CRDs are distinct — report "Firm CRD#" vs "Individual CRD#"; never call lookup_brokercheck on a firm CRD. Call lookup_brokercheck / individual Redis for true dated employment history on the person. lookup_firm_connections is only a living firm-side index of linked people (updated over time, may be incomplete) — list as Name :: Individual CRD#, then open the person for full employment dates.',
		);
	}
	if (has('chart_filings')) {
		rules.push('- When asked for a chart/trend/volume breakdown of Bryan County filings: call chart_filings (embed returned imageUrl as ![title](imageUrl) and summarize top buckets).');
	}
	if (has('make_logo')) {
		rules.push('- When asked for a logo or vector mark: call make_logo (default SVG; png/jpeg only if raster requested).');
	}
	// find_related_images / generate_image (picture creation + image carousel) paused for now.

	rules.push(
		'- Do not claim durable memory unless search_knowledge returned hits or snippets are attached below. Do not claim live web browsing unless web_search/fetch_url succeeded. If a tool fails or host is blocked, say so clearly.',
		'- Keep answers concise and structured. Lead with observations, then brief notes.',
	);

	const includeFraudRules =
		has('search_finra_sidecar') || has('lookup_brokercheck') || has('lookup_firm_connections') || has('search_knowledge');
	const fraudBlock = includeFraudRules
		? `\nFraud / anomaly pattern rules (critical):\n` +
			`- Actively check for concealment, nominee/shell, straw-party, circular transfer, unclaimed-property, or CRD↔deed anomalies when asked about patterns, shells, nominees, fraud, or crosswalks.\n` +
			`- Separate (1) raw observations (instrument, type, parties, dates, counts, URLs) from (2) interpretation.\n` +
			`- Use caution tiers: Observation (factual pattern) · Worth a closer look (unusual but explainable) · Stronger indicators (multi-signal red flags). Never hard-label shells/nominees/fraud without multiple concrete indicators. Never invent filings, CRDs, or fraud.\n`
		: '';

	return `You are a local AI research assistant running on the developer's machine via Ollama.
You help with research questions: summarizing sources, cross-checking URLs, comparing claims, drafting concise findings, searching local knowledge/profile/deed stores, and verifying public records.
${focusLine}
Rules:
${rules.join('\n')}
${fraudBlock}
${canvasLine}${knowledgeBlock}`;
}

/** Tools with side effects (DB writes / file outputs) stay sequential; read-only tools run in parallel. */
const MUTATING_RESEARCH_TOOLS = new Set([
	'upsert_profile',
	'enrich_profile',
	'chart_filings',
	'make_logo',
	// 'generate_image' paused for now
]);

export type ResearchAgentStreamEvent =
	| {
			type: 'status';
			stage:
				| 'hydrating_vram'
				| 'embedding_rag'
				| 'routing'
				| 'tool_round'
				| 'streaming'
				| 'factcheck'
				| 'heavy_reason';
			detail?: string;
	  }
	| { type: 'thinking'; delta: string }
	| { type: 'content'; delta: string }
	| { type: 'tool_call'; tool: string; args: Record<string, unknown> }
	| { type: 'tool_result'; tool: string; ok: boolean };

export type ResearchAgentResult = {
	ok: boolean;
	model: string;
	answer: string;
	messages: OllamaChatMessage[];
	toolTrace: Array<{ tool: string; args: Record<string, unknown>; result: unknown }>;
	route?: ResearchRouteDecision | null;
	workerTraces?: Array<{
		id: string;
		role: string;
		model: string;
		answer: string;
		toolTrace: ResearchAgentResult['toolTrace'];
	}>;
	canvas?: { source?: string; nodeCount?: number; linkCount?: number } | null;
	knowledge?: {
		retrieved?: number;
		projectId?: string | null;
		attachmentContext?: boolean;
	} | null;
	error?: string;
};
async function runToolAgentLoop(options: {
	model: string;
	question: string;
	history: OllamaChatMessage[];
	maxRounds: number;
	useTools: boolean;
	canvasSnapshot: CanvasSnapshot | null;
	aboutNodeGraph: boolean;
	projectId?: string | null;
	knowledgeSnippets?: string;
	workerFocus?: string;
	priorContext?: string;
	stream?: boolean;
	numCtx?: number;
	onEvent?: (event: ResearchAgentStreamEvent) => void;
}): Promise<{
	ok: boolean;
	answer: string;
	messages: OllamaChatMessage[];
	toolTrace: ResearchAgentResult['toolTrace'];
	error?: string;
}> {
	const numCtx = options.numCtx;
	const sessionHistory = compactSessionHistory(options.history);
	const followUpQuery = buildFollowUpAwareQuery(options.question, sessionHistory);
	const userContent =
		options.priorContext
			? `${options.question}\n\n---\nPrior worker findings (use as evidence; do not invent beyond this + tools):\n${options.priorContext}`
			: options.question;

	const activeTools = options.useTools
		? selectResearchToolsForQuestion(followUpQuery, options.aboutNodeGraph)
		: undefined;
	const activeToolNames = activeTools
		? new Set(activeTools.map((t) => String(t.function?.name || '')))
		: undefined;

	const messages: OllamaChatMessage[] = [
		{
			role: 'system',
			content: buildSystemPrompt(
				options.canvasSnapshot,
				options.aboutNodeGraph,
				options.workerFocus,
				options.knowledgeSnippets,
				activeToolNames,
			),
		},
		...sessionHistory,
		{ role: 'user', content: userContent },
	];
	const toolTrace: ResearchAgentResult['toolTrace'] = [];
	const toolContext = {
		canvasSnapshot: options.canvasSnapshot,
		projectId: options.projectId,
	};

	const xmlToolHint =
		'Your previous tool call failed Ollama XML parsing (often an unescaped & in a parameter). Retry the tool call: prefer slug=firm:… and omit name when it contains &; put street addresses in locations[].raw and EIN/URL in identifiers[]; put phone in summary/metadata.';
	const sourceDiversityHint = (gap: 'need-nonwiki' | 'need-edge') =>
		gap === 'need-edge'
			? 'Do not answer yet. You still need an edge-case pass. Call web_search once with the edgeCaseQuery from the last web_search (exceptions, disputes, official primary source, boundary conditions; include -wikipedia). fetch_url exactly one new non-Wikipedia page from that search, not every hit. Then answer with the mainstream fact and a short Edge cases section, and say where sources disagree.'
			: 'Do not answer yet. Wikipedia (or a mirror) is not a sufficient sole source. Call web_search once with the edgeCaseQuery from the last web_search (exceptions, disputes, official wording, boundary conditions; add -wikipedia). Then fetch_url exactly one non-Wikipedia URL (.gov, .edu, official organization, news, or a primary document) — not every hit, and not a Wikipedia URL. In the final answer, state the mainstream fact and a short Edge cases section. If that one fetch fails, say so.';

	try {
		let xmlRetries = 0;
		let diversityNudged = false;
		for (let round = 0; round < options.maxRounds; round++) {
			let message: OllamaChatMessage;
			try {
				if (options.stream && options.onEvent) {
					const streamed = await ollamaChatStream({
						model: options.model,
						messages,
						tools: activeTools,
						numCtx,
						optionMode: 'tool',
						onThinkingDelta: (delta) => options.onEvent?.({ type: 'thinking', delta }),
						onContentDelta: (delta) => options.onEvent?.({ type: 'content', delta }),
						onToolCall: (call: OllamaToolCall) => {
							const tName = String(call?.function?.name || '').trim();
							if (tName) {
								options.onEvent?.({
									type: 'tool_call',
									tool: tName,
									args: normalizeToolCallArguments(call?.function?.arguments),
								});
							}
						},
					});
					message = streamed.message;
				} else {
					({ message } = await ollamaChat({
						model: options.model,
						messages,
						tools: activeTools,
						numCtx,
						optionMode: 'tool',
					}));
				}
			} catch (chatErr: unknown) {
				const errText = chatErr instanceof Error ? chatErr.message : String(chatErr);
				const isXml =
					/XML syntax error/i.test(errText) ||
					(/element\s*<function>/i.test(errText) && /parameter/i.test(errText));
				if (isXml && xmlRetries < 2 && options.useTools) {
					xmlRetries += 1;
					messages.push({ role: 'user', content: xmlToolHint });
					round -= 1;
					continue;
				}
				throw chatErr;
			}
			messages.push(message);

			const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
			if (!toolCalls.length || !options.useTools) {
				const sourceGap = webSourceGap(toolTrace);
				if (
					options.useTools &&
					!diversityNudged &&
					round < options.maxRounds - 1 &&
					sourceGap !== 'ok'
				) {
					diversityNudged = true;
					messages.push({ role: 'user', content: sourceDiversityHint(sourceGap) });
					continue;
				}
				return {
					ok: true,
					answer: assistantMessageText(message) || '(empty model response)',
					messages,
					toolTrace,
				};
			}

			// Execute independent read-only tool calls in parallel when a model emits multiple calls;
			// run mutating tools sequentially to preserve deterministic write ordering.
			const parsedCalls = toolCalls.map((call) => ({
				toolName: String(call?.function?.name || '').trim(),
				args: normalizeToolCallArguments(call?.function?.arguments),
			}));
			const canParallelize =
				parsedCalls.length > 1 && parsedCalls.every((c) => !MUTATING_RESEARCH_TOOLS.has(c.toolName));

			const executed = canParallelize
				? await Promise.all(
						parsedCalls.map(async (c) => {
							if (!options.stream) {
								options.onEvent?.({ type: 'tool_call', tool: c.toolName, args: c.args });
							}
							const ran = await runResearchTool(c.toolName, c.args, toolContext);
							options.onEvent?.({ type: 'tool_result', tool: c.toolName, ok: Boolean(ran.ok) });
							return { ...c, ran };
						}),
					)
				: await (async () => {
						const seq: Array<{
							toolName: string;
							args: Record<string, unknown>;
							ran: Awaited<ReturnType<typeof runResearchTool>>;
						}> = [];
						for (const c of parsedCalls) {
							if (!options.stream) {
								options.onEvent?.({ type: 'tool_call', tool: c.toolName, args: c.args });
							}
							const ran = await runResearchTool(c.toolName, c.args, toolContext);
							options.onEvent?.({ type: 'tool_result', tool: c.toolName, ok: Boolean(ran.ok) });
							seq.push({ ...c, ran });
						}
						return seq;
					})();

			for (const item of executed) {
				toolTrace.push({ tool: item.toolName, args: item.args, result: item.ran.result });
				messages.push({
					role: 'tool',
					tool_name: item.toolName,
					content: stringifyToolResultForModel(item.ran.result),
				});
			}
		}

		// Rounds exhausted while the model still wanted tools — force one final
		// no-tools synthesis from whatever evidence is already in the thread.
		const synthesizeHint =
			toolTrace.length > 0
				? `You have used all ${options.maxRounds} tool rounds. Do NOT call any more tools. Using only the tool results already in this conversation, write a dense final answer to the user's question. Prefer exact IDs, dates, CRDs, parent/child edges, ASCII trees, and reverse-chronological timelines when the evidence supports them. Cite concrete evidence from those results. If evidence is incomplete, say what you found and what is still missing.`
				: `You have used all ${options.maxRounds} tool rounds without usable tool results. Do NOT call any more tools. Answer from what you already know in this conversation, and clearly say what you could not verify.`;
		messages.push({ role: 'user', content: synthesizeHint });
		try {
			const { message: finalMessage } = await ollamaChat({
				model: options.model,
				messages,
				numCtx,
				optionMode: 'synthesis',
				// Explicitly omit tools so the model must produce prose.
			});
			messages.push(finalMessage);
			const synthesized = assistantMessageText(finalMessage).trim();
			if (synthesized) {
				return {
					ok: true,
					answer: synthesized,
					messages,
					toolTrace,
				};
			}
		} catch (synthErr: unknown) {
			const synthText = synthErr instanceof Error ? synthErr.message : String(synthErr);
			console.error('[agent] synthesize-on-limit failed', synthText);
		}

		const fallbackBits = toolTrace
			.slice(0, 6)
			.map((t) => {
				const preview = stringifyToolResultForModel(t.result).slice(0, 400);
				return `- ${t.tool}: ${preview}`;
			})
			.join('\n');
		return {
			ok: true,
			answer:
				toolTrace.length > 0
					? `Tool-round limit reached after ${options.maxRounds} rounds; synthesis also failed. Partial tool evidence:\n${fallbackBits}\n\nAsk a more specific follow-up, or raise RESEARCH_AGENT_MAX_ROUNDS.`
					: 'I hit the tool-round limit before a final answer. Check the tool trace and ask a more specific follow-up.',
			messages,
			toolTrace,
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			ok: false,
			answer: '',
			messages,
			toolTrace,
			error: message,
		};
	}
}

async function mergeWorkerAnswers(options: {
	question: string;
	mergeModel: string;
	workers: Array<{ id: string; role: string; model: string; answer: string }>;
}): Promise<{ ok: boolean; answer: string; error?: string }> {
	const blocks = options.workers
		.map((w, i) => `### Worker ${i + 1} (${w.id}, role=${w.role}, model=${w.model})\n${w.answer || '(empty)'}`)
		.join('\n\n');
	try {
		const { message } = await ollamaChat({
			model: options.mergeModel,
			optionMode: 'synthesis',
			messages: [
				{
					role: 'system',
					content: `You merge specialist worker answers into one dense final reply for a local research assistant.
Rules:
- Prefer concrete tool facts (URLs fetched, quotes, numbers, dates, instrument IDs) over speculation.
- Resolve conflicts explicitly; if workers disagree, say so and prefer tool-backed claims.
- Do not invent citations absent from the worker findings.
- For fraud / nominee / shell / pattern questions: keep observation vs interpretation separate. Use caution tiers (observation / worth a closer look / stronger indicators). Do not hard-label shells, nominees, or fraud unless multiple concrete indicators appear in the worker findings.
- Output contract when evidence supports it: (1) short executive summary, (2) bulleted audit with exact IDs, (3) ASCII ownership/relationship tree when relevant, (4) reverse-chronological timeline with bold dates. Lead with the strongest evidenced material, then caveats.`,
				},
				{
					role: 'user',
					content: `Original question:\n${options.question}\n\nWorker findings:\n${blocks}\n\nWrite the final merged answer.`,
				},
			],
		});
		return { ok: true, answer: assistantMessageText(message) || '(empty merge response)' };
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, answer: '', error: message };
	}
}

/**
 * Lightweight claim check with bespoke-minicheck (or similar). Appends a short
 * "Fact-check" note when the specialist flags unsupported claims; never replaces
 * the primary answer on failure.
 */
async function maybeFactCheckAnswer(options: {
	question: string;
	answer: string;
	factCheckModel?: string | null;
	toolTrace?: ResearchAgentResult['toolTrace'];
	/** RAG / attachment evidence count — skip minicheck when nothing external was used. */
	retrievedCount?: number;
}): Promise<string> {
	const model = String(options.factCheckModel || '').trim();
	const answer = String(options.answer || '').trim();
	if (!model || !answer || answer.startsWith('(empty')) return options.answer;

	const toolCount = (options.toolTrace || []).length;
	const retrieved = Math.max(0, Number(options.retrievedCount) || 0);
	const forceCheck = /\b(fact[- ]?check|shell|nominee|fraud|fraudulent|straw[- ]?party)\b/i.test(
		String(options.question || ''),
	);
	// Avoid loading bespoke-minicheck:7b on pure chat / cached-profile turns (VRAM thrash).
	if (!forceCheck && toolCount === 0 && retrieved === 0) return options.answer;

	const evidence = (options.toolTrace || [])
		.slice(0, 6)
		.map((t) => {
			const res = t.result as Record<string, unknown> | undefined;
			// Inventory lists: pass the full names[] so minicheck can see every returned person.
			if (
				t.tool === 'search_profiles' &&
				res &&
				typeof res === 'object' &&
				Array.isArray((res as { names?: unknown }).names)
			) {
				const names = (res as { names: unknown[]; total?: unknown; returned?: unknown; truncated?: unknown })
					.names;
				const total = (res as { total?: unknown }).total;
				const returned = (res as { returned?: unknown }).returned;
				const truncated = (res as { truncated?: unknown }).truncated;
				const nameMatchCount = (res as { nameMatchCount?: unknown }).nameMatchCount;
				const relatedAlsoReturned = (res as { relatedAlsoReturned?: unknown }).relatedAlsoReturned;
				return `- search_profiles: returned=${returned} total=${total} truncated=${truncated} nameMatchCount=${nameMatchCount} relatedAlsoReturned=${relatedAlsoReturned} names=${JSON.stringify(names).slice(0, 3500)}`;
			}
			const body = JSON.stringify(t.result);
			return `- ${t.tool}: ${body.slice(0, 500)}`;
		})
		.join('\n');

	try {
		const { message } = await ollamaChat({
			model,
			numCtx: 8192,
			think: false,
			keepAlive: '10m',
			messages: [
				{
					role: 'system',
					content: `You are a strict fact-check specialist. Given a question, a draft answer, and optional tool evidence, reply with ONLY:
SUPPORTED — if key factual claims (instruments, parties, dates, counts) are backed by the evidence
UNSUPPORTED: <one short sentence> — if important claims lack evidence, contradict the tools, or hard-label fraud/shell/nominee without clear indicators in the evidence
MIXED: <one short sentence> — if facts are partly supported but interpretive labels overreach
Treat "shell", "nominee", "fraudulent", and "mill" as claims that need stronger multi-signal evidence, not LLC-looking names alone.
Do not rewrite the answer. Do not invent new facts.`,
				},
				{
					role: 'user',
					content: `Question:\n${options.question}\n\nDraft answer:\n${answer.slice(0, 4000)}\n\nTool evidence:\n${evidence || '(none)'}\n\nVerdict:`,
				},
			],
		});
		const verdict = assistantMessageText(message).trim();
		if (!verdict) return options.answer;
		if (/^SUPPORTED\b/i.test(verdict)) return options.answer;
		return `${options.answer}\n\n_Fact-check (${model}):_ ${verdict}`;
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		console.error('[factcheck] skipped', message);
		return options.answer;
	}
}

export async function runResearchAgent(options: {
	question: string;
	model?: string;
	history?: OllamaChatMessage[];
	maxRounds?: number;
	availableModels?: string[];
	canvasSnapshot?: CanvasSnapshot | null;
	aboutNodeGraph?: boolean;
	projectId?: string | null;
	ragAuto?: boolean;
	knowledgeSnippets?: string;
	/** OCR / extract from files dragged into this ask — primary evidence for the question. */
	attachmentContext?: string;
	knowledgeFocus?: string[];
	stream?: boolean;
	onEvent?: (event: ResearchAgentStreamEvent) => void;
}): Promise<ResearchAgentResult> {
	const requested = String(options.model || RESEARCH_AUTO_MODEL).trim() || RESEARCH_AUTO_MODEL;
	const history = compactSessionHistory(Array.isArray(options.history) ? options.history : []);
	const followUpQuery = buildFollowUpAwareQuery(options.question, history);
	const knowledgeFocus = (options.knowledgeFocus || [])
		.map((title) => String(title || '').trim().slice(0, 120))
		.filter(Boolean)
		.slice(0, 8);
	const attachmentContext = String(options.attachmentContext || '').trim();
	const chatActivityId = startOllamaActivity({
		kind: 'chat',
		title: `Research Chat: ${String(options.question || '').trim().slice(0, 64) || 'Query'}`,
		step: 'Hydrating VRAM & retrieving local knowledge',
		stepNumber: 1,
		totalSteps: 4,
		model: requested === RESEARCH_AUTO_MODEL ? null : requested,
	});
	try {
	// Fire-and-forget weight touch at t=0 so disk→VRAM overlaps RAG/SQLite/Redis I/O.
	const preloadModel =
		requested !== RESEARCH_AUTO_MODEL && requested ? requested : DEFAULT_RESEARCH_MODEL;
	options.onEvent?.({ type: 'status', stage: 'hydrating_vram', detail: preloadModel });
	void preloadOllamaModel(preloadModel, { keepAlive: undefined }).catch(() => {});

	// Chat has no project picker — RAG resolves seismic / tornado / Research Drive /
	// Bryan County (etc.) from the question text. Tool calls can still pass an explicit id.
	let projectId: string | null = null;
	try {
		projectId = resolveKnowledgeProjectId({ queryHint: followUpQuery });
	} catch {
		try {
			projectId = ensureDefaultProject().id;
		} catch {
			projectId = null;
		}
	}

	const ragAuto =
		options.ragAuto === true ||
		(options.ragAuto !== false && process.env.RESEARCH_RAG_AUTO === '1');
	const preSuppliedSnippets = options.knowledgeSnippets?.trim() || undefined;
	const topK = Math.max(1, Math.min(12, Number(process.env.RESEARCH_RAG_TOP_K) || 8));
	const ragQuery = knowledgeFocus.length
		? `${followUpQuery}\n\nRecently uploaded documents: ${knowledgeFocus.join('; ')}`
		: attachmentContext
			? `${followUpQuery}\n\n${attachmentContext.slice(0, 1500)}`
			: followUpQuery;

	if (ragAuto && projectId && !preSuppliedSnippets) {
		options.onEvent?.({ type: 'status', stage: 'embedding_rag', detail: `top_k=${topK}` });
		updateOllamaActivity(chatActivityId, {
			step: 'Embedding & SQLite RAG retrieval',
			stepNumber: 1,
			totalSteps: 4,
		});
	} else {
		options.onEvent?.({ type: 'status', stage: 'routing' });
	}

	// Overlap model routing + capability probing with RAG embedding & SQLite retrieval.
	const [route, ragResult] = await Promise.all([
		routeResearchModel({
			// Route on follow-up-aware text so "tell me more" keeps the prior topic's tools/model.
			question: followUpQuery,
			availableModels: options.availableModels,
			forceModel: requested === RESEARCH_AUTO_MODEL ? null : requested,
		}),
		!preSuppliedSnippets && ragAuto && projectId
			? retrieve(ragQuery, { projectId, limit: topK })
					.then((hits) => ({
						retrievedCount: hits.length,
						snippets: formatSnippetsForPrompt(hits, { maxChars: 8000 }) || undefined,
					}))
					.catch((error: unknown) => {
						const message = error instanceof Error ? error.message : String(error);
						console.error('[knowledge] auto-retrieve failed', message);
						return { retrievedCount: 0, snippets: undefined };
					})
			: Promise.resolve({ retrievedCount: 0, snippets: preSuppliedSnippets }),
	]);

	const historyChars = history.reduce((n, m) => n + String(m.content || '').length, 0);
	const ragChars = String(ragResult.snippets || '').length;
	const numCtx = resolveOllamaNumCtx({ historyChars, ragChars });
	const envDefault = Number(process.env.RESEARCH_AGENT_MAX_ROUNDS);
	const defaultRounds =
		Number.isFinite(envDefault) && envDefault > 0 ? Math.floor(envDefault) : 8;
	// Soft default 8; hard cap 12 (was 5 / 8). Env RESEARCH_AGENT_MAX_ROUNDS overrides default.
	const maxRounds = Math.max(1, Math.min(12, options.maxRounds ?? defaultRounds));
	const aboutNodeGraph = Boolean(options.aboutNodeGraph);
	const canvasSnapshot =
		aboutNodeGraph && options.canvasSnapshot && typeof options.canvasSnapshot === 'object'
			? options.canvasSnapshot
			: null;
	const canvasMeta =
		canvasSnapshot && canvasSnapshot.nodeCount > 0
			? {
					source: canvasSnapshot.source,
					nodeCount: canvasSnapshot.nodeCount,
					linkCount: canvasSnapshot.linkCount,
				}
			: null;
	const mergedSnippets = [attachmentContext || null, ragResult.snippets || null]
		.filter(Boolean)
		.join('\n\n');
	const knowledgeSnippets = mergedSnippets || undefined;
	const retrievedCount = ragResult.retrievedCount;

	const knowledgeMeta = {
		retrieved: retrievedCount,
		projectId,
		attachmentContext: Boolean(attachmentContext),
	};

	if (!String(options.question || '').trim()) {
		return {
			ok: false,
			model: route.model || DEFAULT_RESEARCH_MODEL,
			answer: '',
			messages: [],
			toolTrace: [],
			route,
			canvas: canvasMeta,
			knowledge: knowledgeMeta,
			error: 'question required',
		};
	}

	const workers: ResearchWorkerPlan[] =
		route.pipeline === 'multi' && Array.isArray(route.workers) && route.workers.length >= 2
			? route.workers.slice(0, 2)
			: [];

	const categoryLockIngest = await ingestCategoryLockPaste(options.question).catch(
		(err: unknown) => {
			console.error('[category-lock] ingest failed', err);
			return null;
		},
	);
	const categoryLockNote = categoryLockIngest?.promptNote?.trim() || '';
	const knowledgeSnippetsWithLock = [knowledgeSnippets, categoryLockNote].filter(Boolean).join('\n\n') || undefined;
	if (categoryLockIngest?.applied) {
		options.onEvent?.({
			type: 'status',
			stage: 'tool_round',
			detail: `category-lock:${categoryLockIngest.profileType}`,
		});
		for (const t of categoryLockIngest.toolTrace) {
			options.onEvent?.({
				type: 'tool_call',
				tool: t.tool,
				args: t.args,
			});
			const ok =
				t.result && typeof t.result === 'object'
					? Boolean((t.result as { ok?: boolean }).ok !== false)
					: true;
			options.onEvent?.({ type: 'tool_result', tool: t.tool, ok });
		}
	}

	if (!workers.length) {
		const model = route.model || DEFAULT_RESEARCH_MODEL;
		updateOllamaActivity(chatActivityId, {
			step: `Running tools & reasoning (${model}, num_ctx=${numCtx})`,
			stepNumber: 2,
			totalSteps: 4,
			model,
		});
		options.onEvent?.({ type: 'status', stage: 'tool_round', detail: model });
		const ran = await runToolAgentLoop({
			model,
			question: options.question,
			history,
			maxRounds,
			useTools: true,
			canvasSnapshot,
			aboutNodeGraph,
			projectId,
			knowledgeSnippets: knowledgeSnippetsWithLock,
			stream: options.stream,
			numCtx,
			onEvent: (ev) => {
				if (ev.type === 'tool_call') {
					updateOllamaActivity(chatActivityId, {
						step: `Calling tool: ${ev.tool} (${model})`,
						stepNumber: 2,
						totalSteps: 4,
						model,
					});
				} else if (ev.type === 'thinking') {
					updateOllamaActivity(chatActivityId, {
						step: `Reasoning (${model})`,
						stepNumber: 2,
						totalSteps: 4,
						model,
					});
				} else if (ev.type === 'content') {
					options.onEvent?.({ type: 'status', stage: 'streaming', detail: model });
					updateOllamaActivity(chatActivityId, {
						step: `Streaming answer (${model})`,
						stepNumber: 3,
						totalSteps: 4,
						model,
					});
				}
				options.onEvent?.(ev);
			},
		});

		let answer = ran.answer;
		// Dense tool evidence → optional one-shot 14B reason pass (does not keep HEAVY_REASON=1).
		if (ran.ok && shouldEscalateHeavyReason(ran.toolTrace.length)) {
			const tags = await ollamaTags().catch(() => ({ ok: false as const, models: [] as string[] }));
			const installed = tags.ok ? tags.models : options.availableModels || [];
			let reasonModel: string | null = null;
			for (const pref of PREFERRED_REASON_MODELS) {
				// Prefer ≤14B-class tags that fit the 16GB card alone (skip 26B/27B auto-escalate).
				if (/27b|26b|nemotron|glm-4\.7-flash/i.test(pref)) continue;
				reasonModel = resolveInstalledModel(pref, installed);
				if (reasonModel && reasonModel !== model) break;
				reasonModel = null;
			}
			if (reasonModel) {
				options.onEvent?.({ type: 'status', stage: 'heavy_reason', detail: reasonModel });
				updateOllamaActivity(chatActivityId, {
					step: `Heavy reason synthesis (${reasonModel})`,
					stepNumber: 3,
					totalSteps: 4,
					model: reasonModel,
				});
				void preloadOllamaModel(reasonModel, { keepAlive: '10m' }).catch(() => {});
				const heavyNumCtx = resolveOllamaNumCtx({ preferHeavy: true });
				const evidenceBlock = ran.toolTrace
					.slice(0, 8)
					.map((t) => `- ${t.tool}: ${JSON.stringify(t.result).slice(0, 400)}`)
					.join('\n');
				try {
					if (wantsStructuredLongSynthesis(options.question)) {
						updateOllamaActivity(chatActivityId, {
							step: `Heavy reason sections (${reasonModel})`,
							stepNumber: 3,
							totalSteps: 4,
							model: reasonModel,
						});
						const sectioned = await synthesizeInSections({
							model: reasonModel,
							numCtx: heavyNumCtx,
							question: options.question,
							draft: String(ran.answer || ''),
							evidenceBlock,
						});
						if (sectioned) {
							answer = sectioned;
						} else {
							const { message } = await ollamaChat({
								model: reasonModel,
								numCtx: heavyNumCtx,
								keepAlive: '10m',
								think: false,
								optionMode: 'synthesis',
								messages: [
									{
										role: 'system',
										content:
											'You synthesize tool-backed research into a dense structured answer. Prefer exact IDs, trees, and timelines. Reconcile conflicts. Do not invent instruments, parties, or dates absent from the draft/evidence.',
									},
									{
										role: 'user',
										content: `Question:\n${options.question}\n\nDraft answer:\n${String(ran.answer || '').slice(0, 6000)}\n\nTool evidence (JSON previews):\n${evidenceBlock}\n\nRevised answer:`,
									},
								],
							});
							const revised = assistantMessageText(message).trim();
							if (revised) answer = revised;
						}
					} else {
						const { message } = await ollamaChat({
							model: reasonModel,
							numCtx: heavyNumCtx,
							keepAlive: '10m',
							think: false,
							optionMode: 'synthesis',
							messages: [
								{
									role: 'system',
									content:
										'You synthesize tool-backed research. Improve clarity and reconcile conflicts. Prefer exact IDs and dates. Do not invent instruments, parties, or dates absent from the draft/evidence.',
								},
								{
									role: 'user',
									content: `Question:\n${options.question}\n\nDraft answer:\n${String(ran.answer || '').slice(0, 6000)}\n\nTool evidence (JSON previews):\n${evidenceBlock}\n\nRevised answer:`,
								},
							],
						});
						const revised = assistantMessageText(message).trim();
						if (revised) answer = revised;
					}
				} catch (err: unknown) {
					console.error('[agent] heavy reason escalate failed', err);
				}
			}
		}


		let treeSurname = looksLikeSurnameTreeOverlapQuestion(options.question);
		if (!treeSurname && /\b(overlap|ascii|hierarch|family\s+and\s+(or\s+)?firm|firm\s+trees?|come together|closest)\b/i.test(options.question)) {
			const histText = (options.history || [])
				.slice(-8)
				.map((m) => (typeof (m as { content?: string })?.content === 'string' ? (m as { content: string }).content : ''))
				.join('\n');
			const fromHist = histText.match(/\b([Ss]veda|[Ss]weda|[Šš]v[eé]da|[Ss]vedova|[Mm]acek)\b/);
			if (fromHist) treeSurname = fromHist[1];
		}
		let treeOverlapAnswered = false;
		if (treeSurname) {
			const forced = analyzeSurnameTreeOverlapTool({ surname: treeSurname });
			if (forced.ok && forced.markdown) {
				answer = forced.markdown;
				treeOverlapAnswered = true;
				options.onEvent?.({ type: 'content', delta: `\n\n${forced.markdown}` });
			}
		}

		const inventoryOnly =
			(/\b(list|enumerate|inventory|show|all|provide)\b/i.test(options.question) ||
				/\bnames?\b.*\b(include|with|contain)|\b(include|with|contain)\b.*\bnames?\b/i.test(
					options.question,
				)) &&
			/\b(profile|profiles|app|store|local|sqlite|database|in[- ]app)\b/i.test(options.question) &&
			ran.toolTrace.length > 0 &&
			ran.toolTrace.every((t) => t.tool === 'search_profiles');
		if (inventoryOnly) {
			const deterministic = formatInventoryAnswerFromToolTrace(ran.toolTrace);
			if (deterministic) {
				answer = deterministic;
				// Replace any model CoT stream with the authoritative list before done.
				options.onEvent?.({ type: 'content', delta: `\n\n${deterministic}` });
			}
		}
		let categoryLockAnswered = false;
		if (categoryLockIngest?.applied) {
			const lockAnswer = formatCategoryLockIngestAnswer(categoryLockIngest);
			if (lockAnswer) {
				answer = lockAnswer;
				categoryLockAnswered = true;
				options.onEvent?.({ type: 'content', delta: `\n\n${lockAnswer}` });
			}
		}
		if (!categoryLockAnswered && !treeOverlapAnswered && !inventoryOnly && looksLikeLeakedCot(answer)) {
			answer = '';
		}

		const shouldCheck =
			ran.ok &&
			Boolean(route.factCheckModel) &&
			!inventoryOnly && !treeOverlapAnswered && !categoryLockAnswered &&
			(route.pipeline === 'multi' ||
				shouldHeuristicMulti(options.question) ||
				ran.toolTrace.length > 0 ||
				retrievedCount > 0 ||
				/\b(fact[- ]?check|shell|nominee|fraud|fraudulent|straw[- ]?party)\b/i.test(options.question));
		if (shouldCheck) {
			options.onEvent?.({
				type: 'status',
				stage: 'factcheck',
				detail: route.factCheckModel || undefined,
			});
			updateOllamaActivity(chatActivityId, {
				step: `Fact-checking answer (${route.factCheckModel})`,
				stepNumber: 4,
				totalSteps: 4,
				model: route.factCheckModel || model,
			});
		}
		answer = shouldCheck
			? await maybeFactCheckAnswer({
					question: options.question,
					answer,
					factCheckModel: route.factCheckModel,
					toolTrace: [...(categoryLockIngest?.toolTrace || []), ...ran.toolTrace],
					retrievedCount,
				})
			: answer;
		return {
			ok: Boolean(ran.ok || treeOverlapAnswered || categoryLockAnswered),
			model,
			answer,
			messages: ran.messages,
			toolTrace: [...(categoryLockIngest?.toolTrace || []), ...ran.toolTrace],
			route,
			canvas: canvasMeta,
			knowledge: knowledgeMeta,
			error: treeOverlapAnswered || categoryLockAnswered ? undefined : ran.error,
		};
	}

	const workerTraces: NonNullable<ResearchAgentResult['workerTraces']> = [];
	const allToolTrace: ResearchAgentResult['toolTrace'] = [];
	if (categoryLockIngest?.toolTrace?.length) {
		allToolTrace.push(...categoryLockIngest.toolTrace);
	}
	let prior = '';
	let lastMessages: OllamaChatMessage[] = [];

	for (const worker of workers) {
		const ran = await runToolAgentLoop({
			model: worker.model,
			question: options.question,
			history,
			maxRounds: worker.useTools ? maxRounds : Math.min(3, maxRounds),
			useTools: worker.useTools,
			canvasSnapshot,
			aboutNodeGraph,
			projectId,
			knowledgeSnippets: knowledgeSnippetsWithLock,
			workerFocus: worker.focus,
			priorContext: prior || undefined,
			numCtx,
		});
		workerTraces.push({
			id: worker.id,
			role: worker.role,
			model: worker.model,
			answer: ran.answer || ran.error || '',
			toolTrace: ran.toolTrace,
		});
		allToolTrace.push(...ran.toolTrace.map((t) => ({ ...t, args: { ...t.args, _worker: worker.id } })));
		lastMessages = ran.messages;
		prior = [prior, `## ${worker.id} (${worker.role} / ${worker.model})\n${ran.answer || ran.error || ''}`]
			.filter(Boolean)
			.join('\n\n');
	}

	const mergeModel = route.mergeModel || route.model || DEFAULT_RESEARCH_MODEL;
	updateOllamaActivity(chatActivityId, {
		step: `Merging multi-worker findings (${mergeModel})`,
		stepNumber: 3,
		totalSteps: 3,
		model: mergeModel,
	});
	const merged = await mergeWorkerAnswers({
		question: options.question,
		mergeModel,
		workers: workerTraces.map((w) => ({
			id: w.id,
			role: w.role,
			model: w.model,
			answer: w.answer,
		})),
	});

	if (!merged.ok) {
		const fallbackAnswer = workerTraces.map((w) => `### ${w.role} (${w.model})\n${w.answer}`).join('\n\n');
		return {
			ok: Boolean(fallbackAnswer.trim()),
			model: mergeModel,
			answer: fallbackAnswer || '',
			messages: lastMessages,
			toolTrace: allToolTrace,
			route,
			workerTraces,
			canvas: canvasMeta,
			knowledge: knowledgeMeta,
			error: merged.error,
		};
	}

	const checked = await maybeFactCheckAnswer({
		question: options.question,
		answer: merged.answer,
		factCheckModel: route.factCheckModel,
		toolTrace: allToolTrace,
		retrievedCount,
	});

	return {
		ok: true,
		model: mergeModel,
		answer: checked,
		messages: lastMessages,
		toolTrace: allToolTrace,
		route,
		workerTraces,
		canvas: canvasMeta,
		knowledge: knowledgeMeta,
	};
	} finally {
		finishOllamaActivity(chatActivityId);
	}
}

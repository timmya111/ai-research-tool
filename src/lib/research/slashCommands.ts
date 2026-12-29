/**
 * Slash commands for Research Chat (Ollama REPL-style + app actions).
 * Typed `/` in the ask box opens a filterable menu; arrows + Enter select.
 */

export type SlashCommandGroup = 'ollama' | 'app';

export type SlashCommand = {
	/** Stable id used by the runner. */
	id: string;
	/** Display label including leading slash, e.g. `/show info`. */
	label: string;
	description: string;
	group: SlashCommandGroup;
	/** Extra filter tokens (lowercase). */
	keywords?: string[];
};

/** Static catalog (model `/load <name>` entries are added at runtime). */
export const STATIC_SLASH_COMMANDS: SlashCommand[] = [
	{
		id: 'help',
		label: '/help',
		description: 'List available slash commands',
		group: 'ollama',
		keywords: ['?', 'commands'],
	},
	{
		id: 'clear',
		label: '/clear',
		description: 'Clear the chat view (bash-like; also accept bare clear / cls)',
		group: 'ollama',
		keywords: ['reset', 'wipe', 'cls', 'screen'],
	},
	{
		id: 'new-session',
		label: '/new',
		description: 'Start a new chat session (same as New session)',
		group: 'app',
		keywords: ['session', 'fresh'],
	},
	{
		id: 'show-info',
		label: '/show info',
		description: 'Show Ollama reachability, loaded model, and knowledge summary',
		group: 'ollama',
		keywords: ['status', 'ollama'],
	},
	{
		id: 'show-parameters',
		label: '/show parameters',
		description: 'Show chat mode, model, RAG, and persist toggles',
		group: 'ollama',
		keywords: ['params', 'settings'],
	},
	{
		id: 'show-system',
		label: '/show system',
		description: 'Note about the built-in research system prompt',
		group: 'ollama',
		keywords: ['prompt'],
	},
	{
		id: 'show-models',
		label: '/show models',
		description: 'List installed free local chat models',
		group: 'ollama',
		keywords: ['ls', 'list'],
	},
	{
		id: 'load',
		label: '/load',
		description: 'Switch model — pick from the submenu or type /load <name>',
		group: 'ollama',
		keywords: ['model', 'switch'],
	},
	{
		id: 'model',
		label: '/model',
		description: 'Switch agent/model — same as /load; pick from the submenu',
		group: 'ollama',
		keywords: ['agent', 'switch', 'load'],
	},
	{
		id: 'auto',
		label: '/auto',
		description: 'Use auto model routing (GPU-resident tools model)',
		group: 'app',
		keywords: ['route', 'agent'],
	},
	{
		id: 'manual',
		label: '/manual',
		description: 'Disable auto routing and use the selected model',
		group: 'app',
		keywords: ['agent'],
	},
	{
		id: 'rag-on',
		label: '/rag on',
		description: 'Enable Auto-retrieve for the active knowledge project',
		group: 'app',
		keywords: ['retrieve'],
	},
	{
		id: 'rag-off',
		label: '/rag off',
		description: 'Disable Auto-retrieve',
		group: 'app',
	},
	{
		id: 'remember-on',
		label: '/remember on',
		description: 'Remember answers into the knowledge project',
		group: 'app',
		keywords: ['persist'],
	},
	{
		id: 'remember-off',
		label: '/remember off',
		description: 'Stop saving answers to knowledge',
		group: 'app',
	},
	{
		id: 'controls',
		label: '/controls',
		description: 'Open the knowledge & options panel',
		group: 'app',
		keywords: ['options', 'settings', 'gear'],
	},
	{
		id: 'apply-gemini-alignments',
		label: '/apply-gemini-alignments',
		description:
			'Hint: paste alignment-triage.v1 JSON from Gemini; chat will call apply_gemini_alignment_triage',
		group: 'app',
		keywords: ['gemini', 'alignment', 'triage', 'bundle'],
	},
	{
		id: 'category:historic_event',
		label: '/events',
		description: 'Categorize pasted content as Events (historic_event)',
		group: 'app',
		keywords: ['historic', 'event', 'timeline', 'category', 'type'],
	},
	{
		id: 'category:notes',
		label: '/notes',
		description: 'Categorize pasted content as Notes (Profiles Notes tab)',
		group: 'app',
		keywords: ['note', 'memo', 'scratch', 'category', 'type'],
	},
	{
		id: 'category:notes:alias',
		label: '/note',
		description: 'Alias of /notes — categorize pasted content as Notes',
		group: 'app',
		keywords: ['notes', 'memo', 'scratch', 'category', 'type'],
	},
	{
		id: 'category:region',
		label: '/regions',
		description: 'Categorize pasted content as Regions',
		group: 'app',
		keywords: ['region', 'place', 'geo', 'category', 'type'],
	},
	{
		id: 'category:structure',
		label: '/structures',
		description: 'Categorize pasted content as Structures',
		group: 'app',
		keywords: ['structure', 'building', 'address', 'category', 'type'],
	},
	{
		id: 'category:person',
		label: '/people',
		description: 'Categorize pasted content as People',
		group: 'app',
		keywords: ['person', 'people', 'name', 'category', 'type'],
	},
	{
		id: 'category:firm',
		label: '/firms',
		description: 'Categorize pasted content as Firms',
		group: 'app',
		keywords: ['firm', 'company', 'corp', 'category', 'type'],
	},
	{
		id: 'category:education',
		label: '/education',
		description: 'Categorize pasted content as Education',
		group: 'app',
		keywords: ['school', 'university', 'category', 'type'],
	},
	{
		id: 'category:nonprofit',
		label: '/nonprofits',
		description: 'Categorize pasted content as Non-Profits',
		group: 'app',
		keywords: ['nonprofit', 'charity', '501c', 'category', 'type'],
	},
	{
		id: 'category:medical_hospital',
		label: '/facilities',
		description: 'Categorize pasted content as Facilities',
		group: 'app',
		keywords: ['facility', 'hospital', 'medical', 'category', 'type'],
	},
	{
		id: 'category:government',
		label: '/government',
		description: 'Categorize pasted content as Government',
		group: 'app',
		keywords: ['agency', 'gov', 'category', 'type'],
	},
	{
		id: 'category-clear',
		label: '/category clear',
		description: 'Clear the Profiles category lock',
		group: 'app',
		keywords: ['unlock', 'type', 'category', 'reset'],
	},
];

export function isSlashDraft(value: string): boolean {
	const v = String(value || '');
	if (!v.startsWith('/')) return false;
	if (v.includes('\n')) return false;
	return true;
}

function haystack(cmd: SlashCommand): string {
	return [cmd.label, cmd.description, ...(cmd.keywords || [])].join(' ').toLowerCase();
}

/** Build `/model <name>` rows for the menu (`/load` is an alias). */
export function modelLoadCommands(models: string[]): SlashCommand[] {
	return models.map((name) => ({
		id: `load:${name}`,
		label: `/model ${name}`,
		description: `Use ${name} (manual mode)`,
		group: 'ollama' as const,
		keywords: ['model', 'load', 'agent', name.toLowerCase()],
	}));
}

/**
 * Filter the catalog for the current ask-box draft.
 * When the draft is `/model`, `/load`, or either with a prefix, include matching model rows.
 */
export function filterSlashCommands(draft: string, models: string[] = []): SlashCommand[] {
	if (!isSlashDraft(draft)) return [];
	const q = draft.trim().toLowerCase();
	const modelPrefix = q.match(/^\/(?:model|load)(?:\s+(.*))?$/i);
	const modelCmds = modelLoadCommands(models);

	if (modelPrefix) {
		const rest = (modelPrefix[1] || '').trim().toLowerCase();
		const matchedModels = rest
			? modelCmds.filter((c) => c.label.toLowerCase().includes(rest) || haystack(c).includes(rest))
			: modelCmds;
		const parents = STATIC_SLASH_COMMANDS.filter((c) => c.id === 'model' || c.id === 'load');
		// Prefer concrete models when typing after /model or /load
		if (rest) return matchedModels.length ? matchedModels : parents;
		return [...parents, ...matchedModels];
	}

	const all = [...STATIC_SLASH_COMMANDS, ...modelCmds];
	if (q === '/') return STATIC_SLASH_COMMANDS;

	const needle = q.slice(1); // drop leading /
	return all.filter((cmd) => {
		const label = cmd.label.toLowerCase();
		if (label.startsWith(q)) return true;
		if (label.slice(1).startsWith(needle)) return true;
		return haystack(cmd).includes(needle);
	});
}

/** Profiles category locks from slash commands (`/events`, `/regions`, …). */
export type ProfileCategoryLock = {
	profileType: string;
	label: string;
	slash: string;
};

export const PROFILE_CATEGORY_BY_ID: Record<string, ProfileCategoryLock> = {
	'category:historic_event': { profileType: 'historic_event', label: 'Events', slash: '/events' },
	'category:notes': { profileType: 'notes', label: 'Notes', slash: '/notes' },
	'category:notes:alias': { profileType: 'notes', label: 'Notes', slash: '/notes' },
	'category:region': { profileType: 'region', label: 'Regions', slash: '/regions' },
	'category:structure': { profileType: 'structure', label: 'Structures', slash: '/structures' },
	'category:person': { profileType: 'person', label: 'People', slash: '/people' },
	'category:firm': { profileType: 'firm', label: 'Firms', slash: '/firms' },
	'category:education': { profileType: 'education', label: 'Education', slash: '/education' },
	'category:nonprofit': { profileType: 'nonprofit', label: 'Non-Profits', slash: '/nonprofits' },
	'category:medical_hospital': {
		profileType: 'medical_hospital',
		label: 'Facilities',
		slash: '/facilities',
	},
	'category:government': { profileType: 'government', label: 'Government', slash: '/government' },
};

const PROFILE_CATEGORY_BY_SLASH: Record<string, ProfileCategoryLock> = {
	...Object.fromEntries(
		Object.values(PROFILE_CATEGORY_BY_ID).map((c) => [c.slash.slice(1).toLowerCase(), c]),
	),
	note: PROFILE_CATEGORY_BY_ID['category:notes'],
};

export function isProfileCategoryCommand(cmd: SlashCommand): boolean {
	return cmd.id.startsWith('category:') || cmd.id === 'category-clear';
}

/** Strip a leading `/events` (etc.) from free text; returns rest + lock when matched. */
export function parseLeadingProfileCategory(text: string): {
	lock: ProfileCategoryLock | null;
	rest: string;
} {
	const raw = String(text || '');
	const m = raw.match(
		/^\/(events|notes?|regions|structures|people|firms|education|nonprofits|facilities|government)\b[ \t]*/i,
	);
	if (!m) return { lock: null, rest: raw };
	const key = m[1].toLowerCase();
	const lock = PROFILE_CATEGORY_BY_SLASH[key] || null;
	if (!lock) return { lock: null, rest: raw };
	return { lock, rest: raw.slice(m[0].length) };
}

/** Machine-readable lock the agent honors for upsert_profile profileType. */
export function formatProfileCategoryLock(lock: ProfileCategoryLock): string {
	const lines = [
		`[Profiles category: ${lock.profileType} / ${lock.label}]`,
		lock.slash === '/notes'
			? 'Category lock: MUST save the content below into the Profiles Notes tab (save_note).'
			: `Category lock: MUST create/update Profiles as profileType=${lock.profileType} (${lock.label}) for each entity in the content below (upsert_profile).`,
		lock.slash === '/notes'
			? 'Do not invent profile types from the note unless asked; keep the note body intact.'
			: 'Use that exact profileType; only mint a different type when the user explicitly names another kind to link. Persist in this turn so the matching tab count updates.',
	];
	if (lock.slash === '/notes') {
		lines.push(
			'Notes mode: keep this content as Notes (not a profile type upsert). Organize, title, and store under the Profiles Notes lane; only mint/link profiles when the note explicitly asks for that.',
		);
	}
	return lines.join('\n');
}

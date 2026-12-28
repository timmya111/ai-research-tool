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

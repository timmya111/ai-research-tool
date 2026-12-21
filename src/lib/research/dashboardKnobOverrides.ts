/**
 * Runtime dashboard knob overrides (process-local + durable JSON).
 * Applied on dashboard load / PATCH so chat/enrich pick up changes without restart
 * for env keys read via process.env in this Node process.
 */
import fs from 'node:fs';
import path from 'node:path';

const OVERRIDE_FILE = path.join(process.cwd(), '.data', 'dashboard-knob-overrides.json');

/** Env keys the Architecture UI may write at runtime. */
export const EDITABLE_KNOB_ENVS = [
	'OLLAMA_BASE_URL',
	'RESEARCH_OLLAMA_NUM_CTX',
	'RESEARCH_OLLAMA_KEEP_ALIVE',
	'RESEARCH_OLLAMA_NUM_PREDICT',
	'RESEARCH_OLLAMA_TEMPERATURE',
	'RESEARCH_OLLAMA_REPEAT_PENALTY',
	'RESEARCH_OLLAMA_MIN_P',
	'RESEARCH_SYNTHESIS_SECTIONS',
	'RESEARCH_PLANNER',
	'RESEARCH_HEAVY_REASON',
	'RESEARCH_HEAVY_REASON_AUTO',
	'RESEARCH_DECISION_MODEL',
	'RESEARCH_NUANCE_MODEL',
	'RESEARCH_CREATE_GATE',
	'RESEARCH_CREATE_GATE_ESCALATE',
	'RESEARCH_EMBED_MODEL',
	'RESEARCH_RAG_AUTO',
	'RESEARCH_RAG_TOP_K',
	'RESEARCH_AGENT_MAX_ROUNDS',
	'RESEARCH_CHAT_HISTORY_MAX_CHARS',
	'RESEARCH_CHAT_HISTORY_RECENT_TURNS',
	'RESEARCH_FACTCHECK',
	'KIWIX_SERVE_ORIGIN',
	'SEARXNG_ORIGIN',
	'COMFYUI_ORIGIN',
	'FINRA_REDIS',
	'FINRA_REDIS_URL',
	'ALLOW_LOCAL_AI',
	'PROFILES_FOCUS_ON_ENRICH_COMPLETE',
] as const;

export type EditableKnobEnv = (typeof EDITABLE_KNOB_ENVS)[number];

export type KnobOverridesFile = {
	updatedAt: string;
	overrides: Record<string, string>;
};

let cached: KnobOverridesFile | null = null;
let appliedSignature = '';

function emptyFile(): KnobOverridesFile {
	return { updatedAt: new Date(0).toISOString(), overrides: {} };
}

export function isEditableKnobEnv(env: string): env is EditableKnobEnv {
	return (EDITABLE_KNOB_ENVS as readonly string[]).includes(env);
}

export function readKnobOverrides(): KnobOverridesFile {
	try {
		if (!fs.existsSync(OVERRIDE_FILE)) {
			cached = emptyFile();
			return cached;
		}
		const raw = fs.readFileSync(OVERRIDE_FILE, 'utf8');
		const parsed = JSON.parse(raw) as KnobOverridesFile;
		if (!parsed || typeof parsed !== 'object' || !parsed.overrides) {
			cached = emptyFile();
			return cached;
		}
		const clean: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed.overrides)) {
			if (!isEditableKnobEnv(k)) continue;
			if (v == null) continue;
			clean[k] = String(v);
		}
		cached = {
			updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
			overrides: clean,
		};
		return cached;
	} catch {
		cached = emptyFile();
		return cached;
	}
}

/** Write overrides and apply into process.env immediately. */
export function writeKnobOverrides(patch: Record<string, string | null>): KnobOverridesFile {
	const current = readKnobOverrides();
	const next = { ...current.overrides };
	for (const [key, value] of Object.entries(patch)) {
		if (!isEditableKnobEnv(key)) {
			throw new Error(`Knob ${key} is not editable at runtime`);
		}
		if (value == null || value === '') {
			delete next[key];
		} else {
			next[key] = String(value).trim();
		}
	}
	const file: KnobOverridesFile = {
		updatedAt: new Date().toISOString(),
		overrides: next,
	};
	fs.mkdirSync(path.dirname(OVERRIDE_FILE), { recursive: true });
	fs.writeFileSync(OVERRIDE_FILE, `${JSON.stringify(file, null, 2)}\n`);
	cached = file;
	applyKnobOverridesToProcessEnv(true);
	return file;
}

/**
 * Copy override values into process.env so subsequent reads in this process see them.
 * Does not delete keys when an override is cleared — clears by deleting the env key
 * only when it was previously set by an override (tracked via signature).
 */
export function applyKnobOverridesToProcessEnv(force = false): KnobOverridesFile {
	const file = readKnobOverrides();
	const signature = JSON.stringify(file.overrides);
	if (!force && signature === appliedSignature) return file;

	// Clear previously applied override keys that are no longer present.
	if (appliedSignature) {
		try {
			const prev = JSON.parse(appliedSignature) as Record<string, string>;
			for (const key of Object.keys(prev)) {
				if (!(key in file.overrides) && isEditableKnobEnv(key)) {
					delete process.env[key];
				}
			}
		} catch {
			/* ignore */
		}
	}

	for (const [key, value] of Object.entries(file.overrides)) {
		if (!isEditableKnobEnv(key)) continue;
		process.env[key] = value;
	}
	appliedSignature = signature;
	return file;
}

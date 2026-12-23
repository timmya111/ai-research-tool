import fs from 'node:fs';
import path from 'node:path';

/**
 * Resolve the local profiles SQLite directory.
 * Defaults to `<cwd>/.data/profiles` (gitignored under `.data/`).
 */
export function getProfilesDir(): string {
	const env = String(process.env.RESEARCH_PROFILES_DIR || '').trim();
	const dir = env ? path.resolve(env) : path.resolve(process.cwd(), '.data', 'profiles');
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	return dir;
}

export function getProfilesDbPath(): string {
	return path.join(getProfilesDir(), 'profiles.sqlite');
}

/** Volatile scrape / LLM / hydrate staging (Phase 1 write lane). */
export function getProfilesStagingDbPath(): string {
	const env = String(process.env.RESEARCH_PROFILES_STAGING_DB || '').trim();
	if (env) return path.resolve(env);
	return path.join(getProfilesDir(), 'profiles_staging.sqlite');
}

/** SSE outbox sidecar (Phase 2 — path reserved). */
export function getProfilesEventsDbPath(): string {
	const env = String(process.env.RESEARCH_PROFILES_EVENTS_DB || '').trim();
	if (env) return path.resolve(env);
	return path.join(getProfilesDir(), 'profiles_events.sqlite');
}

/** Content-addressed Ollama response cache (idempotent synthesis / identity verdicts). */
export function getOllamaCallCacheDbPath(): string {
	const env = String(process.env.RESEARCH_OLLAMA_CACHE_DB || '').trim();
	if (env) return path.resolve(env);
	return path.join(getProfilesDir(), 'ollama_cache.sqlite');
}

/** Deed / land_records timeline sidecar (Phase 3 — path reserved). */
export function getProfilesDeedsDbPath(): string {
	const env = String(process.env.RESEARCH_PROFILES_DEEDS_DB || '').trim();
	if (env) return path.resolve(env);
	return path.join(getProfilesDir(), 'profiles_deeds.sqlite');
}

/**
 * Oklahoma unclaimed tax-resale excess funds (68 O.S. § 3131).
 * Listings stay off the main profiles graph until `linked_profile_slug` is set.
 */
export function getOkUnclaimedDeedsDbPath(): string {
	const env = String(process.env.RESEARCH_OK_UNCLAIMED_DEEDS_DB || '').trim();
	if (env) return path.resolve(env);
	return path.join(getProfilesDir(), 'ok_unclaimed_deeds.sqlite');
}

export function getDataRootDir(): string {
	const env = String(process.env.RESEARCH_DATA_DIR || '').trim();
	if (env) return path.resolve(env, '..');
	return path.resolve(process.cwd(), '.data');
}

export function getKnowledgeSqlitePath(): string {
	const env = String(process.env.RESEARCH_DATA_DIR || '').trim();
	if (env) return path.join(path.resolve(env), 'knowledge.sqlite');
	return path.resolve(process.cwd(), '.data', 'knowledge', 'knowledge.sqlite');
}

/** FHWA/FRA/USACE/USCG bridge feeds (default `.data/nbi`). */
export function getNbiDir(): string {
	const env = String(process.env.RESEARCH_NBI_DIR || '').trim();
	return env ? path.resolve(env) : path.join(getDataRootDir(), 'nbi');
}

/** USACE National Inventory of Dams CSV (default `.data/nid`). */
export function getNidDir(): string {
	const env = String(process.env.RESEARCH_NID_DIR || '').trim();
	return env ? path.resolve(env) : path.join(getDataRootDir(), 'nid');
}

export type LocalCorpusFileStatus = {
	name: string;
	path: string;
	exists: boolean;
	bytes: number;
};

export type LocalCorpusDirStatus = {
	ok: boolean;
	dir: string;
	files: LocalCorpusFileStatus[];
};

function fileStatus(dir: string, name: string): LocalCorpusFileStatus {
	const p = path.join(dir, name);
	try {
		const st = fs.statSync(p);
		return { name, path: p, exists: st.isFile() || st.isSymbolicLink(), bytes: st.size };
	} catch {
		return { name, path: p, exists: false, bytes: 0 };
	}
}

export function getNbiCorpusStatus(): LocalCorpusDirStatus {
	const dir = getNbiDir();
	const files = [
		'2025-nbi-featureserver.ndjson',
		'2025HwyBridgesDelimitedAllStates.txt',
		'2025-nbi-bridge-elements.ndjson',
		'fra-railroad-bridges.ndjson',
		'usace-ienc-bridges.json',
		'uscg-33cfr117.xml',
		'national_county2020.txt',
	].map((name) => fileStatus(dir, name));
	return { ok: files.filter((f) => f.exists).length >= 4, dir, files };
}

export function getNidCorpusStatus(): LocalCorpusDirStatus {
	const dir = getNidDir();
	const files = ['nation.csv'].map((name) => fileStatus(dir, name));
	return { ok: files.every((f) => f.exists && f.bytes > 0), dir, files };
}

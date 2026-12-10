/**
 * Data plumbing status + config for the /data page.
 * Durable overrides live in `.data/data-plumbing.json`.
 * News feed seed catalogs ship under `config/news-feeds/`; runtime copies/overrides in `.data/news-feeds/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { applyKnobOverridesToProcessEnv } from '@/lib/research/dashboardKnobOverrides';

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, '.data');
const PLUMBING_FILE = path.join(DATA_DIR, 'data-plumbing.json');
const WIKI_DIR = path.join(DATA_DIR, 'wikipedia');
const NEWS_RUNTIME_DIR = path.join(DATA_DIR, 'news-feeds');
const NEWS_SEED_DIR = path.join(ROOT, 'config', 'news-feeds');
const DOWNLOAD_STATE_FILE = path.join(WIKI_DIR, 'download-state.json');
const DOWNLOAD_PID_FILE = path.join(WIKI_DIR, 'download.pid');
const DOWNLOAD_SCRIPT = path.join(ROOT, 'scripts', 'wikipedia-zim-download.sh');
const ENSURE_SCRIPT = path.join(ROOT, 'scripts', 'ensure-kiwix-serve.sh');

export type WikipediaVariant = 'mini' | 'nopic' | 'maxi';

export type WikipediaVariantInfo = {
	id: WikipediaVariant;
	label: string;
	recommended?: boolean;
	approxGiB: number;
	datedFile: string;
	symlink: string;
	url: string;
};

export const WIKIPEDIA_VARIANTS: Record<WikipediaVariant, WikipediaVariantInfo> = {
	mini: {
		id: 'mini',
		label: 'Mini (text + small images)',
		recommended: true,
		approxGiB: 13,
		datedFile: 'wikipedia_en_all_mini_2026-09.zim',
		symlink: 'wikipedia_en_all_mini.zim',
		url: 'https://download.kiwix.org/zim/wikipedia/wikipedia_en_all_mini_2026-09.zim',
	},
	nopic: {
		id: 'nopic',
		label: 'Nopic (full text, no images)',
		approxGiB: 49,
		datedFile: 'wikipedia_en_all_nopic_2026-06.zim',
		symlink: 'wikipedia_en_all_nopic.zim',
		url: 'https://download.kiwix.org/zim/wikipedia/wikipedia_en_all_nopic_2026-06.zim',
	},
	maxi: {
		id: 'maxi',
		label: 'Maxi (full text + images)',
		approxGiB: 119,
		datedFile: 'wikipedia_en_all_maxi_2026-08.zim',
		symlink: 'wikipedia_en_all_maxi.zim',
		url: 'https://download.kiwix.org/zim/wikipedia/wikipedia_en_all_maxi_2026-08.zim',
	},
};

export type DataPlumbingConfig = {
	updatedAt: string;
	wikipediaPreferredVariant: WikipediaVariant;
	wikipediaPromptDismissed: boolean;
	rssFeedEnabled: Record<string, boolean>; // key: `${catalogId}::${feedId}`
};

export type ApiRouteDoc = {
	method: string;
	path: string;
	purpose: string;
	localOnly: boolean;
	env?: string[];
	safeGet?: boolean;
};

export const API_ROUTE_DOCS: ApiRouteDoc[] = [
	{ method: 'POST', path: '/api/chat', purpose: 'Research chat + tool agent', localOnly: true, env: ['OLLAMA_BASE_URL', 'RESEARCH_RAG_AUTO'] },
	{ method: 'GET', path: '/api/status', purpose: 'Ollama + knowledge + profiles health', localOnly: true, safeGet: true },
	{ method: 'GET', path: '/api/dashboard', purpose: 'Architecture live snapshot', localOnly: true, safeGet: true },
	{ method: 'GET/PATCH', path: '/api/dashboard/knobs', purpose: 'Runtime env knob overrides', localOnly: true, env: ['KIWIX_SERVE_ORIGIN', 'SEARXNG_ORIGIN'] },
	{ method: 'GET/POST', path: '/api/profiles', purpose: 'List / create entity profiles', localOnly: true },
	{ method: 'GET/PATCH', path: '/api/profiles/[id]', purpose: 'Read / update a profile', localOnly: true },
	{ method: 'GET/POST', path: '/api/knowledge', purpose: 'Knowledge documents', localOnly: true, env: ['RESEARCH_EMBED_MODEL'] },
	{ method: 'GET', path: '/api/knowledge/search', purpose: 'FTS5 + cosine hybrid search', localOnly: true },
	{ method: 'POST', path: '/api/knowledge/reindex', purpose: 'Rebuild embeddings', localOnly: true },
	{ method: 'GET', path: '/api/ollama/activity', purpose: 'Recent Ollama activity', localOnly: true, safeGet: true },
	{ method: 'GET/POST', path: '/api/tools', purpose: 'Agent tool registry / invoke', localOnly: true },
	{ method: 'GET', path: '/api/notifications', purpose: 'Notification snapshot', localOnly: true, safeGet: true },
	{ method: 'POST', path: '/api/monitors/bryan/ingest', purpose: 'Bryan County deed ingest', localOnly: true },
	{ method: 'GET/PATCH', path: '/api/data/plumbing', purpose: 'Data plumbing status + config', localOnly: true, safeGet: true },
	{ method: 'GET/POST', path: '/api/data/wikipedia', purpose: 'Wikipedia ZIM download / status', localOnly: true, safeGet: true },
];

function emptyConfig(): DataPlumbingConfig {
	return {
		updatedAt: new Date(0).toISOString(),
		wikipediaPreferredVariant: 'mini',
		wikipediaPromptDismissed: false,
		rssFeedEnabled: {},
	};
}

export function ensureDataDirs(): void {
	fs.mkdirSync(DATA_DIR, { recursive: true });
	fs.mkdirSync(WIKI_DIR, { recursive: true });
	fs.mkdirSync(NEWS_RUNTIME_DIR, { recursive: true });
	fs.mkdirSync(path.join(DATA_DIR, 'profiles'), { recursive: true });
	fs.mkdirSync(path.join(DATA_DIR, 'knowledge'), { recursive: true });
}

/** Copy seed catalogs from config/news-feeds → .data/news-feeds when missing. */
export function ensureNewsFeedCatalogs(): string[] {
	ensureDataDirs();
	const copied: string[] = [];
	if (!fs.existsSync(NEWS_SEED_DIR)) return copied;
	for (const name of fs.readdirSync(NEWS_SEED_DIR)) {
		if (!name.endsWith('.json')) continue;
		const dest = path.join(NEWS_RUNTIME_DIR, name);
		if (fs.existsSync(dest)) continue;
		fs.copyFileSync(path.join(NEWS_SEED_DIR, name), dest);
		copied.push(name);
	}
	return copied;
}

export function readPlumbingConfig(): DataPlumbingConfig {
	ensureDataDirs();
	try {
		if (!fs.existsSync(PLUMBING_FILE)) return emptyConfig();
		const raw = JSON.parse(fs.readFileSync(PLUMBING_FILE, 'utf8')) as Partial<DataPlumbingConfig>;
		const variant = raw.wikipediaPreferredVariant;
		return {
			updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
			wikipediaPreferredVariant:
				variant === 'mini' || variant === 'nopic' || variant === 'maxi' ? variant : 'mini',
			wikipediaPromptDismissed: Boolean(raw.wikipediaPromptDismissed),
			rssFeedEnabled:
				raw.rssFeedEnabled && typeof raw.rssFeedEnabled === 'object' ? { ...raw.rssFeedEnabled } : {},
		};
	} catch {
		return emptyConfig();
	}
}

export function writePlumbingConfig(patch: Partial<DataPlumbingConfig>): DataPlumbingConfig {
	const current = readPlumbingConfig();
	const next: DataPlumbingConfig = {
		updatedAt: new Date().toISOString(),
		wikipediaPreferredVariant: patch.wikipediaPreferredVariant ?? current.wikipediaPreferredVariant,
		wikipediaPromptDismissed:
			patch.wikipediaPromptDismissed ?? current.wikipediaPromptDismissed,
		rssFeedEnabled: patch.rssFeedEnabled
			? { ...current.rssFeedEnabled, ...patch.rssFeedEnabled }
			: current.rssFeedEnabled,
	};
	fs.mkdirSync(path.dirname(PLUMBING_FILE), { recursive: true });
	fs.writeFileSync(PLUMBING_FILE, `${JSON.stringify(next, null, 2)}\n`);
	return next;
}

type DownloadState = {
	updatedAt?: string;
	status?: string;
	variant?: string;
	file?: string;
	dest?: string;
	symlink?: string;
	bytesDownloaded?: number;
	bytesTotalHint?: number;
	pid?: number | null;
};

function readDownloadState(): DownloadState | null {
	try {
		if (!fs.existsSync(DOWNLOAD_STATE_FILE)) return null;
		return JSON.parse(fs.readFileSync(DOWNLOAD_STATE_FILE, 'utf8')) as DownloadState;
	} catch {
		return null;
	}
}

function pidAlive(pid: number | null | undefined): boolean {
	if (!pid || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function fileSize(p: string): number {
	try {
		return fs.statSync(p).size;
	} catch {
		return 0;
	}
}

export type WikipediaStatus = {
	dir: string;
	variants: Array<
		WikipediaVariantInfo & {
			present: boolean;
			bytes: number;
			symlinkPresent: boolean;
		}
	>;
	anyZimPresent: boolean;
	download: {
		state: DownloadState | null;
		running: boolean;
		pid: number | null;
		bytesOnDisk: number;
	};
	kiwix: {
		origin: string;
		ok: boolean;
		error?: string;
	};
	dockerAvailable: boolean;
	preferredVariant: WikipediaVariant;
	promptDismissed: boolean;
};

async function probeUrl(url: string, ms = 2000): Promise<{ ok: boolean; error?: string }> {
	try {
		const ctrl = new AbortController();
		const t = setTimeout(() => ctrl.abort(), ms);
		const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
		clearTimeout(t);
		return { ok: res.ok || res.status < 500 };
	} catch (err: unknown) {
		return { ok: false, error: err instanceof Error ? err.message : String(err) };
	}
}

function dockerAvailable(): boolean {
	try {
		const r = spawnSync('docker', ['info'], { timeout: 4000, encoding: 'utf8' });
		return r.status === 0;
	} catch {
		return false;
	}
}

export async function getWikipediaStatus(): Promise<WikipediaStatus> {
	ensureDataDirs();
	applyKnobOverridesToProcessEnv();
	const cfg = readPlumbingConfig();
	const origin = (
		process.env.KIWIX_SERVE_ORIGIN ||
		process.env.RESEARCH_KIWIX_ORIGIN ||
		'http://127.0.0.1:8765'
	).replace(/\/$/, '');
	const state = readDownloadState();
	let pid: number | null = state?.pid ?? null;
	if (!pid && fs.existsSync(DOWNLOAD_PID_FILE)) {
		const raw = fs.readFileSync(DOWNLOAD_PID_FILE, 'utf8').trim();
		const n = Number(raw);
		if (Number.isFinite(n)) pid = n;
	}
	const running = pidAlive(pid);
	const variants = (Object.keys(WIKIPEDIA_VARIANTS) as WikipediaVariant[]).map((id) => {
		const info = WIKIPEDIA_VARIANTS[id];
		const datedPath = path.join(WIKI_DIR, info.datedFile);
		const linkPath = path.join(WIKI_DIR, info.symlink);
		const bytes = fileSize(datedPath) || (fs.existsSync(linkPath) ? fileSize(linkPath) : 0);
		return {
			...info,
			present: bytes > 1_000_000_000,
			bytes,
			symlinkPresent: fs.existsSync(linkPath),
		};
	});
	const kiwixProbe = await probeUrl(`${origin}/`);
	const activeDest = state?.dest ? fileSize(state.dest) : 0;
	return {
		dir: WIKI_DIR,
		variants,
		anyZimPresent: variants.some((v) => v.present || v.symlinkPresent),
		download: {
			state,
			running,
			pid: running ? pid : null,
			bytesOnDisk: activeDest,
		},
		kiwix: { origin, ok: kiwixProbe.ok, error: kiwixProbe.error },
		dockerAvailable: dockerAvailable(),
		preferredVariant: cfg.wikipediaPreferredVariant,
		promptDismissed: cfg.wikipediaPromptDismissed,
	};
}

export function startWikipediaDownload(variant: WikipediaVariant): { ok: boolean; error?: string; pid?: number } {
	ensureDataDirs();
	if (!fs.existsSync(DOWNLOAD_SCRIPT)) {
		return { ok: false, error: `Missing ${DOWNLOAD_SCRIPT}` };
	}
	const existing = readDownloadState();
	const existingPid = existing?.pid ?? null;
	if (pidAlive(existingPid)) {
		return { ok: false, error: `Download already running (pid ${existingPid})` };
	}
	writePlumbingConfig({ wikipediaPreferredVariant: variant });
	const logFd = fs.openSync(path.join(WIKI_DIR, 'download.log'), 'a');
	const child = spawn('bash', [DOWNLOAD_SCRIPT, variant], {
		cwd: ROOT,
		detached: true,
		stdio: ['ignore', logFd, logFd],
		env: { ...process.env, WIKIPEDIA_VARIANT: variant },
	});
	fs.closeSync(logFd);
	if (child.pid) {
		fs.writeFileSync(DOWNLOAD_PID_FILE, `${child.pid}\n`);
		child.unref();
		return { ok: true, pid: child.pid };
	}
	return { ok: false, error: 'Failed to spawn download process' };
}

export function stopWikipediaDownload(): { ok: boolean; error?: string } {
	const state = readDownloadState();
	let pid = state?.pid ?? null;
	if (!pid && fs.existsSync(DOWNLOAD_PID_FILE)) {
		const n = Number(fs.readFileSync(DOWNLOAD_PID_FILE, 'utf8').trim());
		if (Number.isFinite(n)) pid = n;
	}
	if (!pid || !pidAlive(pid)) {
		try {
			fs.unlinkSync(DOWNLOAD_PID_FILE);
		} catch {
			/* ignore */
		}
		return { ok: true };
	}
	try {
		// Kill process group if wget was started in same group; fall back to pid.
		process.kill(-pid, 'SIGTERM');
	} catch {
		try {
			process.kill(pid, 'SIGTERM');
		} catch (err: unknown) {
			return { ok: false, error: err instanceof Error ? err.message : String(err) };
		}
	}
	try {
		fs.unlinkSync(DOWNLOAD_PID_FILE);
	} catch {
		/* ignore */
	}
	return { ok: true };
}

export function ensureKiwixServeBackground(): void {
	if (!fs.existsSync(ENSURE_SCRIPT)) return;
	const child = spawn('bash', [ENSURE_SCRIPT], {
		cwd: ROOT,
		detached: true,
		stdio: 'ignore',
	});
	child.unref();
}

export type NewsFeedCatalogSummary = {
	id: string;
	title: string;
	file: string;
	source: 'runtime' | 'seed';
	feedCount: number;
	enabledCount: number;
	feeds: Array<{
		id: string;
		name: string;
		rss?: string;
		enabled: boolean;
		bucket?: string;
		region?: string;
		note?: string;
		effectiveEnabled: boolean;
	}>;
	state?: {
		path: string;
		updatedAt?: string;
		seenCount?: number;
	} | null;
};

export function listNewsFeedCatalogs(): NewsFeedCatalogSummary[] {
	ensureNewsFeedCatalogs();
	const out: NewsFeedCatalogSummary[] = [];
	const cfg = readPlumbingConfig();
	const files = new Set<string>();
	if (fs.existsSync(NEWS_RUNTIME_DIR)) {
		for (const n of fs.readdirSync(NEWS_RUNTIME_DIR)) {
			if (n.endsWith('-feeds.json')) files.add(n);
		}
	}
	if (fs.existsSync(NEWS_SEED_DIR)) {
		for (const n of fs.readdirSync(NEWS_SEED_DIR)) {
			if (n.endsWith('.json') && n.includes('feed')) files.add(n);
		}
	}
	for (const file of [...files].sort()) {
		const runtimePath = path.join(NEWS_RUNTIME_DIR, file);
		const seedPath = path.join(NEWS_SEED_DIR, file);
		const usePath = fs.existsSync(runtimePath) ? runtimePath : seedPath;
		const source: 'runtime' | 'seed' = fs.existsSync(runtimePath) ? 'runtime' : 'seed';
		try {
			const raw = JSON.parse(fs.readFileSync(usePath, 'utf8')) as {
				id?: string;
				title?: string;
				feeds?: Array<Record<string, unknown>>;
			};
			const catalogId = String(raw.id || file.replace(/\.json$/, ''));
			const feeds = Array.isArray(raw.feeds) ? raw.feeds : [];
			const mapped = feeds.map((f) => {
				const id = String(f.id || '');
				const key = `${catalogId}::${id}`;
				const baseEnabled = Boolean(f.enabled);
				const override = cfg.rssFeedEnabled[key];
				const effectiveEnabled = typeof override === 'boolean' ? override : baseEnabled;
				return {
					id,
					name: String(f.name || id),
					rss: typeof f.rss === 'string' ? f.rss : undefined,
					enabled: baseEnabled,
					bucket: typeof f.bucket === 'string' ? f.bucket : undefined,
					region: typeof f.region === 'string' ? f.region : undefined,
					note: typeof f.note === 'string' ? f.note : undefined,
					effectiveEnabled,
				};
			});
			const stateName = file.replace(/-feeds\.json$/, '-state.json');
			const statePath = path.join(NEWS_RUNTIME_DIR, stateName);
			let state: NewsFeedCatalogSummary['state'] = null;
			if (fs.existsSync(statePath)) {
				try {
					const st = JSON.parse(fs.readFileSync(statePath, 'utf8')) as {
						updatedAt?: string;
						seen?: unknown;
						seenUrls?: unknown;
					};
					const seenCount = Array.isArray(st.seen)
						? st.seen.length
						: Array.isArray(st.seenUrls)
							? st.seenUrls.length
							: typeof st.seen === 'object' && st.seen
								? Object.keys(st.seen as object).length
								: undefined;
					state = {
						path: statePath,
						updatedAt: typeof st.updatedAt === 'string' ? st.updatedAt : undefined,
						seenCount,
					};
				} catch {
					state = { path: statePath };
				}
			}
			out.push({
				id: catalogId,
				title: String(raw.title || catalogId),
				file,
				source,
				feedCount: mapped.length,
				enabledCount: mapped.filter((m) => m.effectiveEnabled).length,
				feeds: mapped,
				state,
			});
		} catch {
			/* skip bad catalog */
		}
	}
	return out;
}

/** Persist enable override and patch the runtime catalog JSON `enabled` flag. */
export function setNewsFeedEnabled(
	catalogId: string,
	feedId: string,
	enabled: boolean,
): DataPlumbingConfig {
	ensureNewsFeedCatalogs();
	const key = `${catalogId}::${feedId}`;
	const cfg = writePlumbingConfig({
		rssFeedEnabled: { [key]: enabled },
	});
	// Also patch runtime catalog so CLI ingest scripts see the flag without reading plumbing JSON.
	const catalogs = listNewsFeedCatalogs();
	const cat = catalogs.find((c) => c.id === catalogId);
	if (cat) {
		const runtimePath = path.join(NEWS_RUNTIME_DIR, cat.file);
		const seedPath = path.join(NEWS_SEED_DIR, cat.file);
		const src = fs.existsSync(runtimePath) ? runtimePath : seedPath;
		if (fs.existsSync(src)) {
			try {
				const raw = JSON.parse(fs.readFileSync(src, 'utf8')) as {
					feeds?: Array<Record<string, unknown>>;
					[k: string]: unknown;
				};
				if (Array.isArray(raw.feeds)) {
					for (const f of raw.feeds) {
						if (String(f.id) === feedId) f.enabled = enabled;
					}
					fs.mkdirSync(NEWS_RUNTIME_DIR, { recursive: true });
					fs.writeFileSync(runtimePath, `${JSON.stringify(raw, null, 2)}\n`);
				}
			} catch {
				/* ignore patch errors */
			}
		}
	}
	return cfg;
}

export type ChecklistItem = {
	id: string;
	label: string;
	ok: boolean;
	detail?: string;
	actionHref?: string;
};

export async function buildFirstRunChecklist(): Promise<ChecklistItem[]> {
	ensureDataDirs();
	ensureNewsFeedCatalogs();
	applyKnobOverridesToProcessEnv();
	const wiki = await getWikipediaStatus();
	const ollamaOrigin = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
	const searxOrigin = (process.env.SEARXNG_ORIGIN || 'http://127.0.0.1:8080').replace(/\/$/, '');
	const ollama = await probeUrl(`${ollamaOrigin}/api/tags`);
	const searx = await probeUrl(`${searxOrigin}/`);
	const embedModel = process.env.RESEARCH_EMBED_MODEL || 'nomic-embed-text';
	let embedInstalled = false;
	if (ollama.ok) {
		try {
			const res = await fetch(`${ollamaOrigin}/api/tags`, { cache: 'no-store' });
			const json = (await res.json()) as { models?: Array<{ name?: string }> };
			const names = (json.models || []).map((m) => String(m.name || ''));
			embedInstalled = names.some((n) => n === embedModel || n.startsWith(`${embedModel}:`));
		} catch {
			/* ignore */
		}
	}
	let dataWritable = false;
	try {
		fs.accessSync(DATA_DIR, fs.constants.W_OK);
		dataWritable = true;
	} catch {
		dataWritable = false;
	}
	const profilesDb = path.join(DATA_DIR, 'profiles', 'profiles.sqlite');
	const knowledgeDir = path.join(DATA_DIR, 'knowledge');
	return [
		{
			id: 'data-writable',
			label: '.data/ writable',
			ok: dataWritable,
			detail: DATA_DIR,
		},
		{
			id: 'profiles',
			label: 'Profiles store',
			ok: true,
			detail: fs.existsSync(profilesDb)
				? 'SQLite present (auto-migrates on use)'
				: 'Empty — created on first profile write',
		},
		{
			id: 'knowledge',
			label: 'Knowledge store',
			ok: true,
			detail: fs.existsSync(knowledgeDir)
				? 'Directory present'
				: 'Empty — created on first ingest',
		},
		{
			id: 'ollama',
			label: 'Ollama reachable',
			ok: ollama.ok,
			detail: ollama.ok ? ollamaOrigin : ollama.error || 'Offline — install from ollama.com',
		},
		{
			id: 'embed',
			label: `Embed model (${embedModel})`,
			ok: embedInstalled,
			detail: embedInstalled ? 'Installed' : `Run: ollama pull ${embedModel}`,
		},
		{
			id: 'wikipedia-zim',
			label: 'Wikipedia ZIM',
			ok: wiki.anyZimPresent,
			detail: wiki.anyZimPresent
				? 'Present under .data/wikipedia/'
				: 'Not downloaded — pick a size below (mini recommended)',
			actionHref: '#wikipedia',
		},
		{
			id: 'kiwix',
			label: 'kiwix-serve',
			ok: wiki.kiwix.ok,
			detail: wiki.kiwix.ok
				? wiki.kiwix.origin
				: wiki.dockerAvailable
					? 'Docker OK — start after ZIM download (pnpm wikipedia:ensure)'
					: 'Docker missing — download still works; search needs Docker',
		},
		{
			id: 'searxng',
			label: 'SearXNG (optional)',
			ok: searx.ok,
			detail: searx.ok ? searxOrigin : 'Optional web search sidecar',
		},
		{
			id: 'news-feeds',
			label: 'News feed catalogs',
			ok: listNewsFeedCatalogs().length > 0,
			detail: `${listNewsFeedCatalogs().length} catalog(s) ready`,
		},
	];
}

export type SearchIndexingDoc = {
	id: string;
	title: string;
	approach: string;
	config: string[];
	codePath: string;
};

export const SEARCH_INDEXING_DOCS: SearchIndexingDoc[] = [
	{
		id: 'knowledge',
		title: 'Knowledge (RAG)',
		approach: 'SQLite FTS5 keyword search + cosine embedding retrieval, fused with reciprocal rank fusion (RRF).',
		config: ['RESEARCH_EMBED_MODEL', 'RESEARCH_RAG_AUTO', 'RESEARCH_RAG_TOP_K'],
		codePath: 'src/lib/research/knowledge/retrieve.ts',
	},
	{
		id: 'wikipedia',
		title: 'Wikipedia (offline)',
		approach: 'kiwix-serve /search?pattern=&format=xml (0-based start). Agent tool search_wikipedia.',
		config: ['KIWIX_SERVE_ORIGIN', 'RESEARCH_KIWIX_ORIGIN'],
		codePath: 'src/lib/research/wikipediaSearch.ts',
	},
	{
		id: 'profiles',
		title: 'Profiles',
		approach: 'SQLite list filters + name/alias/identifier search in the Profiles UI and search_profiles tool.',
		config: [],
		codePath: 'src/lib/research/profiles/store.ts',
	},
	{
		id: 'web',
		title: 'Web (SearXNG)',
		approach: 'Optional SearXNG meta-search sidecar for live web queries from the agent.',
		config: ['SEARXNG_ORIGIN'],
		codePath: 'src/lib/research/ (searx helpers / agent tools)',
	},
];

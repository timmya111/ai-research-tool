import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
	buildOllamaActiveProfiles,
	type OllamaActiveProfile,
	type OllamaActiveWorkItem,
} from '@/lib/research/ollamaActiveWork';
import {
	clearAllOllamaActivities as clearAllOllamaActivitiesStore,
	finishOllamaActivity as finishOllamaActivityStore,
	listOllamaInAppTasks,
	startOllamaActivity as startOllamaActivityStore,
	updateOllamaActivity as updateOllamaActivityStore,
} from '@/lib/research/ollamaActivityStore';
import type {
	OllamaActivitySnapshot,
	OllamaActivityTask,
	OllamaBackgroundWorkerStatus,
	OllamaGpuInfo,
	OllamaLoadedModel,
} from '@/lib/research/ollamaActivityTypes';
import { getLiveCrawlSnapshot } from '@/lib/research/liveCrawlLog';
import { getProfilesDbPath } from '@/lib/research/profiles/paths';

export type { OllamaActiveProfile, OllamaActiveWorkItem };

export { listOllamaInAppTasks };
export type {
	OllamaActivitySnapshot,
	OllamaActivityTask,
	OllamaBackgroundWorkerStatus,
	OllamaGpuInfo,
	OllamaLoadedModel,
};

export function startOllamaActivity(
	input: Parameters<typeof startOllamaActivityStore>[0],
): string {
	const id = startOllamaActivityStore(input);
	invalidateActivitySnapshotCache();
	return id;
}

export function updateOllamaActivity(
	id: string,
	patch: Parameters<typeof updateOllamaActivityStore>[1],
): void {
	updateOllamaActivityStore(id, patch);
	invalidateActivitySnapshotCache();
}

export function finishOllamaActivity(id: string): void {
	finishOllamaActivityStore(id);
	invalidateActivitySnapshotCache();
}

export function clearAllOllamaActivities(): number {
	const n = clearAllOllamaActivitiesStore();
	invalidateActivitySnapshotCache();
	return n;
}

/** Bumped by status-strip Stop so in-flight auto-research / chat can abort between stages. */
let researchStopGeneration = 0;
/**
 * Latched by Stop until the user explicitly starts Hydrate / enrich / fill-all.
 * Blocks mention-fanout peers and other background auto-research from starting after Stop
 * (generation alone is not enough — each new peer would capture the post-Stop generation).
 * Disk-backed so Next HMR / route reloads cannot clear a user Stop.
 */
let researchStopLatch = false;

function stopStatePath(): string {
	return path.join(os.tmpdir(), 'ai-research-ollama-monitors', 'global-research.stop.json');
}

function readPersistedStopState(): { generation: number; latched: boolean } {
	try {
		const file = stopStatePath();
		if (!fs.existsSync(file)) return { generation: 0, latched: false };
		const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as {
			generation?: unknown;
			latched?: unknown;
		};
		return {
			generation: Number(raw.generation) || 0,
			latched: raw.latched === true,
		};
	} catch {
		return { generation: 0, latched: false };
	}
}

function hydrateResearchStopStateFromDisk(): void {
	const s = readPersistedStopState();
	researchStopGeneration = Math.max(researchStopGeneration, s.generation);
	if (s.latched) researchStopLatch = true;
}

hydrateResearchStopStateFromDisk();

function persistResearchStopState(): void {
	try {
		const dir = path.dirname(stopStatePath());
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			stopStatePath(),
			JSON.stringify(
				{
					generation: researchStopGeneration,
					latched: researchStopLatch,
					at: new Date().toISOString(),
					reason: researchStopLatch ? 'Stopped by user' : 'cleared',
				},
				null,
				2,
			),
		);
	} catch {
		/* ignore */
	}
}

export function bumpResearchStopGeneration(): number {
	hydrateResearchStopStateFromDisk();
	researchStopGeneration += 1;
	researchStopLatch = true;
	persistResearchStopState();
	return researchStopGeneration;
}

/** Clear after an intentional Hydrate / enrich / fill-all start. */
export function clearResearchStopLatch(): void {
	researchStopLatch = false;
	persistResearchStopState();
}

export function isResearchStopLatched(): boolean {
	if (researchStopLatch) return true;
	// Survive HMR: disk stays latched until clearResearchStopLatch writes false.
	const s = readPersistedStopState();
	if (s.latched) {
		researchStopLatch = true;
		researchStopGeneration = Math.max(researchStopGeneration, s.generation);
		return true;
	}
	return false;
}

export function getResearchStopGeneration(): number {
	const s = readPersistedStopState();
	researchStopGeneration = Math.max(researchStopGeneration, s.generation);
	return researchStopGeneration;
}

/** True when Stop ran after `startedAtGeneration` was captured. */
export function isResearchStopGenerationStale(startedAtGeneration: number): boolean {
	return researchStopGeneration > startedAtGeneration;
}

export class ResearchStopAbortError extends Error {
	constructor(message = 'Stopped by user') {
		super(message);
		this.name = 'ResearchStopAbortError';
	}
}

function signalPid(pid: number, signal: NodeJS.Signals): boolean {
	if (!Number.isInteger(pid) || pid <= 1) return false;
	// Never signal our own process tree root by accident.
	if (pid === process.pid || pid === process.ppid) return false;
	try {
		process.kill(pid, signal);
		return true;
	} catch {
		return false;
	}
}

function markMonitorStopped(fileName: string): void {
	const fullPath = path.join(os.tmpdir(), 'ai-research-ollama-monitors', fileName);
	try {
		if (!fs.existsSync(fullPath)) return;
		const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Record<string, unknown>;
		fs.writeFileSync(
			fullPath,
			JSON.stringify(
				{
					...raw,
					state: 'stopped',
					currentStep: 'Stopped by user',
					currentItem: null,
					updatedAt: new Date().toISOString(),
				},
				null,
				2,
			),
		);
	} catch {
		/* ignore */
	}
}

function requestResearchFillAllStopFile(): void {
	try {
		const lrbt =
			process.env.LRBT || path.join(os.homedir(), '.grok/long-running-background-tasks');
		fs.mkdirSync(lrbt, { recursive: true });
		fs.writeFileSync(path.join(lrbt, 'research_fill_all.STOP'), new Date().toISOString());
		const statePath = path.join(lrbt, 'research_fill_all.state.json');
		let st: Record<string, unknown> = {};
		try {
			if (fs.existsSync(statePath)) {
				st = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Record<string, unknown>;
			}
		} catch {
			st = {};
		}
		fs.writeFileSync(
			statePath,
			JSON.stringify(
				{
					...st,
					state: 'stopped',
					stopRequested: true,
					finishedAt: new Date().toISOString(),
					updatedAt: new Date().toISOString(),
				},
				null,
				2,
			),
		);
	} catch {
		/* ignore */
	}
}

/**
 * Dismiss sticky profile `metadata.autoResearch` queued/running rows left after Stop
 * clears in-app tasks. Without this, ProfileResearchStatusChip keeps showing
 * "Step 0/6 · Queued — Hydrate continues in background" after Stop.
 */
export function dismissStickyAutoResearchOnStop(reason = 'stop-all-ollama-work'): number {
	try {
		// Dedicated short-lived handle — do not borrow the long-lived getProfilesDb() singleton
		// (avoid migrate/pragma side effects from the status-strip Stop path).
		const db = new DatabaseSync(getProfilesDbPath());
		db.exec('PRAGMA busy_timeout=60000');
		const now = new Date().toISOString();
		const result = db
			.prepare(
				`UPDATE profiles
         SET metadata_json = json_set(
           json_set(
             json_set(
               json_set(COALESCE(metadata_json, '{}'), '$.autoResearch.status', 'dismissed'),
               '$.autoResearch.error', NULL
             ),
             '$.autoResearch.dismissedAt', ?
           ),
           '$.autoResearch.dismissedReason', ?
         ),
         updated_at = datetime('now')
         WHERE json_extract(metadata_json, '$.autoResearch.status') IN ('queued', 'running')`,
			)
			.run(now, reason);
		const changes = Number(result?.changes || 0);
		try {
			db.close();
		} catch {
			/* ignore */
		}
		return changes;
	} catch (e) {
		console.error(
			'[ollamaActivity] dismissStickyAutoResearchOnStop failed',
			e instanceof Error ? e.message : String(e),
		);
		return 0;
	}
}

/**
 * Status-strip Stop: clear in-app tasks, write fill-all STOP, and SIGTERM/SIGKILL
 * alive worker PIDs from `/tmp/ai-research-ollama-monitors`.
 */
export function stopAllOllamaWork(): {
	ok: true;
	clearedTasks: number;
	signaledPids: number[];
	killedPids: number[];
	stopGeneration: number;
	dismissedAutoResearch: number;
} {
	requestResearchFillAllStopFile();
	const stopGeneration = bumpResearchStopGeneration(); // also latches until explicit R&F
	const clearedTasks = clearAllOllamaActivities();
	const dismissedAutoResearch = dismissStickyAutoResearchOnStop('stop-all-ollama-work');
	const workers = listBackgroundWorkers();
	const signaledPids: number[] = [];
	const killedPids: number[] = [];
	const self = new Set([process.pid, process.ppid].filter((n) => Number.isInteger(n) && n > 0));

	for (const w of workers) {
		const pid = typeof w.pid === 'number' ? w.pid : Number(w.pid);
		if (!w.alive || !Number.isInteger(pid) || pid <= 1 || self.has(pid)) continue;
		if (signalPid(pid, 'SIGTERM')) signaledPids.push(pid);
		const fileName =
			KNOWN_MONITORS.find((k) => k.id === w.id)?.fileName ||
			(w.id.endsWith('-ollama') || w.id.endsWith('_ollama') ? `${w.id}.json` : `${w.id}-ollama.json`);
		markMonitorStopped(fileName);
	}

	if (signaledPids.length > 0) {
		try {
			execFileSync('sleep', ['0.8'], { stdio: 'ignore' });
		} catch {
			/* ignore */
		}
		for (const pid of signaledPids) {
			if (!isPidAlive(pid)) continue;
			if (signalPid(pid, 'SIGKILL')) killedPids.push(pid);
		}
	}

	// Also try LRBT fill-all pidfile if the monitor was already cleared.
	try {
		const lrbt =
			process.env.LRBT || path.join(os.homedir(), '.grok/long-running-background-tasks');
		const pidfile = path.join(lrbt, 'research_fill_all.pid');
		if (fs.existsSync(pidfile)) {
			const pid = Number(fs.readFileSync(pidfile, 'utf8').trim());
			if (isPidAlive(pid) && !self.has(pid)) {
				if (!signaledPids.includes(pid) && signalPid(pid, 'SIGTERM')) signaledPids.push(pid);
				try {
					execFileSync('sleep', ['0.5'], { stdio: 'ignore' });
				} catch {
					/* ignore */
				}
				if (isPidAlive(pid) && signalPid(pid, 'SIGKILL') && !killedPids.includes(pid)) {
					killedPids.push(pid);
				}
			}
			try {
				fs.unlinkSync(pidfile);
			} catch {
				/* ignore */
			}
		}
	} catch {
		/* ignore */
	}

	markMonitorStopped('research-fill-all-ollama.json');

	// In-flight /api/chat generate keeps llama-server at 100% CPU after tasks clear.
	// Kill ollama-serve children named llama-server so Stop actually frees the host.
	for (const pid of listOllamaLlamaServerPids()) {
		if (self.has(pid)) continue;
		if (signalPid(pid, 'SIGTERM') && !signaledPids.includes(pid)) signaledPids.push(pid);
	}
	if (signaledPids.length > 0) {
		try {
			execFileSync('sleep', ['0.4'], { stdio: 'ignore' });
		} catch {
			/* ignore */
		}
		for (const pid of listOllamaLlamaServerPids()) {
			if (self.has(pid)) continue;
			if (isPidAlive(pid) && signalPid(pid, 'SIGKILL') && !killedPids.includes(pid)) {
				killedPids.push(pid);
			}
		}
	}

	invalidateActivitySnapshotCache();
	return { ok: true, clearedTasks, signaledPids, killedPids, stopGeneration, dismissedAutoResearch };
}

/** PIDs of llama-server runners parented by `ollama serve` (or matching the binary). */
function listOllamaLlamaServerPids(): number[] {
	const out = new Set<number>();
	try {
		const serveRaw = execFileSync('pgrep', ['-f', '/usr/local/bin/ollama serve'], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		}).trim();
		for (const line of serveRaw.split('\n')) {
			const servePid = Number(line.trim());
			if (!Number.isInteger(servePid) || servePid <= 1) continue;
			try {
				const kids = execFileSync('pgrep', ['-P', String(servePid)], {
					encoding: 'utf8',
					stdio: ['ignore', 'pipe', 'ignore'],
				}).trim();
				for (const k of kids.split('\n')) {
					const pid = Number(k.trim());
					if (!Number.isInteger(pid) || pid <= 1) continue;
					try {
						const cmd = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
						if (cmd === 'llama-server') out.add(pid);
					} catch {
						/* ignore */
					}
				}
			} catch {
				/* no children */
			}
		}
	} catch {
		/* no ollama serve */
	}
	try {
		const raw = execFileSync('pgrep', ['-x', 'llama-server'], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		}).trim();
		for (const line of raw.split('\n')) {
			const pid = Number(line.trim());
			if (Number.isInteger(pid) && pid > 1) out.add(pid);
		}
	} catch {
		/* none */
	}
	return [...out];
}

const execFileAsync = promisify(execFile);

/** Short TTL so concurrent status-bar polls share GPU/ps work (avoids nvidia-smi pile-ups). */
const SNAPSHOT_TTL_MS = 800;
/** Keep last good /api/ps when the probe times out, or when /api/ps flaps empty while VRAM still matches. */
const STALE_UNREACHABLE_KEEP_MS = 45_000;
let snapshotCache: { at: number; value: OllamaActivitySnapshot } | null = null;
let snapshotInFlight: Promise<OllamaActivitySnapshot> | null = null;
/** Expensive host probes only — in-app tasks/workers are always read fresh. */
let hostProbeCache: {
	at: number;
	/** Wall time of the last probe that returned a non-empty models list. */
	modelsFreshAt: number;
	ps: { reachable: boolean; models: OllamaLoadedModel[] };
	gpus: OllamaGpuInfo[];
} | null = null;
let hostProbeInFlight: Promise<{
	ps: { reachable: boolean; models: OllamaLoadedModel[] };
	gpus: OllamaGpuInfo[];
}> | null = null;

function filterUnexpiredModels(models: OllamaLoadedModel[], now = Date.now()): OllamaLoadedModel[] {
	return models.filter((m) => {
		if (!m.expiresAt) return true;
		const exp = Date.parse(m.expiresAt);
		// 5s grace for clock skew / unload race.
		return !Number.isFinite(exp) || exp > now - 5000;
	});
}

/** Drop retained models that cannot fit the live nvidia-smi used footprint. */
function modelsConsistentWithGpuUse(
	models: OllamaLoadedModel[],
	gpus: OllamaGpuInfo[],
): boolean {
	const claimed = models
		.map((m) => m.sizeVramGb)
		.filter((n): n is number => typeof n === 'number' && n > 0)
		.reduce((a, b) => a + b, 0);
	if (claimed < 2) return true;
	const usedKnown = gpus
		.map((g) => g.usedVramGb)
		.filter((n): n is number => typeof n === 'number');
	if (usedKnown.length === 0) return true;
	const used = usedKnown.reduce((a, b) => a + b, 0);
	// Resident weights should show well above idle display/driver use (~0.3–0.5GB here).
	return used >= Math.min(1.5, claimed * 0.35);
}

function invalidateActivitySnapshotCache(): void {
	snapshotCache = null;
}

function getActivityOllamaBaseUrl(): string {
	return String(process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
}

/** Catalog MiB when nvidia-smi cannot open a known laptop/desktop SKU. */
const KNOWN_GPU_VRAM_MIB: Array<{ match: RegExp; mib: number }> = [
	{ match: /RTX\s*3060\s*(Laptop|Mobile|Max-?Q)/i, mib: 6144 },
	{ match: /RTX\s*3070\s*(Laptop|Mobile|Max-?Q)/i, mib: 8192 },
	{ match: /RTX\s*3080\s*(Laptop|Mobile|Max-?Q)/i, mib: 16384 },
	{ match: /RTX\s*4050\s*(Laptop|Mobile)/i, mib: 6144 },
	{ match: /RTX\s*4060\s*(Laptop|Mobile)/i, mib: 8192 },
	{ match: /RTX\s*4070\s*(Laptop|Mobile)/i, mib: 8192 },
	{ match: /RTX\s*4080\s*(Laptop|Mobile)/i, mib: 12288 },
	{ match: /RTX\s*4090\s*(Laptop|Mobile)/i, mib: 16384 },
	{ match: /RTX\s*5060\s*Ti/i, mib: 16384 },
	{ match: /RTX\s*5060(?!\s*Ti)/i, mib: 8192 },
];

function mibToGb(mib: number): number {
	return Number((mib / 1024).toFixed(1));
}

function catalogVramMib(name: string): number | null {
	for (const row of KNOWN_GPU_VRAM_MIB) {
		if (row.match.test(name)) return row.mib;
	}
	return null;
}

function readProcNvidiaGpus(): Array<{ name: string; uuid: string | null; busId: string | null }> {
	const root = '/proc/driver/nvidia/gpus';
	const out: Array<{ name: string; uuid: string | null; busId: string | null }> = [];
	try {
		if (!fs.existsSync(root)) return out;
		for (const busId of fs.readdirSync(root)) {
			const infoPath = path.join(root, busId, 'information');
			if (!fs.existsSync(infoPath)) continue;
			const text = fs.readFileSync(infoPath, 'utf8');
			const name = (text.match(/Model:\s*(.+)/i)?.[1] || '').trim();
			const uuid = (text.match(/GPU UUID:\s*(GPU-[a-f0-9-]+)/i)?.[1] || '').trim() || null;
			if (!name) continue;
			out.push({ name, uuid, busId });
		}
	} catch {
		/* ignore */
	}
	return out;
}

type SmiGpuRow = {
	uuid: string | null;
	name: string;
	totalMib: number | null;
	usedMib: number | null;
	queryOk: boolean;
};

function parseNvidiaSmiCsv(raw: string): SmiGpuRow[] {
	return raw
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => {
			const parts = line.split(',').map((p) => p.trim());
			const uuid = parts[0] && parts[0].startsWith('GPU-') ? parts[0] : null;
			const name = parts[1] || 'NVIDIA GPU';
			const totalMib = Number(parts[2]);
			const usedMib = Number(parts[3]);
			return {
				uuid,
				name,
				totalMib: Number.isFinite(totalMib) ? totalMib : null,
				usedMib: Number.isFinite(usedMib) ? usedMib : null,
				queryOk: true,
			};
		});
}

async function readNvidiaSmiGpusAsync(): Promise<SmiGpuRow[]> {
	try {
		const { stdout } = await execFileAsync(
			'nvidia-smi',
			['--query-gpu=uuid,name,memory.total,memory.used', '--format=csv,noheader,nounits'],
			{ encoding: 'utf8', timeout: 1500, maxBuffer: 256 * 1024 },
		);
		return parseNvidiaSmiCsv(stdout);
	} catch {
		// Prefer /proc catalog merge over a second blocking nvidia-smi attempt.
		return [];
	}
}

function mergeGpuInventory(fromSmi: SmiGpuRow[]): OllamaGpuInfo[] {
	const fromProc = readProcNvidiaGpus();
	const byUuid = new Map<string, OllamaGpuInfo>();
	const byBus = new Map<string, OllamaGpuInfo>();

	const remember = (g: OllamaGpuInfo) => {
		if (g.uuid) byUuid.set(g.uuid, g);
		if (g.busId) byBus.set(g.busId, g);
	};

	for (const row of fromSmi) {
		remember({
			name: row.name,
			uuid: row.uuid,
			busId: null,
			totalVramGb: row.totalMib != null ? mibToGb(row.totalMib) : null,
			usedVramGb: row.usedMib != null ? mibToGb(row.usedMib) : null,
			queryOk: row.queryOk,
		});
	}

	for (const row of fromProc) {
		const existing =
			(row.uuid && byUuid.get(row.uuid)) || (row.busId && byBus.get(row.busId)) || null;
		if (existing) {
			existing.busId = existing.busId || row.busId;
			existing.uuid = existing.uuid || row.uuid;
			existing.name = existing.name || row.name;
			remember(existing);
			continue;
		}
		const catalog = catalogVramMib(row.name);
		remember({
			name: row.name,
			uuid: row.uuid,
			busId: row.busId,
			totalVramGb: catalog != null ? mibToGb(catalog) : null,
			usedVramGb: null,
			queryOk: false,
		});
	}

	const seen = new Set<OllamaGpuInfo>();
	const out: OllamaGpuInfo[] = [];
	for (const g of [...byUuid.values(), ...byBus.values()]) {
		if (seen.has(g)) continue;
		seen.add(g);
		out.push(g);
	}
	out.sort((a, b) => (a.busId || a.name).localeCompare(b.busId || b.name));
	return out;
}

/** Merge nvidia-smi + /proc so cards in a driver-error state still count toward total VRAM. */
export function listHostNvidiaGpus(): OllamaGpuInfo[] {
	try {
		const raw = execFileSync(
			'nvidia-smi',
			['--query-gpu=uuid,name,memory.total,memory.used', '--format=csv,noheader,nounits'],
			{ encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'pipe'] },
		);
		return mergeGpuInventory(parseNvidiaSmiCsv(raw));
	} catch {
		return mergeGpuInventory([]);
	}
}

async function listHostNvidiaGpusAsync(): Promise<OllamaGpuInfo[]> {
	const fromSmi = await readNvidiaSmiGpusAsync();
	return mergeGpuInventory(fromSmi);
}

function isPidAlive(pid: number | null | undefined): boolean {
	if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err: unknown) {
		const code = (err as { code?: string })?.code;
		return code === 'EPERM';
	}
}

const KNOWN_MONITORS: Array<{
	id: string;
	label: string;
	fileName: string;
	totalKey: string;
	itemKey: string;
	defaultStep: string;
}> = [
	{
		id: 'us-bridges-ollama',
		label: 'US Bridges Ollama Worker',
		fileName: 'us-bridges-ollama.json',
		totalKey: 'totalBridges',
		itemKey: 'lastBridge',
		defaultStep: 'Synthesizing U.S. bridge timeline & history via Ollama',
	},
	{
		id: 'us-bridges-fra-railroad-ollama',
		label: 'US Bridges FRA Railroad Worker',
		fileName: 'us-bridges-fra-railroad-ollama.json',
		totalKey: 'totalBridges',
		itemKey: 'lastBridge',
		defaultStep: 'Synthesizing FRA railroad bridge timeline via Ollama',
	},
	{
		id: 'us-dams-ollama',
		label: 'US Dams Ollama Worker',
		fileName: 'us-dams-ollama.json',
		totalKey: 'totalDams',
		itemKey: 'lastDam',
		defaultStep: 'Synthesizing U.S. dam timeline & history via Ollama',
	},
	{
		id: 'profile-hydrate-ollama',
		label: 'Profile Hydration Worker',
		fileName: 'profile-hydrate-ollama.json',
		totalKey: 'total',
		itemKey: 'lastProfile',
		defaultStep: 'Hydrating profile summaries via Ollama',
	},
	{
		id: 'thin-profiles-enrich-ollama',
		label: 'Thin Profiles Enrich',
		fileName: 'thin-profiles-enrich-ollama.json',
		totalKey: 'total',
		itemKey: 'lastProfile',
		defaultStep: 'Filling thin profiles (Wiki/BrokerCheck + Timeline)',
	},
	{
		id: 'research-fill-all-ollama',
		label: 'Hydrate All',
		fileName: 'research-fill-all-ollama.json',
		totalKey: 'total',
		itemKey: 'currentItem',
		defaultStep: 'Hydrate · OK banks → oil → RE → thin stubs',
	},
];

function humanizeMonitorId(id: string): string {
	return id
		.replace(/-ollama$/i, '')
		.split(/[-_]+/)
		.filter(Boolean)
		.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
		.join(' ');
}

function readMonitorFile(
	id: string,
	label: string,
	fileName: string,
	fields: { totalKey: string; itemKey: string; defaultStep: string },
): OllamaBackgroundWorkerStatus | null {
	// Read live worker heartbeats strictly from os.tmpdir() (outside the Next.js workspace
	// so Turbopack never watches or triggers HMR page reloads on high-frequency step updates).
	const fullPath = path.join(os.tmpdir(), 'ai-research-ollama-monitors', fileName);
	if (!fs.existsSync(fullPath)) return null;
	try {
		const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Record<string, unknown>;
		const pid = typeof raw.pid === 'number' ? raw.pid : Number(raw.pid) || null;
		const state = String(raw.state || 'unknown');
		const alive = isPidAlive(pid);
		const updatedAt = raw.updatedAt ? String(raw.updatedAt) : null;
		const currentItem =
			(raw[fields.itemKey] ? String(raw[fields.itemKey]) : null) ||
			(raw.lastBridge ? String(raw.lastBridge) : null) ||
			(raw.lastDam ? String(raw.lastDam) : null) ||
			(raw.lastProfile ? String(raw.lastProfile) : null) ||
			(raw.currentItem ? String(raw.currentItem) : null);
		const model = raw.currentModel
			? String(raw.currentModel)
			: raw.primaryModel
				? String(raw.primaryModel)
				: null;
		const step = raw.currentStep
			? String(raw.currentStep)
			: alive
				? fields.defaultStep
				: state === 'completed'
					? 'Completed'
					: 'Stopped';
		const total =
			Number(raw[fields.totalKey] || 0) ||
			Number(raw.totalBridges || 0) ||
			Number(raw.totalDams || 0) ||
			Number(raw.total || 0) ||
			Number(raw.totalProfiles || 0) ||
			0;
		return {
			id,
			label: raw.label ? String(raw.label) : label,
			alive,
			state: alive ? 'running' : state === 'running' ? 'stopped' : state,
			pid,
			model,
			step,
			currentItem,
			enrichedTotal: Number(raw.enrichedTotal || raw.done || raw.completed || 0),
			total,
			ratePerMin: typeof raw.ratePerMin === 'number' ? raw.ratePerMin : null,
			etaHours: typeof raw.etaHours === 'number' ? raw.etaHours : null,
			updatedAt,
		};
	} catch {
		return null;
	}
}

function listBackgroundWorkers(): OllamaBackgroundWorkerStatus[] {
	const dir = path.join(os.tmpdir(), 'ai-research-ollama-monitors');
	const seen = new Set<string>();
	const out: OllamaBackgroundWorkerStatus[] = [];

	for (const known of KNOWN_MONITORS) {
		const w = readMonitorFile(known.id, known.label, known.fileName, {
			totalKey: known.totalKey,
			itemKey: known.itemKey,
			defaultStep: known.defaultStep,
		});
		if (w) {
			seen.add(known.fileName);
			out.push(w);
		}
	}

	try {
		if (!fs.existsSync(dir)) return out;
		for (const name of fs.readdirSync(dir)) {
			if (!name.endsWith('-ollama.json') && !name.endsWith('_ollama.json')) continue;
			if (name === 'in-app-tasks.json') continue;
			if (seen.has(name)) continue;
			const id = name.replace(/\.json$/i, '');
			const w = readMonitorFile(id, `${humanizeMonitorId(id)} Worker`, name, {
				totalKey: 'total',
				itemKey: 'currentItem',
				defaultStep: 'Running Ollama worker',
			});
			if (w) out.push(w);
		}
	} catch {
		/* ignore */
	}

	return out;
}

const PROFILE_SLUG_RE =
	/^(person|firm|education|nonprofit|medical_hospital|government|region|structure|historic_event):.+/i;

function extractProfileSlugToken(raw: string | null | undefined): string | null {
	const text = String(raw || '').trim();
	if (!text) return null;
	if (PROFILE_SLUG_RE.test(text)) return text;
	for (const part of text.split(/[·|,;\s]+/)) {
		const tok = part.trim();
		if (PROFILE_SLUG_RE.test(tok)) return tok;
	}
	return null;
}

/**
 * Profile slugs currently represented on the Ollama status bar (in-app tasks +
 * alive workers). Used to prune zombie staging `running` rows so the pipeline
 * Running rail matches "N active".
 */
export function listLivePipelineTargetSlugs(): Set<string> {
	const out = new Set<string>();
	for (const task of listOllamaInAppTasks()) {
		const fromTarget = extractProfileSlugToken(task.targetSlug);
		if (fromTarget) out.add(fromTarget);
		const fromTitle = extractProfileSlugToken(task.title);
		if (fromTitle) out.add(fromTitle);
		const fromStep = extractProfileSlugToken(task.step);
		if (fromStep) out.add(fromStep);
	}
	for (const w of listBackgroundWorkers()) {
		if (!w.alive) continue;
		const fromItem = extractProfileSlugToken(w.currentItem);
		if (fromItem) out.add(fromItem);
		const fromStep = extractProfileSlugToken(w.step);
		if (fromStep) out.add(fromStep);
	}
	return out;
}

/** Distinct profiles currently processed — same set as status-bar "{n} active". */
export function listPipelineActiveItems(): OllamaActiveProfile[] {
	return buildOllamaActiveProfiles(listOllamaInAppTasks(), listBackgroundWorkers());
}

async function fetchOllamaPs(baseUrl: string): Promise<{ reachable: boolean; models: OllamaLoadedModel[] }> {
	try {
		// Keep this short so the status strip stays under the client abort budget even
		// when Ollama is mid-inference and /api/ps briefly stalls.
		const res = await fetch(`${baseUrl}/api/ps`, {
			signal: AbortSignal.timeout(2500),
			cache: 'no-store',
		});
		if (!res.ok) return { reachable: false, models: [] };
		const data = (await res.json()) as {
			models?: Array<{
				name?: string;
				model?: string;
				size_vram?: number;
				size?: number;
				context_length?: number;
				expires_at?: string;
				details?: { parameter_size?: string; quantization_level?: string };
			}>;
		};
		const models: OllamaLoadedModel[] = (Array.isArray(data?.models) ? data.models : []).map((m) => {
			const totalBytes = typeof m.size === 'number' && m.size > 0 ? m.size : null;
			const vramBytes =
				typeof m.size_vram === 'number' && m.size_vram > 0
					? m.size_vram
					: totalBytes;
			const systemBytes =
				totalBytes != null && typeof m.size_vram === 'number' && m.size_vram >= 0
					? Math.max(0, totalBytes - m.size_vram)
					: null;
			const gpuPercent =
				totalBytes != null && totalBytes > 0 && typeof m.size_vram === 'number'
					? Math.round((100 * Math.min(totalBytes, Math.max(0, m.size_vram))) / totalBytes)
					: vramBytes != null && totalBytes == null
						? 100
						: null;
			return {
				name: String(m.name || m.model || ''),
				parameterSize: m.details?.parameter_size ? String(m.details.parameter_size) : null,
				quantization: m.details?.quantization_level ? String(m.details.quantization_level) : null,
				sizeVramGb: typeof vramBytes === 'number' && vramBytes > 0 ? Number((vramBytes / 1e9).toFixed(1)) : null,
				sizeSystemGb:
					systemBytes != null && systemBytes > 0 ? Number((systemBytes / 1e9).toFixed(1)) : null,
				gpuPercent,
				contextLength: typeof m.context_length === 'number' ? m.context_length : null,
				expiresAt: m.expires_at ? String(m.expires_at) : null,
			};
		});
		return { reachable: true, models };
	} catch {
		return { reachable: false, models: [] };
	}
}

async function getHostProbes(baseUrl: string): Promise<{
	ps: { reachable: boolean; models: OllamaLoadedModel[] };
	gpus: OllamaGpuInfo[];
}> {
	const now = Date.now();
	if (hostProbeCache && now - hostProbeCache.at < SNAPSHOT_TTL_MS) {
		return { ps: hostProbeCache.ps, gpus: hostProbeCache.gpus };
	}
	if (hostProbeInFlight) return hostProbeInFlight;

	const stale = hostProbeCache;
	hostProbeInFlight = Promise.all([fetchOllamaPs(baseUrl), listHostNvidiaGpusAsync()])
		.then(([ps, gpus]) => {
			const probedAt = Date.now();
			const liveReachable = ps.reachable;
			const liveHadModels = ps.models.length > 0;
			// Mid-inference /api/ps often stalls or briefly returns models:[].
			// Keep the last non-empty list briefly so the strip does not flicker to Idle,
			// but expire retention so unload actually flips Ready → Idle.
			if (!liveReachable && stale?.ps?.reachable) {
				const age = probedAt - stale.at;
				if (age < STALE_UNREACHABLE_KEEP_MS) {
					const gpuView = gpus.length ? gpus : stale.gpus;
					const kept = filterUnexpiredModels(stale.ps.models, probedAt);
					if (kept.length > 0 && modelsConsistentWithGpuUse(kept, gpuView)) {
						ps = { ...stale.ps, models: kept };
					}
				}
			} else if (liveReachable && !liveHadModels && (stale?.ps?.models?.length || 0) > 0) {
				const age = probedAt - (stale!.modelsFreshAt || stale!.at);
				const gpuView = gpus.length ? gpus : stale!.gpus;
				const kept = filterUnexpiredModels(stale!.ps.models, probedAt);
				// Only retain when nvidia-smi still looks like the weights are resident.
				// That covers /api/ps empty flaps during load without freezing Idle→Resident
				// forever after unload (used VRAM drops → gpuOk false → clear).
				if (
					kept.length > 0 &&
					modelsConsistentWithGpuUse(kept, gpuView) &&
					age < STALE_UNREACHABLE_KEEP_MS
				) {
					ps = { ...ps, models: kept };
				}
			}
			if (gpus.length === 0 && stale?.gpus?.length) {
				gpus = stale.gpus;
			}
			// Only bump freshness when the live probe itself returned models — never when
			// we are papering over an empty/timeout response (that froze the strip on Resident).
			const modelsFreshAt =
				liveReachable && liveHadModels ? probedAt : (stale?.modelsFreshAt ?? probedAt);
			hostProbeCache = { at: probedAt, modelsFreshAt, ps, gpus };
			return { ps, gpus };
		})
		.finally(() => {
			hostProbeInFlight = null;
		});

	return hostProbeInFlight;
}

async function buildOllamaActivitySnapshot(): Promise<OllamaActivitySnapshot> {
	const baseUrl = getActivityOllamaBaseUrl();
	// Parallelize Ollama /api/ps with GPU inventory — sequential waits previously let
	// mid-inference /api/ps stalls push the whole route past the status bar's abort.
	// Host probes are TTL-cached; tasks/workers are always fresh so Active flips immediately.
	const { ps, gpus } = await getHostProbes(baseUrl);
	const inAppTasks = listOllamaInAppTasks();
	const workers = listBackgroundWorkers();

	const activeWork = inAppTasks.length > 0 || workers.some((w) => w.alive);
	const totalKnown = gpus.map((g) => g.totalVramGb).filter((n): n is number => n != null);
	const usedKnown = gpus.map((g) => g.usedVramGb).filter((n): n is number => n != null);

	return {
		ok: true,
		reachable: ps.reachable,
		activeWork,
		loadedModels: ps.models,
		inAppTasks,
		workers,
		gpus,
		totalVramGb: totalKnown.length > 0 ? Number(totalKnown.reduce((a, b) => a + b, 0).toFixed(1)) : null,
		usedVramGb: usedKnown.length > 0 ? Number(usedKnown.reduce((a, b) => a + b, 0).toFixed(1)) : null,
		crawlLog: getLiveCrawlSnapshot(),
		checkedAt: new Date().toISOString(),
	};
}

export async function getOllamaActivitySnapshot(): Promise<OllamaActivitySnapshot> {
	// Always rebuild the task/worker slice so Active flips on the next poll.
	// Expensive nvidia-smi + /api/ps work is shared via getHostProbes TTL.
	if (!snapshotInFlight) {
		snapshotInFlight = buildOllamaActivitySnapshot()
			.then((value) => {
				snapshotCache = { at: Date.now(), value };
				return value;
			})
			.finally(() => {
				snapshotInFlight = null;
			});
	}
	const value = await snapshotInFlight;
	// Always re-read tasks/workers after the shared probe. Comparing only counts
	// missed step text / updatedAt changes while a single Sync & Align task runs.
	const inAppTasks = listOllamaInAppTasks();
	const workers = listBackgroundWorkers();
	const activeWork = inAppTasks.length > 0 || workers.some((w) => w.alive);
	const taskSig = (tasks: typeof inAppTasks) =>
		tasks.map((t) => `${t.id}:${t.updatedAt}:${t.stepNumber}:${t.step}`).join('|');
	const workerSig = (list: typeof workers) =>
		list
			.filter((w) => w.alive)
			.map((w) => `${w.id}:${w.updatedAt}:${w.step}:${w.enrichedTotal}`)
			.join('|');
	if (
		activeWork === value.activeWork &&
		taskSig(inAppTasks) === taskSig(value.inAppTasks) &&
		workerSig(workers) === workerSig(value.workers)
	) {
		return { ...value, crawlLog: getLiveCrawlSnapshot() };
	}
	return {
		...value,
		inAppTasks,
		workers,
		activeWork,
		crawlLog: getLiveCrawlSnapshot(),
		checkedAt: new Date().toISOString(),
	};
}

/** Wrap a server-side Ollama call so the status strip shows Active work. */
export async function withOllamaActivity<T>(
	input: {
		kind: OllamaActivityTask['kind'];
		title: string;
		step: string;
		model?: string | null;
		targetSlug?: string | null;
	},
	fn: (activityId: string) => Promise<T>,
): Promise<T> {
	const id = startOllamaActivity({
		kind: input.kind,
		title: input.title,
		step: input.step,
		model: input.model ?? null,
		targetSlug: input.targetSlug ?? null,
	});
	invalidateActivitySnapshotCache();
	try {
		return await fn(id);
	} finally {
		finishOllamaActivity(id);
		invalidateActivitySnapshotCache();
	}
}

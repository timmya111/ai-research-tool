import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
	DEFAULT_RESEARCH_MODEL,
	ollamaTags,
} from '@/lib/research/ollama';
import {
	finishOllamaActivity,
	listOllamaInAppTasks,
	startOllamaActivity,
	updateOllamaActivity,
} from '@/lib/research/ollamaActivityStore';
import type {
	OllamaActivitySnapshot,
	OllamaActivityTask,
	OllamaBackgroundWorkerStatus,
	OllamaGpuStatus,
	OllamaLoadedModel,
} from '@/lib/research/ollamaActivityTypes';

export { finishOllamaActivity, listOllamaInAppTasks, startOllamaActivity, updateOllamaActivity };
export type {
	OllamaActivitySnapshot,
	OllamaActivityTask,
	OllamaBackgroundWorkerStatus,
	OllamaGpuStatus,
	OllamaLoadedModel,
};

function getActivityOllamaBaseUrl(): string {
	return String(process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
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

const execFileAsync = promisify(execFile);
const GIB = 1024 ** 3;

function bytesToGiB(bytes: number): number {
	return Number((bytes / GIB).toFixed(1));
}

let versionCache: { at: number; value: string | null } = { at: 0, value: null };
let gpuCache: { at: number; value: OllamaGpuStatus | null } = { at: 0, value: null };

function gpuTotalFromName(name: string | null): number | null {
	const n = String(name || '');
	if (/5060\s*Ti/i.test(n)) return 16;
	if (/5060/i.test(n)) return 8;
	if (/5070\s*Ti/i.test(n)) return 16;
	if (/4070\s*Ti\s*SUPER/i.test(n)) return 16;
	if (/4070\s*Ti/i.test(n)) return 12;
	if (/4080/i.test(n)) return 16;
	return null;
}

function readGpuFromProcfs(): OllamaGpuStatus | null {
	try {
		const root = '/proc/driver/nvidia/gpus';
		if (!fs.existsSync(root)) return null;
		for (const id of fs.readdirSync(root)) {
			const infoPath = path.join(root, id, 'information');
			if (!fs.existsSync(infoPath)) continue;
			const raw = fs.readFileSync(infoPath, 'utf8');
			const model = raw.match(/Model:\s*(.+)/)?.[1]?.trim() || null;
			if (!model) continue;
			const totalGb = gpuTotalFromName(model);
			return {
				name: model,
				totalGb,
				usedGb: null,
				freeGb: totalGb,
				utilPercent: null,
			};
		}
	} catch {
		/* ignore */
	}
	return null;
}

async function fetchGpuStatus(): Promise<OllamaGpuStatus | null> {
	if (Date.now() - gpuCache.at < 2500) return gpuCache.value;
	try {
		const { stdout } = await execFileAsync(
			'nvidia-smi',
			[
				'--query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu',
				'--format=csv,noheader,nounits',
			],
			{ timeout: 2000, windowsHide: true },
		);
		const line = String(stdout || '')
			.trim()
			.split('\n')
			.find((row) => row.trim() && !/no devices/i.test(row)) || '';
		if (line && !/no devices/i.test(line)) {
			const parts = line.split(',').map((s) => s.trim());
			const mibToGiB = (raw: string): number | null => {
				const n = Number(raw);
				if (!Number.isFinite(n) || n < 0) return null;
				return Number((n / 1024).toFixed(1));
			};
			const util = Number(parts[4]);
			const value: OllamaGpuStatus = {
				name: parts[0] || null,
				totalGb: mibToGiB(parts[1]),
				usedGb: mibToGiB(parts[2]),
				freeGb: mibToGiB(parts[3]),
				utilPercent: Number.isFinite(util) ? Math.round(util) : null,
			};
			gpuCache = { at: Date.now(), value };
			return value;
		}
	} catch {
		/* nvidia-smi missing or "No devices were found" */
	}
	const fromProc = readGpuFromProcfs();
	gpuCache = { at: Date.now(), value: fromProc };
	return fromProc;
}

async function fetchOllamaVersion(baseUrl: string): Promise<string | null> {
	if (Date.now() - versionCache.at < 60_000) return versionCache.value;
	try {
		const res = await fetch(`${baseUrl}/api/version`, {
			signal: AbortSignal.timeout(4000),
			cache: 'no-store',
		});
		if (!res.ok) return versionCache.value;
		const data = (await res.json()) as { version?: string };
		const value = data.version ? String(data.version) : null;
		versionCache = { at: Date.now(), value };
		return value;
	} catch {
		return versionCache.value;
	}
}

async function fetchOllamaPs(baseUrl: string): Promise<{ reachable: boolean; models: OllamaLoadedModel[] }> {
	try {
		// Longer timeout while Ollama is mid-inference — /api/ps can stall briefly under load.
		const res = await fetch(`${baseUrl}/api/ps`, {
			signal: AbortSignal.timeout(8000),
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
			const totalBytes = typeof m.size === 'number' && m.size > 0 ? m.size : 0;
			const vramBytes = typeof m.size_vram === 'number' && m.size_vram > 0 ? m.size_vram : 0;
			const ramBytes = Math.max(0, totalBytes - vramBytes);
			return {
				name: String(m.name || m.model || ''),
				parameterSize: m.details?.parameter_size ? String(m.details.parameter_size) : null,
				quantization: m.details?.quantization_level ? String(m.details.quantization_level) : null,
				sizeVramGb: vramBytes > 0 ? bytesToGiB(vramBytes) : 0,
				sizeSystemGb: ramBytes > 0 ? bytesToGiB(ramBytes) : 0,
				contextLength: typeof m.context_length === 'number' ? m.context_length : null,
				expiresAt: m.expires_at ? String(m.expires_at) : null,
			};
		});
		return { reachable: true, models };
	} catch {
		return { reachable: false, models: [] };
	}
}

function countManifestFiles(modelsRoot: string): number {
	const manifests = path.join(modelsRoot, 'manifests');
	if (!fs.existsSync(manifests)) return 0;
	let n = 0;
	const walk = (dir: string) => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const ent of entries) {
			const full = path.join(dir, ent.name);
			if (ent.isDirectory()) walk(full);
			else if (ent.isFile() && !ent.name.startsWith('.')) n += 1;
		}
	};
	walk(manifests);
	return n;
}

/** Best on-disk tag count; systemd ollama often misses ~/.ollama. */
function countLocalOllamaManifests(): number {
	const roots = [
		process.env.OLLAMA_MODELS,
		path.join(os.homedir(), '.ollama', 'models'),
		'/usr/share/ollama/.ollama/models',
	].filter((p): p is string => Boolean(p));
	let max = 0;
	const seen = new Set<string>();
	for (const root of roots) {
		const resolved = path.resolve(root);
		if (seen.has(resolved)) continue;
		seen.add(resolved);
		max = Math.max(max, countManifestFiles(resolved));
	}
	return max;
}

export async function getOllamaActivitySnapshot(): Promise<OllamaActivitySnapshot> {
	const baseUrl = getActivityOllamaBaseUrl();
	const [ps, tags, version, gpu] = await Promise.all([
		fetchOllamaPs(baseUrl),
		ollamaTags(baseUrl),
		fetchOllamaVersion(baseUrl),
		fetchGpuStatus(),
	]);
	const inAppTasks = listOllamaInAppTasks();
	const workers = listBackgroundWorkers();

	const activeWork = inAppTasks.length > 0 || workers.some((w) => w.alive);
	const ollamaVram = ps.models.reduce((sum, m) => sum + (m.sizeVramGb || 0), 0);
	let gpuOut = gpu;
	if (gpuOut && gpuOut.usedGb == null) {
		gpuOut = {
			...gpuOut,
			usedGb: ollamaVram,
			freeGb: gpuOut.totalGb != null ? Number((gpuOut.totalGb - ollamaVram).toFixed(1)) : gpuOut.freeGb,
		};
	}

	const daemonCount = tags.ok ? tags.models.length : 0;
	const diskInstalledCount = countLocalOllamaManifests();

	return {
		ok: true,
		reachable: ps.reachable,
		activeWork,
		loadedModels: ps.models,
		gpu: gpuOut,
		installedCount: daemonCount,
		diskInstalledCount,
		tagsError: tags.error || (!tags.ok ? 'tags probe failed' : null),
		defaultModel: DEFAULT_RESEARCH_MODEL,
		version,
		inAppTasks,
		workers,
		checkedAt: new Date().toISOString(),
	};
}

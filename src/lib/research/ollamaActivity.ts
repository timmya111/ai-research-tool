import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
	OllamaGpuInfo,
	OllamaLoadedModel,
} from '@/lib/research/ollamaActivityTypes';

export { finishOllamaActivity, listOllamaInAppTasks, startOllamaActivity, updateOllamaActivity };
export type {
	OllamaActivitySnapshot,
	OllamaActivityTask,
	OllamaBackgroundWorkerStatus,
	OllamaGpuInfo,
	OllamaLoadedModel,
};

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

function readNvidiaSmiGpus(): Array<{
	uuid: string | null;
	name: string;
	totalMib: number | null;
	usedMib: number | null;
	queryOk: boolean;
}> {
	try {
		const raw = execFileSync(
			'nvidia-smi',
			['--query-gpu=uuid,name,memory.total,memory.used', '--format=csv,noheader,nounits'],
			{ encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'pipe'] },
		);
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
	} catch {
		return [];
	}
}

/** Merge nvidia-smi + /proc so cards in a driver-error state still count toward total VRAM. */
export function listHostNvidiaGpus(): OllamaGpuInfo[] {
	const fromSmi = readNvidiaSmiGpus();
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
			const vramBytes = typeof m.size_vram === 'number' && m.size_vram > 0 ? m.size_vram : m.size;
			return {
				name: String(m.name || m.model || ''),
				parameterSize: m.details?.parameter_size ? String(m.details.parameter_size) : null,
				quantization: m.details?.quantization_level ? String(m.details.quantization_level) : null,
				sizeVramGb: typeof vramBytes === 'number' && vramBytes > 0 ? Number((vramBytes / 1e9).toFixed(1)) : null,
				contextLength: typeof m.context_length === 'number' ? m.context_length : null,
				expiresAt: m.expires_at ? String(m.expires_at) : null,
			};
		});
		return { reachable: true, models };
	} catch {
		return { reachable: false, models: [] };
	}
}

export async function getOllamaActivitySnapshot(): Promise<OllamaActivitySnapshot> {
	const baseUrl = getActivityOllamaBaseUrl();
	const ps = await fetchOllamaPs(baseUrl);
	const inAppTasks = listOllamaInAppTasks();
	const workers = listBackgroundWorkers();
	const gpus = listHostNvidiaGpus();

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
		checkedAt: new Date().toISOString(),
	};
}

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
	OllamaLoadedModel,
} from '@/lib/research/ollamaActivityTypes';

export { finishOllamaActivity, listOllamaInAppTasks, startOllamaActivity, updateOllamaActivity };
export type {
	OllamaActivitySnapshot,
	OllamaActivityTask,
	OllamaBackgroundWorkerStatus,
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
		const currentItem = raw[fields.itemKey] ? String(raw[fields.itemKey]) : null;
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
		return {
			id,
			label,
			alive,
			state: alive ? 'running' : state === 'running' ? 'stopped' : state,
			pid,
			model,
			step,
			currentItem,
			enrichedTotal: Number(raw.enrichedTotal || 0),
			total: Number(raw[fields.totalKey] || 0),
			ratePerMin: typeof raw.ratePerMin === 'number' ? raw.ratePerMin : null,
			etaHours: typeof raw.etaHours === 'number' ? raw.etaHours : null,
			updatedAt,
		};
	} catch {
		return null;
	}
}

async function fetchOllamaPs(baseUrl: string): Promise<{ reachable: boolean; models: OllamaLoadedModel[] }> {
	try {
		const res = await fetch(`${baseUrl}/api/ps`, {
			signal: AbortSignal.timeout(2000),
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
	const workers = [
		readMonitorFile('us-bridges-ollama', 'US Bridges Ollama Worker', 'us-bridges-ollama.json', {
			totalKey: 'totalBridges',
			itemKey: 'lastBridge',
			defaultStep: 'Synthesizing U.S. bridge timeline & history via Ollama',
		}),
		readMonitorFile('us-dams-ollama', 'US Dams Ollama Worker', 'us-dams-ollama.json', {
			totalKey: 'totalDams',
			itemKey: 'lastDam',
			defaultStep: 'Synthesizing U.S. dam timeline & history via Ollama',
		}),
	].filter((w): w is OllamaBackgroundWorkerStatus => Boolean(w));

	const activeWork = inAppTasks.length > 0 || workers.some((w) => w.alive);

	return {
		ok: true,
		reachable: ps.reachable,
		activeWork,
		loadedModels: ps.models,
		inAppTasks,
		workers,
		checkedAt: new Date().toISOString(),
	};
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OllamaActivityTask } from '@/lib/research/ollamaActivityTypes';

type GlobalActivityStore = {
	tasks: Map<string, OllamaActivityTask>;
};

const GLOBAL_KEY = '__aiResearchOllamaActivityV1';
const STALE_MS = 20 * 60 * 1000;

function monitorDir(): string {
	return path.join(os.tmpdir(), 'ai-research-ollama-monitors');
}

function tasksFilePath(): string {
	return path.join(monitorDir(), 'in-app-tasks.json');
}

function getStore(): GlobalActivityStore {
	const g = globalThis as unknown as Record<string, GlobalActivityStore | undefined>;
	if (!g[GLOBAL_KEY]) {
		g[GLOBAL_KEY] = { tasks: new Map() };
		hydrateFromDisk(g[GLOBAL_KEY]);
	}
	return g[GLOBAL_KEY]!;
}

function hydrateFromDisk(store: GlobalActivityStore): void {
	try {
		const fullPath = tasksFilePath();
		if (!fs.existsSync(fullPath)) return;
		const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as { tasks?: OllamaActivityTask[] };
		for (const task of Array.isArray(raw?.tasks) ? raw.tasks : []) {
			if (task?.id) store.tasks.set(task.id, task);
		}
	} catch {
		/* ignore corrupt/missing file */
	}
}

function pruneMap(tasks: Map<string, OllamaActivityTask>): void {
	const now = Date.now();
	for (const [id, task] of tasks.entries()) {
		const ts = Date.parse(task.updatedAt || task.startedAt);
		if (Number.isFinite(ts) && now - ts > STALE_MS) {
			tasks.delete(id);
		}
	}
}

function persistToDisk(store: GlobalActivityStore): void {
	// Synchronous write so a Sync & Align child process is visible to Next's
	// `/api/ollama/activity` poll on the next tick (async chains lagged the strip).
	try {
		const dir = monitorDir();
		fs.mkdirSync(dir, { recursive: true });
		const payload = {
			updatedAt: new Date().toISOString(),
			pid: process.pid,
			tasks: [...store.tasks.values()],
		};
		const fullPath = tasksFilePath();
		const tmp = `${fullPath}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
		fs.renameSync(tmp, fullPath);
	} catch {
		/* disk full / permission — keep in-memory */
	}
}

/**
 * Reconcile with disk so other Next workers' start/finish is visible.
 * Disk is authoritative for the task id set: finished tasks written elsewhere
 * must disappear here even if this isolate still holds them in memory.
 */
function mergeDiskTasks(store: GlobalActivityStore): void {
	try {
		const fullPath = tasksFilePath();
		if (!fs.existsSync(fullPath)) return;
		const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as {
			tasks?: OllamaActivityTask[];
			updatedAt?: string;
			pid?: number;
		};
		const now = Date.now();
		const diskTasks = Array.isArray(raw?.tasks) ? raw.tasks : [];
		const diskIds = new Set<string>();
		const diskPid = typeof raw.pid === 'number' ? raw.pid : null;
		const sameProcess = diskPid === process.pid;

		for (const task of diskTasks) {
			if (!task?.id) continue;
			const ts = Date.parse(task.updatedAt || task.startedAt);
			if (Number.isFinite(ts) && now - ts > STALE_MS) continue;
			diskIds.add(task.id);
			const local = store.tasks.get(task.id);
			if (!local || Date.parse(task.updatedAt) >= Date.parse(local.updatedAt)) {
				store.tasks.set(task.id, task);
			}
		}

		// Drop memory-only tasks that another process already finished on disk.
		// Same-process writers may be mid-flight before persist; keep those.
		if (!sameProcess) {
			for (const id of [...store.tasks.keys()]) {
				if (!diskIds.has(id)) store.tasks.delete(id);
			}
		}
	} catch {
		/* ignore */
	}
}

/** Prune stale in-app tasks (>20 min without update) in case an exception leaked. */
export function pruneStaleOllamaTasks(): void {
	const store = getStore();
	pruneMap(store.tasks);
}

export function startOllamaActivity(input: {
	id?: string;
	kind: OllamaActivityTask['kind'];
	title: string;
	step: string;
	stepNumber?: number | null;
	totalSteps?: number | null;
	model?: string | null;
	targetSlug?: string | null;
}): string {
	const store = getStore();
	mergeDiskTasks(store);
	pruneMap(store.tasks);
	const id = input.id || `${input.kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
	const now = new Date().toISOString();
	// Sync & Align is a singleton strip entry — drop leftovers from crashed/OOM runs.
	if (input.kind === 'profiles_sync' || input.kind === 'research_fill_all') {
		for (const [existingId, task] of [...store.tasks.entries()]) {
			if (task.kind === input.kind && existingId !== id) {
				store.tasks.delete(existingId);
			}
		}
	}
	store.tasks.set(id, {
		id,
		kind: input.kind,
		title: input.title,
		step: input.step,
		stepNumber: input.stepNumber ?? null,
		totalSteps: input.totalSteps ?? null,
		model: input.model ?? null,
		targetSlug: input.targetSlug ?? null,
		startedAt: now,
		updatedAt: now,
	});
	persistToDisk(store);
	return id;
}

export function updateOllamaActivity(
	id: string,
	patch: Partial<Pick<OllamaActivityTask, 'title' | 'step' | 'stepNumber' | 'totalSteps' | 'model' | 'targetSlug'>>,
): void {
	const store = getStore();
	mergeDiskTasks(store);
	const existing = store.tasks.get(id);
	if (!existing) return;
	store.tasks.set(id, {
		...existing,
		...patch,
		updatedAt: new Date().toISOString(),
	});
	persistToDisk(store);
}

export function finishOllamaActivity(id: string): void {
	const store = getStore();
	mergeDiskTasks(store);
	store.tasks.delete(id);
	persistToDisk(store);
}

/** Drop every in-app activity row (Stop on the status strip). */
export function clearAllOllamaActivities(): number {
	const store = getStore();
	mergeDiskTasks(store);
	const n = store.tasks.size;
	store.tasks.clear();
	persistToDisk(store);
	return n;
}

export function listOllamaInAppTasks(): OllamaActivityTask[] {
	const store = getStore();
	mergeDiskTasks(store);
	pruneMap(store.tasks);
	return [...store.tasks.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

import type { OllamaActivityTask } from '@/lib/research/ollamaActivityTypes';

type GlobalActivityStore = {
	tasks: Map<string, OllamaActivityTask>;
};

const GLOBAL_KEY = '__aiResearchOllamaActivityV1';

function getStore(): GlobalActivityStore {
	const g = globalThis as unknown as Record<string, GlobalActivityStore | undefined>;
	if (!g[GLOBAL_KEY]) {
		g[GLOBAL_KEY] = { tasks: new Map() };
	}
	return g[GLOBAL_KEY]!;
}

/** Prune stale in-app tasks (>20 min without update) in case an exception leaked. */
export function pruneStaleOllamaTasks(): void {
	const now = Date.now();
	const store = getStore();
	for (const [id, task] of store.tasks.entries()) {
		const ts = Date.parse(task.updatedAt || task.startedAt);
		if (Number.isFinite(ts) && now - ts > 20 * 60 * 1000) {
			store.tasks.delete(id);
		}
	}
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
	pruneStaleOllamaTasks();
	const id = input.id || `${input.kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
	const now = new Date().toISOString();
	getStore().tasks.set(id, {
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
	return id;
}

export function updateOllamaActivity(
	id: string,
	patch: Partial<Pick<OllamaActivityTask, 'title' | 'step' | 'stepNumber' | 'totalSteps' | 'model' | 'targetSlug'>>,
): void {
	const store = getStore();
	const existing = store.tasks.get(id);
	if (!existing) return;
	store.tasks.set(id, {
		...existing,
		...patch,
		updatedAt: new Date().toISOString(),
	});
}

export function finishOllamaActivity(id: string): void {
	getStore().tasks.delete(id);
}

export function listOllamaInAppTasks(): OllamaActivityTask[] {
	pruneStaleOllamaTasks();
	return [...getStore().tasks.values()].sort((a, b) =>
		b.updatedAt.localeCompare(a.updatedAt),
	);
}

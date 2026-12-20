import type {
	OllamaActivityTask,
	OllamaBackgroundWorkerStatus,
} from '@/lib/research/ollamaActivityTypes';
import { PROFILE_TYPES } from '@/lib/research/profiles/types';

/** One row = one live task or alive worker (before profile dedupe). */
export type OllamaActiveWorkItem = {
	key: string;
	source: 'task' | 'worker';
	kind: string;
	title: string;
	step: string | null;
	model: string | null;
	targetSlug: string | null;
	startedAt: string | null;
	/** e.g. "27/1,034,508" for batch workers */
	progress: string | null;
};

/** One profile currently being processed (status bar + pipeline Running). */
export type OllamaActiveProfile = {
	key: string;
	targetSlug: string;
	kinds: string[];
	title: string;
	step: string | null;
	model: string | null;
	startedAt: string | null;
	progress: string | null;
	sources: Array<'task' | 'worker'>;
	/** Underlying task/worker rows collapsed into this profile. */
	workCount: number;
};

function looksLikeProfileSlug(value: string | null | undefined): string | null {
	const raw = String(value || '').trim();
	if (!raw) return null;
	const colonIdx = raw.indexOf(':');
	if (colonIdx <= 0) return null;
	const type = raw.slice(0, colonIdx);
	const rest = raw.slice(colonIdx + 1).trim();
	if (!rest || !(PROFILE_TYPES as readonly string[]).includes(type)) return null;
	return raw;
}

function slugFromLooseText(raw: string | null | undefined): string | null {
	const text = String(raw || '').trim();
	if (!text) return null;
	const direct = looksLikeProfileSlug(text);
	if (direct) return direct;
	for (const part of text.split(/[·|,;]/)) {
		const hit = looksLikeProfileSlug(part.trim());
		if (hit) return hit;
	}
	return null;
}

/** Prefer spine research over fill-all / chat when picking the card headline. */
const KIND_RANK: Record<string, number> = {
	auto_research: 0,
	identity_verify: 1,
	research_fill_all: 2,
	timeline_sync: 3,
	profiles_sync: 4,
	ollama_call: 5,
	worker: 6,
	chat: 7,
};

function kindRank(kind: string): number {
	return KIND_RANK[kind] ?? 50;
}

/**
 * Flat live work rows (tasks + alive workers). Prefer
 * {@link buildOllamaActiveProfiles} for counts/UI.
 */
export function buildOllamaActiveWorkItems(
	inAppTasks: readonly OllamaActivityTask[],
	workers: readonly OllamaBackgroundWorkerStatus[],
): OllamaActiveWorkItem[] {
	const items: OllamaActiveWorkItem[] = [];

	for (const task of inAppTasks) {
		items.push({
			key: `task:${task.id}`,
			source: 'task',
			kind: String(task.kind || 'task'),
			title: String(task.title || task.kind || 'Active'),
			step: task.step ? String(task.step) : null,
			model: task.model ? String(task.model) : null,
			targetSlug:
				looksLikeProfileSlug(task.targetSlug) ||
				slugFromLooseText(task.step) ||
				slugFromLooseText(task.title),
			startedAt: task.startedAt ? String(task.startedAt) : null,
			progress:
				task.stepNumber != null && task.totalSteps != null
					? `${task.stepNumber}/${task.totalSteps}`
					: null,
		});
	}

	for (const w of workers) {
		if (!w.alive) continue;
		const progress =
			w.total > 0 ? `${w.enrichedTotal.toLocaleString()}/${w.total.toLocaleString()}` : null;
		items.push({
			key: `worker:${w.id}`,
			source: 'worker',
			kind: 'worker',
			title: String(w.label || w.id || 'Worker'),
			step: w.step ? String(w.step) : w.currentItem ? String(w.currentItem) : null,
			model: w.model ? String(w.model) : null,
			targetSlug:
				looksLikeProfileSlug(w.currentItem) ||
				slugFromLooseText(w.step) ||
				slugFromLooseText(w.currentItem),
			startedAt: null,
			progress,
		});
	}

	return items;
}

/**
 * Distinct profiles currently being processed. This is what "{n} active" means
 * on the Ollama strip and the pipeline Running rail.
 */
export function buildOllamaActiveProfiles(
	inAppTasks: readonly OllamaActivityTask[],
	workers: readonly OllamaBackgroundWorkerStatus[],
): OllamaActiveProfile[] {
	const bySlug = new Map<string, OllamaActiveWorkItem[]>();
	for (const item of buildOllamaActiveWorkItems(inAppTasks, workers)) {
		const slug = item.targetSlug;
		if (!slug) continue;
		const list = bySlug.get(slug) || [];
		list.push(item);
		bySlug.set(slug, list);
	}

	const profiles: OllamaActiveProfile[] = [];
	for (const [slug, list] of bySlug) {
		const ranked = [...list].sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
		const primary = ranked[0]!;
		const kinds = [...new Set(list.map((i) => i.kind))];
		const startedAts = list
			.map((i) => i.startedAt)
			.filter((s): s is string => Boolean(s))
			.sort();
		profiles.push({
			key: slug,
			targetSlug: slug,
			kinds,
			title: primary.title,
			step: primary.step,
			model: primary.model || ranked.find((i) => i.model)?.model || null,
			startedAt: startedAts[0] || null,
			progress: primary.progress || ranked.find((i) => i.progress)?.progress || null,
			sources: [...new Set(list.map((i) => i.source))],
			workCount: list.length,
		});
	}

	profiles.sort((a, b) => {
		const aStart = a.startedAt ? Date.parse(a.startedAt) : 0;
		const bStart = b.startedAt ? Date.parse(b.startedAt) : 0;
		return bStart - aStart;
	});
	return profiles;
}

export function countOllamaActiveProfiles(
	inAppTasks: readonly OllamaActivityTask[],
	workers: readonly OllamaBackgroundWorkerStatus[],
): number {
	return buildOllamaActiveProfiles(inAppTasks, workers).length;
}

/** @deprecated Use {@link countOllamaActiveProfiles}. */
export function countOllamaActiveWork(
	inAppTasks: readonly OllamaActivityTask[],
	workers: readonly OllamaBackgroundWorkerStatus[],
): number {
	return countOllamaActiveProfiles(inAppTasks, workers);
}

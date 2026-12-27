import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type LiveCrawlEventKind =
	| 'session'
	| 'searx'
	| 'pick'
	| 'fetch'
	| 'kept'
	| 'drop'
	| 'summary'
	| 'info';

export type LiveCrawlEvent = {
	id: string;
	at: string;
	kind: LiveCrawlEventKind;
	/** Short status line for the terminal. */
	text: string;
	profileSlug?: string | null;
	url?: string | null;
	title?: string | null;
	/** website | pdf | data_layer | searx | … */
	resourceKind?: string | null;
	/** Captured text preview when kept (or snippet when dropped). */
	capture?: string | null;
	/** Why a hit was dropped / filter reason. */
	reason?: string | null;
	done?: number | null;
	total?: number | null;
};

export type LiveCrawlSnapshot = {
	updatedAt: string;
	profileSlug: string | null;
	profileName: string | null;
	sessionStartedAt: string | null;
	events: LiveCrawlEvent[];
};

const MAX_EVENTS = 120;
const CAPTURE_CHARS = 220;
const GLOBAL_KEY = '__aiResearchLiveCrawlLogV1';

type Store = {
	profileSlug: string | null;
	profileName: string | null;
	sessionStartedAt: string | null;
	events: LiveCrawlEvent[];
	seq: number;
};

function monitorDir(): string {
	return path.join(os.tmpdir(), 'ai-research-ollama-monitors');
}

function logPath(): string {
	return path.join(monitorDir(), 'live-crawl.json');
}

function getStore(): Store {
	const g = globalThis as unknown as Record<string, Store | undefined>;
	if (!g[GLOBAL_KEY]) {
		g[GLOBAL_KEY] = {
			profileSlug: null,
			profileName: null,
			sessionStartedAt: null,
			events: [],
			seq: 0,
		};
		hydrate(g[GLOBAL_KEY]);
	}
	return g[GLOBAL_KEY]!;
}

function hydrate(store: Store): void {
	try {
		const full = logPath();
		if (!fs.existsSync(full)) return;
		const raw = JSON.parse(fs.readFileSync(full, 'utf8')) as LiveCrawlSnapshot & {
			seq?: number;
		};
		store.profileSlug = raw.profileSlug ?? null;
		store.profileName = raw.profileName ?? null;
		store.sessionStartedAt = raw.sessionStartedAt ?? null;
		store.events = Array.isArray(raw.events) ? raw.events.slice(-MAX_EVENTS) : [];
		store.seq = typeof raw.seq === 'number' ? raw.seq : store.events.length;
	} catch {
		/* ignore */
	}
}

function persist(store: Store): void {
	try {
		fs.mkdirSync(monitorDir(), { recursive: true });
		const payload: LiveCrawlSnapshot & { seq: number } = {
			updatedAt: new Date().toISOString(),
			profileSlug: store.profileSlug,
			profileName: store.profileName,
			sessionStartedAt: store.sessionStartedAt,
			events: store.events,
			seq: store.seq,
		};
		const full = logPath();
		const tmp = `${full}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
		fs.renameSync(tmp, full);
	} catch {
		/* disk / permission */
	}
}

function clip(s: string | null | undefined, n = CAPTURE_CHARS): string | null {
	const t = String(s || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!t) return null;
	return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

export function beginLiveCrawlSession(input: {
	profileSlug?: string | null;
	profileName?: string | null;
}): void {
	const store = getStore();
	store.profileSlug = input.profileSlug || null;
	store.profileName = input.profileName || null;
	store.sessionStartedAt = new Date().toISOString();
	store.events = [];
	store.seq = 0;
	appendLiveCrawlEvent({
		kind: 'session',
		text: `Crawl session · ${input.profileName || input.profileSlug || 'profile'}`,
		profileSlug: input.profileSlug,
	});
}

export function appendLiveCrawlEvent(input: {
	kind: LiveCrawlEventKind;
	text: string;
	profileSlug?: string | null;
	url?: string | null;
	title?: string | null;
	resourceKind?: string | null;
	capture?: string | null;
	reason?: string | null;
	done?: number | null;
	total?: number | null;
}): LiveCrawlEvent {
	const store = getStore();
	store.seq += 1;
	const event: LiveCrawlEvent = {
		id: `c${store.seq}`,
		at: new Date().toISOString(),
		kind: input.kind,
		text: String(input.text || '').slice(0, 240),
		profileSlug: input.profileSlug ?? store.profileSlug,
		url: input.url || null,
		title: clip(input.title, 120),
		resourceKind: input.resourceKind || null,
		capture: clip(input.capture),
		reason: clip(input.reason, 160),
		done: input.done ?? null,
		total: input.total ?? null,
	};
	store.events.push(event);
	if (store.events.length > MAX_EVENTS) {
		store.events = store.events.slice(store.events.length - MAX_EVENTS);
	}
	persist(store);
	return event;
}

export function getLiveCrawlSnapshot(): LiveCrawlSnapshot {
	const store = getStore();
	// Prefer disk only when it is strictly newer (by updatedAt / seq) — never let an
	// older seeded file clobber a live in-memory session for another profile.
	try {
		const full = logPath();
		if (fs.existsSync(full)) {
			const raw = JSON.parse(fs.readFileSync(full, 'utf8')) as LiveCrawlSnapshot & {
				seq?: number;
			};
			const diskSeq = typeof raw.seq === 'number' ? raw.seq : (raw.events?.length || 0);
			const diskAt = Date.parse(String(raw.updatedAt || '')) || 0;
			const memAt = store.events.length
				? Date.parse(store.events[store.events.length - 1]?.at || '') || 0
				: 0;
			const diskNewer =
				diskAt > memAt + 250 || (diskAt === memAt && diskSeq > store.seq);
			if (diskNewer && Array.isArray(raw.events)) {
				store.profileSlug = raw.profileSlug ?? null;
				store.profileName = raw.profileName ?? null;
				store.sessionStartedAt = raw.sessionStartedAt ?? null;
				store.events = raw.events.slice(-MAX_EVENTS);
				store.seq = Math.max(diskSeq, store.seq);
			}
		}
	} catch {
		/* ignore */
	}
	return {
		updatedAt: new Date().toISOString(),
		profileSlug: store.profileSlug,
		profileName: store.profileName,
		sessionStartedAt: store.sessionStartedAt,
		events: [...store.events],
	};
}

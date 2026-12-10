import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
	AlertItem,
	NotificationCondition,
	NotificationsStore,
	WatchRule,
} from '@/lib/research/notifications/types';

const STORE_FILE = path.join(process.cwd(), '.data', 'notifications', 'watch.json');
const MAX_INBOX = 200;

let cached: NotificationsStore | null = null;

function nowIso(): string {
	return new Date().toISOString();
}

function emptyStore(): NotificationsStore {
	const at = nowIso();
	return {
		updatedAt: at,
		rules: [
			{
				id: crypto.randomUUID(),
				title: 'Person CRD × enrich pulse',
				enabled: true,
				minMatch: 2,
				cooldownSec: 3600,
				createdAt: at,
				updatedAt: at,
				lastFiredAt: null,
				conditions: [
					{
						id: crypto.randomUUID(),
						kind: 'profile_has_id',
						expect: true,
						params: { scheme: 'finra_crd', profileType: 'person' },
					},
					{
						id: crypto.randomUUID(),
						kind: 'event_tag',
						expect: true,
						params: { tag: 'enrich' },
					},
				],
			},
			{
				id: crypto.randomUUID(),
				title: 'Shared CRD crossing (2+ profiles)',
				enabled: true,
				minMatch: 1,
				cooldownSec: 7200,
				createdAt: at,
				updatedAt: at,
				lastFiredAt: null,
				conditions: [
					{
						id: crypto.randomUUID(),
						kind: 'shared_identifier_crossing',
						expect: true,
						params: { scheme: 'finra_crd' },
					},
				],
			},
			{
				id: crypto.randomUUID(),
				title: 'Article keyword × named profile',
				enabled: false,
				minMatch: 2,
				cooldownSec: 1800,
				createdAt: at,
				updatedAt: at,
				lastFiredAt: null,
				conditions: [
					{
						id: crypto.randomUUID(),
						kind: 'article_mentions',
						expect: true,
						params: { query: 'acquisition' },
					},
					{
						id: crypto.randomUUID(),
						kind: 'profile_mentions',
						expect: true,
						params: { query: '' },
					},
				],
			},
		],
		inbox: [],
	};
}

function ensureDir(): void {
	fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
}

export function readNotificationsStore(): NotificationsStore {
	if (cached) return cached;
	try {
		if (!fs.existsSync(STORE_FILE)) {
			const seed = emptyStore();
			ensureDir();
			fs.writeFileSync(STORE_FILE, `${JSON.stringify(seed, null, 2)}\n`);
			cached = seed;
			return seed;
		}
		const raw = fs.readFileSync(STORE_FILE, 'utf8');
		const parsed = JSON.parse(raw) as NotificationsStore;
		cached = {
			updatedAt: parsed.updatedAt || nowIso(),
			rules: Array.isArray(parsed.rules) ? parsed.rules : [],
			inbox: Array.isArray(parsed.inbox) ? parsed.inbox : [],
		};
		return cached;
	} catch {
		const seed = emptyStore();
		cached = seed;
		return seed;
	}
}

export function writeNotificationsStore(store: NotificationsStore): NotificationsStore {
	ensureDir();
	const next: NotificationsStore = {
		...store,
		updatedAt: nowIso(),
		inbox: store.inbox.slice(0, MAX_INBOX),
	};
	fs.writeFileSync(STORE_FILE, `${JSON.stringify(next, null, 2)}\n`);
	cached = next;
	return next;
}

export function listWatchRules(): WatchRule[] {
	return readNotificationsStore().rules;
}

export function upsertWatchRule(
	input: Partial<WatchRule> & { title: string; conditions: NotificationCondition[] },
): WatchRule {
	const store = readNotificationsStore();
	const at = nowIso();
	const existingIdx = input.id ? store.rules.findIndex((r) => r.id === input.id) : -1;
	const base =
		existingIdx >= 0
			? store.rules[existingIdx]!
			: {
					id: crypto.randomUUID(),
					title: input.title,
					enabled: true,
					minMatch: 2,
					cooldownSec: 3600,
					createdAt: at,
					updatedAt: at,
					lastFiredAt: null,
					conditions: [],
				};
	const next: WatchRule = {
		...base,
		title: String(input.title || base.title).trim() || 'Untitled watch',
		enabled: input.enabled ?? base.enabled,
		minMatch: Math.max(1, Number(input.minMatch ?? base.minMatch) || 2),
		cooldownSec: Math.max(0, Number(input.cooldownSec ?? base.cooldownSec ?? 3600) || 0),
		conditions: Array.isArray(input.conditions) ? input.conditions : base.conditions,
		updatedAt: at,
		lastFiredAt: input.lastFiredAt !== undefined ? input.lastFiredAt : base.lastFiredAt,
	};
	const rules =
		existingIdx >= 0
			? store.rules.map((r, i) => (i === existingIdx ? next : r))
			: [next, ...store.rules];
	writeNotificationsStore({ ...store, rules });
	return next;
}

export function deleteWatchRule(id: string): boolean {
	const store = readNotificationsStore();
	const next = store.rules.filter((r) => r.id !== id);
	if (next.length === store.rules.length) return false;
	writeNotificationsStore({ ...store, rules: next });
	return true;
}

export function listInbox(opts?: { unreadOnly?: boolean; limit?: number }): AlertItem[] {
	const store = readNotificationsStore();
	let items = store.inbox;
	if (opts?.unreadOnly) items = items.filter((a) => !a.read);
	const limit = Math.min(MAX_INBOX, Math.max(1, opts?.limit ?? 50));
	return items.slice(0, limit);
}

export function pushAlert(alert: AlertItem): AlertItem {
	const store = readNotificationsStore();
	const inbox = [alert, ...store.inbox.filter((a) => a.id !== alert.id)].slice(0, MAX_INBOX);
	const rules = store.rules.map((r) =>
		r.id === alert.ruleId ? { ...r, lastFiredAt: alert.firedAt, updatedAt: alert.firedAt } : r,
	);
	writeNotificationsStore({ ...store, rules, inbox });
	return alert;
}

export function markAlertRead(id: string, read = true): AlertItem | null {
	const store = readNotificationsStore();
	let found: AlertItem | null = null;
	const inbox = store.inbox.map((a) => {
		if (a.id !== id) return a;
		found = { ...a, read };
		return found;
	});
	if (!found) return null;
	writeNotificationsStore({ ...store, inbox });
	return found;
}

export function markAllAlertsRead(): number {
	const store = readNotificationsStore();
	let n = 0;
	const inbox = store.inbox.map((a) => {
		if (a.read) return a;
		n += 1;
		return { ...a, read: true };
	});
	writeNotificationsStore({ ...store, inbox });
	return n;
}

export function clearInbox(): number {
	const store = readNotificationsStore();
	const n = store.inbox.length;
	writeNotificationsStore({ ...store, inbox: [] });
	return n;
}

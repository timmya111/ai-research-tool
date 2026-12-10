import crypto from 'node:crypto';
import {
	listWatchRules,
	pushAlert,
	readNotificationsStore,
} from '@/lib/research/notifications/store';
import type {
	AlertEvidence,
	AlertItem,
	NotificationCondition,
	NotificationEvent,
	WatchRule,
} from '@/lib/research/notifications/types';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getProfileDetail } from '@/lib/research/profiles/store';

function includesCI(hay: string, needle: string): boolean {
	const n = String(needle || '').trim().toLowerCase();
	if (!n) return false;
	return String(hay || '').toLowerCase().includes(n);
}

function cooldownOk(rule: WatchRule, nowMs: number): boolean {
	const cool = Math.max(0, Number(rule.cooldownSec ?? 3600) || 0);
	if (!cool || !rule.lastFiredAt) return true;
	const last = Date.parse(rule.lastFiredAt);
	if (!Number.isFinite(last)) return true;
	return nowMs - last >= cool * 1000;
}

function evalCondition(
	cond: NotificationCondition,
	event: NotificationEvent,
	ctx: {
		profileDetail: ReturnType<typeof getProfileDetail> | null;
		sharedCrossing: { ok: boolean; detail: string };
	},
): { matched: boolean; detail: string } {
	const p = cond.params || {};
	const profile = ctx.profileDetail?.profile;
	const identifiers = ctx.profileDetail?.identifiers || [];
	const aliases = ctx.profileDetail?.aliases || [];
	const timeline = ctx.profileDetail?.recentTimeline || [];

	let holds = false;
	let detail = '';

	switch (cond.kind) {
		case 'event_tag': {
			const tag = String(p.tag || '').trim().toLowerCase();
			const tags = (event.tags || []).map((t) => String(t).toLowerCase());
			holds = Boolean(tag) && tags.includes(tag);
			detail = holds ? `event has tag “${tag}”` : `event missing tag “${tag || '(empty)'}”`;
			break;
		}
		case 'article_mentions': {
			const q = String(p.query || '').trim();
			const text = `${event.title || ''} ${event.text || ''}`;
			holds = Boolean(q) && includesCI(text, q);
			detail = holds
				? `article/ingest text mentions “${q}”`
				: q
					? `no article mention of “${q}”`
					: 'article query empty';
			break;
		}
		case 'profile_mentions': {
			const q = String(p.query || event.profileName || '').trim();
			const blob = [
				profile?.name,
				profile?.slug,
				event.profileName,
				event.profileSlug,
				...aliases.map((a) => a.alias),
			]
				.filter(Boolean)
				.join(' ');
			holds = Boolean(q) && includesCI(blob, q);
			detail = holds
				? `profile mentions “${q}”`
				: q
					? `profile does not mention “${q}”`
					: 'profile mention query empty';
			break;
		}
		case 'profile_type': {
			const want = String(p.profileType || p.type || '').trim().toLowerCase();
			const got = String(profile?.profileType || event.profileType || '')
				.trim()
				.toLowerCase();
			holds = Boolean(want) && got === want;
			detail = holds ? `profile type is ${got}` : `profile type is ${got || 'unknown'} (want ${want || '—'})`;
			break;
		}
		case 'profile_has_id': {
			const scheme = String(p.scheme || '').trim().toLowerCase();
			const value = String(p.value || '').trim();
			const typeFilter = String(p.profileType || '').trim().toLowerCase();
			const typeOk =
				!typeFilter ||
				String(profile?.profileType || event.profileType || '')
					.trim()
					.toLowerCase() === typeFilter;
			const hit = identifiers.find((id) => {
				if (String(id.scheme || '').toLowerCase() !== scheme) return false;
				if (!value) return true;
				return (
					String(id.value || '').replace(/\D/g, '') === value.replace(/\D/g, '') ||
					String(id.normalizedValue || '').toLowerCase() === value.toLowerCase() ||
					String(id.value || '').toLowerCase() === value.toLowerCase()
				);
			});
			holds = Boolean(scheme) && typeOk && Boolean(hit);
			detail = holds
				? `has ${scheme}${value ? `=${value}` : ''}${typeFilter ? ` (${typeFilter})` : ''}`
				: `missing ${scheme || 'id'}${typeFilter ? ` on ${typeFilter}` : ''}`;
			break;
		}
		case 'profile_status_text': {
			const q = String(p.query || '').trim();
			const blob = [
				profile?.summary,
				...timeline.map((t) => `${t.title || ''} ${t.summary || ''}`),
				event.text,
			]
				.filter(Boolean)
				.join('\n');
			holds = Boolean(q) && includesCI(blob, q);
			detail = holds
				? `status/timeline mentions “${q}”`
				: q
					? `no status/timeline hit for “${q}”`
					: 'status query empty';
			break;
		}
		case 'shared_identifier_crossing': {
			holds = ctx.sharedCrossing.ok;
			detail = ctx.sharedCrossing.detail;
			break;
		}
		default:
			holds = false;
			detail = `unknown condition ${String((cond as { kind?: string }).kind)}`;
	}

	const matched = cond.expect ? holds : !holds;
	if (!cond.expect) {
		detail = matched ? `expected false · ${detail}` : `still true · ${detail}`;
	}
	return { matched, detail };
}

function findSharedIdentifierCrossing(scheme: string, valueHint?: string): {
	ok: boolean;
	detail: string;
	hrefs: string[];
} {
	const sch = String(scheme || '').trim().toLowerCase();
	if (!sch) return { ok: false, detail: 'shared ID scheme empty', hrefs: [] };
	try {
		const db = getProfilesDb();
		const rows = db
			.prepare(
				`SELECT pi.normalized_value AS nv, pi.value AS value,
                GROUP_CONCAT(p.id, '||') AS ids,
                GROUP_CONCAT(p.slug, '||') AS slugs,
                COUNT(DISTINCT p.id) AS n
         FROM profile_identifiers pi
         JOIN profiles p ON p.id = pi.profile_id
         WHERE lower(pi.scheme) = ?
           AND (? = '' OR pi.normalized_value = ? OR lower(pi.value) = lower(?))
         GROUP BY pi.normalized_value
         HAVING n >= 2
         ORDER BY n DESC
         LIMIT 5`,
			)
			.all(sch, valueHint || '', valueHint || '', valueHint || '') as Array<{
			nv?: string;
			value?: string;
			ids?: string;
			slugs?: string;
			n?: number;
		}>;
		if (!rows.length) {
			return { ok: false, detail: `no ${sch} shared across 2+ profiles`, hrefs: [] };
		}
		const top = rows[0]!;
		const slugs = String(top.slugs || '')
			.split('||')
			.filter(Boolean)
			.slice(0, 4);
		const hrefs = slugs.map((s) => `/profiles?profile=${encodeURIComponent(s)}`);
		return {
			ok: true,
			detail: `${sch}=${top.value || top.nv} on ${top.n} profiles (${slugs.join(', ')})`,
			hrefs,
		};
	} catch (err) {
		return {
			ok: false,
			detail: `shared-id probe failed: ${err instanceof Error ? err.message : String(err)}`,
			hrefs: [],
		};
	}
}

export type EvaluateResult = {
	ok: true;
	checkedAt: string;
	rulesChecked: number;
	fired: AlertItem[];
	skippedCooldown: number;
};

/**
 * Evaluate enabled watch rules against an organic event
 * (profile enrich, article ingest, manual test, …).
 */
export function evaluateNotificationEvent(event: NotificationEvent): EvaluateResult {
	const now = new Date();
	const nowMs = now.getTime();
	const checkedAt = now.toISOString();
	const rules = listWatchRules().filter((r) => r.enabled);
	const fired: AlertItem[] = [];
	let skippedCooldown = 0;

	const profileKey = event.profileId || event.profileSlug || '';
	let profileDetail: ReturnType<typeof getProfileDetail> | null = null;
	if (profileKey) {
		try {
			profileDetail = getProfileDetail(profileKey);
		} catch {
			profileDetail = null;
		}
	}

	for (const rule of rules) {
		if (!cooldownOk(rule, nowMs)) {
			skippedCooldown += 1;
			continue;
		}
		const minMatch = Math.max(1, Number(rule.minMatch) || 2);
		const evidence: AlertEvidence[] = [];
		let matchCount = 0;
		const hrefs: string[] = [];

		if (profileDetail?.profile?.slug) {
			hrefs.push(`/profiles?profile=${encodeURIComponent(profileDetail.profile.slug)}`);
		}

		for (const cond of rule.conditions) {
			const scheme =
				cond.kind === 'shared_identifier_crossing'
					? String(cond.params.scheme || 'finra_crd')
					: '';
			const crossing =
				cond.kind === 'shared_identifier_crossing'
					? findSharedIdentifierCrossing(scheme, cond.params.value)
					: { ok: false, detail: '', hrefs: [] as string[] };
			if (crossing.hrefs.length) hrefs.push(...crossing.hrefs);

			const { matched, detail } = evalCondition(cond, event, {
				profileDetail,
				sharedCrossing: crossing,
			});
			evidence.push({
				conditionId: cond.id,
				kind: cond.kind,
				matched,
				detail,
			});
			if (matched) matchCount += 1;
		}

		if (matchCount < minMatch) continue;

		const summary = `${rule.title}: ${matchCount}/${rule.conditions.length} conditions matched (need ${minMatch}).`;
		const alert: AlertItem = {
			id: crypto.randomUUID(),
			ruleId: rule.id,
			ruleTitle: rule.title,
			firedAt: checkedAt,
			summary,
			evidence,
			read: false,
			hrefs: [...new Set(hrefs)].slice(0, 8),
			trigger: event.type,
		};
		pushAlert(alert);
		fired.push(alert);
	}

	return {
		ok: true,
		checkedAt,
		rulesChecked: rules.length,
		fired,
		skippedCooldown,
	};
}

/** Best-effort fire-and-forget from enrich / ingest paths. */
export function evaluateNotificationEventSafe(event: NotificationEvent): void {
	try {
		evaluateNotificationEvent(event);
	} catch (err) {
		console.warn(
			'[notifications] evaluate failed',
			err instanceof Error ? err.message : String(err),
		);
	}
}

export function getNotificationsSnapshot() {
	const store = readNotificationsStore();
	const unread = store.inbox.filter((a) => !a.read).length;
	return {
		updatedAt: store.updatedAt,
		ruleCount: store.rules.length,
		enabledRuleCount: store.rules.filter((r) => r.enabled).length,
		inboxCount: store.inbox.length,
		unreadCount: unread,
		rules: store.rules,
		inbox: store.inbox.slice(0, 50),
	};
}

import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import {
	deleteWatchRule,
	listWatchRules,
	upsertWatchRule,
} from '@/lib/research/notifications/store';
import type {
	NotificationCondition,
	NotificationConditionKind,
} from '@/lib/research/notifications/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const KINDS = new Set<NotificationConditionKind>([
	'profile_mentions',
	'profile_has_id',
	'profile_type',
	'profile_status_text',
	'article_mentions',
	'shared_identifier_crossing',
	'event_tag',
]);

function normalizeConditions(raw: unknown): NotificationCondition[] {
	if (!Array.isArray(raw)) return [];
	const out: NotificationCondition[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object') continue;
		const obj = item as Record<string, unknown>;
		const kind = String(obj.kind || '').trim() as NotificationConditionKind;
		if (!KINDS.has(kind)) continue;
		const params: Record<string, string> = {};
		if (obj.params && typeof obj.params === 'object') {
			for (const [k, v] of Object.entries(obj.params as Record<string, unknown>)) {
				params[k] = String(v ?? '');
			}
		}
		out.push({
			id: String(obj.id || crypto.randomUUID()),
			kind,
			expect: obj.expect === false ? false : true,
			params,
		});
	}
	return out;
}

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;
	return NextResponse.json({ ok: true, rules: listWatchRules() });
}

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;
	try {
		const body = (await request.json()) as Record<string, unknown>;
		const title = String(body.title || '').trim();
		const conditions = normalizeConditions(body.conditions);
		if (!title) {
			return NextResponse.json({ ok: false, error: 'title required' }, { status: 400 });
		}
		if (conditions.length < 1) {
			return NextResponse.json(
				{ ok: false, error: 'at least one condition required' },
				{ status: 400 },
			);
		}
		const rule = upsertWatchRule({
			id: body.id ? String(body.id) : undefined,
			title,
			enabled: body.enabled !== false,
			minMatch: Number(body.minMatch) || 2,
			cooldownSec: body.cooldownSec != null ? Number(body.cooldownSec) : undefined,
			conditions,
		});
		return NextResponse.json({ ok: true, rule });
	} catch (err: unknown) {
		return NextResponse.json(
			{ ok: false, error: err instanceof Error ? err.message : String(err) },
			{ status: 500 },
		);
	}
}

export async function DELETE(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;
	try {
		const url = new URL(request.url);
		const id = String(url.searchParams.get('id') || '').trim();
		if (!id) {
			return NextResponse.json({ ok: false, error: 'id required' }, { status: 400 });
		}
		const ok = deleteWatchRule(id);
		return NextResponse.json({ ok, deleted: ok });
	} catch (err: unknown) {
		return NextResponse.json(
			{ ok: false, error: err instanceof Error ? err.message : String(err) },
			{ status: 500 },
		);
	}
}

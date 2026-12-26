import { NextResponse } from 'next/server';
import {
	decompressRedisPayload,
	getFinraRedis,
	isFinraRedisEnabled,
	validateFirmRedisAgainstLiveApis,
	validateIndividualRedisAgainstLiveApis,
} from '@/lib/research/finraRedis';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const PREFIXES = [
	'finra:firm:',
	'finra:individual:',
	'sec:firm:',
	'sec:individual:',
	'firm-connections:',
] as const;

function normalizeCrd(raw: unknown): string {
	return String(raw || '')
		.trim()
		.replace(/^CRD[#:\s]*/i, '')
		.replace(/[^\d]/g, '');
}

async function countPrefix(match: string): Promise<number> {
	const r = getFinraRedis();
	if (!r) return 0;
	if (r.status !== 'ready') await r.connect().catch(() => undefined);
	let cursor = '0';
	let count = 0;
	do {
		const [next, keys] = await r.scan(cursor, 'MATCH', match, 'COUNT', 1000);
		cursor = String(next);
		count += keys.length;
	} while (cursor !== '0');
	return count;
}

async function scanKeys(match: string, limit = 40): Promise<string[]> {
	const r = getFinraRedis();
	if (!r) return [];
	if (r.status !== 'ready') await r.connect().catch(() => undefined);
	let cursor = '0';
	const out: string[] = [];
	do {
		const [next, keys] = await r.scan(cursor, 'MATCH', match, 'COUNT', 200);
		cursor = String(next);
		for (const k of keys) {
			out.push(k);
			if (out.length >= limit) return out;
		}
	} while (cursor !== '0');
	return out;
}

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const url = new URL(request.url);
	const action = String(url.searchParams.get('action') || 'stats').trim();

	try {
		if (!isFinraRedisEnabled()) {
			return NextResponse.json(
				{ ok: false, error: 'FINRA Redis disabled (FINRA_REDIS=0)' },
				{ status: 503 },
			);
		}
		const r = getFinraRedis();
		if (!r) {
			return NextResponse.json({ ok: false, error: 'Redis client unavailable' }, { status: 503 });
		}
		if (r.status !== 'ready') await r.connect().catch(() => undefined);

		if (action === 'get') {
			const key = String(url.searchParams.get('key') || '').trim();
			if (!key || key.length > 200) {
				return NextResponse.json({ ok: false, error: 'Pass key=' }, { status: 400 });
			}
			const raw = await r.get(key);
			if (raw == null) {
				return NextResponse.json({ ok: true, found: false, key }, { headers: { 'Cache-Control': 'no-store' } });
			}
			const compressed = typeof raw === 'string' && raw.startsWith('br:');
			let parsed: unknown = null;
			let text = '';
			try {
				text = decompressRedisPayload(String(raw));
				parsed = JSON.parse(text);
			} catch {
				text = String(raw).slice(0, 20_000);
			}
			return NextResponse.json(
				{
					ok: true,
					found: true,
					key,
					compressed,
					bytes: Buffer.byteLength(String(raw)),
					ttl: await r.ttl(key),
					parsed,
					preview: text.slice(0, 12_000),
				},
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		if (action === 'scan') {
			const match = String(url.searchParams.get('match') || 'finra:*').trim() || 'finra:*';
			const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 40) || 40));
			const keys = await scanKeys(match, limit);
			return NextResponse.json(
				{ ok: true, match, limit, keys, count: keys.length },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		if (action === 'crd') {
			const crd = normalizeCrd(url.searchParams.get('crd'));
			const kind = String(url.searchParams.get('kind') || 'individual').trim() === 'firm' ? 'firm' : 'individual';
			if (!crd) {
				return NextResponse.json({ ok: false, error: 'Pass crd=' }, { status: 400 });
			}
			const keys = [
				`finra:${kind}:${crd}`,
				`sec:${kind}:${crd}`,
				...(kind === 'firm' ? [`firm-connections:firm:${crd}`] : []),
			];
			const present: Record<string, boolean> = {};
			for (const k of keys) present[k] = Boolean(await r.exists(k));
			return NextResponse.json(
				{ ok: true, crd, kind, keys: present },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		// stats (default)
		const dbsize = await r.dbsize();
		const info = await r.info('memory');
		const usedMatch = /used_memory_human:(\S+)/.exec(info);
		const maxMatch = /maxmemory_human:(\S+)/.exec(info);
		const prefixes: Record<string, number> = {};
		for (const p of PREFIXES) {
			prefixes[p.replace(/:$/, '')] = await countPrefix(`${p}*`);
		}
		return NextResponse.json(
			{
				ok: true,
				enabled: true,
				url: process.env.FINRA_REDIS_URL || process.env.REDIS_URL || 'redis://127.0.0.1:6379',
				dbsize,
				usedMemory: usedMatch?.[1] || null,
				maxMemory: maxMatch?.[1] || null,
				prefixes,
				note: 'Rebuildable BrokerCheck/AdviserInfo cache — SoR identity stays in SQLite profile_identifiers',
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	try {
		let body: Record<string, unknown> = {};
		try {
			body = (await request.json()) as Record<string, unknown>;
		} catch {
			/* optional */
		}
		const firmCrd = normalizeCrd(body.firmCrd);
		const individualCrd = normalizeCrd(body.individualCrd);
		if (firmCrd && individualCrd && firmCrd === individualCrd) {
			return NextResponse.json(
				{ ok: false, error: 'Pass firmCrd or individualCrd, not both with the same value' },
				{ status: 400 },
			);
		}
		if (firmCrd) {
			const validation = await validateFirmRedisAgainstLiveApis(firmCrd);
			return NextResponse.json({ ok: validation.ok, validation }, { headers: { 'Cache-Control': 'no-store' } });
		}
		if (individualCrd) {
			const validation = await validateIndividualRedisAgainstLiveApis(individualCrd);
			return NextResponse.json({ ok: validation.ok, validation }, { headers: { 'Cache-Control': 'no-store' } });
		}
		return NextResponse.json(
			{ ok: false, error: 'Pass firmCrd or individualCrd to live-fill Redis' },
			{ status: 400 },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

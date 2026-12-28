import { NextResponse } from 'next/server';
import {
	getMergedFirmFromRedis,
	getMergedIndividualFromRedis,
	validateFirmRedisAgainstLiveApis,
	validateIndividualRedisAgainstLiveApis,
} from '@/lib/research/finraRedis';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

function normalizeCrd(raw: unknown): string {
	return String(raw || '')
		.trim()
		.replace(/^CRD[#:\s]*/i, '')
		.replace(/[^\d]/g, '');
}

/**
 * On-demand Redis ↔ live BrokerCheck/AdviserInfo validation for a firm or person CRD.
 * Not used on initial profile select (Redis cache-only via finra-sync). Use for explicit
 * refresh / diagnostics. Upserts coverage-gated finra:/sec: Redis keys from live by-id.
 * Pass cacheOnly:true to probe Redis presence without live API calls.
 */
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

		const cacheOnly = body.cacheOnly === true;
		const firmCrd = normalizeCrd(body.firmCrd);
		const individualCrd = normalizeCrd(body.individualCrd);

		if (firmCrd && individualCrd && firmCrd === individualCrd) {
			return NextResponse.json(
				{
					ok: false,
					error:
						'Same value passed as both firmCrd and individualCrd. Firm CRDs and Individual CRDs are distinct namespaces.',
				},
				{ status: 400 },
			);
		}

		if (firmCrd) {
			if (cacheOnly) {
				const redis = await getMergedFirmFromRedis(firmCrd);
				return NextResponse.json(
					{
						ok: true,
						cacheOnly: true,
						validation: {
							ok: true,
							crdKind: 'firm',
							crd: firmCrd,
							redisFound: Boolean(redis?.found),
							status: redis?.found ? 'redis_only' : 'missing',
							checkedAt: new Date().toISOString(),
						},
					},
					{ headers: { 'Cache-Control': 'no-store' } },
				);
			}
			const result = await validateFirmRedisAgainstLiveApis(firmCrd);
			return NextResponse.json({ ok: result.ok, validation: result }, { headers: { 'Cache-Control': 'no-store' } });
		}

		if (individualCrd) {
			if (cacheOnly) {
				const redis = await getMergedIndividualFromRedis(individualCrd);
				return NextResponse.json(
					{
						ok: true,
						cacheOnly: true,
						validation: {
							ok: true,
							crdKind: 'individual',
							crd: individualCrd,
							redisFound: Boolean(redis?.found),
							status: redis?.found ? 'redis_only' : 'missing',
							checkedAt: new Date().toISOString(),
						},
					},
					{ headers: { 'Cache-Control': 'no-store' } },
				);
			}
			const result = await validateIndividualRedisAgainstLiveApis(individualCrd);
			return NextResponse.json({ ok: result.ok, validation: result }, { headers: { 'Cache-Control': 'no-store' } });
		}

		return NextResponse.json(
			{ ok: false, error: 'Pass firmCrd or individualCrd (numeric CRD).' },
			{ status: 400 },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

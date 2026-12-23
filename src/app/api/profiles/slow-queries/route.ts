import fs from 'node:fs';
import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { getProfilesDbPath } from '@/lib/research/profiles/paths';
import { recentSlowQueries, slowQueryLogPath, type SlowQueryEntry } from '@/lib/research/profiles/slowQueryLog';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/profiles/slow-queries?limit=50&source=file|memory
 * memory = this Next process only; file = all processes (Next + scripts) from slow-queries.jsonl.
 */
export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const url = new URL(request.url);
	const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') || 50) || 50));
	const source = url.searchParams.get('source') === 'memory' ? 'memory' : 'file';

	try {
		let entries: SlowQueryEntry[];
		if (source === 'memory') {
			entries = recentSlowQueries(limit);
		} else {
			const logPath = slowQueryLogPath(getProfilesDbPath());
			const text = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
			entries = text
				.split('\n')
				.filter(Boolean)
				.slice(-limit)
				.reverse()
				.flatMap((line) => {
					try {
						return [JSON.parse(line) as SlowQueryEntry];
					} catch {
						return [];
					}
				});
		}
		return NextResponse.json({ ok: true, source, entries }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

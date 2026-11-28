import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import { getOllamaActivitySnapshot } from '@/lib/research/ollamaActivity';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;

	const snapshot = await getOllamaActivitySnapshot();
	return NextResponse.json(snapshot, {
		headers: { 'Cache-Control': 'no-store' },
	});
}

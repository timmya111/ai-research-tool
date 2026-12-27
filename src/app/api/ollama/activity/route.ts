import { NextResponse } from "next/server";
import { rejectUnlessLocalResearch } from "@/lib/research/guard";
import { getOllamaActivitySnapshot } from "@/lib/research/ollamaActivity";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ACTIVITY_CACHE_TTL_MS = 2_500;
let activityCache: { at: number; snapshot: unknown } | null = null;
let activityInFlight: Promise<unknown> | null = null;

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;

	const url = new URL(request.url);
	const live = url.searchParams.get("live") === "1" || url.searchParams.get("nocache") === "1";
	if (live) {
		const snapshot = await getOllamaActivitySnapshot();
		return NextResponse.json(snapshot, {
			headers: { "Cache-Control": "no-store" },
		});
	}
	const now = Date.now();
	if (activityCache && now - activityCache.at < ACTIVITY_CACHE_TTL_MS) {
		return NextResponse.json(activityCache.snapshot, {
			headers: { "Cache-Control": "no-store" },
		});
	}
	if (!activityInFlight) {
		activityInFlight = getOllamaActivitySnapshot()
			.then((snap) => {
				activityCache = { at: Date.now(), snapshot: snap };
				return snap;
			})
			.finally(() => {
				activityInFlight = null;
			});
	}
	const snapshot = await activityInFlight;
	return NextResponse.json(snapshot, {
		headers: { "Cache-Control": "no-store" },
	});
}

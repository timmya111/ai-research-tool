import os from 'node:os';
import { NextResponse } from 'next/server';
import {
	CONFIG_KNOBS,
	FLOW_NODES,
	PIPELINE_STEPS,
	SURFACE_LINKS,
} from '@/lib/research/dashboardArchitecture';
import {
	applyKnobOverridesToProcessEnv,
	isEditableKnobEnv,
	readKnobOverrides,
} from '@/lib/research/dashboardKnobOverrides';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import { getKnowledgeDb } from '@/lib/research/knowledge/db';
import { knowledgeCounts } from '@/lib/research/knowledge/documents';
import { canExposeKnowledgeStatusDetail } from '@/lib/research/knowledge/guard';
import { getKnowledgeDir } from '@/lib/research/knowledge/paths';
import { getSchemaMeta, needsReindex } from '@/lib/research/knowledge/schema';
import { DEFAULT_EMBED_MODEL, EXPECTED_EMBED_DIMS } from '@/lib/research/knowledge/types';
import { getOllamaActivitySnapshot } from '@/lib/research/ollamaActivity';
import {
	DEFAULT_OLLAMA_BASE_URL,
	DEFAULT_RESEARCH_MODEL,
	getOllamaBaseUrl,
	getOllamaNumCtx,
	ollamaTags,
	PREFERRED_CHAT_MODELS,
	PREFERRED_FACTCHECK_MODELS,
	PREFERRED_REASON_MODELS,
	PREFERRED_ROUTER_MODELS,
	PREFERRED_TOOLS_MODELS,
	PREFERRED_VISION_OCR_MODELS,
} from '@/lib/research/ollama';
import {
	heavyReasonAutoEscalate,
	heavyReasonEnabled,
	plannerEnabled,
} from '@/lib/research/orchestrator';
import { getFinraRedis, isFinraRedisEnabled } from '@/lib/research/finraRedis';
import { getNbiCorpusStatus, getNidCorpusStatus } from '@/lib/research/profiles/paths';
import { getProfileStats } from '@/lib/research/profiles/store';
import { RESEARCH_TOOL_DEFINITIONS } from '@/lib/research/tools';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function parseRedisInfo(raw: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of String(raw || '').split(/\r?\n/)) {
		const t = line.trim();
		if (!t || t.startsWith('#')) continue;
		const i = t.indexOf(':');
		if (i <= 0) continue;
		out[t.slice(0, i)] = t.slice(i + 1);
	}
	return out;
}

function formatUptime(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds));
	const d = Math.floor(s / 86400);
	const h = Math.floor((s % 86400) / 3600);
	const m = Math.floor((s % 3600) / 60);
	if (d > 0) return `${d}d ${h}h`;
	if (h > 0) return `${h}h ${m}m`;
	return `${m}m`;
}

function gbFromBytes(n: number): number {
	return Math.round((n / (1024 ** 3)) * 100) / 100;
}

function collectHostRuntime() {
	const load = os.loadavg();
	const port = String(process.env.PORT || '').trim() || '3333';
	return {
		hostname: os.hostname(),
		platform: `${os.type()} ${os.release()}`,
		arch: os.arch(),
		node: process.version,
		pid: process.pid,
		cwd: process.cwd(),
		uptimeSec: Math.floor(process.uptime()),
		uptimeHuman: formatUptime(process.uptime()),
		port,
		loadavg: load.map((n) => Math.round(n * 100) / 100),
		freememGb: gbFromBytes(os.freemem()),
		totalmemGb: gbFromBytes(os.totalmem()),
	};
}

function envRaw(name: string): string | null {
	const v = process.env[name];
	if (v == null || String(v).trim() === '') return null;
	return String(v).trim();
}

function resolveKnobValue(env: string): { configured: string | null; effective: string } {
	switch (env) {
		case 'OLLAMA_BASE_URL':
			return { configured: envRaw('OLLAMA_BASE_URL'), effective: getOllamaBaseUrl() || DEFAULT_OLLAMA_BASE_URL };
		case 'RESEARCH_OLLAMA_NUM_CTX':
			return {
				configured: envRaw('RESEARCH_OLLAMA_NUM_CTX'),
				effective: String(getOllamaNumCtx()),
			};
		case 'RESEARCH_OLLAMA_KEEP_ALIVE':
			return {
				configured: envRaw('RESEARCH_OLLAMA_KEEP_ALIVE'),
				effective: envRaw('RESEARCH_OLLAMA_KEEP_ALIVE') || '2h',
			};
		case 'RESEARCH_PLANNER':
			return {
				configured: envRaw('RESEARCH_PLANNER'),
				effective: plannerEnabled() ? '1' : '0',
			};
		case 'RESEARCH_HEAVY_REASON':
			return {
				configured: envRaw('RESEARCH_HEAVY_REASON'),
				effective: heavyReasonEnabled() ? '1' : '0',
			};
		case 'RESEARCH_HEAVY_REASON_AUTO':
			return {
				configured: envRaw('RESEARCH_HEAVY_REASON_AUTO'),
				effective: heavyReasonAutoEscalate() ? '1' : '0',
			};
		case 'RESEARCH_DECISION_MODEL':
			return {
				configured: envRaw('RESEARCH_DECISION_MODEL'),
				effective: envRaw('RESEARCH_DECISION_MODEL') || '(auto from installed)',
			};
		case 'RESEARCH_EMBED_MODEL':
			return {
				configured: envRaw('RESEARCH_EMBED_MODEL'),
				effective: envRaw('RESEARCH_EMBED_MODEL') || DEFAULT_EMBED_MODEL,
			};
		case 'RESEARCH_OCR_MODEL':
			return {
				configured: envRaw('RESEARCH_OCR_MODEL'),
				effective: envRaw('RESEARCH_OCR_MODEL') || 'qwen3-vl:8b,glm-ocr:latest',
			};
		case 'RESEARCH_RAG_AUTO':
			return {
				configured: envRaw('RESEARCH_RAG_AUTO'),
				effective: envRaw('RESEARCH_RAG_AUTO') || '0',
			};
		case 'RESEARCH_OPEN_FETCH':
			return {
				configured: envRaw('RESEARCH_OPEN_FETCH'),
				effective: envRaw('RESEARCH_OPEN_FETCH') || '0',
			};
		case 'RESEARCH_KNOWLEDGE_REMOTE':
			return {
				configured: envRaw('RESEARCH_KNOWLEDGE_REMOTE'),
				effective: envRaw('RESEARCH_KNOWLEDGE_REMOTE') || '0',
			};
		case 'RESEARCH_RAG_TOP_K':
			return {
				configured: envRaw('RESEARCH_RAG_TOP_K'),
				effective: envRaw('RESEARCH_RAG_TOP_K') || '8',
			};
		case 'RESEARCH_AGENT_MAX_ROUNDS': {
			const n = Number(envRaw('RESEARCH_AGENT_MAX_ROUNDS'));
			const effective =
				Number.isFinite(n) && n > 0 ? String(Math.min(12, Math.floor(n))) : '8';
			return { configured: envRaw('RESEARCH_AGENT_MAX_ROUNDS'), effective };
		}
		case 'RESEARCH_CHAT_HISTORY_MAX_CHARS':
			return {
				configured: envRaw('RESEARCH_CHAT_HISTORY_MAX_CHARS'),
				effective: envRaw('RESEARCH_CHAT_HISTORY_MAX_CHARS') || '28000',
			};
		case 'RESEARCH_CHAT_HISTORY_RECENT_TURNS':
			return {
				configured: envRaw('RESEARCH_CHAT_HISTORY_RECENT_TURNS'),
				effective: envRaw('RESEARCH_CHAT_HISTORY_RECENT_TURNS') || '10',
			};
		case 'RESEARCH_FACTCHECK':
			return {
				configured: envRaw('RESEARCH_FACTCHECK'),
				effective: envRaw('RESEARCH_FACTCHECK') || '1',
			};
		case 'FINRA_REDIS': {
			const disabled = envRaw('FINRA_REDIS_DISABLED') === '1';
			const flag = envRaw('FINRA_REDIS') || envRaw('FINRA_REDIS_ENABLED');
			const on = !disabled && (flag == null || flag === '1' || flag.toLowerCase() === 'true');
			return {
				configured: flag,
				effective: on ? '1' : '0',
			};
		}
		case 'FINRA_REDIS_URL':
			return {
				configured: envRaw('FINRA_REDIS_URL') || envRaw('REDIS_URL'),
				effective: envRaw('FINRA_REDIS_URL') || envRaw('REDIS_URL') || 'redis://127.0.0.1:6379',
			};
		case 'RESEARCH_DATA_DIR':
			return {
				configured: envRaw('RESEARCH_DATA_DIR'),
				effective: envRaw('RESEARCH_DATA_DIR') || getKnowledgeDir(),
			};
		case 'KIWIX_SERVE_ORIGIN':
			return {
				configured: envRaw('KIWIX_SERVE_ORIGIN') || envRaw('RESEARCH_KIWIX_ORIGIN'),
				effective:
					envRaw('KIWIX_SERVE_ORIGIN') ||
					envRaw('RESEARCH_KIWIX_ORIGIN') ||
					'http://127.0.0.1:8765',
			};
		case 'SEARXNG_ORIGIN':
			return {
				configured: envRaw('SEARXNG_ORIGIN'),
				effective: envRaw('SEARXNG_ORIGIN') || 'http://127.0.0.1:8888',
			};
		case 'COMFYUI_ORIGIN':
			return {
				configured: envRaw('COMFYUI_ORIGIN'),
				effective: envRaw('COMFYUI_ORIGIN') || 'http://127.0.0.1:8188',
			};
		case 'NEXT_PUBLIC_FINRA_APP_ORIGIN':
			return {
				configured: envRaw('NEXT_PUBLIC_FINRA_APP_ORIGIN'),
				effective:
					envRaw('NEXT_PUBLIC_FINRA_APP_ORIGIN') ||
					'https://finra-sec-data-visualizer-canvas.vercel.app',
			};
		case 'ALLOW_LOCAL_AI':
			return {
				configured: envRaw('ALLOW_LOCAL_AI'),
				effective: envRaw('ALLOW_LOCAL_AI') || '0',
			};
		case 'PROFILES_FOCUS_ON_ENRICH_COMPLETE': {
			const flag = envRaw('PROFILES_FOCUS_ON_ENRICH_COMPLETE');
			const on = flag == null || flag === '1' || flag.toLowerCase() === 'true';
			return {
				configured: flag,
				effective: on ? '1' : '0',
			};
		}
		default:
			return { configured: envRaw(env), effective: envRaw(env) || '(unset)' };
	}
}

async function probeUrl(url: string, timeoutMs = 2500): Promise<{ ok: boolean; ms: number; error?: string }> {
	const started = Date.now();
	try {
		const res = await fetch(url, {
			cache: 'no-store',
			signal: AbortSignal.timeout(timeoutMs),
		});
		return { ok: res.ok || res.status < 500, ms: Date.now() - started };
	} catch (err: unknown) {
		const ms = Date.now() - started;
		const message = err instanceof Error ? err.message : String(err);
		return {
			ok: false,
			ms,
			error: message,
		};
	}
}

async function probeRedis(): Promise<{
	ok: boolean;
	enabled: boolean;
	url: string;
	ms: number;
	error?: string;
	version?: string | null;
	mode?: string | null;
	role?: string | null;
	uptimeSec?: number | null;
	uptimeHuman?: string | null;
	usedMemoryHuman?: string | null;
	peakMemoryHuman?: string | null;
	maxMemoryHuman?: string | null;
	connectedClients?: number | null;
	keys?: number | null;
	keyspace?: string | null;
	os?: string | null;
	tcpPort?: string | null;
	processId?: string | null;
}> {
	const url = envRaw('FINRA_REDIS_URL') || envRaw('REDIS_URL') || 'redis://127.0.0.1:6379';
	const enabled = isFinraRedisEnabled();
	if (!enabled) {
		return { ok: false, enabled: false, url, ms: 0, error: 'disabled by env' };
	}
	const started = Date.now();
	const client = getFinraRedis();
	if (!client) {
		return { ok: false, enabled: true, url, ms: Date.now() - started, error: 'client unavailable' };
	}
	try {
		if (client.status !== 'ready') await client.connect().catch(() => undefined);
		const pong = await Promise.race([
			client.ping(),
			new Promise<string>((_, reject) => {
				setTimeout(() => reject(new Error('ping timeout')), 2500);
			}),
		]);
		const ok = String(pong).toUpperCase() === 'PONG';
		if (!ok) {
			return {
				ok: false,
				enabled: true,
				url,
				ms: Date.now() - started,
				error: `unexpected reply: ${String(pong)}`,
			};
		}

		const [infoRaw, dbsize] = await Promise.all([
			Promise.race([
				client.info(),
				new Promise<string>((_, reject) => {
					setTimeout(() => reject(new Error('info timeout')), 2500);
				}),
			]),
			Promise.race([
				client.dbsize(),
				new Promise<number>((_, reject) => {
					setTimeout(() => reject(new Error('dbsize timeout')), 2500);
				}),
			]).catch(() => null),
		]);
		const info = parseRedisInfo(String(infoRaw || ''));
		const uptimeSec = Number(info.uptime_in_seconds);
		const clients = Number(info.connected_clients);
		const keyspace =
			Object.entries(info)
				.filter(([k]) => k.startsWith('db'))
				.map(([k, v]) => `${k}:${v}`)
				.join(' · ') || null;

		return {
			ok: true,
			enabled: true,
			url,
			ms: Date.now() - started,
			version: info.redis_version || null,
			mode: info.redis_mode || null,
			role: info.role || null,
			uptimeSec: Number.isFinite(uptimeSec) ? uptimeSec : null,
			uptimeHuman: Number.isFinite(uptimeSec) ? formatUptime(uptimeSec) : null,
			usedMemoryHuman: info.used_memory_human || null,
			peakMemoryHuman: info.used_memory_peak_human || null,
			maxMemoryHuman: info.maxmemory_human && info.maxmemory_human !== '0B' ? info.maxmemory_human : null,
			connectedClients: Number.isFinite(clients) ? clients : null,
			keys: typeof dbsize === 'number' && Number.isFinite(dbsize) ? dbsize : null,
			keyspace,
			os: info.os || null,
			tcpPort: info.tcp_port || null,
			processId: info.process_id || null,
		};
	} catch (err: unknown) {
		return {
			ok: false,
			enabled: true,
			url,
			ms: Date.now() - started,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;

	// Apply durable Architecture UI overrides before reading env-backed knobs/models.
	applyKnobOverridesToProcessEnv();

	const baseUrl = getOllamaBaseUrl();
	const [tags, activity] = await Promise.all([ollamaTags(baseUrl), getOllamaActivitySnapshot()]);

	const detailOk = canExposeKnowledgeStatusDetail(request);
	const embedModel = envRaw('RESEARCH_EMBED_MODEL') || DEFAULT_EMBED_MODEL;
	const embedModelInstalled = tags.ok
		? tags.models.some((m) => m === embedModel || m.startsWith(`${embedModel}:`))
		: false;
	let knowledge: Record<string, unknown> = { ok: true, restricted: true };
	if (detailOk) {
		try {
			const counts = knowledgeCounts();
			const db = getKnowledgeDb();
			const meta = getSchemaMeta(db);
			knowledge = {
				ok: true,
				restricted: false,
				path: getKnowledgeDir(),
				documentCount: counts.documentCount,
				chunkCount: counts.chunkCount,
				projectCount: counts.projectCount,
				embedModel,
				embedModelInstalled,
				embedDims: meta.embedDims ?? EXPECTED_EMBED_DIMS,
				needsReindex: needsReindex(db),
			};
		} catch (error: unknown) {
			knowledge = {
				ok: false,
				restricted: false,
				embedModel,
				embedModelInstalled,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}

	let profiles: Record<string, unknown> = { ok: true, restricted: true };
	if (detailOk) {
		try {
			const s = getProfileStats();
			profiles = {
				ok: true,
				restricted: false,
				path: s.path,
				totalProfiles: s.totalProfiles,
				byType: s.byType,
				totalTimelineEntries: s.totalTimelineEntries,
				totalLinks: s.totalLinks,
				totalAlignments: s.totalAlignments,
			};
		} catch (error: unknown) {
			profiles = {
				ok: false,
				restricted: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}

	const kiwixOrigin =
		envRaw('KIWIX_SERVE_ORIGIN') || envRaw('RESEARCH_KIWIX_ORIGIN') || 'http://127.0.0.1:8765';
	const searxOrigin = envRaw('SEARXNG_ORIGIN') || 'http://127.0.0.1:8888';
	const comfyOrigin = envRaw('COMFYUI_ORIGIN') || 'http://127.0.0.1:8188';

	const [kiwix, searxng, comfyui, redis] = await Promise.all([
		probeUrl(`${kiwixOrigin.replace(/\/$/, '')}/`),
		probeUrl(`${searxOrigin.replace(/\/$/, '')}/`),
		probeUrl(`${comfyOrigin.replace(/\/$/, '')}/`),
		probeRedis(),
	]);

	const knobs = CONFIG_KNOBS.map((k) => {
		const resolved = resolveKnobValue(k.env);
		if (k.env === 'FINRA_REDIS' && !redis.enabled) {
			return { ...k, ...resolved, effective: '0' };
		}
		return { ...k, ...resolved };
	});

	const toolNames = RESEARCH_TOOL_DEFINITIONS.map((d) => d.function.name);

	const knobOverrides = readKnobOverrides();

	return NextResponse.json(
		{
			ok: true,
			checkedAt: new Date().toISOString(),
			flowNodes: FLOW_NODES,
			pipelineSteps: PIPELINE_STEPS,
			surfaces: SURFACE_LINKS,
			knobs: knobs.map((k) => ({
				...k,
				editable: isEditableKnobEnv(k.env),
				override: knobOverrides.overrides[k.env] ?? null,
			})),
			knobOverrides: {
				updatedAt: knobOverrides.updatedAt,
				overrides: knobOverrides.overrides,
			},
			models: {
				defaultResearch: DEFAULT_RESEARCH_MODEL,
				preferredChat: PREFERRED_CHAT_MODELS,
				preferredTools: PREFERRED_TOOLS_MODELS,
				preferredReason: PREFERRED_REASON_MODELS,
				preferredRouter: PREFERRED_ROUTER_MODELS,
				preferredFactcheck: PREFERRED_FACTCHECK_MODELS,
				preferredVisionOcr: PREFERRED_VISION_OCR_MODELS,
				installed: tags.ok ? tags.models : [],
				ollamaOk: tags.ok,
				ollamaError: tags.error || null,
				baseUrl,
				plannerEnabled: plannerEnabled(),
				heavyReasonEnabled: heavyReasonEnabled(),
				numCtx: getOllamaNumCtx(),
			},
			tools: { count: toolNames.length, names: toolNames },
			live: {
				ollama: {
					ok: tags.ok,
					baseUrl,
					modelCount: tags.ok ? tags.models.length : 0,
					error: tags.error || null,
				},
				activity,
				knowledge,
				profiles,
				host: collectHostRuntime(),
				sidecars: {
					kiwix: { origin: kiwixOrigin, ...kiwix },
					searxng: { origin: searxOrigin, ...searxng },
					comfyui: { origin: comfyOrigin, ...comfyui },
					redis,
					nbi: getNbiCorpusStatus(),
					nid: getNidCorpusStatus(),
				},
			},
			pwa: {
				swVersionHint: 'art-sw-v15',
				dataApiCache: 'off',
				shellCache: 'on (network-first navigations / _next)',
			},
		},
		{ headers: { 'Cache-Control': 'no-store' } },
	);
}

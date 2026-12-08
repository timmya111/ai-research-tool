/**
 * Static architecture map + config knobs for the /dashboard page.
 * Live values are resolved in /api/dashboard.
 */

export type PipelineStep = {
	id: string;
	lane: 'chat' | 'profiles' | 'data' | 'infra';
	title: string;
	detail: string;
	codePath: string;
	perfNote?: string;
};

export type ConfigKnob = {
	env: string;
	defaultValue: string;
	summary: string;
	affects: string;
	/** When true, changing this can load more VRAM / slower Ollama. */
	ollamaSensitive?: boolean;
};

export const ARCHITECTURE_ASCII = `
┌──────────────────────────────────────────────────────────────────────────┐
│                         AI Research Tool (:3333)                         │
│  Next.js App Router  ·  local-only guard  ·  PWA shell (sw.js)           │
│  / → /profiles   ·   /chat · /dashboard                                  │
└───────────────┬──────────────────────────────┬───────────────────────────┘
                │                              │
        ┌───────▼────────┐            ┌────────▼─────────┐
        │  /chat         │            │  /profiles       │
        │  Chat UI       │            │  Entity Profiles │
        │  ResearchClient│            │  ProfilesClient  │
        └───────┬────────┘            └────────┬─────────┘
                │ POST /api/chat               │ GET/PATCH /api/profiles*
                │                              │ POST …/enrich · sync · merge
        ┌───────▼──────────────────────────────▼─────────┐
        │              src/lib/research/*                 │
        │  agent · orchestrator · tools · ollama          │
        │  knowledge/* · profiles/* · finra* · charts     │
        └───────┬──────────────────────┬──────────────────┘
                │                      │
     ┌──────────▼──────────┐  ┌────────▼────────────────────────────┐
     │  Ollama :11434      │  │  Local data (.data/)                │
     │  chat / tools /     │  │  profiles.sqlite · knowledge.sqlite │
     │  embed / vision OCR │  │  corpora + Redis FINRA (:6379)      │
     └─────────────────────┘  │  Kiwix :8765 · SearXNG :8888        │
                              │  ComfyUI :8188 (generate_image)     │
                              └─────────────────────────────────────┘

Chat ask path (default single-worker):
  1 Route model (+ optional planner)  ║  RAG retrieve (embed + FTS/RRF)
  2 Tool loop ↔ Ollama tool calls     →  local tools / web / FINRA / wiki
  3 Stream answer  (+ optional fact-check / multi-worker merge)

Profile enrich path (per card):
  Wikipedia/Kiwix → BrokerCheck → knowledge/deeds → free-org → timeline sync
`.trim();

export const PIPELINE_STEPS: PipelineStep[] = [
	{
		id: 'guard',
		lane: 'infra',
		title: 'Local-only gate',
		detail: 'rejectUnlessLocalResearch / isLocalResearchHost — loopback or ALLOW_LOCAL_AI=1.',
		codePath: 'src/lib/research/guard.ts',
	},
	{
		id: 'ui-chat',
		lane: 'chat',
		title: 'Research Chat UI',
		detail: 'Ask box, session history, attachments OCR, knowledge project + auto-retrieve toggles.',
		codePath: 'src/components/ResearchClient.tsx → POST /api/chat',
	},
	{
		id: 'route',
		lane: 'chat',
		title: '1 · Route model (+ RAG overlap)',
		detail:
			'routeResearchModel picks tools/reason/router; retrieve() embeds query + hybrid FTS/cosine in parallel.',
		codePath: 'src/lib/research/orchestrator.ts · knowledge/retrieve.ts · agent.ts',
		perfNote: 'VRAM: ornith (~3.4GB) + nomic + qwen3-vl:8b fit the 5060 Ti; heavy reason (r1:14b / 27b) may unload ornith.',
	},
	{
		id: 'tools',
		lane: 'chat',
		title: '2 · Tool loop',
		detail:
			'Ollama chat with tool defs; runResearchTool for profiles, knowledge, FINRA, wiki, web_search, fetch_url, …',
		codePath: 'src/lib/research/agent.ts · tools.ts · ollama.ts',
		perfNote: 'RESEARCH_AGENT_MAX_ROUNDS (default 8, cap 12) and tool selection drive latency.',
	},
	{
		id: 'answer',
		lane: 'chat',
		title: '3 · Answer / merge / fact-check',
		detail: 'Stream content; optional multi-worker merge; optional bespoke-minicheck fact-check.',
		codePath: 'src/lib/research/agent.ts',
		perfNote: 'RESEARCH_HEAVY_REASON=1 prefers deepseek-r1:14b / phi4-reasoning on 5060 Ti; qwen3.8:27b ~18GB across both GPUs. Images: generate_image (ComfyUI) + find_related_images.',
	},
	{
		id: 'persist',
		lane: 'chat',
		title: 'Optional chat/fetch persist',
		detail: 'ingestChatPair / ingestFetchFromToolTrace into knowledge.sqlite when toggles on.',
		codePath: 'src/app/api/chat/route.ts · knowledge/ingest.ts',
	},
	{
		id: 'ui-profiles',
		lane: 'profiles',
		title: 'Profiles & Alignment UI',
		detail: 'Browse/edit cards, timeline, links, alignments, Sync & Align, Auto Research enrich.',
		codePath: 'src/components/ProfilesClient.tsx → /api/profiles*',
	},
	{
		id: 'enrich',
		lane: 'profiles',
		title: 'Enrich / Auto Research',
		detail:
			'Per-profile: local Wikipedia, BrokerCheck, knowledge/deeds, free-org APIs, identity checks, timeline.',
		codePath: 'src/lib/research/profiles/enrich.ts · autoResearchPipeline.ts',
		perfNote: 'Uses Ollama for some identity/timeline helpers; watch /api/ollama/activity workers.',
	},
	{
		id: 'align',
		lane: 'profiles',
		title: 'Align & merge',
		detail: 'runAlignmentPass: shared IDs, aliases, geo; Merge keeps major-ID uniqueness rules.',
		codePath: 'src/lib/research/profiles/align.ts · store.ts',
	},
	{
		id: 'knowledge',
		lane: 'data',
		title: 'Knowledge store',
		detail: 'Projects → documents → chunks + embeddings; hybrid retrieve; attachments OCR.',
		codePath: 'src/lib/research/knowledge/* · .data/knowledge/',
		perfNote: 'RESEARCH_EMBED_MODEL must match indexed dims or needsReindex.',
	},
	{
		id: 'sidecars',
		lane: 'data',
		title: 'Sidecars & corpora',
		detail:
			'FINRA Redis/visualizer, Kiwix Wikipedia (auto-ensure on pnpm dev/start + instrumentation), SearXNG, Bryan/OKCR/Dallas deeds, RSS, Drive OCR.',
		codePath: 'scripts/ensure-kiwix-serve.sh · .data/* · long-running watchers',
	},
	{
		id: 'pwa',
		lane: 'infra',
		title: 'PWA service worker',
		detail: 'Shell/icons cache; data/API GET cache OFF (art-sw-v13); chat/enrich never cached.',
		codePath: 'public/sw.js · PwaClient.tsx',
	},
];

export const CONFIG_KNOBS: ConfigKnob[] = [
	{
		env: 'OLLAMA_BASE_URL',
		defaultValue: 'http://127.0.0.1:11434',
		summary: 'Ollama HTTP origin',
		affects: 'All chat, tools, embed, vision OCR',
		ollamaSensitive: true,
	},
	{
		env: 'RESEARCH_OLLAMA_NUM_CTX',
		defaultValue: '16384',
		summary: 'Chat context window tokens',
		affects: 'VRAM / KV cache size for tool loops',
		ollamaSensitive: true,
	},
	{
		env: 'RESEARCH_OLLAMA_KEEP_ALIVE',
		defaultValue: '30m',
		summary: 'How long Ollama keeps models loaded',
		affects: 'Cold-start vs VRAM residency',
		ollamaSensitive: true,
	},
	{
		env: 'RESEARCH_PLANNER',
		defaultValue: '0',
		summary: 'Enable second-model planner/router',
		affects: 'Second model in VRAM; 16GB can keep tools + small planner resident',
		ollamaSensitive: true,
	},
	{
		env: 'RESEARCH_HEAVY_REASON',
		defaultValue: '0',
		summary: 'Enable larger reason/merge worker',
		affects: 'Loads 14B+/nemotron-class models',
		ollamaSensitive: true,
	},
	{
		env: 'RESEARCH_DECISION_MODEL',
		defaultValue: '(auto from installed)',
		summary: 'Override decision / systemone model',
		affects: 'Optional decision API path',
		ollamaSensitive: true,
	},
	{
		env: 'RESEARCH_EMBED_MODEL',
		defaultValue: '(knowledge DEFAULT_EMBED_MODEL)',
		summary: 'Embedding model for RAG',
		affects: 'retrieve() + reindex requirement',
		ollamaSensitive: true,
	},
	{
		env: 'RESEARCH_OCR_MODEL',
		defaultValue: 'qwen3-vl:8b,glm-ocr:latest',
		summary: 'Vision / OCR model preference (comma list)',
		affects: 'Attachment OCR, deeds/scans via ollamaVision',
		ollamaSensitive: true,
	},
	{
		env: 'RESEARCH_RAG_AUTO',
		defaultValue: '0 (UI can force on)',
		summary: 'Server default auto-retrieve when client omits flag',
		affects: 'Every ask embeds + SQLite search',
	},
	{
		env: 'RESEARCH_OPEN_FETCH',
		defaultValue: '0',
		summary: 'Allow open URL fetch tool / ingest paths',
		affects: 'fetch_url and related open-web ingest',
	},
	{
		env: 'RESEARCH_KNOWLEDGE_REMOTE',
		defaultValue: '0',
		summary: 'Expose knowledge status detail off-loopback',
		affects: 'LAN dashboard knowledge/profile counts',
	},
	{
		env: 'RESEARCH_RAG_TOP_K',
		defaultValue: '8',
		summary: 'Chunks retrieved into prompt',
		affects: 'Prompt size / latency',
	},
	{
		env: 'RESEARCH_AGENT_MAX_ROUNDS',
		defaultValue: '8 (cap 12)',
		summary: 'Max tool-calling rounds per ask',
		affects: 'Worst-case chat duration',
		ollamaSensitive: true,
	},
	{
		env: 'RESEARCH_CHAT_HISTORY_MAX_CHARS',
		defaultValue: '~28000',
		summary: 'Session history budget after compact',
		affects: 'Context tokens sent each turn',
		ollamaSensitive: true,
	},
	{
		env: 'RESEARCH_CHAT_HISTORY_RECENT_TURNS',
		defaultValue: '~10',
		summary: 'Recent turns kept intact in compact',
		affects: 'Follow-up quality vs context size',
	},
	{
		env: 'RESEARCH_DATA_DIR',
		defaultValue: '.data/knowledge (cwd-relative)',
		summary: 'Knowledge directory (not the whole .data tree)',
		affects: 'knowledge.sqlite path; corpora use sibling dirs under .data/',
	},
	{
		env: 'KIWIX_SERVE_ORIGIN',
		defaultValue: 'http://127.0.0.1:8765',
		summary: 'Offline Wikipedia (kiwix-serve)',
		affects: 'search_wikipedia / enrich Wikipedia',
	},
	{
		env: 'SEARXNG_ORIGIN',
		defaultValue: 'http://127.0.0.1:8888',
		summary: 'Local SearXNG for web_search',
		affects: 'Live web Q&A path',
	},
	{
		env: 'COMFYUI_ORIGIN',
		defaultValue: 'http://127.0.0.1:8188',
		summary: 'ComfyUI image generation sidecar',
		affects: 'generate_image tool',
	},
	{
		env: 'FINRA_REDIS / FINRA_REDIS_URL',
		defaultValue: 'on / redis://127.0.0.1:6379',
		summary: 'Local FINRA Redis (CRD detail + firm-connections)',
		affects: 'search_finra_sidecar / lookup_firm_connections (Redis-only; no Vercel flat-file)',
	},
	{
		env: 'NEXT_PUBLIC_FINRA_APP_ORIGIN',
		defaultValue: 'FINRA visualizer Vercel URL',
		summary: 'FINRA/SEC dashboard + canvas UI links only',
		affects: 'Human dashboard/canvas links (data path is Redis)',
	},
	{
		env: 'ALLOW_LOCAL_AI',
		defaultValue: '0',
		summary: 'Allow non-localhost hosts',
		affects: 'Security gate for all research routes',
	},
];

export const SURFACE_LINKS = [
	{ href: '/chat', label: 'AI Chat', note: 'Full chat at /chat; Profiles/Dashboard open /chat?popup=1' },
	{ href: '/profiles', label: 'Profiles', note: 'Entities, enrich, align (also the base-domain landing page)' },
] as const;

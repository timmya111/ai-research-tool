'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type DragEvent as ReactDragEvent,
} from 'react';
import {
	ComposerAttach,
	MAX_UPLOAD_LABEL,
	type ChatAttachmentResult,
	type ComposerAttachHandle,
} from '@/components/ComposerAttach';
import KnowledgePanel from '@/components/KnowledgePanel';
import AsciiOptionsPanel from '@/components/AsciiOptionsPanel';
import ChatProcessStatus, {
	ChatConvoStatusPill,
	formatElapsedMs,
	type ChatProcessPhase,
	type ChatProcessState,
	type ChatProcessStep,
} from '@/components/ChatProcessStatus';
import SlashCommandMenu from '@/components/SlashCommandMenu';
import ThemeToggle from '@/components/ThemeToggle';
import type { CanvasSnapshot } from '@/lib/research/canvasSnapshot';
import { parseCanvasSnapshotJson } from '@/lib/research/canvasSnapshot';
import {
	captureCanvasSnapshotForResearch,
	formatCanvasInfo,
	openLiveFinraGraphWindow,
} from '@/lib/research/captureCanvasSnapshotClient';
import { getFinraAppOrigin } from '@/lib/research/finraApp';
import {
	attachmentIcon,
	splitUserAttachments,
	TerminalPlain,
} from '@/lib/research/chatTerminal';
import {
	DEFAULT_RESEARCH_MODEL,
	filterFreeLocalOllamaModels,
	PREFERRED_CHAT_MODELS,
} from '@/lib/research/ollama';
import { isResearchChatModel, RESEARCH_AUTO_MODEL } from '@/lib/research/orchestrator';
import {
	filterSlashCommands,
	isSlashDraft,
	STATIC_SLASH_COMMANDS,
	type SlashCommand,
} from '@/lib/research/slashCommands';
import {
	CONTROL_BTN,
	INNER_SURFACE,
	NOTICE_STRIP,
	PANEL_BG,
	PANEL_DIVIDER,
	PANEL_OUTLINE,
	PRIMARY_BTN,
} from '@/lib/research/uiTheme';

type ChatTurn = {
	role: 'user' | 'assistant';
	content: string;
	/** Assistant turns: paired user question for per-turn Save */
	question?: string;
	toolTrace?: unknown[];
	/** Server-rendered chart image URLs from chart_filings */
	chartUrls?: string[];
	saved?: boolean;
	saving?: boolean;
	/** Slash-command notices — shown in UI, never sent to /api/chat or session disk. */
	localOnly?: boolean;
};

type StatusPayload = {
	ok: boolean;
	baseUrl?: string;
	defaultModel?: string;
	models?: string[];
	error?: string | null;
	knowledge?: {
		ok?: boolean;
		restricted?: boolean;
		path?: string;
		documentCount?: number;
		chunkCount?: number;
		projectCount?: number;
		embedModel?: string;
		embedModelInstalled?: boolean;
		needsReindex?: boolean;
		error?: string | null;
	};
	profiles?: {
		ok?: boolean;
		restricted?: boolean;
		totalProfiles?: number;
		totalAlignments?: number;
	};
};

const ChatMarkdown = dynamic(() => import('@/components/ChatMarkdown'), {
	loading: () => null,
});

const CHAT_MAX = 'max-w-[820px]';

const LS_REMEMBER = 'research.persistChat';
const LS_FETCHES = 'research.persistFetches';
const LS_RAG = 'research.ragAuto';


function extractChartUrls(toolTrace: unknown, answer?: string): string[] {
	const urls: string[] = [];
	const seen = new Set<string>();
	const push = (raw: unknown) => {
		const u = String(raw || '').trim();
		if (!u || seen.has(u)) return;
		if (!u.startsWith('/api/charts/')) return;
		seen.add(u);
		urls.push(u);
	};
	if (Array.isArray(toolTrace)) {
		for (const entry of toolTrace) {
			if (!entry || typeof entry !== 'object') continue;
			const tool = String((entry as { tool?: string }).tool || '');
			if (tool !== 'chart_filings' && tool !== 'make_logo') continue;
			const result = (entry as { result?: Record<string, unknown> }).result;
			if (!result || typeof result !== 'object') continue;
			push(result.imageUrl);
		}
	}
	const text = String(answer || '');
	const mdRe = /!\[[^\]]*]\((\/api\/charts\/[a-zA-Z0-9_-]+)\)/g;
	let m: RegExpExecArray | null;
	while ((m = mdRe.exec(text)) != null) push(m[1]);
	return urls;
}

/** Strip markdown image syntax for charts (shown as <img>) so bubbles stay readable. */
function displayAnswerContent(content: string, chartUrls: string[]): string {
	let text = String(content || '');
	if (chartUrls.length > 0) {
		text = text.replace(/!\[[^\]]*]\(\/api\/charts\/[a-zA-Z0-9_-]+\)\s*/g, '').trim();
	}
	return text;
}

function countSuccessfulFetches(toolTrace: unknown): number {
	if (!Array.isArray(toolTrace)) return 0;
	let n = 0;
	for (const entry of toolTrace) {
		if (!entry || typeof entry !== 'object') continue;
		const tool = String((entry as { tool?: string }).tool || '');
		if (tool !== 'fetch_url') continue;
		const result = (entry as { result?: Record<string, unknown> }).result;
		if (!result || typeof result !== 'object') continue;
		if (result.ok !== true) continue;
		const status = result.status;
		if (typeof status === 'number' && (status < 200 || status >= 400)) continue;
		if (result.body == null) continue;
		n += 1;
	}
	return n;
}

function readFlag(key: string, projectId: string | null): boolean {
	if (!projectId || typeof window === 'undefined') return false;
	try {
		return window.localStorage.getItem(`${key}.${projectId}`) === '1';
	} catch {
		return false;
	}
}

function writeFlag(key: string, projectId: string | null, value: boolean) {
	if (!projectId || typeof window === 'undefined') return;
	try {
		window.localStorage.setItem(`${key}.${projectId}`, value ? '1' : '0');
	} catch {
		/* ignore */
	}
}

type ResearchClientProps = {
	/** `popup` strips site header/nav for a chrome-less window.open chat. */
	variant?: 'page' | 'popup';
};

export default function ResearchClient({ variant = 'page' }: ResearchClientProps) {
	const isPopup = variant === 'popup';
	const [status, setStatus] = useState<StatusPayload | null>(null);
	const [autoMode, setAutoMode] = useState(true);
	const [model, setModel] = useState(DEFAULT_RESEARCH_MODEL);
	const [showAdvancedModel, setShowAdvancedModel] = useState(false);
	const [question, setQuestion] = useState('');
	const [history, setHistory] = useState<ChatTurn[]>([]);
	/** Always-current history for Ask (avoids stale closure when posting to /api/chat). */
	const historyRef = useRef<ChatTurn[]>([]);
	historyRef.current = history;
	/** False until `/api/chat/session` has hydrated (avoids wiping disk with []). */
	const [sessionReady, setSessionReady] = useState(false);
	const [sessionMeta, setSessionMeta] = useState<{ id: string; createdAt: string } | null>(null);
	const [busy, setBusy] = useState(false);
	const [processState, setProcessState] = useState<ChatProcessState | null>(null);
	const [processElapsedMs, setProcessElapsedMs] = useState(0);
	const [error, setError] = useState<string | null>(null);
	const chatScrollRef = useRef<HTMLDivElement | null>(null);
	/** Knowledge + ASCII options drawer (⚙ in top bar). */
	/** Always starts closed; not restored from localStorage. */
	const [controlsOpen, setControlsOpen] = useState(false);
	const [toolTrace, setToolTrace] = useState<unknown[] | null>(null);
	const [lastRoute, setLastRoute] = useState<{
		mode?: string;
		model?: string;
		reason?: string;
		pipeline?: string;
		workers?: Array<{ id?: string; role?: string; model?: string }>;
		mergeModel?: string;
	} | null>(null);
	const [workerTraces, setWorkerTraces] = useState<unknown[] | null>(null);
	const [aboutNodeGraph, setAboutNodeGraph] = useState(false);
	const [canvasInfo, setCanvasInfo] = useState('Canvas: not checked yet');
	const [canvasSnapshot, setCanvasSnapshot] = useState<CanvasSnapshot | null>(null);
	const [pastedJson, setPastedJson] = useState('');
	const [showPaste, setShowPaste] = useState(false);
	const [projectId, setProjectId] = useState<string | null>(null);
	const [persistChat, setPersistChat] = useState(false);
	const [persistFetches, setPersistFetches] = useState(false);
	const [ragAuto, setRagAuto] = useState(false);
	const [knowledgeRefreshToken, setKnowledgeRefreshToken] = useState(0);
	const [uploadIndicator, setUploadIndicator] = useState<{ title?: string; count: number } | null>(null);
	const [uploadFocus, setUploadFocus] = useState<{ projectId: string; titles: string[] } | null>(null);
	/** Files dropped on the ask box — OCR/extract is bound to the next question. */
	const [pendingAttachments, setPendingAttachments] = useState<ChatAttachmentResult[]>([]);
	const [attachBusy, setAttachBusy] = useState(false);
	const [dragOverAsk, setDragOverAsk] = useState(false);
	const [dragOverChat, setDragOverChat] = useState(false);
	const attachRef = useRef<ComposerAttachHandle | null>(null);
	const askDragDepthRef = useRef(0);
	const chatDragDepthRef = useRef(0);
	const pendingAttachmentsRef = useRef<ChatAttachmentResult[]>([]);
	pendingAttachmentsRef.current = pendingAttachments;
	const [fetchToast, setFetchToast] = useState<{
		count: number;
		toolTrace: unknown[];
	} | null>(null);
	const [savingFetches, setSavingFetches] = useState(false);
	/** Highlighted row in the `/` slash-command menu. */
	const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);
	const askTextareaRef = useRef<HTMLTextAreaElement | null>(null);
	const liveWindowRef = useRef<Window | null>(null);

	const toggleControls = useCallback(() => {
		setControlsOpen((prev) => !prev);
	}, []);

	const preferredModels = useMemo(() => {
		const models = filterFreeLocalOllamaModels(status?.models || []).filter(isResearchChatModel);
		const prefer = [...PREFERRED_CHAT_MODELS];
		const ordered = [...prefer.filter((m) => models.includes(m)), ...models.filter((m) => !prefer.includes(m))];
		return ordered.length ? ordered : prefer;
	}, [status]);

	const shortModelName = useCallback((name: string) => {
		const raw = String(name || '').trim();
		if (!raw) return '—';
		return raw.replace(/:latest$/i, '');
	}, []);

	/** Currently enabled agent label (Grok-style “Grok 4.5” affordance → local auto/model). */
	const activeAgent = useMemo(() => {
		if (autoMode) {
			const routed = lastRoute?.model ? shortModelName(lastRoute.model) : null;
			const fallback = shortModelName(status?.defaultModel || DEFAULT_RESEARCH_MODEL);
			return {
				id: 'auto',
				title: routed ? `auto · ${routed}` : `auto · ${fallback}`,
				detail: routed
					? 'GPU-resident tools route (last reply)'
					: 'GPU-resident tools model',
			};
		}
		return {
			id: model,
			title: shortModelName(model),
			detail: 'manual model',
		};
	}, [autoMode, lastRoute?.model, model, shortModelName, status?.defaultModel]);

	const slashItems = useMemo(
		() => (isSlashDraft(question) ? filterSlashCommands(question, preferredModels) : []),
		[question, preferredModels],
	);
	const slashMenuOpen = isSlashDraft(question);

	useEffect(() => {
		setSlashSelectedIndex(0);
	}, [question]);

	useEffect(() => {
		if (!processState || processState.phase === 'done' || processState.phase === 'error') {
			setProcessElapsedMs(0);
			return;
		}
		const tick = () => setProcessElapsedMs(Date.now() - processState.startedAt);
		tick();
		const id = window.setInterval(tick, 200);
		return () => window.clearInterval(id);
	}, [processState]);

	useEffect(() => {
		if (slashSelectedIndex >= slashItems.length) {
			setSlashSelectedIndex(Math.max(0, slashItems.length - 1));
		}
	}, [slashItems.length, slashSelectedIndex]);

	useEffect(() => {
		const timer = window.setTimeout(() => {
			setPersistChat(readFlag(LS_REMEMBER, projectId));
			setPersistFetches(readFlag(LS_FETCHES, projectId));
			setRagAuto(readFlag(LS_RAG, projectId));
		}, 0);
		return () => window.clearTimeout(timer);
	}, [projectId]);

	useEffect(() => {
		const prev = document.title;
		document.title = isPopup ? 'AI Chat' : 'AI Research Tool';
		return () => {
			document.title = prev;
		};
	}, [isPopup]);

	/** Popup window: fit the viewport (no page scrollbars); ask bar stays on-screen when resized. */
	useEffect(() => {
		if (!isPopup) return;
		const root = document.documentElement;
		const body = document.body;
		const prevRootOverflow = root.style.overflow;
		const prevRootHeight = root.style.height;
		const prevBodyOverflow = body.style.overflow;
		const prevBodyHeight = body.style.height;
		const prevBodyMinHeight = body.style.minHeight;
		const prevBodyOverscroll = body.style.overscrollBehavior;
		root.classList.add('chat-popup');
		body.classList.add('chat-popup');
		root.style.overflow = 'hidden';
		root.style.height = '100%';
		body.style.overflow = 'hidden';
		body.style.height = '100%';
		body.style.minHeight = '0';
		body.style.overscrollBehavior = 'none';
		return () => {
			root.classList.remove('chat-popup');
			body.classList.remove('chat-popup');
			root.style.overflow = prevRootOverflow;
			root.style.height = prevRootHeight;
			body.style.overflow = prevBodyOverflow;
			body.style.height = prevBodyHeight;
			body.style.minHeight = prevBodyMinHeight;
			body.style.overscrollBehavior = prevBodyOverscroll;
		};
	}, [isPopup]);

	/** Load durable chat session from `.data/chat-sessions/current.json`. */
	useEffect(() => {
		let cancelled = false;
		(async () => {
			try {
				const res = await fetch('/api/chat/session', { cache: 'no-store' });
				const data = await res.json();
				if (cancelled) return;
				if (res.ok && data?.ok && data.session) {
					const turns = Array.isArray(data.session.turns) ? data.session.turns : [];
					setHistory(
						turns.map(
							(t: {
								role?: string;
								content?: string;
								question?: string;
								toolTrace?: unknown[];
								chartUrls?: string[];
								saved?: boolean;
							}) => ({
								role: t.role === 'user' || t.role === 'assistant' ? t.role : 'assistant',
								content: String(t.content ?? ''),
								question: t.question != null ? String(t.question) : undefined,
								toolTrace: Array.isArray(t.toolTrace) ? t.toolTrace : undefined,
								chartUrls: Array.isArray(t.chartUrls)
									? t.chartUrls.map((u) => String(u || '')).filter(Boolean)
									: undefined,
								saved: Boolean(t.saved),
							}),
						),
					);
					setSessionMeta({
						id: String(data.session.id || ''),
						createdAt: String(data.session.createdAt || ''),
					});
				}
			} catch {
				/* start empty if session API is down */
			} finally {
				if (!cancelled) setSessionReady(true);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	/** Persist full Q&A history to disk after every change (until New session). */
	useEffect(() => {
		if (!sessionReady) return;
		const timer = window.setTimeout(() => {
			const turns = history
				.filter((t) => !t.localOnly)
				.map((t) => ({
					role: t.role,
					content: t.content,
					question: t.question,
					toolTrace: t.toolTrace,
					chartUrls: t.chartUrls,
					saved: t.saved,
				}));
			void fetch('/api/chat/session', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					turns,
					id: sessionMeta?.id,
					createdAt: sessionMeta?.createdAt,
				}),
			})
				.then(async (res) => {
					const data = await res.json().catch(() => null);
					if (res.ok && data?.ok && data.session?.id) {
						setSessionMeta({
							id: String(data.session.id),
							createdAt: String(data.session.createdAt || sessionMeta?.createdAt || ''),
						});
					}
				})
				.catch(() => {
					/* ignore transient save errors */
				});
		}, 400);
		return () => window.clearTimeout(timer);
	}, [history, sessionReady, sessionMeta?.id, sessionMeta?.createdAt]);

	const pushLocalNotice = useCallback((content: string) => {
		setHistory((prev) => [...prev, { role: 'assistant', content, localOnly: true }]);
	}, []);

	const startNewSession = useCallback(async () => {
		if (busy) return;
		const durableTurns = history.filter((t) => !t.localOnly);
		if (durableTurns.length > 0) {
			const ok = window.confirm(
				'Start a new chat session?\n\nThe current Q&A will leave the screen. It is archived under .data/chat-sessions/archive/ on disk.',
			);
			if (!ok) return;
		}
		setError(null);
		try {
			const res = await fetch('/api/chat/session', { method: 'DELETE' });
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || `new session failed (${res.status})`);
			setHistory([]);
			setToolTrace(null);
			setWorkerTraces(null);
			setLastRoute(null);
			setFetchToast(null);
			if (data.session) {
				setSessionMeta({
					id: String(data.session.id || ''),
					createdAt: String(data.session.createdAt || ''),
				});
			}
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, [busy, history]);

	const runSlashCommand = useCallback(
		(cmd: SlashCommand) => {
			setError(null);

			if (cmd.id === 'load' || cmd.id === 'model') {
				setQuestion('/model ');
				setSlashSelectedIndex(0);
				window.requestAnimationFrame(() => askTextareaRef.current?.focus());
				return;
			}

			if (cmd.id.startsWith('load:')) {
				const name = cmd.id.slice('load:'.length);
				setAutoMode(false);
				setShowAdvancedModel(true);
				setModel(name);
				setQuestion('');
				pushLocalNotice(`Agent set to **${name}** (manual mode).`);
				return;
			}

			setQuestion('');

			switch (cmd.id) {
				case 'help': {
					const lines = [
						'### Slash commands',
						'',
						...STATIC_SLASH_COMMANDS.map((c) => `- \`${c.label}\` — ${c.description}`),
						'',
						'Type `/model` then pick an agent. Arrow keys move · Enter selects · Esc closes.',
						'`/auto` enables routing · `/load` is an alias of `/model`.',
					];
					pushLocalNotice(lines.join('\n'));
					break;
				}
				case 'clear':
				case 'new-session':
					void startNewSession();
					break;
				case 'show-info': {
					const primary = status?.defaultModel || model;
					const lines = [
						'### /show info',
						'',
						`- Ollama status API: ${status?.ok ? 'ok' : 'unreachable'}`,
						`- Base URL: ${status?.baseUrl || 'http://127.0.0.1:11434'}`,
						`- Default / picker model: ${primary}`,
						`- Chat mode: ${autoMode ? 'auto' : `manual (${model})`}`,
						`- Installed chat models: ${preferredModels.length}`,
						status?.knowledge
							? `- Knowledge: ${status.knowledge.documentCount ?? '?'} docs · ${status.knowledge.chunkCount ?? '?'} chunks · embed \`${status.knowledge.embedModel || '?'}\``
							: '- Knowledge: (not in status)',
						status?.profiles
							? `- Profiles: ${status.profiles.totalProfiles ?? '?'} · alignments ${status.profiles.totalAlignments ?? '?'}`
							: null,
					].filter(Boolean);
					pushLocalNotice(lines.join('\n'));
					break;
				}
				case 'show-parameters': {
					const lines = [
						'### /show parameters',
						'',
						`- autoMode: ${autoMode}`,
						`- model: ${autoMode ? 'auto → tools specialist' : model}`,
						`- ragAuto (Auto-retrieve): ${ragAuto}`,
						`- persistChat (Remember answers): ${persistChat}`,
						`- persistFetches: ${persistFetches}`,
						`- projectId: ${projectId || '(none)'}`,
						`- aboutNodeGraph: ${aboutNodeGraph}`,
					];
					pushLocalNotice(lines.join('\n'));
					break;
				}
				case 'show-system':
					pushLocalNotice(
						'### /show system\n\nResearch Chat uses a built-in multi-tool system prompt (knowledge, FINRA Redis, Wikipedia, web_search, profiles, …). It is not editable via `/set system` in this UI.',
					);
					break;
				case 'show-models':
					pushLocalNotice(
						`### /show models\n\n${preferredModels.map((m) => `- \`${m}\``).join('\n') || '(none)'}`,
					);
					break;
				case 'auto':
					setAutoMode(true);
					pushLocalNotice('Auto model routing **on**.');
					break;
				case 'manual':
					setAutoMode(false);
					setShowAdvancedModel(true);
					pushLocalNotice(`Manual model **${model}**.`);
					break;
				case 'rag-on':
					if (!projectId) {
						setError('Select a knowledge project before enabling Auto-retrieve.');
						setControlsOpen(true);
						break;
					}
					setRagAuto(true);
					writeFlag(LS_RAG, projectId, true);
					pushLocalNotice('Auto-retrieve **on** for the active project.');
					break;
				case 'rag-off':
					setRagAuto(false);
					writeFlag(LS_RAG, projectId, false);
					pushLocalNotice('Auto-retrieve **off**.');
					break;
				case 'remember-on':
					if (!projectId) {
						setError('Select a knowledge project before enabling Remember answers.');
						setControlsOpen(true);
						break;
					}
					setPersistChat(true);
					writeFlag(LS_REMEMBER, projectId, true);
					pushLocalNotice('Remember answers **on**.');
					break;
				case 'remember-off':
					setPersistChat(false);
					writeFlag(LS_REMEMBER, projectId, false);
					pushLocalNotice('Remember answers **off**.');
					break;
				case 'controls':
					setControlsOpen(true);
					break;
				default:
					pushLocalNotice(`Unknown command \`${cmd.label}\`. Try \`/help\`.`);
			}
		},
		[
			aboutNodeGraph,
			autoMode,
			model,
			persistChat,
			persistFetches,
			preferredModels,
			projectId,
			pushLocalNotice,
			ragAuto,
			startNewSession,
			status,
		],
	);

	const refreshCanvasInfo = useCallback(async () => {
		try {
			const snap = await captureCanvasSnapshotForResearch({
				liveWindow: liveWindowRef.current,
				pastedJson: pastedJson || null,
				previous: canvasSnapshot,
			});
			setCanvasSnapshot(snap);
			setCanvasInfo(formatCanvasInfo(snap));
			return snap;
		} catch {
			setCanvasInfo('Canvas: unavailable');
			return null;
		}
	}, [canvasSnapshot, pastedJson]);

	useEffect(() => {
		let cancelled = false;
		(async () => {
			try {
				const res = await fetch('/api/status', { cache: 'no-store' });
				const data = (await res.json()) as StatusPayload;
				if (cancelled) return;
				setStatus(data);
				const free = filterFreeLocalOllamaModels(data.models || []).filter(isResearchChatModel);
				if (data.defaultModel && free.includes(data.defaultModel)) setModel(data.defaultModel);
				else if (free.includes(DEFAULT_RESEARCH_MODEL)) setModel(DEFAULT_RESEARCH_MODEL);
				else if (free[0]) setModel(free[0]);
			} catch (e: unknown) {
				if (!cancelled) {
					const message = e instanceof Error ? e.message : String(e);
					setStatus({ ok: false, error: message });
				}
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	const connectLiveGraph = useCallback(() => {
		const popup = openLiveFinraGraphWindow();
		liveWindowRef.current = popup;
		setCanvasInfo(`Canvas: connected window → ${getFinraAppOrigin()} (load the graph, then Refresh)`);
	}, []);

	const applyPastedJson = useCallback(() => {
		const parsed = parseCanvasSnapshotJson(pastedJson);
		if (!parsed || parsed.nodeCount <= 0) {
			setError('Paste a valid canvas snapshot JSON (with nodes).');
			return;
		}
		const snap = { ...parsed, source: 'paste' as const };
		setCanvasSnapshot(snap);
		setCanvasInfo(formatCanvasInfo(snap));
		setError(null);
		setShowPaste(false);
	}, [pastedJson]);

	const bumpKnowledge = useCallback(() => {
		window.setTimeout(() => setKnowledgeRefreshToken((n) => n + 1), 2500);
	}, []);

	const formatPendingAttachmentContext = useCallback((items: ChatAttachmentResult[]) => {
		if (!items.length) return '';
		const parts = items.map((a, i) => {
			const label = a.title || a.fileName || `attachment ${i + 1}`;
			const header = [
				`### User-attached for this question: ${label}`,
				`- Kind: ${a.analysisKind || a.sourceType || 'file'}`,
				a.fileName ? `- File: ${a.fileName}` : null,
				a.ocrModel ? `- OCR model: ${a.ocrModel}` : null,
				a.analysisSummary ? `- Analysis: ${a.analysisSummary}` : null,
			]
				.filter(Boolean)
				.join('\n');
			const body = String(a.extractedText || '').trim() || '(no extract)';
			return `${header}\n\n${body}`;
		});
		return [
			'## Attachments for this question',
			'The user dragged these files into the ask box. Treat them as primary evidence for this question (ahead of general knowledge-store retrieval).',
			'',
			...parts,
		].join('\n');
	}, []);

	const onAttachedToAsk = useCallback(
		(info: {
			title?: string;
			titles?: string[];
			count?: number;
			attachments: ChatAttachmentResult[];
		}) => {
			const next = info.attachments || [];
			if (next.length) {
				setPendingAttachments((prev) => [...prev, ...next].slice(0, 8));
			}
			setKnowledgeRefreshToken((n) => n + 1);
			setUploadIndicator({
				title: info.title,
				count: info.count || next.length || 1,
			});
			if (projectId && (info.titles?.length || next.length)) {
				setUploadFocus({
					projectId,
					titles: info.titles?.length
						? info.titles
						: next.map((a) => a.title).filter(Boolean),
				});
				setRagAuto(true);
				writeFlag(LS_RAG, projectId, true);
			}
			setError(null);
		},
		[projectId],
	);

	const removePendingAttachment = useCallback((index: number) => {
		setPendingAttachments((prev) => prev.filter((_, i) => i !== index));
	}, []);

	const hasFileDrag = useCallback((e: ReactDragEvent) => {
		const types = e.dataTransfer?.types;
		if (!types) return false;
		return Array.from(types).includes('Files');
	}, []);

	const makeDropHandlers = useCallback(
		(
			setActive: (v: boolean) => void,
			depthRef: { current: number },
		) => ({
			onDragEnter: (e: ReactDragEvent) => {
				if (!hasFileDrag(e)) return;
				e.preventDefault();
				e.stopPropagation();
				depthRef.current += 1;
				setActive(true);
			},
			onDragLeave: (e: ReactDragEvent) => {
				e.preventDefault();
				e.stopPropagation();
				depthRef.current = Math.max(0, depthRef.current - 1);
				if (depthRef.current === 0) setActive(false);
			},
			onDragOver: (e: ReactDragEvent) => {
				if (!hasFileDrag(e)) return;
				e.preventDefault();
				e.stopPropagation();
				e.dataTransfer.dropEffect = 'copy';
			},
			onDrop: (e: ReactDragEvent) => {
				if (!hasFileDrag(e)) return;
				e.preventDefault();
				e.stopPropagation();
				depthRef.current = 0;
				setActive(false);
				const files = e.dataTransfer?.files;
				if (!files?.length) return;
				void attachRef.current?.uploadFiles(files);
			},
		}),
		[hasFileDrag],
	);

	const askDropHandlers = useMemo(
		() => makeDropHandlers(setDragOverAsk, askDragDepthRef),
		[makeDropHandlers],
	);
	const chatDropHandlers = useMemo(
		() => makeDropHandlers(setDragOverChat, chatDragDepthRef),
		[makeDropHandlers],
	);

	const ask = useCallback(async (
		overrideQuestion?: string,
		opts?: { projectId?: string | null; ragAuto?: boolean; aboutNodeGraph?: boolean },
	) => {
		if (overrideQuestion === undefined && isSlashDraft(question)) {
			const items = filterSlashCommands(question, preferredModels);
			const cmd = items[slashSelectedIndex] || items[0];
			if (cmd) {
				runSlashCommand(cmd);
				return;
			}
		}
		const q = String(overrideQuestion ?? question).trim();
		const attachmentsForAsk = pendingAttachmentsRef.current.slice();
		if ((!q && !attachmentsForAsk.length) || busy || attachBusy || !sessionReady) return;
		const questionText =
			q ||
			(attachmentsForAsk.length
				? `Please analyze the attached file${attachmentsForAsk.length === 1 ? '' : 's'} and summarize the key facts.`
				: '');
		if (!questionText) return;
		const attachmentContext = formatPendingAttachmentContext(attachmentsForAsk);
		const displayQuestion = attachmentsForAsk.length
			? `${questionText}\n\n📎 Attached: ${attachmentsForAsk
					.map((a) => a.title || a.fileName)
					.filter(Boolean)
					.join(', ')}`
			: questionText;
		const startedAt = Date.now();
		const pushProcessStep = (
			phase: ChatProcessPhase,
			label: string,
			extra?: { detail?: string; model?: string | null; tool?: string | null; icon?: string },
		) => {
			setProcessState((prev) => {
				const base: ChatProcessState = prev || {
					phase,
					label,
					startedAt,
					steps: [],
				};
				const step: ChatProcessStep = {
					id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
					icon: extra?.icon || (phase === 'tool' ? '⚙' : phase === 'thinking' ? '◈' : phase === 'answering' ? '◆' : phase === 'retrieving' ? '📚' : '⟳'),
					label,
					detail: extra?.detail,
					at: Date.now(),
				};
				return {
					...base,
					phase,
					label,
					detail: extra?.detail,
					model: extra?.model !== undefined ? extra.model : base.model,
					tool: extra?.tool !== undefined ? extra.tool : base.tool,
					startedAt: base.startedAt || startedAt,
					steps: [...base.steps, step].slice(-12),
					partialAnswer: base.partialAnswer,
				};
			});
		};

		setBusy(true);
		setError(null);
		setToolTrace(null);
		setWorkerTraces(null);
		setLastRoute(null);
		setProcessState({
			phase: 'routing',
			label: 'routing model & knowledge',
			detail: 'starting research agent…',
			startedAt,
			steps: [
				{
					id: `start-${startedAt}`,
					icon: '⟳',
					label: 'routing model & knowledge',
					at: startedAt,
				},
			],
		});
		setHistory((prev) => [...prev, { role: 'user', content: displayQuestion }]);
		setQuestion('');
		setPendingAttachments([]);
		try {
			const useGraph =
				opts?.aboutNodeGraph !== undefined ? opts.aboutNodeGraph : aboutNodeGraph;
			const snap: CanvasSnapshot | null = useGraph ? await refreshCanvasInfo() : null;
			if (!useGraph) void refreshCanvasInfo();
			const requestedModel = autoMode ? RESEARCH_AUTO_MODEL : model;
			const activeProjectId = opts?.projectId !== undefined ? opts.projectId : projectId;
			const activeRag = opts?.ragAuto !== undefined ? opts.ragAuto : ragAuto;
			const canPersist = Boolean(activeProjectId);
			const activeUploadFocus =
				uploadFocus?.projectId === activeProjectId ? uploadFocus.titles : [];
			const focusTitles = [
				...activeUploadFocus,
				...attachmentsForAsk.map((a) => a.title).filter(Boolean),
			].filter((t, i, arr) => arr.indexOf(t) === i);
			pushProcessStep('retrieving', 'retrieving local snippets', {
				detail: activeRag ? 'auto-retrieve on' : 'attachments / context',
				icon: '📚',
			});
			const res = await fetch('/api/chat', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
				body: JSON.stringify({
					question: questionText,
					model: requestedModel,
					stream: true,
					// Full session until New session; server compactSessionHistory keeps it in budget.
					history: historyRef.current
						.filter((t) => !t.localOnly)
						.map((t) => ({ role: t.role, content: t.content })),
					availableModels: status?.models || preferredModels,
					aboutNodeGraph: useGraph,
					canvasSnapshot: snap,
					projectId: activeProjectId || undefined,
					knowledgeFocus: focusTitles,
					attachmentContext: attachmentContext || undefined,
					persistChat: canPersist && persistChat,
					persistFetches: canPersist && persistFetches,
					ragAuto: canPersist ? activeRag || Boolean(attachmentContext) : false,
				}),
			});
			if (!res.ok || !res.body) {
				let message = `chat failed (${res.status})`;
				try {
					const errData = await res.json();
					if (errData?.error) message = String(errData.error);
				} catch {
					/* ignore */
				}
				throw new Error(message);
			}

			const reader = res.body.getReader();
			const decoder = new TextDecoder();
			let buffer = '';
			let eventName = 'message';
			let data: Record<string, unknown> | null = null;
			let partial = '';

			const handleEvent = (name: string, payload: Record<string, unknown>) => {
				if (name === 'tool_call') {
					const tool = String(payload.tool || 'tool');
					pushProcessStep('tool', `calling ${tool}`, {
						tool,
						detail: 'tool round',
						icon: '⚙',
					});
					return;
				}
				if (name === 'tool_result') {
					const tool = String(payload.tool || 'tool');
					const ok = payload.ok !== false;
					pushProcessStep('tool', `${ok ? '✓' : '✗'} ${tool}`, {
						tool,
						detail: ok ? 'result ok' : 'result failed',
						icon: ok ? '✓' : '✗',
					});
					return;
				}
				if (name === 'thinking') {
					const delta = String(payload.delta || '');
					setProcessState((prev) => {
						if (!prev) return prev;
						const already = prev.phase === 'thinking';
						const steps = already
							? prev.steps
							: [
									...prev.steps,
									{
										id: `think-${Date.now()}`,
										icon: '◈',
										label: 'reasoning',
										detail: 'chain-of-thought',
										at: Date.now(),
									},
								].slice(-12);
						return {
							...prev,
							phase: 'thinking',
							label: 'reasoning',
							detail: delta ? delta.slice(0, 96) : prev.detail || 'chain-of-thought',
							steps,
						};
					});
					return;
				}
				if (name === 'content') {
					const delta = String(payload.delta || '');
					if (delta) {
						partial += delta;
						setProcessState((prev) => {
							if (!prev) return prev;
							const already = prev.phase === 'answering';
							const steps = already
								? prev.steps
								: [
										...prev.steps,
										{
											id: `answer-${Date.now()}`,
											icon: '◆',
											label: 'streaming answer',
											at: Date.now(),
										},
									].slice(-12);
							return {
								...prev,
								phase: 'answering',
								label: 'streaming answer',
								partialAnswer: partial,
								steps,
							};
						});
					}
					return;
				}
				if (name === 'error') {
					throw new Error(String(payload.error || 'chat stream error'));
				}
				if (name === 'done') {
					data = payload;
				}
			};

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				const chunks = buffer.split('\n');
				buffer = chunks.pop() || '';
				for (const rawLine of chunks) {
					const line = rawLine.replace(/\r$/, '');
					if (!line) {
						continue;
					}
					if (line.startsWith('event:')) {
						eventName = line.slice(6).trim() || 'message';
						continue;
					}
					if (line.startsWith('data:')) {
						const jsonText = line.slice(5).trim();
						if (!jsonText) continue;
						try {
							const payload = JSON.parse(jsonText) as Record<string, unknown>;
							handleEvent(eventName, payload);
						} catch {
							/* ignore malformed SSE chunk */
						}
						eventName = 'message';
					}
				}
			}

			if (!data || data.ok === false) {
				throw new Error(String(data?.error || 'chat failed (empty stream)'));
			}
			if (focusTitles.length) setUploadFocus(null);
			const route = data?.route && typeof data.route === 'object' ? (data.route as Record<string, unknown>) : null;
			setLastRoute(
				route
					? {
							mode: String(route.mode || ''),
							model: String(route.model || data.model || ''),
							reason: route.reason != null ? String(route.reason) : undefined,
							pipeline: route.pipeline != null ? String(route.pipeline) : undefined,
							workers: Array.isArray(route.workers)
								? (route.workers as Array<{ id?: string; role?: string; model?: string }>)
								: undefined,
							mergeModel: route.mergeModel != null ? String(route.mergeModel) : undefined,
						}
					: { mode: autoMode ? 'auto' : 'manual', model: String(data.model || ''), pipeline: 'single' },
			);
			const trace = Array.isArray(data.toolTrace) ? data.toolTrace : [];
			const answer = String(data.answer || partial || '');
			const chartUrls = extractChartUrls(trace, answer);
			const knowledge =
				data.knowledge && typeof data.knowledge === 'object'
					? (data.knowledge as Record<string, unknown>)
					: null;
			setHistory((prev) => [
				...prev,
				{
					role: 'assistant',
					content: answer,
					question: questionText,
					toolTrace: trace,
					chartUrls,
					saved: Boolean(knowledge?.persistChat),
				},
			]);
			setToolTrace(trace);
			setWorkerTraces(Array.isArray(data.workerTraces) ? data.workerTraces : null);
			if (knowledge?.persistScheduled) bumpKnowledge();

			const fetchCount = countSuccessfulFetches(trace);
			if (canPersist && !persistFetches && fetchCount > 0) {
				setFetchToast({ count: fetchCount, toolTrace: trace });
			} else {
				setFetchToast(null);
			}
			setProcessState((prev) =>
				prev
					? {
							...prev,
							phase: 'done',
							label: 'done',
							detail: formatElapsedMs(Date.now() - startedAt),
							partialAnswer: undefined,
						}
					: prev,
			);
		} catch (e: unknown) {
			const message = e instanceof Error ? e.message : String(e);
			setError(message);
			setHistory((prev) => [...prev, { role: 'assistant', content: `Error: ${message}` }]);
			setProcessState((prev) =>
				prev
					? { ...prev, phase: 'error', label: 'error', detail: message, partialAnswer: undefined }
					: prev,
			);
			// Restore pending attachments if the ask failed before the model answered.
			if (attachmentsForAsk.length) {
				setPendingAttachments((prev) =>
					prev.length ? prev : attachmentsForAsk,
				);
			}
		} finally {
			setBusy(false);
			window.setTimeout(() => setProcessState(null), 1200);
		}
	}, [
		aboutNodeGraph,
		attachBusy,
		autoMode,
		bumpKnowledge,
		busy,
		formatPendingAttachmentContext,
		model,
		persistChat,
		persistFetches,
		preferredModels,
		uploadFocus,
		projectId,
		question,
		ragAuto,
		refreshCanvasInfo,
		runSlashCommand,
		sessionReady,
		slashSelectedIndex,
		status,
	]);

	const savePendingFetches = useCallback(async () => {
		if (!fetchToast || !projectId || savingFetches) return;
		setSavingFetches(true);
		setError(null);
		try {
			const res = await fetch('/api/knowledge/fetches', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					projectId,
					toolTrace: fetchToast.toolTrace,
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || `save fetches failed (${res.status})`);
			setFetchToast(null);
			setKnowledgeRefreshToken((n) => n + 1);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setSavingFetches(false);
		}
	}, [fetchToast, projectId, savingFetches]);

	const saveTurn = useCallback(
		async (index: number) => {
			const turn = history[index];
			if (!turn || turn.role !== 'assistant' || !turn.question || turn.saved || turn.saving) return;
			if (!projectId) {
				setError('Select a project before saving to the knowledge store.');
				return;
			}
			setHistory((prev) => prev.map((t, i) => (i === index ? { ...t, saving: true } : t)));
			setError(null);
			try {
				const res = await fetch('/api/knowledge/chat', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						projectId,
						question: turn.question,
						answer: turn.content,
						toolTrace: turn.toolTrace || [],
					}),
				});
				const data = await res.json();
				if (!res.ok || !data?.ok) throw new Error(data?.error || `save failed (${res.status})`);
				setHistory((prev) =>
					prev.map((t, i) => (i === index ? { ...t, saving: false, saved: true } : t)),
				);
				setKnowledgeRefreshToken((n) => n + 1);
			} catch (e: unknown) {
				const message = e instanceof Error ? e.message : String(e);
				setError(message);
				setHistory((prev) => prev.map((t, i) => (i === index ? { ...t, saving: false } : t)));
			}
		},
		[history, projectId],
	);

	const togglesDisabled = !projectId || busy;

	const ollamaLine =
		status == null
			? 'ollama · checking…'
			: status.ok
				? `ollama ok · ${status.models?.length || 0} free models`
				: `ollama unreachable · ${status.error || 'unknown'}`;

	const lastRouteLine = lastRoute?.model
		? lastRoute.pipeline === 'multi'
			? `last · multi → ${(lastRoute.workers || []).map((w) => `${w.role}:${w.model}`).join(' + ')} → merge:${lastRoute.mergeModel || lastRoute.model}`
			: lastRoute.mode === 'auto'
				? `last · auto → ${lastRoute.model}${lastRoute.reason ? ` · ${lastRoute.reason}` : ''}`
				: `last · ${lastRoute.model}${lastRoute.reason ? ` · ${lastRoute.reason}` : ''}`
		: null;

	useEffect(() => {
		const el = chatScrollRef.current;
		if (!el) return;
		el.scrollTop = el.scrollHeight;
	}, [history, busy]);

	useEffect(() => {
		if (!controlsOpen) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') setControlsOpen(false);
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [controlsOpen]);

	const canSend =
		!busy &&
		!attachBusy &&
		sessionReady &&
		(Boolean(question.trim()) || pendingAttachments.length > 0);

	const askForm = (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				void ask();
			}}
			className={`chat-term-composer relative mx-auto w-full ${
				dragOverAsk ? 'outline outline-1 outline-[#2dd4bf]/70 outline-offset-2' : ''
			}`}
			{...askDropHandlers}
		>
			<ComposerAttach
				ref={attachRef}
				projectId={projectId}
				disabled={busy || !sessionReady}
				hideButton
				onAttached={onAttachedToAsk}
				onBusyChange={setAttachBusy}
				onError={(message) => {
					setError(message);
				}}
			/>
			{dragOverAsk ? (
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border border-dashed border-[#2dd4bf] bg-[#02080f]/92"
				>
					<p className="m-0 px-3 text-center font-mono text-[13px] text-[#99f6e4]">
						drop → attach
						<span className="mt-1 block text-[11px] font-normal text-[#6b8499]">
							OCR / extract · max {MAX_UPLOAD_LABEL}
						</span>
					</p>
				</div>
			) : null}
			{pendingAttachments.length > 0 || attachBusy ? (
				<div className="mb-2 flex flex-wrap items-center gap-1.5">
					{attachBusy ? (
						<span className="chat-term-composer-chip border border-[#2dd4bf]/35 bg-[#2dd4bf]/10 px-2 py-0.5 text-[#99f6e4]">
							analyzing…
						</span>
					) : null}
					{pendingAttachments.map((a, idx) => (
						<span
							key={`${a.fileName}-${idx}`}
							className="chat-term-composer-chip inline-flex max-w-full items-center gap-1 border border-[#7dd3fc]/35 bg-[#061018] px-2 py-0.5 text-[#bae6fd]"
							title={a.analysisSummary || a.extractedText?.slice(0, 240) || a.fileName}
						>
							<span className="truncate">
								{attachmentIcon(a.fileName)} {a.title || a.fileName}
							</span>
							<button
								type="button"
								aria-label={`Remove ${a.title || a.fileName}`}
								className="shrink-0 cursor-pointer border-0 bg-transparent px-0.5 text-[13px] leading-none opacity-70 hover:opacity-100"
								onClick={() => removePendingAttachment(idx)}
							>
								×
							</button>
						</span>
					))}
				</div>
			) : null}
			<div className="chat-term-composer-bar relative">
				{slashMenuOpen ? (
					<SlashCommandMenu
						items={slashItems}
						selectedIndex={slashSelectedIndex}
						onSelectIndex={setSlashSelectedIndex}
						onChoose={runSlashCommand}
					/>
				) : null}
				<span className="chat-term-composer-prompt" aria-hidden>
					❯
				</span>
				<button
					type="button"
					aria-label={`Attach file (max ${MAX_UPLOAD_LABEL})`}
					title={`Attach · max ${MAX_UPLOAD_LABEL}`}
					disabled={busy || !sessionReady || attachBusy}
					onClick={() => attachRef.current?.openFilePicker()}
					className="chat-term-composer-icon mb-1 ml-0.5 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center border border-transparent text-[#6b8499] hover:border-[#2dd4bf]/30 hover:text-[#99f6e4] disabled:opacity-40"
				>
					+
				</button>
				<textarea
					ref={askTextareaRef}
					value={question}
					onChange={(e) => setQuestion(e.target.value)}
					placeholder="ask…  (/ for commands)"
					rows={1}
					disabled={busy || !sessionReady}
					aria-autocomplete="list"
					aria-controls={slashMenuOpen ? 'slash-command-listbox' : undefined}
					aria-activedescendant={
						slashMenuOpen && slashItems[slashSelectedIndex]
							? `slash-cmd-${slashItems[slashSelectedIndex].id}`
							: undefined
					}
					className="chat-term-composer-input max-h-40 min-h-[40px] flex-1 resize-none border-0 bg-transparent py-2.5 pr-1 text-[#c8d7e6] outline-none placeholder:text-[#6b8499]"
					onKeyDown={(e) => {
						if (slashMenuOpen) {
							if (e.key === 'ArrowDown') {
								e.preventDefault();
								if (!slashItems.length) return;
								setSlashSelectedIndex((i) => (i + 1) % slashItems.length);
								return;
							}
							if (e.key === 'ArrowUp') {
								e.preventDefault();
								if (!slashItems.length) return;
								setSlashSelectedIndex((i) => (i - 1 + slashItems.length) % slashItems.length);
								return;
							}
							if (e.key === 'Escape') {
								e.preventDefault();
								setQuestion('');
								return;
							}
							if (e.key === 'Enter' && !e.shiftKey) {
								e.preventDefault();
								const cmd = slashItems[slashSelectedIndex];
								if (cmd) runSlashCommand(cmd);
								return;
							}
							if (e.key === 'Tab' && slashItems[slashSelectedIndex]) {
								e.preventDefault();
								runSlashCommand(slashItems[slashSelectedIndex]);
								return;
							}
						}
						if (e.key === 'Enter' && !e.shiftKey) {
							e.preventDefault();
							void ask();
						}
					}}
					onPaste={(e) => {
						const items = e.clipboardData?.files;
						if (items && items.length > 0) {
							e.preventDefault();
							void attachRef.current?.uploadFiles(items);
						}
					}}
					onInput={(e) => {
						const el = e.currentTarget;
						el.style.height = 'auto';
						el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
					}}
				/>
				<button
					type="submit"
					aria-label={busy ? 'Sending' : 'Send'}
					disabled={!canSend}
					className="chat-term-composer-send mb-1 mr-1 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center disabled:cursor-not-allowed"
				>
					{busy || attachBusy ? (
						<span className="opacity-80">…</span>
					) : (
						<span aria-hidden className="leading-none">
							↵
						</span>
					)}
				</button>
			</div>
			<div className="chat-term-agent-row" title="Change with /model · /auto · /manual">
				<span className="chat-term-agent-label">agent</span>
				<span className="chat-term-agent-name">{activeAgent.title}</span>
				<span className="chat-term-agent-meta">
					{lastRouteLine || activeAgent.detail}
					{' · '}
					/model
				</span>
				{busy ? (
					<ChatConvoStatusPill
						phase={processState?.phase || 'thinking'}
						elapsedMs={processElapsedMs}
						label={processState?.label}
					/>
				) : null}
			</div>
		</form>
	);

	const chatPanel = (
		<section
			className="chat-term relative flex min-h-0 flex-1 flex-col overflow-hidden"
			{...chatDropHandlers}
		>
			{dragOverChat ? (
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center border-2 border-dashed border-[#2dd4bf] bg-[#02080f]/90"
				>
					<p className="m-0 px-4 text-center font-mono text-sm text-[#99f6e4]">
						drop → attach to next prompt
						<span className="mt-1 block text-xs font-normal text-[#6b8499]">
							images OCR · PDFs/text extract · max {MAX_UPLOAD_LABEL}
						</span>
					</p>
				</div>
			) : null}
			<div
				ref={chatScrollRef}
				className={`chat-term-body flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-3${isPopup ? ' chat-popup-scroll' : ''}`}
			>
				{history.length === 0 ? (
					<div className="flex flex-1 flex-col items-center justify-center px-4 py-10 text-center">
						<p className="m-0 font-mono text-[13px] tracking-tight text-[#99f6e4]">
							$ research-chat
						</p>
						<pre className="chat-term-empty mt-3 max-w-md whitespace-pre-wrap text-left">
							{sessionReady
								? `# type below · / for commands\n# drop PDF/image (max ${MAX_UPLOAD_LABEL})\n# ⚙ opens ASCII options + knowledge`
								: '# loading saved chat session…'}
						</pre>
					</div>
				) : (
					history.map((turn, index) => {
						const userParts =
							turn.role === 'user' ? splitUserAttachments(turn.content) : null;
						const promptClass =
							turn.role === 'user'
								? 'chat-term-prompt-user'
								: turn.localOnly
									? 'chat-term-prompt-local'
									: 'chat-term-prompt-asst';
						const lineClass =
							turn.role === 'user'
								? 'chat-term-line chat-term-line--user'
								: turn.localOnly
									? 'chat-term-line chat-term-line--assistant chat-term-line--local'
									: 'chat-term-line chat-term-line--assistant';
						return (
							<div key={`${turn.role}-${index}`} className={lineClass}>
								<div className="chat-term-prompt">
									<span className={promptClass}>
										{turn.role === 'user' ? '❯ you' : turn.localOnly ? '◇ sys' : '◆ asst'}
									</span>
									{turn.role === 'assistant' && turn.saved ? (
										<span className="chat-term-badge">
											{persistChat ? 'remembered' : 'saved'}
										</span>
									) : null}
									{turn.role === 'assistant' && turn.question && !turn.saved && !persistChat ? (
										<button
											type="button"
											disabled={!projectId || turn.saving || busy}
											onClick={() => void saveTurn(index)}
											className={`cursor-pointer px-1.5 py-0.5 font-mono text-[10px] font-semibold disabled:opacity-40 ${CONTROL_BTN}`}
										>
											{turn.saving ? 'saving…' : 'save → knowledge'}
										</button>
									) : null}
								</div>
								{turn.role === 'assistant' ? (
									<ChatMarkdown
										content={displayAnswerContent(turn.content, turn.chartUrls || [])}
									/>
								) : (
									<>
										<TerminalPlain text={userParts?.body || turn.content} />
										{userParts && userParts.attachments.length > 0 ? (
											<div className="chat-term-docs" aria-label="Attached documents">
												{userParts.attachments.map((name) => (
													<span key={name} className="chat-term-doc" title={name}>
														<span className="chat-term-doc-icon" aria-hidden>
															{attachmentIcon(name)}
														</span>
														<span className="chat-term-doc-name">{name}</span>
													</span>
												))}
											</div>
										) : null}
									</>
								)}
								{turn.role === 'assistant' && turn.chartUrls && turn.chartUrls.length > 0 ? (
									<div className="mt-2 flex flex-col gap-2">
										{turn.chartUrls.map((url) => (
											<a
												key={url}
												href={url}
												target="_blank"
												rel="noreferrer"
												className="chat-term-chart"
											>
												{/* eslint-disable-next-line @next/next/no-img-element */}
												<img
													src={url}
													alt="Bryan County filings chart"
													className="block h-auto w-full max-w-full"
												/>
											</a>
										))}
									</div>
								) : null}
							</div>
						);
					})
				)}
				{busy && processState ? (
					<div className="chat-term-line chat-term-line--assistant chat-term-line--local">
						<div className="chat-term-prompt">
							<span className="chat-term-prompt-local">◇ process</span>
							<span className="chat-term-badge">{processState.phase}</span>
						</div>
						<ChatProcessStatus state={processState} />
					</div>
				) : null}
			</div>
		</section>
	);

	const convoPhase: ChatProcessPhase = processState?.phase || (busy ? 'thinking' : 'idle');

	return (
		<div className={`flex h-dvh flex-col overflow-hidden ${PANEL_BG}`}>
			<header
				className={`mx-auto flex w-full ${CHAT_MAX} shrink-0 items-center justify-between gap-2 px-4 pt-2.5 pb-1.5`}
			>
				<div className="flex min-w-0 items-center gap-2.5">
					<span className="chat-term-titlebar-dot shrink-0" title="Active" aria-hidden />
					<div className="min-w-0">
						<p className="m-0 truncate font-mono text-[13px] font-semibold tracking-tight text-[#e8eeff]">
							AI Research
						</p>
						<p className="m-0 truncate font-mono text-[10px] text-[#6b8499]">
							{sessionReady
								? history.length
									? `${history.length} line${history.length === 1 ? '' : 's'} · / commands`
									: 'local · / for commands'
								: 'loading…'}
						</p>
					</div>
					<ChatConvoStatusPill
						phase={convoPhase}
						elapsedMs={busy ? processElapsedMs : undefined}
						label={processState?.label}
					/>
				</div>
				<div className="flex shrink-0 items-center gap-1.5">
					<Link
						href="/dashboard"
						className="border border-[#2dd4bf]/30 bg-[#061018] px-2.5 py-1 font-mono text-[11px] text-[#99f6e4] no-underline hover:border-[#2dd4bf]/55 hover:bg-[#0a1824]"
						title="Architecture, live health, and config knobs"
					>
						Dashboard
					</Link>
					{isPopup ? null : (
						<Link
							href="/profiles"
							className="border border-[#2dd4bf]/30 bg-[#061018] px-2.5 py-1 font-mono text-[11px] text-[#99f6e4] no-underline hover:border-[#2dd4bf]/55 hover:bg-[#0a1824]"
						>
							Profiles
							{status?.profiles?.totalProfiles != null
								? ` (${status.profiles.totalProfiles.toLocaleString()})`
								: ''}
						</Link>
					)}
					<button
						type="button"
						onClick={() => void startNewSession()}
						disabled={busy || !sessionReady}
						title="New session"
						className="cursor-pointer border border-[#2dd4bf]/30 bg-[#061018] px-2 py-1 font-mono text-[11px] text-[#99f6e4] hover:border-[#2dd4bf]/55 disabled:opacity-40"
					>
						New
					</button>
					<button
						type="button"
						aria-label={controlsOpen ? 'Hide options' : 'Open options'}
						aria-expanded={controlsOpen}
						aria-controls="research-chat-controls"
						title="Knowledge + ASCII options"
						onClick={toggleControls}
						className={`flex h-7 w-7 cursor-pointer items-center justify-center border font-mono text-sm leading-none ${
							controlsOpen
								? 'border-[#F97316]/55 bg-[#F97316]/20 text-[#FFEDD5]'
								: 'border-[#2dd4bf]/30 bg-[#061018] text-[#99f6e4] hover:border-[#2dd4bf]/55'
						}`}
					>
						⚙
					</button>
					<ThemeToggle />
				</div>
			</header>

			<main className={`relative mx-auto flex min-h-0 w-full ${CHAT_MAX} flex-1 flex-col px-3 ${PANEL_BG}`}>
				{fetchToast ? (
					<section className={`mb-2 flex flex-wrap items-center gap-3 px-3 py-2 font-mono text-sm ${NOTICE_STRIP}`}>
						<span className="font-semibold">
							Save {fetchToast.count} successful fetch{fetchToast.count === 1 ? '' : 'es'}?
						</span>
						<button
							type="button"
							onClick={() => void savePendingFetches()}
							disabled={savingFetches || !projectId}
							className={`cursor-pointer px-2.5 py-1 text-xs ${PRIMARY_BTN}`}
						>
							{savingFetches ? 'Saving…' : 'Save fetches'}
						</button>
						<button
							type="button"
							onClick={() => setFetchToast(null)}
							disabled={savingFetches}
							className={`cursor-pointer px-2.5 py-1 text-xs ${CONTROL_BTN}`}
						>
							Dismiss
						</button>
					</section>
				) : null}

				<div className="flex min-h-0 flex-1 flex-col">{chatPanel}</div>

				{controlsOpen ? (
					<div
						id="research-chat-controls"
						className={`absolute inset-x-3 bottom-[5.5rem] z-40 max-h-[min(58vh,680px)] overflow-y-auto border border-[#2dd4bf]/35 bg-[#02080f] px-3 py-3 text-[#c8d7e6] shadow-2xl${isPopup ? ' chat-popup-scroll' : ''}`}
						style={{ boxShadow: 'var(--app-ask-bar-shadow)' }}
					>
						<div className="mb-2 flex items-center justify-between gap-2">
							<pre className="m-0 font-mono text-[11px] text-[#99f6e4]">┌─ control panel ─┐</pre>
							<button
								type="button"
								onClick={() => setControlsOpen(false)}
								className={`cursor-pointer px-2 py-1 font-mono text-[11px] font-semibold ${CONTROL_BTN}`}
							>
								[ close ]
							</button>
						</div>
						<KnowledgePanel
							knowledgeStatus={status?.knowledge}
							projectId={projectId}
							onProjectIdChange={setProjectId}
							refreshToken={knowledgeRefreshToken}
							embedded
						/>
						<div className={`mt-3 border-t pt-3 ${PANEL_DIVIDER}`}>
							<AsciiOptionsPanel
								persistChat={persistChat}
								persistFetches={persistFetches}
								ragAuto={ragAuto}
								aboutNodeGraph={aboutNodeGraph}
								autoMode={autoMode}
								model={model}
								preferredModels={preferredModels}
								projectId={projectId}
								busy={busy}
								togglesDisabled={togglesDisabled}
								showAdvancedModel={showAdvancedModel}
								canvasInfo={canvasInfo}
								ollamaLine={ollamaLine}
								lastRouteLine={lastRouteLine}
								showPaste={showPaste}
								pastedJson={pastedJson}
								onPersistChat={(on) => {
									setPersistChat(on);
									writeFlag(LS_REMEMBER, projectId, on);
								}}
								onPersistFetches={(on) => {
									setPersistFetches(on);
									writeFlag(LS_FETCHES, projectId, on);
								}}
								onRagAuto={(on) => {
									setRagAuto(on);
									writeFlag(LS_RAG, projectId, on);
								}}
								onAboutNodeGraph={setAboutNodeGraph}
								onAutoMode={(on) => {
									setAutoMode(on);
									if (on) setShowAdvancedModel(false);
								}}
								onModel={(m) => {
									setModel(m);
									setAutoMode(false);
								}}
								onShowAdvancedModel={setShowAdvancedModel}
								onConnectLiveGraph={connectLiveGraph}
								onRefreshCanvas={() => void refreshCanvasInfo()}
								onTogglePaste={() => setShowPaste((v) => !v)}
								onPastedJson={setPastedJson}
								onApplyPaste={applyPastedJson}
							/>
						</div>
						<div className={`mt-3 space-y-2 border-t pt-3 font-mono text-[11px] ${PANEL_DIVIDER}`}>
							{workerTraces && workerTraces.length > 0 ? (
								<details>
									<summary className="cursor-pointer text-[#99f6e4]">
										worker traces ({workerTraces.length})
									</summary>
									<pre className={`mt-1 overflow-auto p-3 text-xs leading-snug ${INNER_SURFACE}`}>
										{JSON.stringify(
											(workerTraces as Array<Record<string, unknown>>).map((w) => ({
												id: w.id,
												role: w.role,
												model: w.model,
												answer: w.answer,
												tools: Array.isArray(w.toolTrace) ? w.toolTrace.length : 0,
											})),
											null,
											2,
										)}
									</pre>
								</details>
							) : null}
							{toolTrace && toolTrace.length > 0 ? (
								<details>
									<summary className="cursor-pointer text-[#99f6e4]">
										tool trace ({toolTrace.length})
									</summary>
									<pre className={`mt-1 overflow-auto p-3 text-xs leading-snug ${INNER_SURFACE}`}>
										{JSON.stringify(toolTrace, null, 2)}
									</pre>
								</details>
							) : null}
						</div>
					</div>
				) : null}

				<div
					className="relative z-50 shrink-0 px-0 pt-2"
					style={{ paddingBottom: 'calc(0.85rem + env(safe-area-inset-bottom))' }}
				>
					{uploadIndicator ? (
						<div
							role="status"
							aria-live="polite"
							className="mb-2 flex w-full items-start justify-between gap-3 border border-[#2dd4bf]/30 bg-[#02080f] px-3 py-2 font-mono text-[13px] text-[#c8d7e6]"
						>
							<div>
								<p className="m-0">
									ready: {uploadIndicator.title || `${uploadIndicator.count} file${uploadIndicator.count === 1 ? '' : 's'}`}
								</p>
								<p className="m-0 mt-0.5 text-[11px] text-[#6b8499]">attached for next prompt</p>
							</div>
							<button
								type="button"
								aria-label="Dismiss"
								onClick={() => setUploadIndicator(null)}
								className="shrink-0 cursor-pointer border-0 bg-transparent px-1 text-[13px] leading-none text-[#6b8499] hover:text-[#99f6e4]"
							>
								×
							</button>
						</div>
					) : null}
					{error ? <p className="mb-2 px-1 font-mono text-sm text-rose-300">{error}</p> : null}
					{askForm}
				</div>
			</main>
		</div>
	);
}

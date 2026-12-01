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
import ThemeToggle from '@/components/ThemeToggle';
import OllamaStatusBar from '@/components/OllamaStatusBar';
import SlashCommandMenu from '@/components/SlashCommandMenu';
import type { CanvasSnapshot } from '@/lib/research/canvasSnapshot';
import { parseCanvasSnapshotJson } from '@/lib/research/canvasSnapshot';
import {
	captureCanvasSnapshotForResearch,
	formatCanvasInfo,
	openLiveFinraGraphWindow,
} from '@/lib/research/captureCanvasSnapshotClient';
import { getFinraAppOrigin } from '@/lib/research/finraApp';
import {
	DEFAULT_RESEARCH_MODEL,
	filterFreeLocalOllamaModels,
	PREFERRED_CHAT_MODELS,
} from '@/lib/research/ollama';
import { isResearchChatModel, RESEARCH_AUTO_MODEL } from '@/lib/research/orchestrator';
import {
	attachmentIcon,
	splitUserAttachments,
	TerminalPlain,
} from '@/lib/research/chatTerminal';
import {
	filterSlashCommands,
	isSlashDraft,
	STATIC_SLASH_COMMANDS,
	type SlashCommand,
} from '@/lib/research/slashCommands';
import type {
	SuggestedExample,
	SuggestedExampleGroups,
} from '@/lib/research/suggestedExamples';
import {
	CHIP,
	CHIP_ACCENT,
	CONTROL_BTN,
	CONTROL_INPUT,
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

const BRYAN_PROJECT_NAME = 'Bryan County';
const SEISMIC_PROJECT_NAME = 'OK TX Seismic';
const TORNADO_PROJECT_NAME = 'OK TX Tornadoes';
const RESEARCH_DRIVE_PROJECT_NAME = 'Research Drive';
const ChatMarkdown = dynamic(() => import('@/components/ChatMarkdown'), {
	loading: () => null,
});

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
	const [error, setError] = useState<string | null>(null);
	const chatScrollRef = useRef<HTMLDivElement | null>(null);
	/** Knowledge + options drawer opened from the icon under Ask. */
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
	const [suggestedExamples, setSuggestedExamples] = useState<SuggestedExampleGroups | null>(null);
	const [suggestedExamplesError, setSuggestedExamplesError] = useState<string | null>(null);
	/** Highlighted row in the `/` slash-command menu. */
	const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);
	const askTextareaRef = useRef<HTMLTextAreaElement | null>(null);
	const liveWindowRef = useRef<Window | null>(null);

	useEffect(() => {
		if (!controlsOpen || suggestedExamples) return;
		let cancelled = false;
		void import('@/lib/research/suggestedExamples')
			.then((module) => {
				if (!cancelled) setSuggestedExamples(module.suggestedExamples);
			})
			.catch((cause: unknown) => {
				if (!cancelled) {
					setSuggestedExamplesError(
						cause instanceof Error ? cause.message : String(cause),
					);
				}
			});
		return () => {
			cancelled = true;
		};
	}, [controlsOpen, suggestedExamples]);

	const toggleControls = useCallback(() => {
		setControlsOpen((prev) => !prev);
	}, []);

	const preferredModels = useMemo(() => {
		const models = filterFreeLocalOllamaModels(status?.models || []).filter(isResearchChatModel);
		const prefer = [...PREFERRED_CHAT_MODELS];
		const ordered = [...prefer.filter((m) => models.includes(m)), ...models.filter((m) => !prefer.includes(m))];
		return ordered.length ? ordered : prefer;
	}, [status]);

	const slashItems = useMemo(
		() => (isSlashDraft(question) ? filterSlashCommands(question, preferredModels) : []),
		[question, preferredModels],
	);
	const slashMenuOpen = isSlashDraft(question);

	useEffect(() => {
		setSlashSelectedIndex(0);
	}, [question]);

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

			if (cmd.id === 'load') {
				setQuestion('/load ');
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
				pushLocalNotice(`Model set to **${name}** (manual mode).`);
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
						'Type `/load` then pick a model. Arrow keys move · Enter selects · Esc closes.',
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
		setBusy(true);
		setError(null);
		setToolTrace(null);
		setWorkerTraces(null);
		setLastRoute(null);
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
			const res = await fetch('/api/chat', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					question: questionText,
					model: requestedModel,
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
			const data = await res.json();
			if (!res.ok || !data?.ok) {
				throw new Error(data?.error || `chat failed (${res.status})`);
			}
			if (focusTitles.length) setUploadFocus(null);
			const route = data?.route && typeof data.route === 'object' ? data.route : null;
			setLastRoute(
				route
					? {
							mode: route.mode,
							model: route.model || data.model,
							reason: route.reason,
							pipeline: route.pipeline,
							workers: Array.isArray(route.workers) ? route.workers : undefined,
							mergeModel: route.mergeModel,
						}
					: { mode: autoMode ? 'auto' : 'manual', model: data.model, pipeline: 'single' },
			);
			const trace = Array.isArray(data.toolTrace) ? data.toolTrace : [];
			const answer = String(data.answer || '');
			const chartUrls = extractChartUrls(trace, answer);
			setHistory((prev) => [
				...prev,
				{
					role: 'assistant',
					content: answer,
					question: questionText,
					toolTrace: trace,
					chartUrls,
					saved: Boolean(data?.knowledge?.persistChat),
				},
			]);
			setToolTrace(trace);
			setWorkerTraces(Array.isArray(data.workerTraces) ? data.workerTraces : null);
			if (data?.knowledge?.persistScheduled) bumpKnowledge();

			const fetchCount = countSuccessfulFetches(trace);
			if (canPersist && !persistFetches && fetchCount > 0) {
				setFetchToast({ count: fetchCount, toolTrace: trace });
			} else {
				setFetchToast(null);
			}
		} catch (e: unknown) {
			const message = e instanceof Error ? e.message : String(e);
			setError(message);
			setHistory((prev) => [...prev, { role: 'assistant', content: `Error: ${message}` }]);
			// Restore pending attachments if the ask failed before the model answered.
			if (attachmentsForAsk.length) {
				setPendingAttachments((prev) =>
					prev.length ? prev : attachmentsForAsk,
				);
			}
		} finally {
			setBusy(false);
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

	const applyBryanExample = useCallback(
		async (example: SuggestedExample) => {
			if (busy) return;
			setError(null);
			const wantedName = example.projectName || BRYAN_PROJECT_NAME;
			let activeId: string | null = projectId;
			try {
				const res = await fetch('/api/knowledge/projects', { cache: 'no-store' });
				const data = await res.json();
				const list = Array.isArray(data?.projects) ? data.projects : [];
				const wanted = list.find(
					(p: { name?: string }) => String(p?.name || '') === wantedName,
				) as { id?: string } | undefined;
				if (wanted?.id) {
					activeId = wanted.id;
					setProjectId(wanted.id);
					try {
						window.localStorage.setItem('research.activeProjectId', wanted.id);
					} catch {
						/* ignore */
					}
				} else if (wantedName === SEISMIC_PROJECT_NAME) {
					setError(
						`Knowledge project "${SEISMIC_PROJECT_NAME}" not found. Run pnpm seismic:download && pnpm seismic:ingest.`,
					);
					return;
				} else if (wantedName === TORNADO_PROJECT_NAME) {
					setError(
						`Knowledge project "${TORNADO_PROJECT_NAME}" not found. Run pnpm tornado:download && pnpm tornado:ingest.`,
					);
					return;
				} else if (wantedName === RESEARCH_DRIVE_PROJECT_NAME) {
					setError(
						`Knowledge project "${RESEARCH_DRIVE_PROJECT_NAME}" not found. Run pnpm research-drive:ocr && pnpm research-drive:ingest.`,
					);
					return;
				}
			} catch {
				/* keep current project */
			}
			setRagAuto(true);
			if (activeId) writeFlag(LS_RAG, activeId, true);
			if (example.useCanvas) setAboutNodeGraph(true);
			await ask(example.question, {
				projectId: activeId,
				ragAuto: true,
				aboutNodeGraph: Boolean(example.useCanvas) || aboutNodeGraph,
			});
		},
		[aboutNodeGraph, ask, busy, projectId],
	);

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

	const askForm = (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				void ask();
			}}
			className={`relative mx-auto flex w-full max-w-[920px] flex-col gap-2 ${
				dragOverAsk ? 'rounded-lg ring-2 ring-[#3b82f6] ring-offset-2 ring-offset-[var(--app-ask-bar-bg)]' : ''
			}`}
			{...askDropHandlers}
		>
			{dragOverAsk ? (
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-[#3b82f6] bg-[#0a1430]/88"
				>
					<p className="m-0 px-3 text-center text-sm font-semibold text-[#e8eeff]">
						Drop to attach to this question
						<span className="mt-1 block text-xs font-normal opacity-70">
							Images are OCR’d · PDFs/text extracted · max {MAX_UPLOAD_LABEL}
						</span>
					</p>
				</div>
			) : null}
			{pendingAttachments.length > 0 || attachBusy ? (
				<div className="flex flex-wrap items-center gap-1.5">
					{attachBusy ? (
						<span className="rounded-md border border-[#3b82f6]/35 bg-[#3b82f6]/15 px-2 py-1 text-[11px] text-[#e8eeff]">
							Analyzing / OCR…
						</span>
					) : null}
					{pendingAttachments.map((a, idx) => (
						<span
							key={`${a.fileName}-${idx}`}
							className="inline-flex max-w-full items-center gap-1 rounded-md border border-emerald-400/35 bg-emerald-950/50 px-2 py-1 text-[11px] text-emerald-100"
							title={a.analysisSummary || a.extractedText?.slice(0, 240) || a.fileName}
						>
							<span className="truncate">
								📎 {a.title || a.fileName}
								{a.analysisKind === 'ocr'
									? ' · OCR'
									: a.analysisKind === 'pdf_text'
										? ' · PDF'
										: a.analysisKind === 'plain_text'
											? ' · text'
											: ''}
							</span>
							<button
								type="button"
								aria-label={`Remove ${a.title || a.fileName}`}
								className="shrink-0 cursor-pointer rounded px-0.5 opacity-70 hover:opacity-100"
								onClick={() => removePendingAttachment(idx)}
							>
								×
							</button>
						</span>
					))}
				</div>
			) : null}
			<div className="relative flex w-full items-end gap-2">
				<div className="relative min-w-0 flex-1">
					{slashMenuOpen ? (
						<SlashCommandMenu
							items={slashItems}
							selectedIndex={slashSelectedIndex}
							onSelectIndex={setSlashSelectedIndex}
							onChoose={runSlashCommand}
						/>
					) : null}
					<textarea
						ref={askTextareaRef}
						value={question}
						onChange={(e) => setQuestion(e.target.value)}
						placeholder={`Ask… type / for quick commands · drag image/PDF (OCR, max ${MAX_UPLOAD_LABEL})`}
						rows={2}
						disabled={busy || !sessionReady}
						aria-autocomplete="list"
						aria-controls={slashMenuOpen ? 'slash-command-listbox' : undefined}
						aria-activedescendant={
							slashMenuOpen && slashItems[slashSelectedIndex]
								? `slash-cmd-${slashItems[slashSelectedIndex].id}`
								: undefined
						}
						className={`max-h-40 min-h-[52px] w-full resize-y p-2.5 font-[inherit] ${CONTROL_INPUT}`}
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
					/>
				</div>
				<div className="flex flex-col items-center gap-1.5">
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
					<button
						type="submit"
						disabled={
							busy ||
							attachBusy ||
							!sessionReady ||
							(!question.trim() && pendingAttachments.length === 0)
						}
						className={`min-h-[36px] min-w-[64px] cursor-pointer px-2.5 py-1.5 text-sm disabled:cursor-wait ${PRIMARY_BTN}`}
					>
						{busy ? '…' : attachBusy ? 'OCR' : 'Ask'}
					</button>
					<button
						type="button"
						aria-label={controlsOpen ? 'Hide control panel' : 'Open control panel'}
						aria-expanded={controlsOpen}
						aria-controls="research-chat-controls"
						title="Knowledge, options & suggested questions"
						onClick={toggleControls}
						className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border text-base leading-none ${
							controlsOpen
								? 'border-[#F97316]/55 bg-[#F97316]/20 text-[#FFEDD5]'
								: 'border-[#3b82f6]/40 bg-[lab(5_4.06_-17.11_/0.55)] text-[#e8eeff] hover:bg-[lab(5_4.06_-17.11_/0.75)]'
						}`}
					>
						⚙
					</button>
				</div>
			</div>
		</form>
	);

	const chatPanel = (
		<section
			className={`chat-term relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[#1e3a8a]/50 dark:border-[#3b82f6]/35`}
			{...chatDropHandlers}
		>
			{dragOverChat ? (
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-[#2dd4bf] bg-[#02080f]/90"
				>
					<p className="m-0 px-4 text-center font-mono text-sm text-[#99f6e4]">
						drop → attach to next prompt
						<span className="mt-1 block text-xs font-normal text-[#6b8499]">
							images OCR · PDFs/text extract · max {MAX_UPLOAD_LABEL}
						</span>
					</p>
				</div>
			) : null}
			<div className="chat-term-titlebar flex shrink-0 items-center justify-between gap-2 px-3 py-2">
				<div className="min-w-0">
					<p className="m-0 flex items-center gap-2 font-mono text-[11px] tracking-wide text-[#99f6e4]">
						<span className="chat-term-titlebar-dot" aria-hidden />
						<span>Q&amp;A · terminal</span>
					</p>
					{sessionReady && history.length > 0 ? (
						<p className="m-0 truncate font-mono text-[10px] text-[#6b8499]">
							{history.length} line{history.length === 1 ? '' : 's'} · durable context until new session
							{sessionMeta?.createdAt
								? ` · ${new Date(sessionMeta.createdAt).toLocaleString()}`
								: ''}
						</p>
					) : sessionReady ? (
						<p className="m-0 font-mono text-[10px] text-[#6b8499]">
							ready · type / for commands · drop docs onto the ask bar
						</p>
					) : (
						<p className="m-0 font-mono text-[10px] text-[#6b8499]">loading session…</p>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-1.5">
					<button
						type="button"
						onClick={() => void startNewSession()}
						disabled={busy || !sessionReady}
						title="Clear the chat and start a fresh session (current history is archived on disk)"
						className={`cursor-pointer px-2 py-1 font-mono text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${CONTROL_BTN}`}
					>
						New session
					</button>
				</div>
			</div>
			<div
				ref={chatScrollRef}
				className={`chat-term-body flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 py-2.5${isPopup ? ' chat-popup-scroll' : ''}`}
			>
				{history.length === 0 ? (
					<pre className="chat-term-empty m-0 whitespace-pre-wrap font-mono text-[12px] leading-relaxed">
						{sessionReady
							? `$ waiting for input_\n# drag image/PDF onto ask bar (max ${MAX_UPLOAD_LABEL})\n# / for quick commands · Auto-retrieve for local corpus Q&A`
							: '$ loading saved chat session…'}
					</pre>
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
			</div>
		</section>
	);

	return (
		<div className={`flex h-dvh flex-col overflow-hidden ${PANEL_BG}`}>
		<main
			className={`mx-auto flex min-h-0 w-full max-w-[920px] flex-1 flex-col px-4 ${PANEL_BG} ${
				isPopup ? 'pt-2' : 'pt-4'
			}`}
		>
			{isPopup ? null : (
				<header className="mb-4">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<p className="m-0 text-[13px] opacity-70">local only · Ollama</p>
						<div className="flex items-center gap-2">
							<Link
								href="/dashboard"
								className={`px-2.5 py-1 text-xs font-semibold no-underline ${CONTROL_BTN}`}
								title="Architecture, live health, and config knobs"
							>
								Dashboard
							</Link>
							<Link
								href="/profiles"
								className={`px-2.5 py-1 text-xs font-semibold no-underline ${CONTROL_BTN}`}
							>
								Profiles &amp; Alignment
								{status?.profiles?.totalProfiles != null
									? ` (${status.profiles.totalProfiles.toLocaleString()})`
									: ''}{' '}
								→
							</Link>
							<ThemeToggle />
						</div>
					</div>
					<h1 className="my-1.5 text-[24px] font-semibold tracking-tight">AI Research Tool</h1>
					<p className="m-0 max-w-4xl text-xs leading-relaxed opacity-80">
						Query local <strong>Bryan County</strong> OKCountyRecords filings (2016→current): grantor, grantee,
						legal, book/pages, charts, and detail URLs. Connect the <strong>FINRA/SEC canvas</strong> and use{' '}
						<strong>CRD ↔ deed / unclaimed names</strong> to hunt shared name patterns. Select the Bryan
						project, turn on <strong>Auto-retrieve</strong>, then pick a suggested question below.
					</p>
				</header>
			)}

			<div className="shrink-0">
				<OllamaStatusBar />
			</div>

			{fetchToast ? (
				<section className={`mb-4 flex flex-wrap items-center gap-3 px-3 py-2.5 text-sm ${NOTICE_STRIP}`}>
					<span className="font-semibold">
						Save {fetchToast.count} successful fetch{fetchToast.count === 1 ? '' : 'es'} to this project?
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

			<div className="flex min-h-0 flex-1 flex-col pt-2">
				{chatPanel}
			</div>

			<div
				className={`relative z-50 shrink-0 border-t px-4 pt-3 backdrop-blur ${PANEL_DIVIDER}`}
				style={{
					paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))',
					background: 'var(--app-ask-bar-bg)',
					boxShadow: 'var(--app-ask-bar-shadow)',
				}}
				{...askDropHandlers}
			>
				{controlsOpen ? (
					<div
						id="research-chat-controls"
						className={`absolute inset-x-0 bottom-full z-40 mx-auto mb-2 max-h-[min(62vh,720px)] w-full max-w-[920px] overflow-y-auto rounded-lg border px-3 py-3 shadow-2xl ${PANEL_OUTLINE} ${PANEL_BG}${isPopup ? ' chat-popup-scroll' : ''}`}
						style={{ boxShadow: 'var(--app-ask-bar-shadow)' }}
					>
						<div className="mb-2 flex items-center justify-between gap-2">
							<p className="m-0 text-sm font-semibold text-[#e8eeff]">Control panel</p>
							<button
								type="button"
								onClick={() => setControlsOpen(false)}
								className={`cursor-pointer px-2 py-1 text-[11px] font-semibold ${CONTROL_BTN}`}
							>
								Close
							</button>
						</div>
						<KnowledgePanel
							knowledgeStatus={status?.knowledge}
							projectId={projectId}
							onProjectIdChange={setProjectId}
							refreshToken={knowledgeRefreshToken}
							embedded
						/>
						<div className={`mt-3 space-y-3 border-t pt-3 ${PANEL_DIVIDER}`}>
							<p className="m-0 text-sm font-semibold text-[#e8eeff]">Options &amp; suggested questions</p>

					<section className={`space-y-2 px-3 py-2.5 ${NOTICE_STRIP}`}>
						<p className="m-0 text-xs font-semibold text-[#e8eeff]">
							Disk retention — toggles write research (including FINRA-related Q&amp;A) to local disk
							under the active project
							{status?.knowledge?.path ? (
								<>
									{' '}
									(<code className="text-[0.95em]">{status.knowledge.path}</code>)
								</>
							) : null}
							. Defaults stay off.
						</p>
						{!projectId ? (
							<p className="m-0 text-xs opacity-80">
								Select a project above to enable remember / save toggles.
							</p>
						) : null}
						<div className="flex flex-wrap gap-x-4 gap-y-2">
							<label className="flex cursor-pointer select-none items-center gap-2 text-[13px] font-semibold">
								<input
									type="checkbox"
									checked={persistChat}
									disabled={togglesDisabled}
									onChange={(e) => {
										const on = e.target.checked;
										setPersistChat(on);
										writeFlag(LS_REMEMBER, projectId, on);
									}}
									className="h-[15px] w-[15px]"
								/>
								<span>Remember answers</span>
								<span className="font-normal opacity-70">save Q+A (+ tools) after each ask</span>
							</label>
							<label className="flex cursor-pointer select-none items-center gap-2 text-[13px] font-semibold">
								<input
									type="checkbox"
									checked={persistFetches}
									disabled={togglesDisabled}
									onChange={(e) => {
										const on = e.target.checked;
										setPersistFetches(on);
										writeFlag(LS_FETCHES, projectId, on);
									}}
									className="h-[15px] w-[15px]"
								/>
								<span>Save successful fetches</span>
								<span className="font-normal opacity-70">index fetch_url bodies</span>
							</label>
							<label className="flex cursor-pointer select-none items-center gap-2 text-[13px] font-semibold">
								<input
									type="checkbox"
									checked={ragAuto}
									disabled={togglesDisabled}
									onChange={(e) => {
										const on = e.target.checked;
										setRagAuto(on);
										writeFlag(LS_RAG, projectId, on);
									}}
									className="h-[15px] w-[15px]"
								/>
								<span>Auto-retrieve</span>
								<span className="font-normal opacity-70">inject local snippets before answering</span>
							</label>
						</div>
					</section>

					<label
						className={`flex cursor-pointer select-none items-center gap-2.5 px-3 py-2.5 text-sm font-semibold ${
							aboutNodeGraph ? 'border border-[#F97316]/45 bg-[#F97316]/15' : INNER_SURFACE
						}`}
					>
						<input
							type="checkbox"
							checked={aboutNodeGraph}
							onChange={(e) => setAboutNodeGraph(e.target.checked)}
							disabled={busy}
							className="h-4 w-4"
						/>
						<span>Question about node graph</span>
						<span className="text-xs font-normal opacity-70">
							{aboutNodeGraph
								? 'Attaches live/pasted canvas · uses inspect_canvas_graph'
								: 'Off · leave unchecked for CRD / firm roster / BrokerCheck'}
						</span>
					</label>

					<section className={`flex flex-wrap items-center gap-3 p-3 ${INNER_SURFACE}`}>
						<label className="flex cursor-pointer select-none items-center gap-2 text-[13px] font-semibold">
							<input
								type="checkbox"
								checked={autoMode}
								onChange={(e) => {
									const on = e.target.checked;
									setAutoMode(on);
									if (on) setShowAdvancedModel(false);
								}}
								disabled={busy}
								className="h-[15px] w-[15px]"
							/>
							<span>Auto model</span>
							<span className="font-normal opacity-70">
								{autoMode ? 'one GPU-resident model, no planner swap' : 'manual override'}
							</span>
						</label>
						{!autoMode || showAdvancedModel ? (
							<label className="flex items-center gap-2">
								<span className="text-[13px] opacity-80">Model</span>
								<select
									value={model}
									onChange={(e) => {
										setModel(e.target.value);
										setAutoMode(false);
									}}
									disabled={busy}
									className={`min-w-[180px] px-2 py-1.5 ${CONTROL_INPUT}`}
								>
									{preferredModels.map((m) => (
										<option key={m} value={m}>
											{m}
										</option>
									))}
								</select>
							</label>
						) : (
							<button
								type="button"
								onClick={() => {
									setShowAdvancedModel(true);
									setAutoMode(false);
								}}
								disabled={busy}
								className={`cursor-pointer px-2 py-1 text-xs ${CONTROL_BTN}`}
							>
								Advanced…
							</button>
						)}
						<span className="text-[13px] opacity-75">
							{status == null
								? 'Checking Ollama…'
								: status.ok
									? `Ollama ok · ${status.models?.length || 0} free models`
									: `Ollama unreachable: ${status.error || 'unknown error'}`}
						</span>
						<span className="text-[13px] opacity-75">{canvasInfo}</span>
						{lastRoute?.model ? (
							<span className="max-w-full text-xs opacity-85">
								Last route:{' '}
								{lastRoute.pipeline === 'multi'
									? `Auto multi → ${(lastRoute.workers || []).map((w) => `${w.role}:${w.model}`).join(' + ')} → merge:${lastRoute.mergeModel || lastRoute.model}`
									: lastRoute.mode === 'auto'
										? `Auto → ${lastRoute.model}`
										: lastRoute.model}
								{lastRoute.reason ? ` · ${lastRoute.reason}` : ''}
							</span>
						) : null}
						<button
							type="button"
							onClick={connectLiveGraph}
							disabled={busy}
							className={`cursor-pointer px-2 py-1 text-xs ${CONTROL_BTN}`}
						>
							Connect live graph
						</button>
						<button
							type="button"
							onClick={() => void refreshCanvasInfo()}
							disabled={busy}
							className={`cursor-pointer px-2 py-1 text-xs ${CONTROL_BTN}`}
						>
							Refresh canvas
						</button>
						<button
							type="button"
							onClick={() => setShowPaste((v) => !v)}
							disabled={busy}
							className={`cursor-pointer px-2 py-1 text-xs ${CONTROL_BTN}`}
						>
							{showPaste ? 'Hide paste' : 'Paste snapshot'}
						</button>
					</section>

					{showPaste ? (
						<section className={`p-3 ${INNER_SURFACE}`}>
							<p className="mb-2 text-xs opacity-70">
								Paste canvas snapshot JSON from the live app (Copy canvas for research), then Apply.
							</p>
							<textarea
								value={pastedJson}
								onChange={(e) => setPastedJson(e.target.value)}
								rows={5}
								placeholder='{"nodeCount":…,"nodes":[…],…}'
								className={`mb-2 w-full resize-y p-2 font-mono text-xs ${CONTROL_INPUT}`}
							/>
							<button
								type="button"
								onClick={applyPastedJson}
								className={`cursor-pointer px-2.5 py-1.5 text-xs font-semibold ${CONTROL_BTN}`}
							>
								Apply pasted snapshot
							</button>
						</section>
					) : null}

					{!suggestedExamples ? (
						<p
							role={suggestedExamplesError ? 'alert' : 'status'}
							className="m-0 px-3 py-3 text-xs opacity-70"
						>
							{suggestedExamplesError
								? `Could not load suggested questions: ${suggestedExamplesError}`
								: 'Loading suggested questions…'}
						</p>
					) : null}
					<section className={`px-3 py-3 ${INNER_SURFACE}`}>
						<div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
							<p className="m-0 text-sm font-semibold text-[#e8eeff]">
								Suggested research questions
							</p>
							<p className="m-0 text-[11px] opacity-70">
								Click to ask · Auto-retrieve on · Bryan project · CRD chip also captures canvas
							</p>
						</div>
						<div className="flex flex-wrap gap-2">
							{suggestedExamples?.bryan.map((example) => (
								<button
									key={example.label}
									type="button"
									disabled={busy}
									title={example.question}
									onClick={() => void applyBryanExample(example)}
									className={`max-w-full cursor-pointer px-2.5 py-1.5 text-left text-xs font-medium disabled:opacity-50 ${
										example.useCanvas ? CHIP_ACCENT : CHIP
									}`}
								>
									{example.label}
								</button>
							))}
						</div>
						<div className={`mt-3 border-t pt-3 ${PANEL_DIVIDER}`}>
							<div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
								<p className="m-0 text-sm font-semibold text-[#e8eeff]">
									Oklahoma / Texas seismic (USGS)
								</p>
								<p className="m-0 text-[11px] opacity-70">
									Select project <strong>OK TX Seismic</strong> · Auto-retrieve on · M≥2.5 since 2016
								</p>
							</div>
							<div className="flex flex-wrap gap-2">
								{suggestedExamples?.seismic.map((example) => (
									<button
										key={example.label}
										type="button"
										disabled={busy}
										title={example.question}
										onClick={() => void applyBryanExample(example)}
										className={`max-w-full cursor-pointer px-2.5 py-1.5 text-left text-xs font-medium disabled:opacity-50 ${CHIP}`}
									>
										{example.label}
									</button>
								))}
							</div>
						</div>
						<div className={`mt-3 border-t pt-3 ${PANEL_DIVIDER}`}>
							<div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
								<p className="m-0 text-sm font-semibold text-[#e8eeff]">
									Oklahoma / Texas tornadoes (SPC + NCEI)
								</p>
								<p className="m-0 text-[11px] opacity-70">
									Select project <strong>OK TX Tornadoes</strong> · Auto-retrieve on · since 2016
								</p>
							</div>
							<div className="flex flex-wrap gap-2">
								{suggestedExamples?.tornado.map((example) => (
									<button
										key={example.label}
										type="button"
										disabled={busy}
										title={example.question}
										onClick={() => void applyBryanExample(example)}
										className={`max-w-full cursor-pointer px-2.5 py-1.5 text-left text-xs font-medium disabled:opacity-50 ${CHIP}`}
									>
										{example.label}
									</button>
								))}
							</div>
						</div>
						<div className={`mt-3 border-t pt-3 ${PANEL_DIVIDER}`}>
							<div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
								<p className="m-0 text-sm font-semibold text-[#e8eeff]">
									Research Drive (OCR / family records)
								</p>
								<p className="m-0 text-[11px] opacity-70">
									Selects project <strong>Research Drive</strong> · Auto-retrieve on · Ella Macek /
									Fort Bend
								</p>
							</div>
							<div className="flex flex-wrap gap-2">
								{suggestedExamples?.researchDrive.map((example) => (
									<button
										key={example.label}
										type="button"
										disabled={busy}
										title={example.question}
										onClick={() => void applyBryanExample(example)}
										className={`max-w-full cursor-pointer px-2.5 py-1.5 text-left text-xs font-medium disabled:opacity-50 ${CHIP}`}
									>
										{example.label}
									</button>
								))}
							</div>
						</div>
					</section>
						</div>
						<div className={`mt-3 space-y-2 border-t pt-3 ${PANEL_DIVIDER}`}>
							{workerTraces && workerTraces.length > 0 ? (
								<details className="mt-2">
									<summary className="cursor-pointer">Worker traces ({workerTraces.length})</summary>
									<pre className={`overflow-auto p-3 text-xs leading-snug ${INNER_SURFACE}`}>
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
								<details className="mt-4">
									<summary className="cursor-pointer">Tool trace ({toolTrace.length})</summary>
									<pre className={`overflow-auto p-3 text-xs leading-snug ${INNER_SURFACE}`}>
										{JSON.stringify(toolTrace, null, 2)}
									</pre>
								</details>
							) : null}


						</div>
					</div>
				) : null}
				{uploadIndicator ? (
					<div
						role="status"
						aria-live="polite"
						className="mx-auto mb-2 flex w-full max-w-[920px] items-start justify-between gap-3 rounded-md border border-emerald-400/35 bg-emerald-950/60 px-3 py-2 text-xs text-emerald-100"
					>
						<div>
							<p className="m-0 font-semibold">
								Ready for this question: {uploadIndicator.title || `${uploadIndicator.count} file${uploadIndicator.count === 1 ? '' : 's'}`}
								{uploadIndicator.count > 1 ? ` (+${uploadIndicator.count - 1} more)` : ''}
							</p>
							<p className="m-0 mt-0.5 opacity-85">
								OCR / text extract is attached as context for your next Ask
								{projectId ? ' (also saved to the knowledge project when selected)' : ''}.
							</p>
						</div>
						<button
							type="button"
							aria-label="Dismiss upload confirmation"
							onClick={() => setUploadIndicator(null)}
							className="shrink-0 cursor-pointer rounded px-1 text-base leading-none opacity-75 hover:opacity-100"
						>
							×
						</button>
					</div>
				) : null}
				{error ? (
					<p className="mx-auto mb-2 max-w-[920px] text-sm text-rose-300">{error}</p>
				) : null}
				{askForm}
			</div>
		</main>
		</div>
	);
}

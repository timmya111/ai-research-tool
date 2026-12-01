/**
 * Chat-only font preferences (localStorage + CSS --chat-term-font).
 * Does not change Profiles / Dashboard typefaces.
 */

export const CHAT_FONT_LS_KEY = 'research.chatFont.v1';

export type ChatFontPreset = {
	id: string;
	label: string;
	/** CSS font-family stack (without trailing generics). */
	family: string;
	/** Google Fonts family query, if remote. */
	google?: string;
	weight?: number;
};

export const CHAT_FONT_PRESETS: readonly ChatFontPreset[] = [
	{
		id: 'ibm-plex-mono',
		label: 'IBM Plex Mono (light)',
		family: '"IBM Plex Mono"',
		google: 'IBM+Plex+Mono:wght@300;400;500',
		weight: 300,
	},
	{
		id: 'jetbrains-mono',
		label: 'JetBrains Mono',
		family: '"JetBrains Mono"',
		google: 'JetBrains+Mono:wght@300;400;500',
		weight: 300,
	},
	{
		id: 'source-code-pro',
		label: 'Source Code Pro',
		family: '"Source Code Pro"',
		google: 'Source+Code+Pro:wght@300;400;500',
		weight: 300,
	},
	{
		id: 'fira-code',
		label: 'Fira Code',
		family: '"Fira Code"',
		google: 'Fira+Code:wght@300;400;500',
		weight: 300,
	},
	{
		id: 'spline',
		label: 'Spline Sans Mono (app default)',
		family: 'var(--font-spline-sans-mono)',
		weight: 400,
	},
	{
		id: 'system',
		label: 'System mono',
		family: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas',
		weight: 400,
	},
] as const;

export const DEFAULT_CHAT_FONT_ID = 'ibm-plex-mono';

export type ChatFontSelection = {
	presetId: string;
	/** When presetId === 'custom', a Google Fonts family name e.g. "Space Mono". */
	customFamily: string;
};

export function loadChatFontSelection(): ChatFontSelection {
	if (typeof window === 'undefined') {
		return { presetId: DEFAULT_CHAT_FONT_ID, customFamily: '' };
	}
	try {
		const raw = window.localStorage.getItem(CHAT_FONT_LS_KEY);
		if (!raw) return { presetId: DEFAULT_CHAT_FONT_ID, customFamily: '' };
		const parsed = JSON.parse(raw) as Partial<ChatFontSelection>;
		const presetId = String(parsed.presetId || DEFAULT_CHAT_FONT_ID);
		const customFamily = String(parsed.customFamily || '').trim();
		if (presetId === 'custom' || CHAT_FONT_PRESETS.some((p) => p.id === presetId)) {
			return { presetId, customFamily };
		}
	} catch {
		/* ignore */
	}
	return { presetId: DEFAULT_CHAT_FONT_ID, customFamily: '' };
}

export function saveChatFontSelection(sel: ChatFontSelection): void {
	if (typeof window === 'undefined') return;
	try {
		window.localStorage.setItem(CHAT_FONT_LS_KEY, JSON.stringify(sel));
	} catch {
		/* ignore */
	}
}

function googleHref(familyQuery: string): string {
	return `https://fonts.googleapis.com/css2?family=${familyQuery}&display=swap`;
}

function ensureStylesheet(id: string, href: string): void {
	if (typeof document === 'undefined') return;
	let link = document.getElementById(id) as HTMLLinkElement | null;
	if (!link) {
		link = document.createElement('link');
		link.id = id;
		link.rel = 'stylesheet';
		document.head.appendChild(link);
	}
	if (link.href !== href) link.href = href;
}

/** Apply selection to documentElement CSS vars used by .chat-term / .chat-term-composer. */
export function applyChatFont(sel: ChatFontSelection): void {
	if (typeof document === 'undefined') return;
	const root = document.documentElement;

	if (sel.presetId === 'custom' && sel.customFamily.trim()) {
		const name = sel.customFamily.trim().replace(/["']/g, '');
		const query = encodeURIComponent(name).replace(/%20/g, '+') + ':wght@300;400;500';
		ensureStylesheet('research-chat-font', googleHref(query));
		root.style.setProperty('--chat-term-font', `"${name}", ui-monospace, monospace`);
		root.style.setProperty('--chat-term-font-weight', '300');
		return;
	}

	const preset =
		CHAT_FONT_PRESETS.find((p) => p.id === sel.presetId) ||
		CHAT_FONT_PRESETS.find((p) => p.id === DEFAULT_CHAT_FONT_ID)!;

	if (preset.google) {
		ensureStylesheet('research-chat-font', googleHref(preset.google));
	}
	root.style.setProperty(
		'--chat-term-font',
		`${preset.family}, ui-monospace, monospace`,
	);
	root.style.setProperty('--chat-term-font-weight', String(preset.weight ?? 300));
}

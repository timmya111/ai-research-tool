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
		id: 'atkinson-mono',
		label: 'Atkinson Hyperlegible Mono (app)',
		family: '"Atkinson Hyperlegible Mono"',
		weight: 400,
	},
	{
		id: 'intel-one-mono',
		label: 'Intel One Mono',
		family: '"Intel One Mono"',
		weight: 400,
	},
	{
		id: 'suse-mono',
		label: 'SUSE Mono',
		family: '"SUSE Mono"',
		weight: 400,
	},
	{
		id: 'maven-pro',
		label: 'Maven Pro',
		family: '"Maven Pro"',
		weight: 400,
	},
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
		id: 'app-face',
		label: 'Match app UI face',
		family: 'var(--font-app)',
		weight: 400,
	},
	{
		id: 'system',
		label: 'System mono',
		family: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas',
		weight: 400,
	},
] as const;

export const DEFAULT_CHAT_FONT_ID = 'atkinson-mono';
/** Soft amber for your prompts — distinct from assistant teal/gray. */
export const DEFAULT_CHAT_USER_COLOR = '#f0b27a';

export type ChatFontSelection = {
	presetId: string;
	/** When presetId === 'custom', a Google Fonts family name e.g. "Space Mono". */
	customFamily: string;
	/** Hex color for your (user) messages in chat. */
	userColor: string;
};

function normalizeHexColor(raw: string, fallback: string): string {
	const s = String(raw || '').trim();
	if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
	if (/^#[0-9a-fA-F]{3}$/.test(s)) {
		const r = s[1];
		const g = s[2];
		const b = s[3];
		return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
	}
	return fallback;
}

export function loadChatFontSelection(): ChatFontSelection {
	if (typeof window === 'undefined') {
		return {
			presetId: DEFAULT_CHAT_FONT_ID,
			customFamily: '',
			userColor: DEFAULT_CHAT_USER_COLOR,
		};
	}
	try {
		const raw = window.localStorage.getItem(CHAT_FONT_LS_KEY);
		if (!raw) {
			return {
				presetId: DEFAULT_CHAT_FONT_ID,
				customFamily: '',
				userColor: DEFAULT_CHAT_USER_COLOR,
			};
		}
		const parsed = JSON.parse(raw) as Partial<ChatFontSelection>;
		const presetId = String(parsed.presetId || DEFAULT_CHAT_FONT_ID);
		const customFamily = String(parsed.customFamily || '').trim();
		const userColor = normalizeHexColor(
			String(parsed.userColor || ''),
			DEFAULT_CHAT_USER_COLOR,
		);
		if (presetId === 'custom' || CHAT_FONT_PRESETS.some((p) => p.id === presetId)) {
			return { presetId, customFamily, userColor };
		}
		return {
			presetId: DEFAULT_CHAT_FONT_ID,
			customFamily: '',
			userColor,
		};
	} catch {
		/* ignore */
	}
	return {
		presetId: DEFAULT_CHAT_FONT_ID,
		customFamily: '',
		userColor: DEFAULT_CHAT_USER_COLOR,
	};
}

export function saveChatFontSelection(sel: ChatFontSelection): void {
	if (typeof window === 'undefined') return;
	try {
		window.localStorage.setItem(
			CHAT_FONT_LS_KEY,
			JSON.stringify({
				...sel,
				userColor: normalizeHexColor(sel.userColor, DEFAULT_CHAT_USER_COLOR),
			}),
		);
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
	const userColor = normalizeHexColor(sel.userColor, DEFAULT_CHAT_USER_COLOR);
	root.style.setProperty('--chat-term-user-color', userColor);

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

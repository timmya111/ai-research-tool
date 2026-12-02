/**
 * App-wide UI font preference (localStorage + CSS --font-app / data-app-font).
 * Faces are self-hosted under /fonts/ (see public/fonts + globals.css @font-face).
 */

export const APP_FONT_LS_KEY = 'research.appFont.v1';

export type AppFontPreset = {
	id: string;
	label: string;
	/** CSS font-family name matching @font-face. */
	family: string;
	/** mono | sans — Maven Pro is the only proportional face in the set. */
	kind: 'mono' | 'sans';
};

export const APP_FONT_PRESETS: readonly AppFontPreset[] = [
	{
		id: 'atkinson-mono',
		label: 'Atkinson Hyperlegible Mono',
		family: '"Atkinson Hyperlegible Mono"',
		kind: 'mono',
	},
	{
		id: 'intel-one-mono',
		label: 'Intel One Mono',
		family: '"Intel One Mono"',
		kind: 'mono',
	},
	{
		id: 'suse-mono',
		label: 'SUSE Mono',
		family: '"SUSE Mono"',
		kind: 'mono',
	},
	{
		id: 'maven-pro',
		label: 'Maven Pro',
		family: '"Maven Pro"',
		kind: 'sans',
	},
] as const;

export const DEFAULT_APP_FONT_ID = 'atkinson-mono';

export function isAppFontId(id: string): boolean {
	return APP_FONT_PRESETS.some((p) => p.id === id);
}

export function loadAppFontId(): string {
	if (typeof window === 'undefined') return DEFAULT_APP_FONT_ID;
	try {
		const raw = window.localStorage.getItem(APP_FONT_LS_KEY);
		if (raw && isAppFontId(raw)) return raw;
	} catch {
		/* ignore */
	}
	return DEFAULT_APP_FONT_ID;
}

export function saveAppFontId(id: string): void {
	if (typeof window === 'undefined') return;
	const next = isAppFontId(id) ? id : DEFAULT_APP_FONT_ID;
	try {
		window.localStorage.setItem(APP_FONT_LS_KEY, next);
	} catch {
		/* ignore */
	}
}

export function appFontStack(id: string): string {
	const preset =
		APP_FONT_PRESETS.find((p) => p.id === id) ||
		APP_FONT_PRESETS.find((p) => p.id === DEFAULT_APP_FONT_ID)!;
	const fallback = preset.kind === 'sans' ? 'system-ui, sans-serif' : 'ui-monospace, monospace';
	return `${preset.family}, ${fallback}`;
}

/** Apply selection to documentElement (CSS vars + data attribute). */
export function applyAppFont(id: string): void {
	if (typeof document === 'undefined') return;
	const next = isAppFontId(id) ? id : DEFAULT_APP_FONT_ID;
	const stack = appFontStack(next);
	const root = document.documentElement;
	root.dataset.appFont = next;
	root.style.setProperty('--font-app', stack);
	root.style.setProperty('--font-mono', stack);
	root.style.setProperty('--font-sans', stack);
	saveAppFontId(next);
}

/** Inline boot script — keeps first paint on the stored face (Atkinson default). */
export function appFontInitScript(): string {
	const key = APP_FONT_LS_KEY;
	const def = DEFAULT_APP_FONT_ID;
	const presetsJson = JSON.stringify(
		Object.fromEntries(APP_FONT_PRESETS.map((p) => [p.id, { family: p.family, kind: p.kind }])),
	);
	return `(function(){try{var k=${JSON.stringify(key)};var def=${JSON.stringify(def)};var P=${presetsJson};var id=localStorage.getItem(k);if(!P[id])id=def;var p=P[id];var fb=p.kind==='sans'?'system-ui, sans-serif':'ui-monospace, monospace';var stack=p.family+', '+fb;var r=document.documentElement;r.dataset.appFont=id;r.style.setProperty('--font-app',stack);r.style.setProperty('--font-mono',stack);r.style.setProperty('--font-sans',stack);}catch(e){}})();`;
}

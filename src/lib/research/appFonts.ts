/**
 * App-wide UI font preference (localStorage + CSS --font-app / data-app-font).
 * Profiles page Font select uses a separate key and only paints the detail dossier
 * (`.profile-detail-font-root`), leaving chrome + left list on the document face.
 * Faces are self-hosted under /fonts/ (see public/fonts + globals.css @font-face).
 */

/** v2 — default face is SUSE Mono (v1 often stored Atkinson). */
export const APP_FONT_LS_KEY = 'research.appFont.v2';
/** Profiles detail-panel face (independent of document / Dashboard app font). */
export const PROFILE_DETAIL_FONT_LS_KEY = 'research.profileDetailFont.v1';
export const PROFILE_DETAIL_FONT_ROOT_SELECTOR = '.profile-detail-font-root';

export type AppFontPreset = {
	id: string;
	label: string;
	/** CSS font-family name matching @font-face. */
	family: string;
	/** mono | sans — proportional faces are the Google Fonts pack. */
	kind: 'mono' | 'sans';
	/**
	 * Profiles detail optical size vs Atkinson @ 15.5px (1 = 15.5px).
	 * Sans faces often run small — bump scale so dossier text matches.
	 */
	detailSizeScale?: number;
	/** Profiles detail letter-spacing (CSS length). Atkinson needs tighter tracking. */
	detailLetterSpacing?: string;
};

/** Detail dossier base size when Font picker face is applied. */
export const PROFILE_DETAIL_FONT_BASE_PX = 15.5;

export const APP_FONT_PRESETS: readonly AppFontPreset[] = [
	{
		id: 'atkinson-mono',
		label: 'Atkinson Hyperlegible Mono',
		family: '"Atkinson Hyperlegible Mono"',
		kind: 'mono',
		detailSizeScale: 1.0645,
		detailLetterSpacing: '-0.045em',
	},
	{
		id: 'intel-one-mono',
		label: 'Intel One Mono',
		family: '"Intel One Mono"',
		kind: 'mono',
		detailSizeScale: 1.0945,
		detailLetterSpacing: '-0.02em',
	},
	{
		id: 'suse-mono',
		label: 'SUSE Mono',
		family: '"SUSE Mono"',
		kind: 'mono',
		detailSizeScale: 1.0523,
		detailLetterSpacing: '-0.02em',
	},
	{
		id: 'fantasque-mono',
		label: 'Fantasque Sans Mono',
		family: '"Fantasque Sans Mono"',
		kind: 'mono',
		detailSizeScale: 1.06,
		detailLetterSpacing: '-0.01em',
	},
	{
		id: 'fragment-mono',
		label: 'Fragment Mono',
		family: '"Fragment Mono"',
		kind: 'mono',
		detailSizeScale: 1.05,
		detailLetterSpacing: '-0.02em',
	},
	{
		id: 'hermit',
		label: 'Hermit',
		family: '"Hermit"',
		kind: 'mono',
		detailSizeScale: 1.06,
		detailLetterSpacing: '-0.015em',
	},
	{
		id: 'victor-mono',
		label: 'Victor Mono',
		family: '"Victor Mono"',
		kind: 'mono',
		detailSizeScale: 1.1145,
		detailLetterSpacing: '-0.015em',
	},
	{
		id: 'recursive-mono',
		label: 'Recursive Mono',
		family: '"Recursive Mono Linear"',
		kind: 'mono',
		detailSizeScale: 1.04,
		detailLetterSpacing: '-0.02em',
	},
	{
		id: 'proggy-vector',
		label: 'Proggy Vector',
		family: '"Proggy Vector"',
		kind: 'mono',
		detailSizeScale: 1.15,
		detailLetterSpacing: '0em',
	},
	{
		id: 'maven-pro',
		label: 'Maven Pro',
		family: '"Maven Pro"',
		kind: 'sans',
		detailSizeScale: 1.1,
		detailLetterSpacing: '-0.015em',
	},
	{
		id: 'barlow',
		label: 'Barlow',
		family: '"Barlow"',
		kind: 'sans',
		detailSizeScale: 1.2,
		detailLetterSpacing: '-0.02em',
	},
	{
		id: 'montserrat',
		label: 'Montserrat',
		family: '"Montserrat"',
		kind: 'sans',
		detailSizeScale: 1.12,
		detailLetterSpacing: '-0.025em',
	},
	{
		id: 'space-grotesk',
		label: 'Space Grotesk',
		family: '"Space Grotesk"',
		kind: 'sans',
		detailSizeScale: 1.1645,
		detailLetterSpacing: '-0.02em',
	},
	{
		id: 'titillium-web',
		label: 'Titillium Web',
		family: '"Titillium Web"',
		kind: 'sans',
		detailSizeScale: 1.12,
		detailLetterSpacing: '-0.01em',
	},
	{
		id: 'work-sans',
		label: 'Work Sans',
		family: '"Work Sans"',
		kind: 'sans',
		detailSizeScale: 1.08,
		detailLetterSpacing: '-0.015em',
	},
	{
		id: 'cantarell',
		label: 'Cantarell',
		family: '"Cantarell"',
		kind: 'sans',
		detailSizeScale: 1.1,
		detailLetterSpacing: '-0.01em',
	},
	{
		id: 'league-spartan',
		label: 'League Spartan',
		family: '"League Spartan"',
		kind: 'sans',
		detailSizeScale: 1.2045,
		detailLetterSpacing: '-0.02em',
	},
	{
		id: 'recursive-sans',
		label: 'Recursive Sans',
		family: '"Recursive Sans Linear"',
		kind: 'sans',
		detailSizeScale: 1.08,
		detailLetterSpacing: '-0.015em',
	},
	{
		id: 'mplus-1',
		label: 'M+ 1',
		family: '"M PLUS 1"',
		kind: 'sans',
		detailSizeScale: 1.08,
		detailLetterSpacing: '-0.01em',
	},
	{
		id: 'chilanka',
		label: 'Chilanka',
		family: '"Chilanka"',
		kind: 'sans',
		detailSizeScale: 1.12,
		detailLetterSpacing: '0em',
	},
	{
		id: 'gayathri',
		label: 'Gayathri',
		family: '"Gayathri"',
		kind: 'sans',
		detailSizeScale: 1.12,
		detailLetterSpacing: '0em',
	},
	{
		id: 'manjari',
		label: 'Manjari',
		family: '"Manjari"',
		kind: 'sans',
		detailSizeScale: 1.12,
		detailLetterSpacing: '0em',
	},
] as const;

export const DEFAULT_APP_FONT_ID = 'suse-mono';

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

export function appFontPreset(id: string): AppFontPreset {
	return (
		APP_FONT_PRESETS.find((p) => p.id === id) ||
		APP_FONT_PRESETS.find((p) => p.id === DEFAULT_APP_FONT_ID)!
	);
}

function paintFontVars(el: HTMLElement, id: string, stack: string, opts?: { detailOptics?: boolean }): void {
	el.dataset.appFont = id;
	el.style.setProperty('--font-app', stack);
	el.style.setProperty('--font-mono', stack);
	el.style.setProperty('--font-sans', stack);
	el.style.setProperty('--font-summary', stack);
	el.style.setProperty('--font-profile-detail', stack);
	el.style.fontFamily = stack;
	if (opts?.detailOptics) {
		const preset = appFontPreset(id);
		const scale = typeof preset.detailSizeScale === 'number' && preset.detailSizeScale > 0 ? preset.detailSizeScale : 1;
		const tracking = preset.detailLetterSpacing || '0em';
		const sizePx = PROFILE_DETAIL_FONT_BASE_PX * scale;
		el.style.setProperty('--font-detail-scale', String(scale));
		el.style.setProperty('--font-detail-size', `${sizePx}px`);
		el.style.setProperty('--font-detail-tracking', tracking);
		el.style.fontSize = `${sizePx}px`;
		el.style.letterSpacing = tracking;
	}
}

/** Apply selection to documentElement (CSS vars + data attribute). */
export function applyAppFont(id: string): void {
	if (typeof document === 'undefined') return;
	const next = isAppFontId(id) ? id : DEFAULT_APP_FONT_ID;
	const stack = appFontStack(next);
	paintFontVars(document.documentElement, next, stack);
	saveAppFontId(next);
}

export function loadProfileDetailFontId(): string {
	if (typeof window === 'undefined') return DEFAULT_APP_FONT_ID;
	try {
		const raw = window.localStorage.getItem(PROFILE_DETAIL_FONT_LS_KEY);
		if (raw && isAppFontId(raw)) return raw;
	} catch {
		/* ignore */
	}
	return DEFAULT_APP_FONT_ID;
}

export function saveProfileDetailFontId(id: string): void {
	if (typeof window === 'undefined') return;
	const next = isAppFontId(id) ? id : DEFAULT_APP_FONT_ID;
	try {
		window.localStorage.setItem(PROFILE_DETAIL_FONT_LS_KEY, next);
	} catch {
		/* ignore */
	}
}

/**
 * Apply font only to the Profiles detail dossier root.
 * Does not change documentElement (chrome, left list, other routes stay on app face).
 */
export function applyProfileDetailFont(id: string, rootEl?: HTMLElement | null): void {
	if (typeof document === 'undefined') return;
	const next = isAppFontId(id) ? id : DEFAULT_APP_FONT_ID;
	const stack = appFontStack(next);
	const el =
		rootEl ||
		(document.querySelector(PROFILE_DETAIL_FONT_ROOT_SELECTOR) as HTMLElement | null);
	if (el) paintFontVars(el, next, stack, { detailOptics: true });
	saveProfileDetailFontId(next);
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

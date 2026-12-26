/**
 * App UI face is fixed to Barlow (`--font-app` / `data-app-font` on <html>).
 * Profiles dossier body stays on Barlow; the Font picker only changes the
 * overview summary box (`--font-summary` on `.profile-detail-font-root`,
 * keyed by `research.profileDetailFont.v1`).
 * Faces are self-hosted under /fonts/ (see public/fonts + profile-fonts.css).
 */

/** @deprecated App face is fixed to Barlow; key retained for old clients only. */
export const APP_FONT_LS_KEY = 'research.appFont.v2';
/** Profiles summary-box face (independent of dossier / chrome / left list). */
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
 * Summary-box optical size vs `--text-summary-base` (1 = base).
 * Applied as `--font-summary-scale` on the detail root.
 */
	detailSizeScale?: number;
	/** Summary-box letter-spacing → `--font-summary-tracking`. */
	detailLetterSpacing?: string;
};

/** Detail dossier base size when Font picker face is applied. */
export const PROFILE_DETAIL_FONT_BASE_PX = 14.5;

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

/** Fixed main-app face (chrome, left list, Dashboard, chat shell, profile dossier body). */
export const DEFAULT_APP_FONT_ID = 'barlow';
/** Default Font-picker face for the overview summary box only. */
export const DEFAULT_PROFILE_DETAIL_FONT_ID = 'atkinson-mono';

export function isAppFontId(id: string): boolean {
	return APP_FONT_PRESETS.some((p) => p.id === id);
}

/** Always Barlow — app face is not user-selectable. */
export function loadAppFontId(): string {
	return DEFAULT_APP_FONT_ID;
}

export function saveAppFontId(_id: string): void {
	if (typeof window === 'undefined') return;
	try {
		window.localStorage.setItem(APP_FONT_LS_KEY, DEFAULT_APP_FONT_ID);
	} catch {
		/* ignore */
	}
}

export function appFontStack(id: string): string {
	const preset =
		APP_FONT_PRESETS.find((p) => p.id === id) ||
		APP_FONT_PRESETS.find((p) => p.id === DEFAULT_PROFILE_DETAIL_FONT_ID)!;
	const fallback = preset.kind === 'sans' ? 'system-ui, sans-serif' : 'ui-monospace, monospace';
	return `${preset.family}, ${fallback}`;
}

export function appFontPreset(id: string): AppFontPreset {
	return (
		APP_FONT_PRESETS.find((p) => p.id === id) ||
		APP_FONT_PRESETS.find((p) => p.id === DEFAULT_PROFILE_DETAIL_FONT_ID)!
	);
}

function paintAppFontVars(el: HTMLElement, id: string, stack: string): void {
	el.dataset.appFont = id;
	el.style.setProperty('--font-app', stack);
	el.style.setProperty('--font-mono', stack);
	el.style.setProperty('--font-sans', stack);
	/* Summary face is owned by applyProfileDetailFont — do not overwrite here. */
	el.style.removeProperty('--font-profile-detail');
}

/** Paint selected face onto summary-box vars only; dossier stays on --font-app. */
function paintSummaryFontVars(el: HTMLElement, id: string, stack: string): void {
	const preset = appFontPreset(id);
	el.dataset.summaryFont = id;
	/* Keep dossier body on system face even if legacy data-app-font remains. */
	el.dataset.appFont = DEFAULT_APP_FONT_ID;
	el.style.setProperty('--font-summary', stack);
	if (preset.detailSizeScale != null) {
		el.style.setProperty('--font-summary-scale', String(preset.detailSizeScale));
	} else {
		el.style.removeProperty('--font-summary-scale');
	}
	if (preset.detailLetterSpacing != null) {
		el.style.setProperty('--font-summary-tracking', preset.detailLetterSpacing);
	} else {
		el.style.removeProperty('--font-summary-tracking');
	}
	el.style.removeProperty('--font-profile-detail');
	el.style.removeProperty('--font-detail-scale');
	el.style.removeProperty('--font-detail-tracking');
	el.style.removeProperty('--font-detail-size');
	el.style.removeProperty('font-size');
	el.style.removeProperty('letter-spacing');
}

/** Paint fixed Barlow on documentElement (CSS vars + data attribute). */
export function applyAppFont(_id?: string): void {
	if (typeof document === 'undefined') return;
	const next = DEFAULT_APP_FONT_ID;
	const stack = appFontStack(next);
	paintAppFontVars(document.documentElement, next, stack);
	saveAppFontId(next);
}

export function loadProfileDetailFontId(): string {
	if (typeof window === 'undefined') return DEFAULT_PROFILE_DETAIL_FONT_ID;
	try {
		const raw = window.localStorage.getItem(PROFILE_DETAIL_FONT_LS_KEY);
		if (raw && isAppFontId(raw)) return raw;
	} catch {
		/* ignore */
	}
	return DEFAULT_PROFILE_DETAIL_FONT_ID;
}

export function saveProfileDetailFontId(id: string): void {
	if (typeof window === 'undefined') return;
	const next = isAppFontId(id) ? id : DEFAULT_PROFILE_DETAIL_FONT_ID;
	try {
		window.localStorage.setItem(PROFILE_DETAIL_FONT_LS_KEY, next);
	} catch {
		/* ignore */
	}
}

/**
 * Apply Font picker selection to the overview summary box only
 * (`--font-summary` on `.profile-detail-font-root`). Dossier body stays Barlow.
 */
export function applyProfileDetailFont(id?: string, rootEl?: HTMLElement | null): void {
	if (typeof document === 'undefined') return;
	const next = isAppFontId(String(id || '')) ? String(id) : DEFAULT_PROFILE_DETAIL_FONT_ID;
	const stack = appFontStack(next);
	const el =
		rootEl ||
		(document.querySelector(PROFILE_DETAIL_FONT_ROOT_SELECTOR) as HTMLElement | null);
	if (el) paintSummaryFontVars(el, next, stack);
	saveProfileDetailFontId(next);
}

/**
 * @deprecated Prefer `applyAppFont()` from `instrumentation-client.ts`.
 * Kept for any callers that still need a stringified boot snippet.
 */
export function appFontInitScript(): string {
	const def = DEFAULT_APP_FONT_ID;
	const preset = APP_FONT_PRESETS.find((p) => p.id === def)!;
	const fb = preset.kind === 'sans' ? 'system-ui, sans-serif' : 'ui-monospace, monospace';
	const stack = `${preset.family}, ${fb}`;
	return `(function(){try{var id=${JSON.stringify(def)};var stack=${JSON.stringify(stack)};var r=document.documentElement;r.dataset.appFont=id;r.style.setProperty('--font-app',stack);r.style.setProperty('--font-mono',stack);r.style.setProperty('--font-sans',stack);r.style.removeProperty('--font-profile-detail');}catch(e){}})();`;
}

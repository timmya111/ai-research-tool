/**
 * Shared visual chrome — all colors come from `src/app/theme-tokens.css`.
 * Change tokens there; these class strings stay stable.
 */

/** Page / panel shell — deep navy, light text. */
export const PANEL_BG = 'bg-app-bg text-app-fg';

/** Card / section outline on navy. */
export const PANEL_OUTLINE = `rounded-lg border border-app-border-strong ${PANEL_BG}`;

/** Secondary control chip / button. */
export const CONTROL_BTN =
	'rounded-md border border-app-control-border bg-app-control-bg text-app-fg hover:bg-app-control-bg-hover';

/** Top chrome action controls — fixed height so Profiles + Dashboard rows align. */
export const TOP_CHROME_BTN =
	`inline-flex h-8 shrink-0 items-center justify-center px-2.5 text-[13px] font-semibold no-underline ${CONTROL_BTN}`;

/** Top chrome primary CTA (same height as {@link TOP_CHROME_BTN}). */
export const TOP_CHROME_PRIMARY_BTN =
	'inline-flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-md border-none bg-app-accent px-3 text-[13px] font-semibold text-app-accent-fg disabled:opacity-50';

/** Top chrome icon-only control (refresh, etc.). */
export const TOP_CHROME_ICON_BTN =
	`inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center p-0 ${CONTROL_BTN}`;

/** Text inputs / selects on navy. */
export const CONTROL_INPUT =
	'rounded-md border border-app-control-border bg-app-control-bg text-app-fg placeholder:text-app-input-placeholder';

/** Primary orange CTA. */
export const PRIMARY_BTN =
	'rounded-md border-none bg-app-accent font-semibold text-app-accent-fg disabled:opacity-50';

/** Suggested-question / filter chip (idle). */
export const CHIP =
	'rounded-full border border-app-control-border bg-app-control-bg text-app-fg hover:bg-app-control-bg-hover';

/** Accent chip (canvas / highlighted). */
export const CHIP_ACCENT =
	'rounded-full border border-app-accent-border bg-app-accent-soft text-app-accent-chip-fg hover:bg-app-accent-soft-2';

/** Inner nested surface on navy (options rows, paste boxes). */
export const INNER_SURFACE =
	'rounded-lg border border-app-border-strong bg-app-control-bg-soft';

/** Soft info / notice strip. */
export const NOTICE_STRIP =
	'rounded-lg border border-app-border-soft bg-app-control-bg-faint';

/** Divider inside navy panels. */
export const PANEL_DIVIDER = 'border-app-border-strong';

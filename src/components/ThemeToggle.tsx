'use client';

/**
 * Dark-only shell — light theme removed.
 * Colors live in `src/app/theme-tokens.css`; this only ensures `html.dark`.
 */

/** Force dark class (idempotent). */
export function applyDarkTheme(): void {
	if (typeof document === 'undefined') return;
	const root = document.documentElement;
	root.classList.add('dark');
	root.style.colorScheme = 'dark';
	try {
		window.localStorage.setItem('research.theme', 'dark');
	} catch {
		/* ignore */
	}
}

/** @deprecated Light theme removed — renders nothing. */
export default function ThemeToggle() {
	return null;
}

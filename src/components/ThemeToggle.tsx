'use client';

/**
 * Dark-only shell — light theme removed (2026-12-02).
 * Kept as a no-op export so any stale imports stay harmless.
 */

const DARK_VARS: Record<string, string> = {
	'--app-bg': '#050a1c',
	'--app-fg': '#e8eeff',
	'--app-surface': '#0a1228',
	'--app-surface-hover': '#121c38',
	'--app-border': 'rgba(59, 130, 246, 0.4)',
	'--app-muted': '#a8b4cc',
	'--app-chat-user': 'rgba(249, 115, 22, 0.26)',
	'--app-chat-assistant': 'rgba(232, 238, 255, 0.08)',
	'--app-ask-bar-bg': 'rgba(5, 10, 28, 0.96)',
	'--app-ask-bar-shadow': '0 -8px 24px rgba(0, 0, 0, 0.4)',
};

/** Force dark navy tokens (idempotent). */
export function applyDarkTheme(): void {
	if (typeof document === 'undefined') return;
	const root = document.documentElement;
	root.classList.add('dark');
	root.style.colorScheme = 'dark';
	for (const [key, value] of Object.entries(DARK_VARS)) {
		root.style.setProperty(key, value);
	}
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

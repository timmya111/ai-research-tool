/**
 * Client boot — runs after HTML is loaded and before React hydration
 * (see Next.js instrumentation-client convention).
 *
 * Replaces the former layout `<script dangerouslySetInnerHTML>` bootstraps,
 * which React 19 flags as "Encountered a script tag while rendering React component".
 */
import { applyAppFont, loadAppFontId } from '@/lib/research/appFonts';

/** Phones / tablets — hide wine viewport frame (`html.ua-mobile` in CSS). */
function isMobileUserAgent(ua: string): boolean {
	if (!ua) return false;
	if (/iPhone|iPod|iPad/i.test(ua)) return true;
	// iPadOS 13+ often reports as Macintosh with touch
	if (/Macintosh/i.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1) {
		return true;
	}
	if (/Android/i.test(ua)) return true;
	if (/webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return true;
	if (/\bMobile\b/i.test(ua)) return true;
	return false;
}

try {
	const root = document.documentElement;
	root.classList.add('dark');
	root.style.colorScheme = 'dark';
	if (isMobileUserAgent(navigator.userAgent || '')) {
		root.classList.add('ua-mobile');
	} else {
		root.classList.remove('ua-mobile');
	}
	try {
		localStorage.setItem('research.theme', 'dark');
	} catch {
		/* private mode / blocked storage */
	}
	applyAppFont(loadAppFontId());
} catch {
	/* never block hydration on boot prefs */
}

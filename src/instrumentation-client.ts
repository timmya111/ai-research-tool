/**
 * Client boot — runs after HTML is loaded and before React hydration
 * (see Next.js instrumentation-client convention).
 *
 * Replaces the former layout `<script dangerouslySetInnerHTML>` bootstraps,
 * which React 19 flags as "Encountered a script tag while rendering React component".
 */
import { applyAppFont, loadAppFontId } from '@/lib/research/appFonts';

try {
	const root = document.documentElement;
	root.classList.add('dark');
	root.style.colorScheme = 'dark';
	try {
		localStorage.setItem('research.theme', 'dark');
	} catch {
		/* private mode / blocked storage */
	}
	applyAppFont(loadAppFontId());
} catch {
	/* never block hydration on boot prefs */
}

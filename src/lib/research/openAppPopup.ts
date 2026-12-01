/** Chrome-light `window.open` used by Profiles / Dashboard for AI Chat (and Maps). */
export function openAppPopup(
	url: string,
	name: string,
	opts?: { width?: number; height?: number; scrollbars?: boolean },
): Window | null {
	if (typeof window === 'undefined') return null;
	const width = Math.min(opts?.width ?? 960, Math.max(640, window.screen.availWidth - 80));
	const height = Math.min(opts?.height ?? 900, Math.max(560, window.screen.availHeight - 80));
	const left = Math.max(0, Math.round((window.screen.availWidth - width) / 2));
	const top = Math.max(0, Math.round((window.screen.availHeight - height) / 2));
	// location/toolbar/menubar=no requested for a chrome-less popup.
	// Chromium still forces an address bar on web popups for security.
	const features = [
		'popup=yes',
		`width=${width}`,
		`height=${height}`,
		`left=${left}`,
		`top=${top}`,
		'resizable=yes',
		opts?.scrollbars === false ? 'scrollbars=no' : 'scrollbars=yes',
		'location=no',
		'toolbar=no',
		'menubar=no',
		'status=no',
	].join(',');
	const win = window.open(url, name, features);
	win?.focus();
	return win;
}

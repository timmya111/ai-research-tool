/** Browser helpers for the AI Research Tool service worker (caching + notifications). */

export const SW_PATH = '/sw.js';

export type JobNotificationInput = {
	title: string;
	body?: string;
	/** Path or URL to open on click (default `/`). */
	url?: string;
	tag?: string;
};

export function isServiceWorkerSupported(): boolean {
	return typeof window !== 'undefined' && 'serviceWorker' in navigator;
}

export function isNotificationSupported(): boolean {
	return typeof window !== 'undefined' && 'Notification' in window;
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
	if (!isServiceWorkerSupported()) return null;
	try {
		const reg = await navigator.serviceWorker.register(SW_PATH, { scope: '/' });
		// Activate updated workers promptly
		reg.addEventListener('updatefound', () => {
			const worker = reg.installing;
			if (!worker) return;
			worker.addEventListener('statechange', () => {
				if (worker.state === 'installed' && navigator.serviceWorker.controller) {
					worker.postMessage({ type: 'SKIP_WAITING' });
				}
			});
		});
		return reg;
	} catch (err) {
		console.warn('[pwa] service worker registration failed', err);
		return null;
	}
}

export async function getServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
	if (!isServiceWorkerSupported()) return null;
	try {
		return (
			(await navigator.serviceWorker.getRegistration(SW_PATH)) ||
			(await navigator.serviceWorker.getRegistration('/')) ||
			null
		);
	} catch {
		return null;
	}
}

export async function ensureNotificationPermission(): Promise<NotificationPermission> {
	if (!isNotificationSupported()) return 'denied';
	if (Notification.permission === 'granted') return 'granted';
	if (Notification.permission === 'denied') return 'denied';
	try {
		return await Notification.requestPermission();
	} catch {
		return Notification.permission;
	}
}

/**
 * Show a job-complete notification via the service worker when possible
 * (works even if the tab is in the background). Falls back to page Notification.
 * Does not send data to any remote push service — local / same-origin only unless
 * a future Web Push subscription is added.
 */
export async function notifyJobComplete(input: JobNotificationInput): Promise<boolean> {
	const title = input.title || 'AI Research Tool';
	const body = input.body || '';
	const url = input.url || '/profiles';
	const tag = input.tag || 'art-job';

	const permission = await ensureNotificationPermission();
	if (permission !== 'granted') return false;

	const reg = await getServiceWorkerRegistration();
	if (reg?.active) {
		reg.active.postMessage({
			type: 'SHOW_NOTIFICATION',
			title,
			body,
			url,
			tag,
		});
		return true;
	}

	if (reg?.showNotification) {
		await reg.showNotification(title, {
			body,
			icon: '/icons/icon-192.png',
			badge: '/icons/icon-192.png',
			data: { url },
			tag,
		});
		return true;
	}

	// Last resort: page-level notification (needs visible permission; no SW)
	try {
		new Notification(title, { body, icon: '/icons/icon-192.png', tag });
		return true;
	} catch {
		return false;
	}
}

/** Drop cached GET retrieval responses (profiles / knowledge search). */
export async function clearRetrievalCache(): Promise<void> {
	const reg = await getServiceWorkerRegistration();
	reg?.active?.postMessage({ type: 'CLEAR_DATA_CACHE' });
}

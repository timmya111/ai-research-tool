/* AI Research Tool service worker — app shell + notifications.
 * Data/API GET cache is off (shouldCacheDataGet → false).
 * Ollama / chat / enrich POSTs are never cached (network-only).
 */
const VERSION = 'art-sw-v15';
const SHELL_CACHE = `${VERSION}-shell`;
const DATA_CACHE = `${VERSION}-data`;

/** Precached navigations and static PWA assets. */
const PRECACHE_URLS = [
	'/profiles',
	'/chat',
	'/manifest.webmanifest',
	'/icons/icon-192.png',
	'/icons/icon-512.png',
	'/icons/apple-touch-icon.png',
	'/favicon.ico',
];

/** Never cache these (mutations, streaming chat, heavy jobs). */
function isNetworkOnly(url) {
	const { pathname, search } = url;
	if (pathname.startsWith('/api/chat')) return true;
	if (pathname.startsWith('/api/ollama')) return true;
	if (pathname.includes('/enrich')) return true;
	if (pathname.includes('/finra-sync')) return true;
	if (pathname.includes('/merge')) return true;
	if (pathname.includes('/finra-validate')) return true;
	if (pathname.startsWith('/api/monitors/')) return true;
	if (pathname.startsWith('/api/tools')) return true;
	if (pathname.startsWith('/api/knowledge/attachments')) return true;
	if (pathname.startsWith('/api/knowledge/chat')) return true;
	if (pathname.startsWith('/api/knowledge/reindex')) return true;
	if (search.includes('stream=1')) return true;
	return false;
}

function isSameOrigin(url) {
	return url.origin === self.location.origin;
}

function isStaticAsset(url) {
	return (
		url.pathname.startsWith('/_next/static/') ||
		url.pathname.startsWith('/icons/') ||
		url.pathname === '/manifest.webmanifest' ||
		url.pathname === '/favicon.ico' ||
		url.pathname === '/icon.png' ||
		url.pathname === '/apple-icon.png' ||
		/\.(?:js|css|woff2?|png|jpg|jpeg|svg|webp|ico)$/i.test(url.pathname)
	);
}

/** GET data/API cache disabled — always hit the network for Profiles/status/search. */
function shouldCacheDataGet(_url) {
	return false;
}

self.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(SHELL_CACHE);
			await Promise.all(
				PRECACHE_URLS.map(async (u) => {
					try {
						const res = await fetch(new Request(u, { cache: 'reload' }));
						if (res.ok) await cache.put(u, res);
					} catch {
						/* skip missing assets during install */
					}
				}),
			);
			await self.skipWaiting();
		})(),
	);
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			const keys = await caches.keys();
			await Promise.all(
				keys
					.filter((k) => k.startsWith('art-sw-') && k !== SHELL_CACHE && k !== DATA_CACHE)
					.map((k) => caches.delete(k)),
			);
			await self.clients.claim();
		})(),
	);
});

async function cacheFirst(request, cacheName) {
	const cache = await caches.open(cacheName);
	const hit = await cache.match(request);
	if (hit) return hit;
	const res = await fetch(request);
	if (res.ok) {
		void cache.put(request, res.clone());
	}
	return res;
}

async function networkFirst(request, cacheName, { offlineFallback = null } = {}) {
	const cache = await caches.open(cacheName);
	try {
		const res = await fetch(request);
		if (res.ok && request.method === 'GET') {
			void cache.put(request, res.clone());
		}
		return res;
	} catch (err) {
		const hit = await cache.match(request);
		if (hit) return hit;
		if (offlineFallback) {
			const shell = await caches.open(SHELL_CACHE);
			const page = await shell.match(offlineFallback);
			if (page) return page;
		}
		throw err;
	}
}

self.addEventListener('fetch', (event) => {
	const request = event.request;
	if (request.method !== 'GET') return;

	let url;
	try {
		url = new URL(request.url);
	} catch {
		return;
	}
	if (!isSameOrigin(url)) return;
	if (isNetworkOnly(url)) return;

	// App navigations — network first, fall back to cached shell
	if (request.mode === 'navigate') {
		event.respondWith(networkFirst(request, SHELL_CACHE, { offlineFallback: '/profiles' }));
		return;
	}

	if (isStaticAsset(url)) {
		// Turbopack reuses `/_next/static/chunks/*.js` URLs while rewriting contents.
		// Never SW-cache those — networkFirst still wrote them into SHELL_CACHE and
		// pinned stale OllamaStatusBar / ProfilesClient after deploys.
		if (url.pathname.startsWith('/_next/')) {
			event.respondWith(fetch(request, { cache: 'no-store' }));
			return;
		}
		event.respondWith(cacheFirst(request, SHELL_CACHE));
		return;
	}

	if (shouldCacheDataGet(url)) {
		event.respondWith(networkFirst(request, DATA_CACHE));
	}
});

/** Local / push notifications */
self.addEventListener('push', (event) => {
	let payload = { title: 'AI Research Tool', body: 'Update available', url: '/profiles' };
	try {
		if (event.data) {
			const data = event.data.json();
			payload = { ...payload, ...data };
		}
	} catch {
		try {
			payload.body = event.data?.text() || payload.body;
		} catch {
			/* ignore */
		}
	}
	event.waitUntil(
		self.registration.showNotification(payload.title, {
			body: payload.body,
			icon: payload.icon || '/icons/icon-192.png',
			badge: payload.badge || '/icons/icon-192.png',
			data: { url: payload.url || '/profiles' },
			tag: payload.tag || 'art-job',
			renotify: Boolean(payload.renotify),
		}),
	);
});

self.addEventListener('notificationclick', (event) => {
	event.notification.close();
	const target = (event.notification.data && event.notification.data.url) || '/profiles';
	event.waitUntil(
		(async () => {
			const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
			for (const client of all) {
				if ('focus' in client) {
					await client.focus();
					if ('navigate' in client && target) {
						try {
							await client.navigate(target);
						} catch {
							/* older clients */
						}
					}
					return;
				}
			}
			await self.clients.openWindow(target);
		})(),
	);
});

/** Page → SW messages (job-complete toasts without Web Push keys). */
self.addEventListener('message', (event) => {
	const data = event.data;
	if (!data || typeof data !== 'object') return;

	if (data.type === 'SKIP_WAITING') {
		void self.skipWaiting();
		return;
	}

	if (data.type === 'SHOW_NOTIFICATION') {
		const title = String(data.title || 'AI Research Tool');
		const body = String(data.body || '');
		const url = String(data.url || '/profiles');
		const tag = String(data.tag || 'art-job');
		event.waitUntil(
			self.registration.showNotification(title, {
				body,
				icon: '/icons/icon-192.png',
				badge: '/icons/icon-192.png',
				data: { url },
				tag,
				renotify: true,
			}),
		);
	}

	if (data.type === 'CLEAR_DATA_CACHE') {
		event.waitUntil(caches.delete(DATA_CACHE).then(() => caches.open(DATA_CACHE)));
	}
});

'use client';

import { useEffect, useState } from 'react';
import {
	ensureNotificationPermission,
	isNotificationSupported,
	isServiceWorkerSupported,
	registerServiceWorker,
} from '@/lib/pwa/serviceWorker';

const LS_NOTIFY = 'research.pwa.notify';

/**
 * Registers the service worker (shell + retrieval cache) and optionally
 * prompts once for local job notifications. Ollama traffic stays network-only.
 */
export default function PwaClient() {
	const [swReady, setSwReady] = useState(false);
	const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(
		'default',
	);
	const [dismissed, setDismissed] = useState(true);

	useEffect(() => {
		let cancelled = false;
		void (async () => {
			if (!isServiceWorkerSupported()) return;
			const reg = await registerServiceWorker();
			if (!cancelled && reg) setSwReady(true);

			if (!isNotificationSupported()) {
				if (!cancelled) setPermission('unsupported');
				return;
			}
			if (!cancelled) setPermission(Notification.permission);

			const pref = localStorage.getItem(LS_NOTIFY);
			if (pref === '0') {
				if (!cancelled) setDismissed(true);
				return;
			}
			if (Notification.permission === 'granted') {
				localStorage.setItem(LS_NOTIFY, '1');
				if (!cancelled) setDismissed(true);
				return;
			}
			// Show opt-in chip when permission still undecided and user has not dismissed
			if (pref !== '0' && Notification.permission === 'default') {
				if (!cancelled) setDismissed(false);
			}
			if (pref === '1' && Notification.permission === 'default') {
				const perm = await ensureNotificationPermission();
				if (!cancelled) {
					setPermission(perm);
					setDismissed(perm === 'granted' || perm === 'denied');
				}
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	const enableNotifications = async () => {
		const perm = await ensureNotificationPermission();
		setPermission(perm);
		if (perm === 'granted') {
			localStorage.setItem(LS_NOTIFY, '1');
			setDismissed(true);
		} else if (perm === 'denied') {
			localStorage.setItem(LS_NOTIFY, '0');
			setDismissed(true);
		}
	};

	const dismiss = () => {
		localStorage.setItem(LS_NOTIFY, '0');
		setDismissed(true);
	};

	if (!swReady || dismissed || permission === 'granted' || permission === 'unsupported') {
		return null;
	}

	return (
		<div className="pwa-toast-wrap">
			<div className="pwa-toast">
				<p className="pwa-toast__title">Job notifications</p>
				<p className="pwa-toast__body">
					Get a desktop notice when long enrich / research jobs finish. Stays on this
					device — Ollama tools unchanged.
				</p>
				<div className="pwa-toast__actions">
					<button
						type="button"
						className="primary-btn pwa-toast__btn-primary"
						onClick={() => void enableNotifications()}
					>
						Enable
					</button>
					<button
						type="button"
						className="pwa-toast__btn-secondary"
						onClick={dismiss}
					>
						Not now
					</button>
				</div>
			</div>
		</div>
	);
}

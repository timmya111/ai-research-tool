import type { Metadata } from 'next';

/**
 * Chat-scoped PWA metadata so Add to Home Screen from /chat installs a
 * standalone app that opens on chat (not the root manifest start_url /profiles).
 * Distinct manifest `id` (/chat) lets iOS/Android keep Chat and Profiles as
 * separate home-screen apps from the same origin.
 */
export const metadata: Metadata = {
	title: 'AI Chat',
	applicationName: 'AI Chat',
	manifest: '/manifests/chat.webmanifest',
	appleWebApp: {
		capable: true,
		title: 'AI Chat',
		statusBarStyle: 'black-translucent',
	},
	other: {
		'mobile-web-app-capable': 'yes',
	},
};

export default function ChatLayout({ children }: { children: React.ReactNode }) {
	return children;
}

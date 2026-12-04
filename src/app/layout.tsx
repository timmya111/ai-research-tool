import type { Metadata, Viewport } from 'next';
import PwaClient from '@/components/PwaClient';
import './globals.css';

export const metadata: Metadata = {
	title: {
		default: 'AI Research Tool',
		template: '%s',
	},
	description: 'Local Ollama research assistant with adaptive multi-model routing and URL fetch tools.',
	applicationName: 'AI Research Tool',
	robots: { index: false, follow: false },
	appleWebApp: {
		capable: true,
		title: 'AI Research',
		statusBarStyle: 'black-translucent',
	},
	icons: {
		icon: [
			{ url: '/icon.png', sizes: '32x32', type: 'image/png' },
			{ url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
			{ url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
		],
		apple: [{ url: '/apple-icon.png', sizes: '180x180', type: 'image/png' }],
	},
	other: {
		'mobile-web-app-capable': 'yes',
	},
};

export const viewport: Viewport = {
	/** Keep in sync with `--app-bg` in `theme-tokens.css`. */
	themeColor: '#050a1c',
	colorScheme: 'dark',
};

/**
 * Boot theme/font runs in `src/instrumentation-client.ts` (after HTML load, before
 * hydration). Raw `<script>` tags in this layout trip React 19's
 * "Encountered a script tag while rendering React component" console error.
 * `className="dark"` + `data-app-font` cover first paint until that boot runs.
 */
export default function RootLayout({ children }: LayoutProps<'/'>) {
	return (
		<html
			lang="en"
			suppressHydrationWarning
			className="dark"
			data-app-font="suse-mono"
		>
			<body>
				{children}
				<PwaClient />
			</body>
		</html>
	);
}

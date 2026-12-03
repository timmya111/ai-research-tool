import type { Metadata, Viewport } from 'next';
import PwaClient from '@/components/PwaClient';
import { appFontInitScript } from '@/lib/research/appFonts';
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

/** Dark-only class + storage — colors come from theme-tokens.css (no boot hex overrides). */
const themeInitScript = `(function(){try{var r=document.documentElement;r.classList.add('dark');r.style.colorScheme='dark';try{localStorage.setItem('research.theme','dark');}catch(e){}}catch(e){}})();`;

const fontInitScript = appFontInitScript();

export default function RootLayout({ children }: LayoutProps<'/'>) {
	return (
		<html
			lang="en"
			suppressHydrationWarning
			className="dark h-full antialiased"
			data-app-font="atkinson-mono"
		>
			<head>
				<script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
				<script dangerouslySetInnerHTML={{ __html: fontInitScript }} />
			</head>
			<body className="flex min-h-full flex-col bg-app-bg font-mono text-app-fg">
				{children}
				<PwaClient />
			</body>
		</html>
	);
}

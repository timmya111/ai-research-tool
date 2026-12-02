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
	themeColor: '#050a1c',
	colorScheme: 'dark',
};

/** Dark-only: always apply navy tokens; clear any legacy light preference. */
const themeInitScript = `(function(){try{var r=document.documentElement;r.classList.add('dark');r.style.colorScheme='dark';try{localStorage.setItem('research.theme','dark');}catch(e){}var D={'--app-bg':'#050a1c','--app-fg':'#e8eeff','--app-surface':'#0a1228','--app-surface-hover':'#121c38','--app-border':'rgba(59, 130, 246, 0.4)','--app-muted':'#a8b4cc','--app-chat-user':'rgba(249, 115, 22, 0.26)','--app-chat-assistant':'rgba(232, 238, 255, 0.08)','--app-ask-bar-bg':'rgba(5, 10, 28, 0.96)','--app-ask-bar-shadow':'0 -8px 24px rgba(0, 0, 0, 0.4)'};for(var p in D)r.style.setProperty(p,D[p]);}catch(e){}})();`;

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
			<body className="flex min-h-full flex-col bg-[var(--app-bg)] font-mono text-[var(--app-fg)]">
				{children}
				<PwaClient />
			</body>
		</html>
	);
}

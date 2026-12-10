import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
	return {
		id: '/',
		name: 'AI Research Tool',
		short_name: 'AI Research',
		description:
			'Local Ollama research assistant with adaptive multi-model routing, profiles, and URL fetch tools.',
		start_url: '/profiles',
		scope: '/',
		display: 'standalone',
		display_override: ['window-controls-overlay', 'standalone', 'minimal-ui'],
		orientation: 'any',
		background_color: '#050a1c',
		theme_color: '#050a1c',
		lang: 'en',
		dir: 'ltr',
		categories: ['productivity', 'utilities', 'education'],
		icons: [
			{
				src: '/icons/icon-192.png',
				sizes: '192x192',
				type: 'image/png',
				purpose: 'any',
			},
			{
				src: '/icons/icon-512.png',
				sizes: '512x512',
				type: 'image/png',
				purpose: 'any',
			},
			{
				src: '/icons/icon-192-maskable.png',
				sizes: '192x192',
				type: 'image/png',
				purpose: 'maskable',
			},
			{
				src: '/icons/icon-512-maskable.png',
				sizes: '512x512',
				type: 'image/png',
				purpose: 'maskable',
			},
			{
				src: '/icons/apple-touch-icon.png',
				sizes: '180x180',
				type: 'image/png',
				purpose: 'any',
			},
		],
		shortcuts: [
			{
				name: 'Profiles',
				short_name: 'Profiles',
				description: 'Browse and edit research profiles',
				url: '/profiles',
				icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
			},
			{
				name: 'Chat',
				short_name: 'Chat',
				description: 'Open the research chat',
				url: '/chat',
				icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
			},
			{
				name: 'Dashboard',
				short_name: 'Dashboard',
				description: 'Architecture, live health, and config knobs',
				url: '/dashboard',
				icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
			},
			{
				name: 'Notifications',
				short_name: 'Alerts',
				description: 'Watch stacks and crossing alerts',
				url: '/notifications',
				icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
			},
		],
	};
}

import type { NextConfig } from 'next';

/** Extra hosts for `next dev` when sharing on LAN (comma-separated). */
const extraDevOrigins = String(process.env.RESEARCH_ALLOWED_DEV_ORIGINS || '')
	.split(',')
	.map((s) => s.trim())
	.filter(Boolean);

const nextConfig: NextConfig = {
	// Hide the on-screen Next.js N-badge / route indicator in `next dev`
	devIndicators: false,
	allowedDevOrigins: [
		'127.0.0.1',
		'localhost',
		// Add LAN hostnames/IPs via RESEARCH_ALLOWED_DEV_ORIGINS (comma-separated)
		...extraDevOrigins,
	],
	compress: true,
	outputFileTracingExcludes: {
		'*': ['.venv-data/**', '.venv-monitors/**', '.data/**', '.data-on-2tb-orange/**', 'data/**', 'redis-db/**', 'scripts/**'],
	},
};

export default nextConfig;

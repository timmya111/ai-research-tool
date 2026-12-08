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
		// Ethernet + Wi‑Fi on this host (DHCP can change; override with RESEARCH_ALLOWED_DEV_ORIGINS)
		'192.168.1.128',
		'192.168.1.136',
		'192.168.1.146',
		'192.168.1.216',
		// LAN HTTPS (Caddy + mkcert) — see scripts/setup-lan-https.sh
		'creater.local',
		...extraDevOrigins,
	],
	compress: true,
};

export default nextConfig;

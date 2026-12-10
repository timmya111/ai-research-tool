import type { CSSProperties } from 'react';
import type { Metadata } from 'next';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const metadata: Metadata = {
	title: 'Hierarchy export downloads',
	robots: { index: false, follow: false },
};

const DOWNLOADS = [
	{
		id: 'all',
		label: 'Full forest (all roots)',
		href: '/export/hierarchy/all?download=1',
		preview: '/export/hierarchy/all',
		note: 'Every current open owned_by tree. ~1.2 MB Markdown.',
	},
	{
		id: 'a-f',
		label: 'Slice A–F',
		href: '/export/hierarchy/a-f?download=1',
		preview: '/export/hierarchy/a-f',
		note: 'Root titles A–F (digits/symbols included). Best for Gemini paste size.',
	},
	{
		id: 'g-m',
		label: 'Slice G–M',
		href: '/export/hierarchy/g-m?download=1',
		preview: '/export/hierarchy/g-m',
		note: 'Root titles G–M.',
	},
	{
		id: 'n-z',
		label: 'Slice N–Z',
		href: '/export/hierarchy/n-z?download=1',
		preview: '/export/hierarchy/n-z',
		note: 'Root titles N–Z.',
	},
	{
		id: 'creditex-ice',
		label: 'Creditex / ICE pack',
		href: '/export/hierarchy/creditex-ice?download=1',
		preview: '/export/hierarchy/creditex-ice',
		note: 'Curated Creditex → ICE → Bonds / FI Select / TMC validation pack.',
	},
	{
		id: 'ta-spf-fund-b',
		label: 'TA SPF Fund B pack',
		href: '/export/hierarchy/ta-spf-fund-b?download=1',
		preview: '/export/hierarchy/ta-spf-fund-b',
		note: 'TA Strategic Partners Fund B focus pack.',
	},
] as const;

export default function HierarchyExportDownloadsPage() {
	return (
		<main
			style={{
				minHeight: '100vh',
				background: '#050a1c',
				color: '#e8eefc',
				fontFamily:
					'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif',
				padding: '2.5rem 1.25rem 4rem',
			}}
		>
			<div style={{ maxWidth: 720, margin: '0 auto' }}>
				<p style={{ margin: 0, color: '#8fa3c8', fontSize: 13, letterSpacing: '0.04em' }}>
					AI RESEARCH TOOL · EXPORT
				</p>
				<h1 style={{ margin: '0.4rem 0 0.75rem', fontSize: '1.75rem', fontWeight: 700 }}>
					Hierarchy export downloads
				</h1>
				<p style={{ margin: '0 0 1.5rem', color: '#b7c5e0', lineHeight: 1.55 }}>
					Live Markdown of current (<code style={codeStyle}>owned_by</code> with no end date)
					ownership forests. Use the slice files when a single paste is too large for Gemini.
				</p>

				<ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 12 }}>
					{DOWNLOADS.map((item) => (
						<li
							key={item.id}
							style={{
								border: '1px solid #1e2d4f',
								borderRadius: 12,
								background: '#0a1430',
								padding: '1rem 1.1rem',
							}}
						>
							<div
								style={{
									display: 'flex',
									flexWrap: 'wrap',
									alignItems: 'baseline',
									gap: '0.5rem 1rem',
									justifyContent: 'space-between',
								}}
							>
								<strong style={{ fontSize: '1.05rem' }}>{item.label}</strong>
								<span style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
									<a href={item.href} style={btnPrimary}>
										Download .md
									</a>
									<a href={item.preview} style={btnGhost}>
										Preview
									</a>
								</span>
							</div>
							<p style={{ margin: '0.55rem 0 0', color: '#9eb0d0', fontSize: 14, lineHeight: 1.45 }}>
								{item.note}
							</p>
							<p style={{ margin: '0.35rem 0 0', color: '#6f84ab', fontSize: 12 }}>
								<code style={codeStyle}>{item.href}</code>
							</p>
						</li>
					))}
				</ul>

				<p style={{ margin: '1.75rem 0 0', color: '#7f93b8', fontSize: 13, lineHeight: 1.5 }}>
					Also accepts{' '}
					<code style={codeStyle}>/export/hierarchy/all?slice=A-F&amp;download=1</code>. Packs
					refresh from the live profiles DB on each request.
				</p>
			</div>
		</main>
	);
}

const codeStyle: CSSProperties = {
	fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
	fontSize: '0.92em',
	color: '#c5d4f5',
};

const btnPrimary: CSSProperties = {
	display: 'inline-block',
	padding: '0.4rem 0.75rem',
	borderRadius: 8,
	background: '#3b82f6',
	color: '#fff',
	textDecoration: 'none',
	fontSize: 14,
	fontWeight: 600,
};

const btnGhost: CSSProperties = {
	display: 'inline-block',
	padding: '0.4rem 0.75rem',
	borderRadius: 8,
	background: 'transparent',
	border: '1px solid #2a3d66',
	color: '#c5d4f5',
	textDecoration: 'none',
	fontSize: 14,
	fontWeight: 500,
};

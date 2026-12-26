'use client';

import { useCallback, useEffect, useState, type CSSProperties } from 'react';

type Stats = {
	ok: boolean;
	dbsize?: number;
	usedMemory?: string | null;
	maxMemory?: string | null;
	url?: string;
	prefixes?: Record<string, number>;
	note?: string;
	error?: string;
};

type GetResult = {
	ok: boolean;
	found?: boolean;
	key?: string;
	compressed?: boolean;
	bytes?: number;
	ttl?: number;
	parsed?: unknown;
	preview?: string;
	error?: string;
};

type Validation = {
	ok?: boolean;
	crd?: string;
	crdKind?: string;
	redisFound?: boolean;
	liveFound?: boolean;
	redisName?: string | null;
	liveName?: string | null;
	redisBcScope?: string | null;
	liveBcScope?: string | null;
	status?: string;
	redisWrites?: Record<string, string>;
	error?: string;
};

export default function RedisBrowser() {
	const [stats, setStats] = useState<Stats | null>(null);
	const [statsErr, setStatsErr] = useState<string | null>(null);
	const [loadingStats, setLoadingStats] = useState(true);
	const [crd, setCrd] = useState('5752255');
	const [kind, setKind] = useState<'individual' | 'firm'>('individual');
	const [match, setMatch] = useState('finra:individual:*');
	const [keys, setKeys] = useState<string[]>([]);
	const [selectedKey, setSelectedKey] = useState<string | null>(null);
	const [detail, setDetail] = useState<GetResult | null>(null);
	const [validation, setValidation] = useState<Validation | null>(null);
	const [busy, setBusy] = useState(false);

	const loadStats = useCallback(async () => {
		setLoadingStats(true);
		setStatsErr(null);
		try {
			const res = await fetch('/api/redis?action=stats', { cache: 'no-store' });
			const data = (await res.json()) as Stats;
			if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
			setStats(data);
		} catch (e) {
			setStats(null);
			setStatsErr(e instanceof Error ? e.message : String(e));
		} finally {
			setLoadingStats(false);
		}
	}, []);

	useEffect(() => {
		void loadStats();
	}, [loadStats]);

	const openKey = useCallback(async (key: string) => {
		setSelectedKey(key);
		setDetail(null);
		try {
			const res = await fetch(`/api/redis?action=get&key=${encodeURIComponent(key)}`, {
				cache: 'no-store',
			});
			const data = (await res.json()) as GetResult;
			setDetail(data);
		} catch (e) {
			setDetail({ ok: false, error: e instanceof Error ? e.message : String(e) });
		}
	}, []);

	const scan = useCallback(async () => {
		setBusy(true);
		try {
			const res = await fetch(
				`/api/redis?action=scan&match=${encodeURIComponent(match)}&limit=50`,
				{ cache: 'no-store' },
			);
			const data = (await res.json()) as { ok?: boolean; keys?: string[]; error?: string };
			setKeys(data.keys || []);
			if (data.keys?.[0]) void openKey(data.keys[0]);
		} finally {
			setBusy(false);
		}
	}, [match, openKey]);

	const lookupCrd = useCallback(async () => {
		const id = crd.replace(/\D/g, '');
		if (!id) return;
		setBusy(true);
		setValidation(null);
		try {
			const res = await fetch(
				`/api/redis?action=crd&kind=${encodeURIComponent(kind)}&crd=${encodeURIComponent(id)}`,
				{ cache: 'no-store' },
			);
			const data = (await res.json()) as {
				ok?: boolean;
				keys?: Record<string, boolean>;
				error?: string;
			};
			const present = Object.entries(data.keys || {})
				.filter(([, v]) => v)
				.map(([k]) => k);
			setKeys(present.length ? present : Object.keys(data.keys || {}));
			setMatch(`*:${kind}:${id}`);
			if (present[0]) void openKey(present[0]);
			else setDetail({ ok: true, found: false, key: `finra:${kind}:${id}` });
		} finally {
			setBusy(false);
		}
	}, [crd, kind, openKey]);

	const liveFill = useCallback(async () => {
		const id = crd.replace(/\D/g, '');
		if (!id) return;
		setBusy(true);
		setValidation(null);
		try {
			const body = kind === 'firm' ? { firmCrd: id } : { individualCrd: id };
			const res = await fetch('/api/redis', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			});
			const data = (await res.json()) as { ok?: boolean; validation?: Validation; error?: string };
			setValidation(data.validation || { ok: false, error: data.error });
			await lookupCrd();
			await loadStats();
		} finally {
			setBusy(false);
		}
	}, [crd, kind, lookupCrd, loadStats]);

	return (
		<main className='redis-browser' style={{ maxWidth: 1100, margin: '0 auto', padding: '1.25rem 1rem 3rem' }}>
			<header style={{ marginBottom: '1.25rem' }}>
				<p style={{ margin: 0, opacity: 0.7, fontSize: 13 }}>
					<a href='/dashboard'>Dashboard</a> · Redis CRD cache
				</p>
				<h1 style={{ margin: '0.35rem 0 0.25rem', fontSize: '1.6rem' }}>FINRA / SEC Redis browser</h1>
				<p style={{ margin: 0, opacity: 0.8, maxWidth: '62ch', lineHeight: 1.45 }}>
					Local BrokerCheck / AdviserInfo payload cache (<code>finra:*</code> / <code>sec:*</code>). Profile
					identity SoR stays in SQLite. Opening a CRD profile auto-validates into Redis — this page is for
					inspect / live-fill.
				</p>
			</header>

			<section
				style={{
					display: 'grid',
					gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
					gap: '0.75rem',
					marginBottom: '1.25rem',
				}}
			>
				{loadingStats ? (
					<p>Loading stats…</p>
				) : statsErr ? (
					<p style={{ color: '#c44' }}>{statsErr}</p>
				) : (
					<>
						<div style={cardStyle}>
							<div style={labelStyle}>DBSIZE</div>
							<div style={valueStyle}>{stats?.dbsize?.toLocaleString()}</div>
						</div>
						<div style={cardStyle}>
							<div style={labelStyle}>Memory</div>
							<div style={valueStyle}>
								{stats?.usedMemory || '—'}
								{stats?.maxMemory ? ` / ${stats.maxMemory}` : ''}
							</div>
						</div>
						{Object.entries(stats?.prefixes || {}).map(([k, v]) => (
							<div key={k} style={cardStyle}>
								<div style={labelStyle}>{k}</div>
								<div style={valueStyle}>{v.toLocaleString()}</div>
							</div>
						))}
					</>
				)}
			</section>
			<p style={{ fontSize: 12, opacity: 0.65, marginTop: 0 }}>{stats?.note}</p>
			<p style={{ fontSize: 12, opacity: 0.65 }}>
				<code>{stats?.url}</code>{' '}
				<button type='button' onClick={() => void loadStats()} disabled={busy || loadingStats}>
					Refresh stats
				</button>
			</p>

			<section
				style={{
					display: 'grid',
					gridTemplateColumns: '1fr 1fr',
					gap: '1rem',
					marginTop: '1.5rem',
					alignItems: 'start',
				}}
			>
				<div style={{ ...cardStyle, padding: '1rem' }}>
					<h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>CRD lookup / live-fill</h2>
					<label style={{ display: 'block', marginBottom: 8 }}>
						Kind{' '}
						<select value={kind} onChange={(e) => setKind(e.target.value as 'individual' | 'firm')}>
							<option value='individual'>individual</option>
							<option value='firm'>firm</option>
						</select>
					</label>
					<label style={{ display: 'block', marginBottom: 8 }}>
						CRD{' '}
						<input
							value={crd}
							onChange={(e) => setCrd(e.target.value)}
							style={{ width: '12rem' }}
							placeholder='5752255'
						/>
					</label>
					<div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
						<button type='button' onClick={() => void lookupCrd()} disabled={busy}>
							Check keys
						</button>
						<button type='button' onClick={() => void liveFill()} disabled={busy}>
							Live-fill Redis
						</button>
						<a href='/profiles/person/andrew-owen-gill' style={{ alignSelf: 'center', fontSize: 13 }}>
							Andrew Owen Gill (CRD 5752255)
						</a>
					</div>
					{validation ? (
						<pre style={preStyle}>{JSON.stringify(validation, null, 2)}</pre>
					) : null}
					<hr style={{ border: 0, borderTop: '1px solid rgba(127,127,127,0.35)', margin: '1rem 0' }} />
					<label style={{ display: 'block', marginBottom: 8 }}>
						SCAN match{' '}
						<input
							value={match}
							onChange={(e) => setMatch(e.target.value)}
							style={{ width: '100%' }}
						/>
					</label>
					<button type='button' onClick={() => void scan()} disabled={busy}>
						Scan keys
					</button>
					<ul style={{ listStyle: 'none', padding: 0, margin: '0.75rem 0 0', maxHeight: 280, overflow: 'auto' }}>
						{keys.map((k) => (
							<li key={k}>
								<button
									type='button'
									onClick={() => void openKey(k)}
									style={{
										background: selectedKey === k ? 'rgba(127,127,127,0.25)' : 'transparent',
										border: 0,
										color: 'inherit',
										cursor: 'pointer',
										fontFamily: 'ui-monospace, monospace',
										fontSize: 12,
										padding: '0.25rem 0.35rem',
										width: '100%',
										textAlign: 'left',
									}}
								>
									{k}
								</button>
							</li>
						))}
					</ul>
				</div>

				<div style={{ ...cardStyle, padding: '1rem' }}>
					<h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>Key detail</h2>
					{!detail ? (
						<p style={{ opacity: 0.7 }}>Select a key</p>
					) : !detail.ok ? (
						<p style={{ color: '#c44' }}>{detail.error || 'Error'}</p>
					) : !detail.found ? (
						<p>
							Missing: <code>{detail.key}</code>
						</p>
					) : (
						<>
							<p style={{ fontSize: 13, marginTop: 0 }}>
								<code>{detail.key}</code>
								{detail.compressed ? ' · brotli' : ''} · {detail.bytes?.toLocaleString()} B · TTL{' '}
								{detail.ttl === -1 ? 'none' : detail.ttl}
							</p>
							<pre style={{ ...preStyle, maxHeight: 520 }}>{detail.preview}</pre>
						</>
					)}
				</div>
			</section>
		</main>
	);
}

const cardStyle: CSSProperties = {
	border: '1px solid rgba(127,127,127,0.35)',
	borderRadius: 8,
	padding: '0.65rem 0.75rem',
	background: 'rgba(127,127,127,0.06)',
};

const labelStyle: CSSProperties = { fontSize: 11, opacity: 0.65, textTransform: 'uppercase' };
const valueStyle: CSSProperties = { fontSize: '1.15rem', fontWeight: 600, marginTop: 2 };
const preStyle: CSSProperties = {
	fontSize: 11,
	overflow: 'auto',
	maxHeight: 240,
	background: 'rgba(0,0,0,0.25)',
	padding: '0.65rem',
	borderRadius: 6,
};

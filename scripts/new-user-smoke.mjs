#!/usr/bin/env node
/**
 * New-user smoke: probe a running app on :3333 (or RESEARCH_APP_URL).
 *
 * Checks:
 * - GET / → redirect or 200
 * - GET /api/data/plumbing → ok + checklist summary
 * - GET /profiles → 200
 *
 * Usage: pnpm new-user:smoke
 * Env:   RESEARCH_APP_URL=http://127.0.0.1:3333
 */
const BASE = String(process.env.RESEARCH_APP_URL || 'http://127.0.0.1:3333').replace(/\/$/, '');

function log(ok, msg) {
	console.log(`${ok ? 'ok' : 'FAIL'}  ${msg}`);
}

async function get(path, opts = {}) {
	const url = `${BASE}${path}`;
	const res = await fetch(url, {
		redirect: opts.redirect || 'manual',
		headers: { Accept: 'application/json, text/html' },
	});
	const text = await res.text();
	let json = null;
	try {
		json = JSON.parse(text);
	} catch {
		/* html */
	}
	return { url, status: res.status, headers: res.headers, text, json };
}

let failed = 0;

try {
	const root = await get('/', { redirect: 'manual' });
	const rootOk = root.status === 200 || root.status === 307 || root.status === 308;
	log(rootOk, `GET / → ${root.status}${root.headers.get('location') ? ` (${root.headers.get('location')})` : ''}`);
	if (!rootOk) failed += 1;
} catch (err) {
	log(false, `GET / — is pnpm dev running? ${err instanceof Error ? err.message : err}`);
	failed += 1;
	console.error(`\nStart the app first: pnpm new-user:setup && pnpm dev\n`);
	process.exit(1);
}

try {
	const profiles = await get('/profiles', { redirect: 'follow' });
	const ok = profiles.status === 200;
	log(ok, `GET /profiles → ${profiles.status}`);
	if (!ok) failed += 1;
} catch (err) {
	log(false, `GET /profiles — ${err instanceof Error ? err.message : err}`);
	failed += 1;
}

try {
	const plumbing = await get('/api/data/plumbing');
	const ok = plumbing.status === 200 && plumbing.json?.ok === true;
	log(ok, `GET /api/data/plumbing → ${plumbing.status}${ok ? '' : ` ${plumbing.json?.error || plumbing.text.slice(0, 120)}`}`);
	if (!ok) {
		failed += 1;
	} else {
		const checklist = plumbing.json.checklist || [];
		for (const item of checklist) {
			log(Boolean(item.ok), `checklist ${item.id}: ${item.detail || item.label || ''}`);
		}
		const wiki = plumbing.json.wikipedia || {};
		log(true, `wikipedia zim present=${Boolean(wiki.anyZimPresent)} kiwix=${wiki.kiwix?.ok ? 'up' : 'down'}`);
		log(true, `news feed catalogs=${(plumbing.json.newsFeeds || []).length}`);
	}
} catch (err) {
	log(false, `GET /api/data/plumbing — ${err instanceof Error ? err.message : err}`);
	failed += 1;
}

if (failed) {
	console.error(`\n${failed} check(s) failed against ${BASE}\n`);
	process.exit(1);
}
console.log(`\nAll smoke checks passed against ${BASE}\n`);

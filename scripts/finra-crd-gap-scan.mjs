#!/usr/bin/env node
/**
 * Daily (or on-demand) FINRA Redis CRD inventory + gap / high-water scan.
 *
 * Usage:
 *   node scripts/finra-crd-gap-scan.mjs
 *   node scripts/finra-crd-gap-scan.mjs --no-probe
 *   node scripts/finra-crd-gap-scan.mjs --discovery-batch 8 --gap-batch 20
 *
 * Writes `.data/finra-crd-scan/{latest.json,latest.md,queue.jsonl,state.json,history/}`.
 * Known CRDs are not re-validated here — open firm/person profiles for live checks.
 */
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier.startsWith('@/')) {
			const rel = specifier.slice(2);
			const candidates = [
				path.join(ROOT, 'src', `${rel}.ts`),
				path.join(ROOT, 'src', rel, 'index.ts'),
				path.join(ROOT, 'src', `${rel}.tsx`),
				path.join(ROOT, 'src', rel),
			];
			for (const c of candidates) {
				if (fs.existsSync(c) && fs.statSync(c).isFile()) {
					return { url: pathToFileURL(c).href, shortCircuit: true };
				}
			}
		}
		return nextResolve(specifier, context);
	},
});

const argv = process.argv.slice(2);
function flagNum(name, fallback) {
	const idx = argv.indexOf(name);
	if (idx === -1 || idx + 1 >= argv.length) return fallback;
	const n = Number(argv[idx + 1]);
	return Number.isFinite(n) ? n : fallback;
}

const probeLive = !argv.includes('--no-probe');
const discoveryBatch = flagNum('--discovery-batch', Number(process.env.FINRA_CRD_SCAN_DISCOVERY_BATCH || 5));
const gapBatch = flagNum('--gap-batch', Number(process.env.FINRA_CRD_SCAN_GAP_BATCH || 10));

const { runFinraCrdGapScan } = await import('../src/lib/research/finraCrdGapScan.ts');

const report = await runFinraCrdGapScan({
	probeLive,
	discoveryBatch,
	gapBatch,
});

console.log(
	JSON.stringify(
		{
			ok: report.ok,
			ranAt: report.ranAt,
			durationMs: report.durationMs,
			firm: {
				known: report.firm.knownCount,
				max: report.firm.maxCrd,
				gaps: report.firm.gapRangeCount,
				discovery: report.firm.discoveryCandidates,
				gapQueue: report.firm.gapCandidates,
			},
			individual: {
				known: report.individual.knownCount,
				max: report.individual.maxCrd,
				gaps: report.individual.gapRangeCount,
				discovery: report.individual.discoveryCandidates,
				gapQueue: report.individual.gapCandidates,
			},
			liveProbe: report.liveProbe
				? {
						checked: report.liveProbe.checked,
						hits: report.liveProbe.liveHits.length,
						misses: report.liveProbe.liveMisses.length,
						errors: report.liveProbe.errors.length,
						hitCrds: report.liveProbe.liveHits.map((h) => `${h.kind}:${h.crd}`),
					}
				: null,
			paths: report.paths,
		},
		null,
		2,
	),
);

process.exit(report.ok ? 0 : 1);

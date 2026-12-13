#!/usr/bin/env node
/**
 * Smoke: softValidateIdentifier remap / dual-read / DL reject.
 * Usage: npx --yes tsx scripts/smoke-identifier-validation.mjs
 */
import {
	SCHEME_CANONICAL_MAP,
	canonicalizeSourceIdPrefix,
	encodeSourceId,
	parseSourceId,
	softValidateIdentifier,
	sourceIdsEqualForRead,
	leiChecksumOk,
} from '../src/lib/research/profiles/identifierValidation.ts';

let failed = 0;

function check(ok, msg) {
	console.log(`${ok ? 'ok' : 'FAIL'}  ${msg}`);
	if (!ok) failed += 1;
}

// Bare LEI → source_id lei:…
{
	const lei = '635400E1RWKJXPSBCV07';
	const r = softValidateIdentifier('lei', lei);
	check(r.ok === true, `bare lei ok:true (got ${r.ok})`);
	check(r.remapped?.scheme === 'source_id', `bare lei remapped scheme source_id`);
	check(
		r.remapped?.value === `lei:${lei}` || r.normalizedValue === `lei:${lei}`,
		`bare lei value lei:${lei} (got ${r.remapped?.value || r.normalizedValue})`,
	);
	check(r.remappedFrom === 'lei', `bare lei remappedFrom`);
}

// bic bare → swift: on source_id
{
	const r = softValidateIdentifier('bic', 'DEUTDEFF');
	check(r.ok === true, `bare bic ok:true`);
	check(r.remapped?.scheme === 'source_id', `bare bic → source_id`);
	check(
		(r.remapped?.value || r.normalizedValue) === 'swift:DEUTDEFF',
		`bare bic → swift:DEUTDEFF (got ${r.remapped?.value || r.normalizedValue})`,
	);
	check(r.remappedFrom === 'bic', `bare bic remappedFrom`);
}

// Bare driver_license fails
{
	const r = softValidateIdentifier('driver_license', '15192429');
	check(r.ok === false, `bare DL ok:false`);
	const shaped = softValidateIdentifier('driver_license', 'us|ok:15192429');
	check(shaped.ok === true, `shaped DL us|ok:… ok:true`);
}

// uk-ch dual-read map (no write rewrite by default)
{
	check(SCHEME_CANONICAL_MAP['uk-ch'] === 'uk-companies-house', 'uk-ch → uk-companies-house map');
	check(
		canonicalizeSourceIdPrefix('uk-ch') === 'uk-companies-house',
		'canonicalizeSourceIdPrefix(uk-ch)',
	);
	const keep = softValidateIdentifier('source_id', 'uk-ch:13479994');
	check(keep.ok === true, 'uk-ch: source_id ok');
	check(
		!keep.remapped || keep.remapped.value === 'uk-ch:13479994',
		`promoteAliases default off keeps uk-ch: (got ${keep.remapped?.value || keep.normalizedValue})`,
	);
	check(
		sourceIdsEqualForRead('uk-ch:13479994', 'uk-companies-house:13479994'),
		'uk-ch and uk-companies-house equal on read',
	);
	const promoted = softValidateIdentifier('source_id', 'uk-ch:13479994', {
		promoteAliases: true,
	});
	check(
		promoted.remapped?.value === 'uk-companies-house:13479994',
		`promoteAliases rewrites to uk-companies-house: (got ${promoted.remapped?.value})`,
	);
}

// Helpers
{
	check(parseSourceId('lei:ABC')?.prefix === 'lei', 'parseSourceId');
	check(encodeSourceId('lei', 'ABC') === 'lei:ABC', 'encodeSourceId');
	check(leiChecksumOk('635400E1RWKJXPSBCV07') === true, 'valid LEI checksum');
	const bad = softValidateIdentifier('source_id', 'lei:00000000000000000000');
	check(bad.ok === true, 'bad LEI checksum still ok:true (warn-only)');
	check(
		bad.warnings.some((w) => /checksum/i.test(w)),
		'bad LEI emits checksum warning',
	);
}

// national_tin optional normalize
{
	const r = softValidateIdentifier('national_tin', 'bg831373560');
	check(r.ok === true, 'national_tin missing colon ok');
	check(r.normalizedValue === 'bg:831373560', `normalized to bg:… (got ${r.normalizedValue})`);
}

if (failed) {
	console.error(`\n${failed} smoke check(s) failed\n`);
	process.exit(1);
}
console.log('\nAll smoke checks passed.\n');

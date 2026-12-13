#!/usr/bin/env node
/**
 * Smoke: softValidateIdentifier remap / dual-read / DL reject.
 * Usage: npx --yes tsx scripts/smoke-identifier-validation.mjs
 *
 * addIdentifier persistence is covered indirectly: remapped scheme/value are what
 * store.ts substitutes before resolveIdentifierSchemeForProfileType + INSERT.
 */
import {
	SCHEME_CANONICAL_MAP,
	canonicalizeSourceIdPrefix,
	encodeSourceId,
	parseSourceId,
	softValidateIdentifier,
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

// Flag off: remap still on, non-remap warnings quiet
{
	const prev = process.env.PROFILES_IDENTIFIER_SOFT_VALIDATE;
	process.env.PROFILES_IDENTIFIER_SOFT_VALIDATE = '0';
	try {
		const r = softValidateIdentifier('lei', '635400E1RWKJXPSBCV07');
		check(r.ok === true, 'flag=0 bare lei still ok:true');
		check(r.remapped?.scheme === 'source_id', 'flag=0 bare lei still remaps to source_id');
		check(
			(r.remapped?.value || '') === 'lei:635400E1RWKJXPSBCV07',
			`flag=0 remapped value (got ${r.remapped?.value})`,
		);
		check(r.warnings.length === 0, `flag=0 empty warnings (got ${r.warnings.length})`);

		const badLei = softValidateIdentifier('source_id', 'lei:00000000000000000000');
		check(badLei.ok === true, 'flag=0 bad LEI still ok:true');
		check(badLei.warnings.length === 0, 'flag=0 bad LEI no checksum warning');

		const strictFail = softValidateIdentifier('source_id', 'lei:00000000000000000000', {
			strict: true,
		});
		check(strictFail.ok === false, 'flag=0 + strict bad LEI ok:false');
		check(
			strictFail.warnings.some((w) => /checksum/i.test(w)),
			'flag=0 + strict still attaches checksum diagnostic',
		);
	} finally {
		if (prev === undefined) delete process.env.PROFILES_IDENTIFIER_SOFT_VALIDATE;
		else process.env.PROFILES_IDENTIFIER_SOFT_VALIDATE = prev;
	}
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
	check(r.warnings.length > 0, 'bare DL attaches diagnostic');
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
	const a = parseSourceId('uk-ch:13479994');
	const b = parseSourceId('uk-companies-house:13479994');
	check(
		Boolean(
			a &&
				b &&
				canonicalizeSourceIdPrefix(a.prefix) === canonicalizeSourceIdPrefix(b.prefix) &&
				a.local.toLowerCase() === b.local.toLowerCase(),
		),
		'uk-ch and uk-companies-house equal on read via canonicalize',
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

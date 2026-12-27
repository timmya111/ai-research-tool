/**
 * Hydrate land_records from parcel identifiers already on a profile.
 * TN IMPACT (gislink) reads local Sumner/Macon JSONL; other CAD schemes can plug in later.
 * Titles/summaries use formatDeedHeading + buildDenseDeedSummary (same as OKCR/PublicSearch).
 */
import fs from 'node:fs';
import path from 'node:path';

import { primaryPersonDisplayFromTaxRoll } from '@/lib/research/profiles/cadOwnerClassify';
import { buildDenseDeedSummary } from '@/lib/research/profiles/deedDenseSummary';
import {
	buildDeedInstrumentDedupeKey,
	formatDeedHeading,
} from '@/lib/research/profiles/deedPlaceInfer';
import { normalizeText } from '@/lib/research/profiles/normalize';
import { getProfilesDir } from '@/lib/research/profiles/paths';
import {
	addAlias,
	addLocation,
	deleteIdentifier,
	updateProfileFields,
	upsertTimelineEntry,
	type ProfileDetail,
} from '@/lib/research/profiles/store';

export const PEOPLE_FINDER_DOMAINS = [
	'spokeo.com',
	'whitepages.com',
	'beenverified.com',
	'truepeoplesearch.com',
	'fastpeoplesearch.com',
	'radaris.com',
	'mylife.com',
	'intelius.com',
	'peoplefinders.com',
	'peoplefinder.com',
	'ussearch.com',
	'instantcheckmate.com',
	'cyberbackgroundchecks.com',
	'officialusa.com',
] as const;

const PEOPLE_FINDER_HOST_RE = new RegExp(
	`(?:^|\\.)(?:${PEOPLE_FINDER_DOMAINS.map((d) => d.replace(/\./g, '\\.')).join('|')})$`,
	'i',
);

export function isPeopleFinderUrl(url: string): boolean {
	try {
		const host = new URL(url).hostname.replace(/^www\./i, '');
		return PEOPLE_FINDER_HOST_RE.test(host);
	} catch {
		return PEOPLE_FINDER_DOMAINS.some((d) => url.toLowerCase().includes(d));
	}
}

type ParcelRow = {
	scheme: string;
	parcelKey: string;
	stateCode: string;
	county: string;
	owner?: string;
	owner2?: string;
	address?: string;
	deedBkPg?: string;
	saleDate?: string;
	price?: number | null;
	impVal?: number | null;
	yrBlt?: number | string | null;
	subdiv?: string | null;
	propType?: string | null;
	mailCity?: string | null;
	source?: string | null;
};

function compactGislink(raw: string): string {
	// IMPACT GISLINK uses spaces (`083057    02701`); source_ids often use `_`.
	return String(raw || '').replace(/[\s_]+/g, '');
}

function parseDeedBkPg(raw: string | null | undefined): { book: string; pages: string } | null {
	const s = String(raw || '').trim();
	if (!s || s === '/') return null;
	const m = s.match(/^(\d+)\s*[/]\s*(\d+)$/);
	if (m) return { book: m[1]!, pages: m[2]! };
	const m2 = s.match(/book\s*(\d+).*?(?:page|pg|pgs?)\s*(\d+)/i);
	if (m2) return { book: m2[1]!, pages: m2[2]! };
	return { book: s, pages: '' };
}

function parseSaleDate(raw: string | null | undefined): string | null {
	const s = String(raw || '').trim();
	if (!s) return null;
	const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
	if (m) {
		return `${m[3]}-${m[1]!.padStart(2, '0')}-${m[2]!.padStart(2, '0')}`;
	}
	if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
	if (/^\d{4}$/.test(s)) return s;
	return null;
}

function tnParcelsDir(): string {
	return path.join(getProfilesDir(), '..', 'tn-sumner-macon-parcels');
}

function rowFromTnImpact(o: Record<string, unknown>, gislinkCompact: string): ParcelRow {
	const county =
		String(o._county || o.COUNTY || '').trim() ||
		(String(o.JUR || '') === '083' ? 'Sumner' : String(o.JUR || '') === '056' ? 'Macon' : 'Unknown');
	return {
		scheme: 'tn-impact-gislink',
		parcelKey: gislinkCompact,
		stateCode: 'TN',
		county,
		owner: String(o.OWNER || '').trim() || undefined,
		owner2: String(o.OWNER2 || '').trim() || undefined,
		address: String(o.ADDRESS || '').trim() || undefined,
		deedBkPg: String(o.DEEDBKPG || '').trim() || undefined,
		saleDate: String(o.SALEDATE || '').trim() || undefined,
		price: typeof o.PRICE === 'number' ? o.PRICE : Number(o.PRICE) || null,
		impVal: typeof o.IMPVAL === 'number' ? o.IMPVAL : Number(o.IMPVAL) || null,
		yrBlt: (o.YRBLT as string | number | null) ?? null,
		subdiv: String(o.SUBDIV || '').trim() || null,
		propType: String(o.PT || o.PROPTYPE || '').trim() || null,
		mailCity: String(o.MAILCITY || '').trim() || null,
		source: String(o._source || 'tn-impact-cama') || 'tn-impact-cama',
	};
}

function loadTnImpactParcelSync(gislinkCompact: string): ParcelRow | null {
	const dir = tnParcelsDir();
	if (!fs.existsSync(dir)) return null;
	const files = [
		'sumner-cottontown.jsonl',
		'macon-lafayette.jsonl',
		'sumner-sales-2016plus.jsonl',
		'macon-sales-2016plus.jsonl',
		'sumner-county-083.jsonl',
		'macon-county-056.jsonl',
	];
	for (const name of files) {
		const full = path.join(dir, name);
		if (!fs.existsSync(full)) continue;
		const fd = fs.openSync(full, 'r');
		try {
			const buf = Buffer.alloc(1024 * 1024);
			let carry = '';
			for (;;) {
				const n = fs.readSync(fd, buf, 0, buf.length, null);
				if (n <= 0) break;
				carry += buf.toString('utf8', 0, n);
				const parts = carry.split('\n');
				carry = parts.pop() || '';
				for (const line of parts) {
					if (!line.trim()) continue;
					let o: Record<string, unknown>;
					try {
						o = JSON.parse(line) as Record<string, unknown>;
					} catch {
						continue;
					}
					const g = compactGislink(String(o.GISLINK || o.gislink || ''));
					if (g && g === gislinkCompact) return rowFromTnImpact(o, gislinkCompact);
				}
			}
			if (carry.trim()) {
				try {
					const o = JSON.parse(carry) as Record<string, unknown>;
					const g = compactGislink(String(o.GISLINK || o.gislink || ''));
					if (g && g === gislinkCompact) return rowFromTnImpact(o, gislinkCompact);
				} catch {
					/* ignore */
				}
			}
		} finally {
			fs.closeSync(fd);
		}
	}
	return null;
}

/** CAD / appraisal account schemes we can pin as land_records even without a local roll dump. */
const GENERIC_PARCEL_SCHEMES: Record<
	string,
	{ stateCode: string; countyHint: string; label: string }
> = {
	'dcad-acct': { stateCode: 'TX', countyHint: 'Dallas', label: 'DCAD Account' },
	'tad-acct': { stateCode: 'TX', countyHint: 'Tarrant', label: 'TAD Account' },
	'ccad-acct': { stateCode: 'TX', countyHint: 'Collin', label: 'CCAD Account' },
	'ellis-acct': { stateCode: 'TX', countyHint: 'Ellis', label: 'Ellis CAD Account' },
};

/** Resolve a profile parcel identifier to a row (extensible per scheme / county / state). */
export function lookupParcelBySourceId(sourceId: string): ParcelRow | null {
	const raw = String(sourceId || '').trim();
	const m = raw.match(/^([a-z0-9-]+):(.+)$/i);
	if (!m) return null;
	const scheme = m[1]!.toLowerCase();
	const value = m[2]!.trim();
	if (scheme === 'tn-impact-gislink') {
		return loadTnImpactParcelSync(compactGislink(value));
	}
	const generic = GENERIC_PARCEL_SCHEMES[scheme];
	if (generic && value) {
		// No citywide roll on disk for DFW CADs — still emit a structured land_records pin
		// so Timeline matches other deeds (State · County · instrument · party role).
		return {
			scheme,
			parcelKey: value,
			stateCode: generic.stateCode,
			county: generic.countyHint,
			address: undefined,
			deedBkPg: undefined,
			saleDate: undefined,
			price: null,
			impVal: null,
			yrBlt: null,
			subdiv: null,
			propType: null,
			mailCity: null,
			source: generic.label,
		};
	}
	return null;
}

/** Enrich a generic CAD stub with situs from profile locations when present. */
function enrichParcelRowFromProfile(row: ParcelRow, detail: ProfileDetail): ParcelRow {
	if (row.address) return row;
	const locs = detail.locations || [];
	const hit =
		locs.find((l) => l.state === row.stateCode && l.county && /\d/.test(String(l.raw || ''))) ||
		locs.find((l) => l.state === row.stateCode && /\d/.test(String(l.raw || ''))) ||
		locs.find((l) => /\d/.test(String(l.raw || '')));
	if (!hit) return row;
	return {
		...row,
		address: String(hit.raw || '').trim() || row.address,
		county: hit.county || row.county,
		stateCode: (hit.state || row.stateCode || '').toUpperCase() || row.stateCode,
		mailCity: hit.city || row.mailCity,
	};
}

function parcelInstrumentLabel(row: ParcelRow): string {
	const bk = parseDeedBkPg(row.deedBkPg);
	if (bk?.book && bk.pages) return `Book ${bk.book} Page ${bk.pages}`;
	if (bk?.book) return `Deed ${bk.book}`;
	const generic = GENERIC_PARCEL_SCHEMES[row.scheme];
	if (generic) return `${generic.label} ${row.parcelKey}`;
	return row.parcelKey;
}


/** IMPACT situs often arrives as "RAGLAND ROAD 326" — flip to "326 Ragland Rd". */
function formatParcelSitusAddress(row: ParcelRow): string | null {
	const addr = String(row.address || '').trim();
	if (!addr) return null;
	let street = addr;
	const flipped = addr.match(/^([A-Za-z][A-Za-z0-9 .'/-]*?)\s+(\d+[A-Za-z]?)\s*$/);
	if (flipped) {
		street = `${flipped[2]} ${flipped[1]}`
			.replace(/\bROAD\b/gi, 'Rd')
			.replace(/\bDRIVE\b/gi, 'Dr')
			.replace(/\bSTREET\b/gi, 'St')
			.replace(/\bAVENUE\b/gi, 'Ave')
			.replace(/\bLANE\b/gi, 'Ln')
			.replace(/\bCOURT\b/gi, 'Ct')
			.replace(/\bBOULEVARD\b/gi, 'Blvd')
			.replace(/\bCIRCLE\b/gi, 'Cir')
			.replace(/\bPLACE\b/gi, 'Pl')
			.replace(/\bHIGHWAY\b/gi, 'Hwy');
		street = street.replace(/\w\S*/g, (w) =>
			/^(?:Rd|Dr|St|Ave|Ln|Ct|Blvd|Cir|Pl|Hwy)$/i.test(w)
				? w[0]!.toUpperCase() + w.slice(1).toLowerCase()
				: w[0]!.toUpperCase() + w.slice(1).toLowerCase(),
		);
	}
	const city = String(row.mailCity || '').trim();
	const state = String(row.stateCode || '').trim().toUpperCase();
	const parts = [street];
	if (city) parts.push(city);
	else if (row.county) parts.push(`${row.county} County`);
	if (state) parts.push(state);
	return parts.join(', ');
}

function writeParcelLandRecord(profileId: string, row: ParcelRow, ownerDisplay: string): boolean {
	const sale = parseSaleDate(row.saleDate);
	const bk = parseDeedBkPg(row.deedBkPg);
	const hasSale = Boolean(sale || (row.price && row.price > 0));
	const docType = hasSale ? 'Warranty Deed / Sale' : 'CAMA Ownership';
	const instrument = parcelInstrumentLabel(row);
	const partyRole = 'Owner of record';
	const title = formatDeedHeading({
		stateCode: row.stateCode,
		county: row.county,
		docType,
		instrument,
		partyRole,
	});
	const legalBits = [
		row.address || null,
		row.subdiv ? `Subdivision: ${row.subdiv}` : null,
		row.propType ? `Use: ${row.propType}` : null,
		row.yrBlt ? `YrBlt: ${row.yrBlt}` : null,
		row.impVal != null && row.impVal > 0
			? `Assessed improvements: $${Number(row.impVal).toLocaleString('en-US')}`
			: null,
	].filter(Boolean);
	const coOwner = row.owner2
		? primaryPersonDisplayFromTaxRoll(row.owner2, { lastFirst: true }) || row.owner2
		: '';
	const grantors = coOwner ? `${ownerDisplay}; ${coOwner}` : ownerDisplay;
	const summary = buildDenseDeedSummary({
		docType,
		grantors,
		grantees: ownerDisplay,
		legal: legalBits.join(' · ') || row.address || null,
		book: bk?.book || null,
		pages: bk?.pages || null,
		recorded: sale,
		placeLabel: `${row.stateCode === 'TN' ? 'Tennessee' : row.stateCode} · ${row.county} County · IMPACT CAMA`,
		partyLine: `Owner of record: ${ownerDisplay}`,
		maxLen: 1800,
	});
	const dedupe = buildDeedInstrumentDedupeKey({
		stateCode: row.stateCode,
		county: row.county,
		instrument: `${row.scheme}:${row.parcelKey}`,
		partyRole: 'owner',
	});
	upsertTimelineEntry({
		profileId,
		eventDate: sale,
		title,
		summary,
		angle: 'land_records',
		entryKind: 'observation',
		geoLabel: `${row.county} County, ${row.stateCode === 'TN' ? 'Tennessee' : row.stateCode}`,
		sourceCorpus: 'parcel-deed-hydrate',
		sourceRecordId: `${row.scheme}:${row.parcelKey}`,
		dedupeHint: `parcel_deed|${dedupe}`,
		confidence: 0.92,
		metadata: {
			parcelScheme: row.scheme,
			parcelKey: row.parcelKey,
			stateCode: row.stateCode,
			county: row.county,
			address: row.address || null,
			deedBkPg: row.deedBkPg || null,
			saleDate: sale,
			price: row.price ?? null,
			impVal: row.impVal ?? null,
			partyRole: 'owner',
			instrument,
			docType,
			source: row.source || null,
		},
	});
	const situs = formatParcelSitusAddress(row);
	if (situs) {
		const residential = /resid/i.test(String(row.propType || ''));
		try {
			addLocation({
				profileId,
				raw: situs,
				city: row.mailCity || null,
				county: row.county || null,
				state: row.stateCode || null,
				country: 'US',
				// Distinct street #nk: geo keys let all parcel situses coexist.
				role: residential ? 'residence' : 'associated',
				sourceCorpus: 'parcel-deed-hydrate',
				confirmed: true,
			});
		} catch {
			/* ignore location noise */
		}
	}
	return true;
}

export type ParcelHydrateResult = {
	parcelsLookedUp: number;
	landRecordsWritten: number;
	nameFlipped: boolean;
	previousName: string | null;
	canonicalName: string | null;
	peopleFinderUrlsRemoved: number;
};

/**
 * During Hydrate: flip CAD LAST FIRST → First Last (+ other_name alias),
 * drop people-finder URL identifiers, and materialize parcel land_records.
 */
export function hydrateParcelIdentityAndDeeds(detail: ProfileDetail): ParcelHydrateResult {
	const out: ParcelHydrateResult = {
		parcelsLookedUp: 0,
		landRecordsWritten: 0,
		nameFlipped: false,
		previousName: null,
		canonicalName: null,
		peopleFinderUrlsRemoved: 0,
	};
	const profileId = detail.profile.id;
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	const isCadish =
		meta.tnImpactOwner === true ||
		meta.cadOwner === true ||
		Boolean(String(meta.ownerRaw || meta.cadOwnerRaw || meta.source_roll_header || '').trim()) ||
		(detail.identifiers || []).some(
			(i) =>
				i.scheme === 'source_id' &&
				/^(?:tn-impact-gislink|dcad-acct|tad-acct|ccad-acct|ellis-acct):/i.test(i.value),
		);

	if (detail.profile.profileType === 'person' && isCadish) {
		const rawName = String(detail.profile.name || '').trim();
		// Invert ONLY from tax-roll header (ownerRaw / source_roll_header). Never re-invert
		// an already-corrected First Last display name.
		const rollHeader = String(
			meta.ownerRaw || meta.source_roll_header || meta.cadOwnerRaw || meta.cadCombinedRaw || '',
		).trim();
		const invertSource = rollHeader || rawName;
		const flipped = primaryPersonDisplayFromTaxRoll(invertSource, { lastFirst: true });
		const alreadyGood =
			Boolean(flipped) && normalizeText(rawName) === normalizeText(flipped);
		const shouldFlip =
			Boolean(flipped) &&
			flipped.split(/\s+/).length >= 2 &&
			!alreadyGood &&
			// Prefer roll header; if missing, only flip when current name equals invertSource.
			(Boolean(rollHeader) || normalizeText(rawName) === normalizeText(invertSource));
		if (shouldFlip && flipped) {
			const prior = rollHeader || rawName;
			addAlias({
				profileId,
				alias: prior,
				aliasKind: 'other_name',
				sourceCorpus: 'parcel-deed-hydrate',
			});
			updateProfileFields(
				profileId,
				{
					name: flipped,
					metadata: {
						...meta,
						ownerRaw: String(meta.ownerRaw || prior),
						source_roll_header: String(meta.source_roll_header || prior),
						nameOrderRepairedAt: new Date().toISOString(),
						nameOrderRepair: 'cad_last_first_to_first_last',
						incompleteNameReview: false,
						incomplete_review: false,
						meetsMinNameRule: true,
						RequireBeforeEdge: false,
					},
				},
				undefined,
				{ sourceCorpus: 'parcel-deed-hydrate' },
			);
			out.nameFlipped = true;
			out.previousName = prior;
			out.canonicalName = flipped;
		} else {
			out.canonicalName = alreadyGood ? rawName : flipped || rawName;
		}
	}

		for (const id of detail.identifiers || []) {
		if (id.scheme === 'url' && isPeopleFinderUrl(id.value) && id.id) {
			try {
				if (deleteIdentifier({ id: id.id, profileId })) out.peopleFinderUrlsRemoved += 1;
			} catch {
				/* ignore */
			}
		}
	}

	// Spokeo / people-finder often land in metadata.website from earlier crawls — drop them.
	const metaNow = (detail.profile.metadata || {}) as Record<string, unknown>;
	const siteKeys = ['website', 'companyUrl', 'websiteUrl', 'homepage'] as const;
	let scrubbedSite = false;
	const nextMeta: Record<string, unknown> = { ...metaNow };
	for (const k of siteKeys) {
		const v = nextMeta[k];
		if (typeof v === 'string' && isPeopleFinderUrl(v)) {
			delete nextMeta[k];
			scrubbedSite = true;
			out.peopleFinderUrlsRemoved += 1;
		}
	}
	if (scrubbedSite) {
		nextMeta.peopleFinderIdsLoose = true;
		nextMeta.peopleFinderNote =
			'People-finder / data-broker URLs are loose identifiers (high fraud / misattribution risk) and are excluded from search + identity.';
		updateProfileFields(
			profileId,
			{ metadata: nextMeta },
			undefined,
			{ sourceCorpus: 'parcel-deed-hydrate' },
		);
	}

	const ownerDisplay =
		out.canonicalName ||
		(isCadish
			? primaryPersonDisplayFromTaxRoll(detail.profile.name, { lastFirst: true })
			: detail.profile.name) ||
		detail.profile.name;
	for (const id of detail.identifiers || []) {
		if (id.scheme !== 'source_id') continue;
		let row = lookupParcelBySourceId(id.value);
		out.parcelsLookedUp += 1;
		if (!row) continue;
		row = enrichParcelRowFromProfile(row, detail);
		if (writeParcelLandRecord(profileId, row, ownerDisplay)) out.landRecordsWritten += 1;
	}

	return out;
}

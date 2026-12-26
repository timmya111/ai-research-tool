/**
 * Comparable site geometrics for cross-region / eventual US-map overlays
 * (WMM, geology, aquifer, minerals, LiDAR flags).
 *
 * Gate: only create Geophysical & Hydrogeological overview blocks when the
 * profile has at least one anchor with coordinates, an exact street address,
 * or a land lot / acreage parcel. City/county-only labels are not enough.
 */

export type GeometricsPrecision =
	| 'coordinates'
	| 'street_address'
	| 'lot'
	| 'parcel'
	| 'zip_centroid'
	| 'city'
	| 'county'
	| 'unknown';

export type GeometricsAnchor = {
	/** Stable site id within the profile (e.g. hominy-ok, goodland-campus). */
	id: string;
	label: string;
	lat?: number | null;
	lon?: number | null;
	/** Exact street / mailing address when known. */
	address?: string | null;
	/** Lot / acreage / parcel text (e.g. "390 acres", APN). */
	lot?: string | null;
	precision: GeometricsPrecision;
	role?: 'residence' | 'campus' | 'hq' | 'ancestral' | 'associated' | string;
};

/** Flat, map-alignable metrics (short strings / numbers — not prose). */
export type GeometricsMetrics = {
	/** WMM/IGRF total intensity nT */
	F_nT?: number | null;
	/** Inclination / dip degrees */
	I_deg?: number | null;
	/** Declination degrees (east positive) */
	D_deg?: number | null;
	elevation_m?: number | null;
	elevation_ft?: number | null;
	/** Mapped formation / unit name */
	formation?: string | null;
	/** Age / period label */
	geologic_age?: string | null;
	/** Structural province */
	structure?: string | null;
	/** Principal aquifer name or code */
	aquifer?: string | null;
	aquifer_zone?: 'unconfined' | 'confined' | 'fractured' | 'alluvial' | 'unknown' | string | null;
	/** Short mineral commodity / lithology tags */
	minerals?: string[] | null;
	/** USGS MRDS / USMIN proximity flag */
	mineral_occurrence_nearby?: boolean | null;
	/** 3DEP / LiDAR availability flag */
	lidar_3dep?: boolean | null;
	/** Cultural steel / PEMB noise risk (qualitative) */
	cultural_mag_risk?: 'low' | 'moderate' | 'high' | null;
	/** County + state/province label (e.g. "Caddo County, OK") — required for OCC wells so cross-border substring bleed is visible. */
	county_state?: string | null;
	notes?: string | null;
};

export type GeometricsSite = {
	anchor: GeometricsAnchor;
	metrics: GeometricsMetrics;
	sources?: string[];
};

export type GeometricsPayload = {
	schemaVersion: 'geometrics.v1';
	/** When true, overview geophysics was withheld pending a qualifying anchor. */
	deferred?: boolean;
	deferredReason?: string;
	sites: GeometricsSite[];
	updatedAt?: string;
};

const QUALIFYING: ReadonlySet<GeometricsPrecision> = new Set([
	'coordinates',
	'street_address',
	'lot',
	'parcel',
]);

export function anchorQualifiesForGeometrics(anchor: Pick<GeometricsAnchor, 'lat' | 'lon' | 'address' | 'lot' | 'precision'>): boolean {
	const lat = anchor.lat;
	const lon = anchor.lon;
	if (typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon)) {
		return true;
	}
	if (anchor.address && String(anchor.address).trim().length >= 8) {
		// Require more than "City, ST" — digit or Rd/St/Ave/Dr/Ln/Blvd/Hwy/Box/Lot/Acre
		const a = String(anchor.address);
		if (/\d/.test(a) || /\b(rd|road|st|street|ave|avenue|dr|drive|ln|lane|blvd|hwy|highway|box|lot|acre|acres|parcel|suite|ste)\b/i.test(a)) {
			return true;
		}
	}
	if (anchor.lot && String(anchor.lot).trim().length > 0) return true;
	if (QUALIFYING.has(anchor.precision)) {
		if (anchor.precision === 'street_address' || anchor.precision === 'lot' || anchor.precision === 'parcel' || anchor.precision === 'coordinates') {
			return Boolean(anchor.address || anchor.lot || (lat != null && lon != null));
		}
	}
	return false;
}

export function geometricsHeadingClass(text: string): string | null {
	const t = String(text || '').trim();
	if (/geophysical|hydrogeological/i.test(t)) return 'overview-summary-panel__h2--geophysical';
	if (/^(geology|magnetic|aquifer|minerals|lidar|elevation|wmm|geomagnetic)\b/i.test(t)) {
		return 'overview-summary-panel__h3--geophysical';
	}
	return null;
}

export function isGeophysicalSectionTitle(text: string): boolean {
	return /geophysical|hydrogeological/i.test(String(text || ''));
}

/** Round coords for table display (Maps popup still parses the pair). */
function formatCoordPair(lat: number, lon: number): string {
	const fmt = (n: number) => {
		const t = Number(n);
		if (!Number.isFinite(t)) return String(n);
		const s = t.toFixed(8).replace(/\.?0+$/, '');
		return s;
	};
	return `${fmt(lat)}, ${fmt(lon)}`;
}

/**
 * Oklahoma OCC API county FIPS (digits 2–4 of a 10-digit API after state `35`).
 * Example: `3500320082` → county `003` → Alfalfa County, OK.
 */
const OK_OCC_COUNTY_FIPS: Readonly<Record<string, string>> = {
	'001': 'Adair',
	'003': 'Alfalfa',
	'005': 'Atoka',
	'007': 'Beaver',
	'009': 'Beckham',
	'011': 'Blaine',
	'013': 'Bryan',
	'015': 'Caddo',
	'017': 'Canadian',
	'019': 'Carter',
	'021': 'Cherokee',
	'023': 'Choctaw',
	'025': 'Cimarron',
	'027': 'Cleveland',
	'029': 'Coal',
	'031': 'Comanche',
	'033': 'Cotton',
	'035': 'Craig',
	'037': 'Creek',
	'039': 'Custer',
	'041': 'Delaware',
	'043': 'Dewey',
	'045': 'Ellis',
	'047': 'Garfield',
	'049': 'Garvin',
	'051': 'Grady',
	'053': 'Grant',
	'055': 'Greer',
	'057': 'Harmon',
	'059': 'Harper',
	'061': 'Haskell',
	'063': 'Hughes',
	'065': 'Jackson',
	'067': 'Jefferson',
	'069': 'Johnston',
	'071': 'Kay',
	'073': 'Kingfisher',
	'075': 'Kiowa',
	'077': 'Latimer',
	'079': 'Le Flore',
	'081': 'Lincoln',
	'083': 'Logan',
	'085': 'Love',
	'087': 'McClain',
	'089': 'McCurtain',
	'091': 'McIntosh',
	'093': 'Major',
	'095': 'Marshall',
	'097': 'Mayes',
	'099': 'Murray',
	'101': 'Muskogee',
	'103': 'Noble',
	'105': 'Nowata',
	'107': 'Okfuskee',
	'109': 'Oklahoma',
	'111': 'Okmulgee',
	'113': 'Osage',
	'115': 'Ottawa',
	'117': 'Pawnee',
	'119': 'Payne',
	'121': 'Pittsburg',
	'123': 'Pontotoc',
	'125': 'Pottawatomie',
	'127': 'Pushmataha',
	'129': 'Roger Mills',
	'131': 'Rogers',
	'133': 'Seminole',
	'135': 'Sequoyah',
	'137': 'Stephens',
	'139': 'Texas',
	'141': 'Tillman',
	'143': 'Tulsa',
	'145': 'Wagoner',
	'147': 'Washington',
	'149': 'Washita',
	'151': 'Woods',
	'153': 'Woodward',
};

/** Digits-only OCC API (or `occ-35…` anchor id) → `"Alfalfa County, OK"` when mappable. */
export function countyStateFromOccApi(apiOrId: unknown): string | null {
	const digits = String(apiOrId ?? '').replace(/\D/g, '');
	if (digits.length < 5) return null;
	// Prefer leading 35… OK API form; else take first 5 digits as state+county.
	const head = digits.startsWith('35') ? digits.slice(0, 5) : digits.slice(0, 5);
	if (!head.startsWith('35') || head.length < 5) return null;
	const fips3 = head.slice(2, 5);
	const name = OK_OCC_COUNTY_FIPS[fips3];
	return name ? `${name} County, OK` : null;
}

/** County/state cell: label with optional stacked lat,lon for Maps popup. */
export function formatGeometricsCountyStateCell(site: GeometricsSite): string {
	const a = site.anchor;
	const m = site.metrics;
	let place = String(m.county_state || '').trim();
	if (!place || /^Oklahoma(?:\s*\(county unknown\))?$/i.test(place)) {
		const fromApi =
			countyStateFromOccApi(a.id) ||
			countyStateFromOccApi((m as { api?: string }).api) ||
			countyStateFromOccApi(String(m.notes || '').match(/\b35\d{8,}\b/)?.[0]);
		if (fromApi) place = fromApi;
	}
	if (!place && a.address) {
		const addr = String(a.address);
		const mCounty = addr.match(/\b([A-Za-z .'-]+ County),\s*([A-Z]{2})\b/);
		if (mCounty) place = `${mCounty[1]}, ${mCounty[2]}`;
		else {
			const mSt = addr.match(/,\s*([A-Za-z .'-]+),\s*([A-Z]{2})(?:\s+\d{5})?\s*$/);
			if (mSt) place = `${mSt[1].trim()}, ${mSt[2]}`;
		}
	}
	if (!place) {
		const lat = a.lat;
		const lon = a.lon;
		if (
			typeof lat === 'number' &&
			typeof lon === 'number' &&
			lat >= 33.6 &&
			lat <= 37.0 &&
			lon >= -103.0 &&
			lon <= -94.4
		) {
			place = 'Oklahoma (county unknown)';
		} else {
			place = '—';
		}
	}
	if (typeof a.lat === 'number' && typeof a.lon === 'number' && Number.isFinite(a.lat) && Number.isFinite(a.lon)) {
		return `${place}<br>${formatCoordPair(a.lat, a.lon)}`;
	}
	return place;
}

/** Notes cell: operator/status plus folded WMM / geology metrics (no Precision column). */
export function formatGeometricsNotesCell(site: GeometricsSite): string {
	const a = site.anchor;
	const m = site.metrics;
	const parts: string[] = [];
	if (m.notes) parts.push(String(m.notes).trim());
	if (a.address) parts.push(`address ${a.address}`);
	if (a.lot) parts.push(`lot ${a.lot}`);
	if (m.F_nT != null) parts.push(`F=${m.F_nT} nT`);
	if (m.I_deg != null) parts.push(`I=${m.I_deg}°`);
	if (m.D_deg != null) parts.push(`D=${m.D_deg}°`);
	if (m.elevation_m != null) parts.push(`elev ${m.elevation_m} m`);
	else if (m.elevation_ft != null) parts.push(`elev ${m.elevation_ft} ft`);
	if (m.formation) parts.push(`formation ${m.formation}`);
	if (m.geologic_age) parts.push(String(m.geologic_age));
	if (m.structure) parts.push(`structure ${m.structure}`);
	if (m.aquifer) parts.push(`aquifer ${m.aquifer}${m.aquifer_zone ? ` (${m.aquifer_zone})` : ''}`);
	if (m.minerals?.length) parts.push(`minerals ${m.minerals.join(', ')}`);
	if (m.mineral_occurrence_nearby != null) parts.push(`mineral nearby=${m.mineral_occurrence_nearby}`);
	if (m.lidar_3dep != null) parts.push(`lidar_3dep=${m.lidar_3dep}`);
	if (m.cultural_mag_risk) parts.push(`cultural_mag_risk ${m.cultural_mag_risk}`);
	if (a.precision && a.precision !== 'coordinates' && a.precision !== 'unknown') {
		parts.push(`precision ${a.precision}`);
	}
	return parts.filter(Boolean).join('; ') || '—';
}

/**
 * Canonical oil/hydro chart style (user · 2026-12-25):
 * one table — Well | Location (county + coords stacked) | Verification.
 * Avoid "/" in headers — slash-phonetic stripping used to collapse them to "Well Verification".
 * No Metric|Value blocks, no standalone Coordinates/Precision columns.
 */
export function formatGeometricsUnifiedMarkdownTable(sites: GeometricsSite[]): string {
	const lines = [
		'| Well | Location | Verification |',
		'| --- | --- | --- |',
		...sites.map((site) => {
			const label = String(site.anchor.label || site.anchor.id || 'Site')
				.replace(/\|/g, '/')
				.trim();
			const county = formatGeometricsCountyStateCell(site).replace(/\|/g, '/');
			const notes = formatGeometricsNotesCell(site).replace(/\|/g, '/');
			return `| ${label} | ${county} | ${notes} |`;
		}),
	];
	return lines.join('\n');
}

/** @deprecated Prefer formatGeometricsUnifiedMarkdownTable for multi-site sections. */
export function formatGeometricsMarkdownTable(site: GeometricsSite): string {
	return formatGeometricsUnifiedMarkdownTable([site]);
}

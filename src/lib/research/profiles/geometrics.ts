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

/** Build a compact markdown metrics table for one qualifying site. */
export function formatGeometricsMarkdownTable(site: GeometricsSite): string {
	const a = site.anchor;
	const m = site.metrics;
	const rows: [string, string][] = [];
	if (a.lat != null && a.lon != null) rows.push(['coordinates', `${a.lat}, ${a.lon}`]);
	if (a.address) rows.push(['address', a.address]);
	if (a.lot) rows.push(['lot', a.lot]);
	rows.push(['precision', a.precision]);
	if (m.F_nT != null) rows.push(['F_nT', String(m.F_nT)]);
	if (m.I_deg != null) rows.push(['I_deg', String(m.I_deg)]);
	if (m.D_deg != null) rows.push(['D_deg', String(m.D_deg)]);
	if (m.elevation_m != null) rows.push(['elevation_m', String(m.elevation_m)]);
	if (m.elevation_ft != null) rows.push(['elevation_ft', String(m.elevation_ft)]);
	if (m.formation) rows.push(['formation', m.formation]);
	if (m.geologic_age) rows.push(['geologic_age', m.geologic_age]);
	if (m.structure) rows.push(['structure', m.structure]);
	if (m.aquifer) rows.push(['aquifer', m.aquifer]);
	if (m.aquifer_zone) rows.push(['aquifer_zone', String(m.aquifer_zone)]);
	if (m.minerals?.length) rows.push(['minerals', m.minerals.join(', ')]);
	if (m.mineral_occurrence_nearby != null) rows.push(['mineral_occurrence_nearby', String(m.mineral_occurrence_nearby)]);
	if (m.lidar_3dep != null) rows.push(['lidar_3dep', String(m.lidar_3dep)]);
	if (m.cultural_mag_risk) rows.push(['cultural_mag_risk', m.cultural_mag_risk]);

	const lines = [
		`### ${a.label}`,
		'',
		'| Metric | Value |',
		'| --- | --- |',
		...rows.map(([k, v]) => `| ${k} | ${v} |`),
	];
	return lines.join('\n');
}

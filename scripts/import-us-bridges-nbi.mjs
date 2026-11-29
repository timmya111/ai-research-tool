#!/usr/bin/env node
/**
 * Fast Bulk Importer for All U.S. Bridges across 4 Official Federal Datasets:
 *   1. FHWA National Bridge Inventory (NBI 2025) — 624,193 public highway bridges
 *   2. USACE IENC Navigation Bridges — 3,702 inland navigable waterway bridges (proper names, river miles, LIDAR clearances)
 *   3. USCG 33 CFR Part 117 Drawbridge Regulations — 424 eCFR sections matched to movable/drawbridges
 *   4. FRA / USDOT BTS NTAD Railroad Bridges — 69,510 U.S. railroad bridges
 *
 * Upserts every bridge as a canonical `region` profile in `.data/profiles/profiles.sqlite` with:
 *   - Multi-word human-readable title (never single-word) + deterministic slug
 *   - Official identifiers (`source_id: NBI:<ST>-<STRUCT>` or `FRA-BRIDGE:<ID>` or `USACE-IENC:<ID>`)
 *   - County, state, lat/lon (`profile_locations`)
 *   - Links to federal agencies (FHWA, USACE, USCG, FRA, NPS, USFS, BIA, BOR, TVA, BLM, DOD, Amtrak, TxDOT)
 *   - Grounded Lead + newest-first `## Timeline` + `### Bridge Specifications` table + `## Sources`
 *   - Priority ranking (`nbiPriorityRank` 1..4) + partial index for `scripts/enrich-us-bridges-ollama.mjs`
 *
 * Usage:
 *   node scripts/import-us-bridges-nbi.mjs [--limit=N] [--fra-limit=N] [--skip-fra] [--skip-nbi] [--dry-run]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const NBI_DIR = path.join(ROOT, '.data', 'nbi');
const NBI_TXT_PATH = path.join(NBI_DIR, '2025HwyBridgesDelimitedAllStates.txt');
const USACE_IENC_PATH = path.join(NBI_DIR, 'usace-ienc-bridges.json');
const USCG_CFR_PATH = path.join(NBI_DIR, 'uscg-33cfr117.xml');
const FRA_NDJSON_PATH = path.join(NBI_DIR, 'fra-railroad-bridges.ndjson');
const COUNTY_FIPS_PATH = path.join(NBI_DIR, 'national_county2020.txt');
const DB_PATH = path.join(ROOT, '.data', 'profiles', 'profiles.sqlite');
const MONITOR_PATH = path.join(ROOT, '.data', 'monitors', 'us-bridges-nbi-import.json');

const SOURCE_NBI = 'fhwa-nbi-2025';
const SOURCE_FRA = 'fra-ntad-bridges-2025';
const SOURCE_USACE = 'usace-ienc-bridges';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const SKIP_FRA = args.includes('--skip-fra');
const SKIP_NBI = args.includes('--skip-nbi');
const getNumArg = (prefix) => {
	const found = args.find((a) => a.startsWith(prefix));
	return found ? Math.max(0, Number(found.slice(prefix.length)) || 0) : 0;
};
const NBI_LIMIT = getNumArg('--limit=');
const FRA_LIMIT = getNumArg('--fra-limit=');

function normalizeText(raw) {
	return String(raw || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

function slugify(raw, maxLen = 68) {
	const s = normalizeText(raw).replace(/\s+/g, '-').replace(/^-+|-+$/g, '');
	return s.slice(0, maxLen).replace(/-+$/g, '') || 'bridge';
}

function unquote(v) {
	const s = String(v ?? '').trim();
	if (s.length >= 2 && ((s[0] === "'" && s[s.length - 1] === "'") || (s[0] === '"' && s[s.length - 1] === '"'))) {
		return s.slice(1, -1).trim();
	}
	return s;
}

/** Fast CSV/delimited line splitter supporting single or double quotes. */
function splitDelimitedLine(line) {
	const out = [];
	let cur = '';
	let quote = '';
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (quote) {
			if (ch === quote) {
				if (line[i + 1] === quote) {
					cur += quote;
					i += 1;
				} else {
					quote = '';
				}
			} else {
				cur += ch;
			}
			continue;
		}
		if ((ch === '"' || ch === "'") && cur.length === 0) {
			quote = ch;
		} else if (ch === ',') {
			out.push(cur.trim());
			cur = '';
		} else {
			cur += ch;
		}
	}
	out.push(cur.trim());
	return out;
}

function titleCaseClean(raw) {
	let s = String(raw || '')
		.replace(/['"`]+/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return '';
	s = s
		.toLowerCase()
		.replace(/\b([a-z])([a-z0-9]*)/g, (_, a, b) => `${a.toUpperCase()}${b}`)
		.replace(
			/\b(Us|Ih|Sh|Fm|Cr|Sr|Co|Rd|Dr|Ave|Blvd|Hwy|Rte|Br|Ck|Crk|Riv|Rvr|Rr|Rwy|Bnsf|Up|Ns|Csx|Csxt|Cn|Cpkc|Amtrak|Usace|Usbr|Uscg|Tva|Bia|Usfs|Nps|Blm|Dod|Nyc|Dc|Ne|Nw|Se|Sw|Nb|Sb|Eb|Wb|Ml|Mp|Irr|Mta|Dot|Ii|Iii|Iv)\b/gi,
			(m) => {
				const u = m.toUpperCase();
				if (['US', 'IH', 'SH', 'FM', 'CR', 'SR', 'RR', 'BNSF', 'UP', 'NS', 'CSX', 'CSXT', 'CN', 'CPKC', 'USACE', 'USBR', 'USCG', 'TVA', 'BIA', 'USFS', 'NPS', 'BLM', 'DOD', 'NYC', 'DC', 'NE', 'NW', 'SE', 'SW', 'NB', 'SB', 'EB', 'WB', 'MP', 'IRR', 'MTA', 'DOT', 'II', 'III', 'IV'].includes(u)) {
					return u;
				}
				if (u === 'CK' || u === 'CRK') return 'Creek';
				if (u === 'RIV' || u === 'RVR') return 'River';
				if (u === 'HWY') return 'Hwy';
				if (u === 'RTE') return 'Rte';
				if (u === 'BR') return 'Branch';
				if (u === 'RD') return 'Rd';
				if (u === 'CO') return 'Co.';
				return m;
			},
		)
		.replace(/\bI-(\d+)/gi, 'I-$1')
		.replace(/\bI\s+(\d+)\b/g, 'I-$1')
		.replace(/\bUS\s+(\d+)\b/g, 'US-$1')
		.replace(/\bSH\s+(\d+)\b/g, 'SH-$1')
		.replace(/\bSR\s+(\d+)\b/g, 'SR-$1')
		.replace(/\bCR\s+(\d+)\b/g, 'CR-$1')
		.replace(/\bFM\s+(\d+)\b/g, 'FM-$1')
		.replace(/\b(Of|And|The|At|In|On|For|To|By|Over)\b/g, (m, _, off) => (off === 0 ? m : m.toLowerCase()));
	return s.replace(/\s+/g, ' ').trim();
}

const STATE_FIPS = {
	'01': { abbrev: 'AL', name: 'Alabama' },
	'02': { abbrev: 'AK', name: 'Alaska' },
	'04': { abbrev: 'AZ', name: 'Arizona' },
	'05': { abbrev: 'AR', name: 'Arkansas' },
	'06': { abbrev: 'CA', name: 'California' },
	'08': { abbrev: 'CO', name: 'Colorado' },
	'09': { abbrev: 'CT', name: 'Connecticut' },
	'10': { abbrev: 'DE', name: 'Delaware' },
	'11': { abbrev: 'DC', name: 'District of Columbia' },
	'12': { abbrev: 'FL', name: 'Florida' },
	'13': { abbrev: 'GA', name: 'Georgia' },
	'15': { abbrev: 'HI', name: 'Hawaii' },
	'16': { abbrev: 'ID', name: 'Idaho' },
	'17': { abbrev: 'IL', name: 'Illinois' },
	'18': { abbrev: 'IN', name: 'Indiana' },
	'19': { abbrev: 'IA', name: 'Iowa' },
	'20': { abbrev: 'KS', name: 'Kansas' },
	'21': { abbrev: 'KY', name: 'Kentucky' },
	'22': { abbrev: 'LA', name: 'Louisiana' },
	'23': { abbrev: 'ME', name: 'Maine' },
	'24': { abbrev: 'MD', name: 'Maryland' },
	'25': { abbrev: 'MA', name: 'Massachusetts' },
	'26': { abbrev: 'MI', name: 'Michigan' },
	'27': { abbrev: 'MN', name: 'Minnesota' },
	'28': { abbrev: 'MS', name: 'Mississippi' },
	'29': { abbrev: 'MO', name: 'Missouri' },
	'30': { abbrev: 'MT', name: 'Montana' },
	'31': { abbrev: 'NE', name: 'Nebraska' },
	'32': { abbrev: 'NV', name: 'Nevada' },
	'33': { abbrev: 'NH', name: 'New Hampshire' },
	'34': { abbrev: 'NJ', name: 'New Jersey' },
	'35': { abbrev: 'NM', name: 'New Mexico' },
	'36': { abbrev: 'NY', name: 'New York' },
	'37': { abbrev: 'NC', name: 'North Carolina' },
	'38': { abbrev: 'ND', name: 'North Dakota' },
	'39': { abbrev: 'OH', name: 'Ohio' },
	'40': { abbrev: 'OK', name: 'Oklahoma' },
	'41': { abbrev: 'OR', name: 'Oregon' },
	'42': { abbrev: 'PA', name: 'Pennsylvania' },
	'44': { abbrev: 'RI', name: 'Rhode Island' },
	'45': { abbrev: 'SC', name: 'South Carolina' },
	'46': { abbrev: 'SD', name: 'South Dakota' },
	'47': { abbrev: 'TN', name: 'Tennessee' },
	'48': { abbrev: 'TX', name: 'Texas' },
	'49': { abbrev: 'UT', name: 'Utah' },
	'50': { abbrev: 'VT', name: 'Vermont' },
	'51': { abbrev: 'VA', name: 'Virginia' },
	'53': { abbrev: 'WA', name: 'Washington' },
	'54': { abbrev: 'WV', name: 'West Virginia' },
	'55': { abbrev: 'WI', name: 'Wisconsin' },
	'56': { abbrev: 'WY', name: 'Wyoming' },
	'60': { abbrev: 'AS', name: 'American Samoa' },
	'66': { abbrev: 'GU', name: 'Guam' },
	'69': { abbrev: 'MP', name: 'Northern Mariana Islands' },
	'72': { abbrev: 'PR', name: 'Puerto Rico' },
	'78': { abbrev: 'VI', name: 'U.S. Virgin Islands' },
};

const STATE_NAME_BY_ABBREV = Object.fromEntries(
	Object.values(STATE_FIPS).map((s) => [s.abbrev, s.name]),
);

const OWNER_CODES = {
	'01': 'State Highway Agency',
	'02': 'County Highway Agency',
	'03': 'Town or Township Highway Agency',
	'04': 'City or Municipal Highway Agency',
	'11': 'State Park, Forest, or Reservation Agency',
	'12': 'Local Park, Forest, or Reservation Agency',
	'21': 'Other State Agency',
	'25': 'Other Local Agency',
	'26': 'Private (Other than Railroad)',
	'27': 'Railroad',
	'31': 'State Toll Authority',
	'32': 'Local Toll Authority',
	'60': 'Other Federal Agency',
	'61': 'Indian Tribal Government',
	'62': 'Bureau of Indian Affairs (BIA)',
	'63': 'U.S. Fish and Wildlife Service (USFWS)',
	'64': 'U.S. Forest Service (USFS)',
	'66': 'National Park Service (NPS)',
	'67': 'Tennessee Valley Authority (TVA)',
	'68': 'Bureau of Land Management (BLM)',
	'69': 'Bureau of Reclamation (BOR)',
	'70': 'U.S. Army Corps of Engineers (Civil)',
	'71': 'U.S. Army Corps of Engineers (Military)',
	'72': 'U.S. Air Force',
	'73': 'U.S. Navy / Marine Corps',
	'74': 'U.S. Army',
	'75': 'NASA',
	'76': 'Metropolitan Washington Airports Authority',
	'80': 'Unknown',
};

const KIND_CODES = {
	'1': 'Concrete',
	'2': 'Concrete Continuous',
	'3': 'Steel',
	'4': 'Steel Continuous',
	'5': 'Prestressed Concrete',
	'6': 'Prestressed Concrete Continuous',
	'7': 'Wood or Timber',
	'8': 'Masonry',
	'9': 'Aluminum, Wrought Iron, or Cast Iron',
	'0': 'Other',
};

const TYPE_CODES = {
	'01': 'Slab',
	'02': 'Stringer / Multi-Beam Girder',
	'03': 'Girder and Floorbeam System',
	'04': 'Tee Beam',
	'05': 'Box Beam / Multi-Girder',
	'06': 'Box Beam / Single or Spread',
	'07': 'Frame',
	'08': 'Orthotropic',
	'09': 'Deck Truss',
	'10': 'Thru Truss',
	'11': 'Deck Arch',
	'12': 'Thru Arch',
	'13': 'Suspension',
	'14': 'Cable-Stayed',
	'15': 'Movable — Vertical Lift',
	'16': 'Movable — Bascule',
	'17': 'Movable — Swing',
	'18': 'Tunnel',
	'19': 'Culvert',
	'20': 'Mixed Types',
	'21': 'Segmental Box Girder',
	'22': 'Channel Beam',
	'00': 'Other',
};

const HISTORY_CODES = {
	'1': 'Listed on National Register of Historic Places (NRHP)',
	'2': 'Eligible for National Register of Historic Places',
	'3': 'Possibly eligible for NRHP / State or Local historic register',
	'4': 'Historical significance not determinable',
	'5': 'Not eligible for NRHP',
};

const COND_MAP = { G: 'Good', F: 'Fair', P: 'Poor' };

const ROUTE_PREFIX_CODES = {
	'1': 'Interstate Highway',
	'2': 'U.S. Highway',
	'3': 'State Highway',
	'4': 'County Highway',
	'5': 'City Street',
	'6': 'Federal Lands Road',
	'7': 'State Lands Road',
	'8': 'Other Route',
};

const RR_OWNER_NAMES = {
	BNSF: 'BNSF Railway',
	UP: 'Union Pacific Railroad',
	NS: 'Norfolk Southern Railway',
	CSXT: 'CSX Transportation',
	CSX: 'CSX Transportation',
	CN: 'Canadian National Railway',
	CPKC: 'CPKC (Canadian Pacific Kansas City)',
	KCS: 'Kansas City Southern Railway',
	CPRS: 'Canadian Pacific Railway',
	AMTK: 'Amtrak',
	MBTA: 'MBTA',
	LIRR: 'Long Island Rail Road',
	MNCR: 'Metro-North Railroad',
	NJT: 'NJ Transit',
	SEPTA: 'SEPTA',
	METRA: 'Metra',
	FEC: 'Florida East Coast Railway',
	KCS: 'Kansas City Southern Railway',
	WATCO: 'Watco',
	GWRR: 'Genesee & Wyoming',
};

function parseNbiCoord(raw, isLon) {
	const digits = String(raw || '').replace(/[^0-9]/g, '');
	if (!digits || /^0+$/.test(digits)) return null;
	const padded = isLon ? digits.padStart(9, '0') : digits.padStart(8, '0');
	const deg = Number(padded.slice(0, isLon ? 3 : 2));
	const min = Number(padded.slice(isLon ? 3 : 2, isLon ? 5 : 4));
	const sec = Number(padded.slice(isLon ? 5 : 4)) / 100;
	if (!Number.isFinite(deg) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
	if (min >= 60 || sec >= 60) return null;
	let val = deg + min / 60 + sec / 3600;
	if (isLon) {
		if (val > 180) return null;
		val = -val; // Western hemisphere for US states/PR/VI
	} else {
		if (val > 90) return null;
	}
	return Number(val.toFixed(5));
}

function parseNbiInspectDate(raw) {
	const d = String(raw || '').replace(/[^0-9]/g, '');
	if (!d || d === '0' || d === '0000') return null;
	const p = d.padStart(4, '0');
	const mm = Number(p.slice(0, 2));
	const yy = Number(p.slice(2, 4));
	if (mm < 1 || mm > 12) return null;
	const yyyy = yy <= 35 ? 2000 + yy : 1900 + yy;
	return `${yyyy}-${String(mm).padStart(2, '0')}`;
}

function parseYear(raw) {
	const n = Number(String(raw || '').trim());
	if (!Number.isInteger(n) || n < 1650 || n > 2030) return null;
	return String(n);
}

function parsePosNum(raw) {
	const n = Number(String(raw || '').trim());
	return Number.isFinite(n) && n > 0 ? n : null;
}

function fmtMetersAndFeet(m) {
	if (m == null || !Number.isFinite(m) || m <= 0) return null;
	const ft = m * 3.28084;
	const ftStr = ft >= 100 ? Math.round(ft).toLocaleString('en-US') : Number(ft.toFixed(1)).toLocaleString('en-US');
	const mStr = m >= 100 ? Math.round(m).toLocaleString('en-US') : Number(m.toFixed(1)).toLocaleString('en-US');
	return `${ftStr} ft (${mStr} m)`;
}

function loadCountyFipsMap() {
	const map = new Map();
	if (!fs.existsSync(COUNTY_FIPS_PATH)) return map;
	const lines = fs.readFileSync(COUNTY_FIPS_PATH, 'utf8').split(/\r?\n/);
	for (let i = 1; i < lines.length; i++) {
		const parts = lines[i].split('|');
		if (parts.length < 5) continue;
		const key = `${parts[1].padStart(2, '0')}${parts[2].padStart(3, '0')}`;
		map.set(key, parts[4].trim());
	}
	return map;
}

/** Build a 0.005° (~500m) spatial index over the 3,702 USACE IENC navigable waterway bridges. */
function loadUsaceIencIndex() {
	const grid = new Map();
	const items = [];
	if (!fs.existsSync(USACE_IENC_PATH)) return { grid, items };
	const raw = JSON.parse(fs.readFileSync(USACE_IENC_PATH, 'utf8'));
	for (const rec of raw) {
		if (rec.lat == null || rec.lon == null) continue;
		const item = {
			objectId: rec.OBJECTID,
			featureId: String(rec.Feature_ID || '').trim() || `IENC-${rec.OBJECTID}`,
			name: String(rec.Object_Name || '').trim(),
			category: String(rec.Category_of_Bridge || '').trim(),
			vertClrM: parsePosNum(rec.Vertical_Clearance) ?? parsePosNum(rec.Vertical_Clearance_Closed),
			vertClrOpenM: parsePosNum(rec.Vertical_Clearance_Open),
			horizClrM: parsePosNum(rec.Horizontal_Clearance),
			riverMile: String(rec.Waterway_Distance || '').trim(),
			sourceDate: String(rec.Source_Date || '').trim(),
			sourceIndication: String(rec.Source_Indication || '').trim(),
			info: String(rec.Information || '').trim(),
			lat: Number(rec.lat),
			lon: Number(rec.lon),
			matched: false,
		};
		items.push(item);
		const gx = Math.floor(item.lat * 200);
		const gy = Math.floor(item.lon * 200);
		const k = `${gx}:${gy}`;
		if (!grid.has(k)) grid.set(k, []);
		grid.get(k).push(item);
	}
	return { grid, items };
}

function findNearestUsaceIenc(grid, lat, lon, maxDeg = 0.0038) {
	if (lat == null || lon == null) return null;
	const gx = Math.floor(lat * 200);
	const gy = Math.floor(lon * 200);
	let best = null;
	let bestDist = maxDeg * maxDeg;
	for (let dx = -1; dx <= 1; dx++) {
		for (let dy = -1; dy <= 1; dy++) {
			const bucket = grid.get(`${gx + dx}:${gy + dy}`);
			if (!bucket) continue;
			for (const item of bucket) {
				const dLat = item.lat - lat;
				const dLon = item.lon - lon;
				const d2 = dLat * dLat + dLon * dLon;
				if (d2 < bestDist) {
					bestDist = d2;
					best = item;
				}
			}
		}
	}
	return best;
}

/** Parse USCG 33 CFR Part 117 Drawbridge Operation Regulations into a state+waterway lookup. */
function loadUscgDrawbridgeRegulations() {
	// Map: stateLower -> Array<{ sec, waterway, normWaterway, excerpt }>
	const byState = new Map();
	if (!fs.existsSync(USCG_CFR_PATH)) return byState;
	const xml = fs.readFileSync(USCG_CFR_PATH, 'utf8');
	// Track state headers (<DIV7> or <HEAD>State Name</HEAD> in Subpart B)
	const stateNames = Object.values(STATE_FIPS).map((s) => s.name);
	const stateRe = new RegExp(`^(${stateNames.join('|')})$`, 'i');

	// Split by <DIV7 or <DIV8 to track current state heading cleanly
	let currentState = '';
	const tokens = xml.match(/<(?:DIV7|DIV8)\b[^>]*>[\s\S]*?(?=<(?:DIV7|DIV8)\b|$)/g) || [];
	for (const tok of tokens) {
		if (tok.startsWith('<DIV7')) {
			const hm = tok.match(/<HEAD>([^<]+)<\/HEAD>/i);
			if (hm) {
				const h = hm[1].replace(/&amp;/g, '&').trim();
				if (stateRe.test(h)) currentState = h.toLowerCase();
			}
			continue;
		}
		if (!currentState) continue;
		const secM = tok.match(/N="([^"]+)"/);
		const headM = tok.match(/<HEAD>([^<]+)<\/HEAD>/i);
		if (!secM || !headM) continue;
		const sec = secM[1].trim();
		const headClean = headM[1]
			.replace(/&#xA7;|&sect;|§/g, '')
			.replace(new RegExp(`^\\s*${sec.replace('.', '\\.')}\\s*`), '')
			.replace(/\.\s*$/, '')
			.replace(/&amp;/g, '&')
			.trim();
		const normW = normalizeText(headClean);
		if (!normW || normW.length < 4) continue;
		const bodyText = tok
			.replace(/<HEAD>[\s\S]*?<\/HEAD>/i, '')
			.replace(/<[^>]+>/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
		if (!byState.has(currentState)) byState.set(currentState, []);
		byState.get(currentState).push({
			sec,
			waterway: headClean,
			normWaterway: normW,
			excerpt: bodyText.slice(0, 220),
			url: `https://www.ecfr.gov/current/title-33/chapter-I/subchapter-J/part-117/subpart-B/section-${sec}`,
		});
	}
	return byState;
}

function matchUscgCfr(uscgByState, stateName, waterwayRaw) {
	if (!stateName || !waterwayRaw) return null;
	const list = uscgByState.get(stateName.toLowerCase());
	if (!list || !list.length) return null;
	const nw = normalizeText(waterwayRaw);
	if (!nw || nw.length < 4) return null;
	for (const entry of list) {
		if (nw === entry.normWaterway || nw.includes(entry.normWaterway) || entry.normWaterway.includes(nw)) {
			return entry;
		}
	}
	return null;
}

function parseIencDate(raw) {
	const s = String(raw || '').trim();
	const m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
	if (m) return `${m[1]}-${m[2]}-${m[3]}`;
	const y = s.match(/^(\d{4})/);
	return y ? y[1] : null;
}

function buildNbiBridgeTitle(rec) {
	// If USACE IENC provided an official named bridge, prefer it!
	if (rec.ienc?.name && rec.ienc.name.length >= 5 && !/^(?:unknown|unnamed|none|bridge)$/i.test(rec.ienc.name)) {
		const iencClean = rec.ienc.name.replace(/\s+/g, ' ').trim();
		const hasBridgeWord = /\b(?:bridge|viaduct|causeway|overpass|crossing|span|trestle|drawbridge|tunnel)\b/i.test(iencClean);
		const titled = hasBridgeWord ? iencClean : `${iencClean} Bridge`;
		const locSuffix = [rec.county || '', rec.stateAbbrev || ''].filter(Boolean).join(', ');
		return locSuffix && !titled.includes(rec.stateAbbrev || '__none__') ? `${titled} (${locSuffix})` : titled;
	}

	const fac = titleCaseClean(rec.facilityCarried);
	const feat = titleCaseClean(rec.featuresIntersected);
	const kindWord = rec.typeCode === '18' ? 'Tunnel' : rec.typeCode === '19' ? 'Culvert' : 'Bridge';

	let base = '';
	if (fac && feat && !/^(?:none|n\/a|unknown|unnamed)$/i.test(feat) && fac.toLowerCase() !== feat.toLowerCase()) {
		base = `${fac} ${kindWord} over ${feat}`;
	} else if (feat && !/^(?:none|n\/a|unknown|unnamed)$/i.test(feat)) {
		base = `${feat} ${kindWord}`;
	} else if (fac) {
		base = /\b(?:bridge|viaduct|overpass|culvert|tunnel)\b/i.test(fac) ? fac : `${fac} ${kindWord}`;
	} else {
		base = `${rec.stateName || 'U.S.'} Highway ${kindWord} ${rec.structureNumber}`;
	}

	// Trim overly long base names cleanly
	if (base.length > 76) base = base.slice(0, 76).replace(/\s+\S*$/, '').trim();
	const locSuffix = [rec.county || '', rec.stateAbbrev || ''].filter(Boolean).join(', ');
	const full = locSuffix ? `${base} (${locSuffix})` : `${base} (${rec.nbiKey})`;
	// Absolute guard: never return a single-word title
	return /\s/.test(full) ? full : `${full} Bridge`;
}

function buildNbiSummaryAndMilestones(rec, displayTitle) {
	const locStr = [rec.county, rec.stateName].filter(Boolean).join(', ') || 'United States';
	const featStr = rec.featuresClean ? ` spanning ${rec.featuresClean}` : '';
	const facStr = rec.facilityClean ? ` carrying ${rec.facilityClean}` : '';
	const typeLabel = [rec.kindLabel, rec.typeLabel].filter(Boolean).join(' ') || 'highway bridge';
	const lenStr = rec.structureLenM ? fmtMetersAndFeet(rec.structureLenM) : null;
	const spanStr = rec.maxSpanM ? fmtMetersAndFeet(rec.maxSpanM) : null;
	const builtStr = rec.yearBuilt ? ` Built in ${rec.yearBuilt}${rec.yearReconstructed ? ` and reconstructed in ${rec.yearReconstructed}` : ''}.` : '';
	const ownerStr = rec.ownerLabel ? ` Owned by ${rec.ownerLabel}.` : '';
	const navStr = rec.isNavigable ? ' Spans a federally regulated navigable waterway.' : '';

	const lead = `**${displayTitle}** (FHWA NBI Structure \`${rec.nbiKey}\`) is a ${typeLabel.toLowerCase()}${facStr}${featStr} in ${locStr}${lenStr ? ` (${lenStr} total length${spanStr ? `, ${spanStr} max span` : ''})` : ''}.${builtStr}${ownerStr}${navStr}`;

	const milestones = [];
	const seen = new Set();
	const addM = (date, title, summary) => {
		if (!date || !summary) return;
		const k = `${date}|${title.toLowerCase().slice(0, 36)}`;
		if (seen.has(k)) return;
		seen.add(k);
		milestones.push({ date, title, summary });
	};

	if (rec.yearBuilt) {
		addM(
			rec.yearBuilt,
			'Bridge Constructed',
			`Original construction completed as a ${typeLabel}${rec.mainSpans ? ` (${rec.mainSpans} main span${rec.mainSpans === 1 ? '' : 's'})` : ''}${lenStr ? `, total length ${lenStr}` : ''}.`,
		);
	}
	if (rec.yearReconstructed && rec.yearReconstructed !== rec.yearBuilt) {
		addM(
			rec.yearReconstructed,
			'Major Reconstruction Completed',
			`Recorded major structural reconstruction in the FHWA National Bridge Inventory.`,
		);
	}
	if (rec.inspectDate) {
		const condTxt = rec.conditionLabel ? ` Overall condition rated **${rec.conditionLabel}**` : '';
		const subRatings = [
			rec.deckCond && rec.deckCond !== 'N' ? `Deck ${rec.deckCond}/9` : '',
			rec.superCond && rec.superCond !== 'N' ? `Superstructure ${rec.superCond}/9` : '',
			rec.subCond && rec.subCond !== 'N' ? `Substructure ${rec.subCond}/9` : '',
			rec.culvertCond && rec.culvertCond !== 'N' ? `Culvert ${rec.culvertCond}/9` : '',
		]
			.filter(Boolean)
			.join(', ');
		addM(
			rec.inspectDate,
			`FHWA Safety Inspection (${rec.conditionLabel || 'Recorded'})`,
			`Routine National Bridge Inspection Standards (23 CFR Part 650) inspection logged.${condTxt}${subRatings ? ` (${subRatings})` : ''}.`,
		);
	}
	if (rec.fractureDate && rec.fractureDate !== rec.inspectDate) {
		addM(rec.fractureDate, 'Fracture-Critical Inspection', `Fracture-critical / non-redundant steel tension member inspection recorded in NBI.`);
	}
	if (rec.underwaterDate && rec.underwaterDate !== rec.inspectDate) {
		addM(rec.underwaterDate, 'Underwater Inspection', `Underwater substructure/pier safety inspection logged in NBI.`);
	}
	if (rec.ienc?.sourceDate) {
		const iDate = parseIencDate(rec.ienc.sourceDate);
		if (iDate) {
			addM(
				iDate,
				'USACE Navigation Clearance Survey',
				`USACE Inland Electronic Navigational Chart (IENC) logged${rec.ienc.riverMile ? ` at River Mile ${rec.ienc.riverMile}` : ''}${rec.ienc.vertClrM ? ` (vertical clearance ${fmtMetersAndFeet(rec.ienc.vertClrM)})` : ''}${rec.ienc.sourceIndication ? ` via ${rec.ienc.sourceIndication}` : ''}.`,
			);
		}
	}
	if (rec.yearAdt && rec.adt != null && rec.adt > 0 && milestones.length < 2) {
		addM(
			rec.yearAdt,
			'Traffic Count Recorded',
			`Average Daily Traffic (ADT) recorded at ${rec.adt.toLocaleString('en-US')} vehicles/day${rec.pctTruck ? ` (${rec.pctTruck}% truck traffic)` : ''}.`,
		);
	}

	milestones.sort((a, b) => b.date.localeCompare(a.date));

	const condParts = [
		rec.conditionLabel ? `Overall: ${rec.conditionLabel}` : '',
		rec.deckCond && rec.deckCond !== 'N' ? `Deck ${rec.deckCond}/9` : '',
		rec.superCond && rec.superCond !== 'N' ? `Super ${rec.superCond}/9` : '',
		rec.subCond && rec.subCond !== 'N' ? `Sub ${rec.subCond}/9` : '',
		rec.culvertCond && rec.culvertCond !== 'N' ? `Culvert ${rec.culvertCond}/9` : '',
	].filter(Boolean);

	const navVert = rec.ienc?.vertClrM ?? rec.navVertClrM;
	const navHoriz = rec.ienc?.horizClrM ?? rec.navHorizClrM;
	const navClrStr = [
		navVert ? `Vertical: ${navVert >= 300 ? 'Unlimited (open movable span)' : fmtMetersAndFeet(navVert)}` : '',
		rec.ienc?.vertClrOpenM ? `Open: ${rec.ienc.vertClrOpenM >= 300 ? 'Unlimited' : fmtMetersAndFeet(rec.ienc.vertClrOpenM)}` : '',
		navHoriz ? `Horizontal: ${fmtMetersAndFeet(navHoriz)}` : '',
		rec.ienc?.riverMile ? `River Mile ${rec.ienc.riverMile}` : '',
	]
		.filter(Boolean)
		.join(' · ');

	const specRows = [
		['FHWA Structure ID', `\`${rec.nbiKey}\``],
		['Location', [rec.locationDesc, rec.county, rec.stateName].filter(Boolean).join(', ') || locStr],
		rec.facilityClean ? ['Facility Carried', rec.facilityClean] : null,
		rec.featuresClean ? ['Feature Crossed', rec.featuresClean] : null,
		rec.lat != null && rec.lon != null ? ['Coordinates', `${rec.lat.toFixed(5)}, ${rec.lon.toFixed(5)}`] : null,
		rec.ownerLabel ? ['Owner / Custodian', rec.ownerLabel] : null,
		rec.maintLabel && rec.maintLabel !== rec.ownerLabel ? ['Maintenance Agency', rec.maintLabel] : null,
		['Structure Type', typeLabel],
		rec.yearBuilt ? ['Year Built / Rebuilt', `${rec.yearBuilt}${rec.yearReconstructed ? ` (Rebuilt ${rec.yearReconstructed})` : ''}`] : null,
		lenStr || spanStr ? ['Dimensions', [lenStr ? `Total: ${lenStr}` : '', spanStr ? `Max Span: ${spanStr}` : '', rec.mainSpans ? `${rec.mainSpans} main spans` : ''].filter(Boolean).join(' · ')] : null,
		rec.adt ? ['Traffic Volume (ADT)', `${rec.adt.toLocaleString('en-US')} vehicles/day${rec.yearAdt ? ` (${rec.yearAdt})` : ''}${rec.lanesOn ? ` · ${rec.lanesOn} lanes` : ''}`] : null,
		condParts.length ? ['Condition Ratings', condParts.join(' · ')] : null,
		rec.historyCode && rec.historyCode !== '5' && rec.historyLabel ? ['Historic Status', rec.historyLabel] : null,
		rec.isNavigable || navClrStr ? ['Navigable Clearances', navClrStr || 'USCG Navigation Control Active'] : null,
		rec.uscgCfr ? ['USCG Drawbridge Rule', `33 CFR § ${rec.uscgCfr.sec} (${rec.uscgCfr.waterway})`] : null,
	].filter(Boolean);

	const lines = [lead, ''];
	if (milestones.length > 0) {
		lines.push('## Timeline');
		for (const m of milestones) {
			lines.push(`- **${m.date}** — **${m.title}:** ${m.summary}`);
		}
		lines.push('');
	}
	lines.push('### Bridge Specifications', '', '| Attribute | Value |', '| --- | --- |');
	for (const [k, v] of specRows) {
		lines.push(`| **${k}** | ${String(v).replace(/\|/g, '/')} |`);
	}
	lines.push('');

	const sources = [
		'https://www.fhwa.dot.gov/bridge/nbi.cfm',
		'https://infobridge.fhwa.dot.gov/',
	];
	if (rec.ienc) sources.push('https://navigation.usace.army.mil/');
	if (rec.uscgCfr) sources.push(rec.uscgCfr.url);
	lines.push('## Sources', ...sources.map((u) => `- ${u}`));

	return { summary: lines.join('\n').trim(), milestones };
}

function buildFraBridgeSummary(rec, displayTitle) {
	const locStr = [rec.city, rec.county ? `${rec.county} County` : '', rec.stateName || rec.state].filter(Boolean).join(', ') || 'United States';
	const rrName = RR_OWNER_NAMES[rec.rrOwner] || rec.rrOwner || 'Railroad Operator';
	const featStr = rec.waterwayClean ? ` crossing ${rec.waterwayClean}` : '';
	const designStr = rec.designType && rec.designType !== 'Unknown' ? `${rec.designType} ` : '';
	const btypeStr = rec.bridgeType && rec.bridgeType !== 'Unknown' ? ` (${rec.bridgeType})` : '';
	const lead = `**${displayTitle}** (FRA Bridge ID \`${rec.uniqueId}\`) is a ${designStr}railroad bridge${btypeStr} operated by ${rrName}${featStr} in ${locStr}${rec.railMilePost && rec.railMilePost !== 'Unknown' ? ` at Rail Milepost ${rec.railMilePost}` : ''}.`;

	const milestones = [];
	if (rec.ienc?.sourceDate) {
		const d = parseIencDate(rec.ienc.sourceDate);
		if (d) {
			milestones.push({
				date: d,
				title: 'USACE Navigation Clearance Survey',
				summary: `USACE IENC navigable waterway bridge survey recorded${rec.ienc.riverMile ? ` at River Mile ${rec.ienc.riverMile}` : ''}${rec.ienc.vertClrM ? ` (vertical clearance ${fmtMetersAndFeet(rec.ienc.vertClrM)})` : ''}.`,
			});
		}
	}
	if (rec.createDateIso) {
		milestones.push({
			date: rec.createDateIso,
			title: 'FRA / NTAD Inventory Logged',
			summary: `Railroad bridge record logged in the USDOT BTS / FRA National Railroad Bridge dataset (${rec.source || 'NTAD'}).`,
		});
	}
	milestones.sort((a, b) => b.date.localeCompare(a.date));

	const navClrStr = rec.ienc
		? [
				rec.ienc.vertClrM ? `Vertical: ${fmtMetersAndFeet(rec.ienc.vertClrM)}` : '',
				rec.ienc.vertClrOpenM ? `Open: ${fmtMetersAndFeet(rec.ienc.vertClrOpenM)}` : '',
				rec.ienc.horizClrM ? `Horizontal: ${fmtMetersAndFeet(rec.ienc.horizClrM)}` : '',
				rec.ienc.riverMile ? `River Mile ${rec.ienc.riverMile}` : '',
			]
				.filter(Boolean)
				.join(' · ')
		: '';

	const specRows = [
		['FRA Bridge ID', `\`${rec.uniqueId}\``],
		['Railroad Operator', `${rrName}${rec.rrOwner && RR_OWNER_NAMES[rec.rrOwner] ? ` (${rec.rrOwner})` : ''}`],
		rec.subdivision && rec.subdivision !== 'Unknown' ? ['Subdivision', rec.subdivision] : null,
		rec.railMilePost && rec.railMilePost !== 'Unknown' ? ['Rail Milepost', rec.railMilePost] : null,
		['Location', locStr],
		rec.waterwayClean ? ['Feature Crossed', rec.waterwayClean] : null,
		rec.lat != null && rec.lon != null ? ['Coordinates', `${rec.lat.toFixed(5)}, ${rec.lon.toFixed(5)}`] : null,
		rec.bridgeType && rec.bridgeType !== 'Unknown' ? ['Bridge Category', rec.bridgeType] : null,
		rec.designType && rec.designType !== 'Unknown' ? ['Design Type', rec.designType] : null,
		rec.numTracks && rec.numTracks !== 'Unknown' ? ['Tracks', rec.numTracks] : null,
		rec.lengthFt ? ['Length', `${Math.round(rec.lengthFt).toLocaleString('en-US')} ft`] : null,
		rec.gradeCrossingId && !/^none$/i.test(rec.gradeCrossingId) ? ['FRA Grade Crossing ID', `\`${rec.gradeCrossingId}\``] : null,
		navClrStr ? ['USACE Navigation Clearances', navClrStr] : null,
		rec.uscgCfr ? ['USCG Drawbridge Rule', `33 CFR § ${rec.uscgCfr.sec} (${rec.uscgCfr.waterway})`] : null,
	].filter(Boolean);

	const lines = [lead, ''];
	if (milestones.length > 0) {
		lines.push('## Timeline');
		for (const m of milestones) {
			lines.push(`- **${m.date}** — **${m.title}:** ${m.summary}`);
		}
		lines.push('');
	}
	lines.push('### Bridge Specifications', '', '| Attribute | Value |', '| --- | --- |');
	for (const [k, v] of specRows) {
		lines.push(`| **${k}** | ${String(v).replace(/\|/g, '/')} |`);
	}
	lines.push('');
	const sources = ['https://data-usdot.opendata.arcgis.com/datasets/railroad-bridges', 'https://safetydata.fra.dot.gov/'];
	if (rec.ienc) sources.push('https://navigation.usace.army.mil/');
	if (rec.uscgCfr) sources.push(rec.uscgCfr.url);
	lines.push('## Sources', ...sources.map((u) => `- ${u}`));
	return { summary: lines.join('\n').trim(), milestones };
}

async function main() {
	if (!fs.existsSync(NBI_TXT_PATH)) {
		throw new Error(`Missing FHWA NBI file: ${NBI_TXT_PATH}`);
	}

	const countyMap = loadCountyFipsMap();
	const { grid: iencGrid, items: iencItems } = loadUsaceIencIndex();
	const uscgByState = loadUscgDrawbridgeRegulations();
	console.log(
		`Loaded reference tables: ${countyMap.size.toLocaleString()} counties, ${iencItems.length.toLocaleString()} USACE IENC navigable bridges, ${[...uscgByState.values()].reduce((a, b) => a + b.length, 0)} USCG 33 CFR 117 drawbridge rules.`,
	);

	const db = new DatabaseSync(DB_PATH);
	db.exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = NORMAL;
		PRAGMA busy_timeout = 60000;
		PRAGMA cache_size = -128000;
		PRAGMA temp_store = MEMORY;
	`);

	// Lookup existing federal agency profile IDs
	const agencySlugs = [
		'government:federal-highway-administration',
		'government:federal-railroad-administration',
		'government:united-states-coast-guard',
		'government:u-s-army-corps-of-engineers',
		'government:bureau-of-indian-affairs',
		'government:bureau-of-land-management',
		'government:bureau-of-reclamation',
		'government:national-park-service-nps',
		'government:united-states-forest-service-usfs',
		'government:tennessee-valley-authority-tva',
		'government:united-states-department-of-defense',
		'government:amtrak-national-railroad-passenger-corporation',
		'government:texas-department-of-transportation',
	];
	const agencyMap = new Map();
	for (const a of db
		.prepare(`SELECT id, slug FROM profiles WHERE slug IN (${agencySlugs.map(() => '?').join(',')})`)
		.all(...agencySlugs)) {
		agencyMap.set(String(a.slug), String(a.id));
	}
	console.log(`Resolved ${agencyMap.size}/${agencySlugs.length} agency profiles for automatic linking.`);

	// Pre-load existing NBI / FRA bridge identifiers so re-runs are 100% idempotent & resumable
	const existingBySourceId = new Map();
	for (const r of db
		.prepare(
			"SELECT profile_id, value FROM profile_identifiers WHERE scheme = 'source_id' AND (value LIKE 'NBI:%' OR value LIKE 'FRA-BRIDGE:%' OR value LIKE 'USACE-IENC:%')",
		)
		.all()) {
		existingBySourceId.set(String(r.value).toUpperCase(), String(r.profile_id));
	}
	const usedSlugs = new Set();
	for (const r of db.prepare("SELECT slug FROM profiles WHERE profile_type = 'region'").all()) {
		usedSlugs.add(String(r.slug));
	}
	console.log(
		`Existing bridge IDs loaded: ${existingBySourceId.size.toLocaleString()}, existing region slugs: ${usedSlugs.size.toLocaleString()}.`,
	);

	const insertProfile = db.prepare(`
		INSERT INTO profiles (id, slug, profile_type, name, normalized_name, status, summary, start_date, end_date, metadata_json, created_at, updated_at)
		VALUES (?, ?, 'region', ?, ?, 'active', ?, ?, NULL, ?, ?, ?)
	`);
	const insertIdent = db.prepare(`
		INSERT OR IGNORE INTO profile_identifiers (id, profile_id, scheme, value, normalized_value, source_corpus)
		VALUES (?, ?, ?, ?, ?, ?)
	`);
	const insertAlias = db.prepare(`
		INSERT OR IGNORE INTO profile_aliases (id, profile_id, alias, normalized_alias, alias_kind, confidence, source_corpus)
		VALUES (?, ?, ?, ?, ?, 0.95, ?)
	`);
	const insertLoc = db.prepare(`
		INSERT OR IGNORE INTO profile_locations (id, profile_id, raw, city, county, state, country, geo_key, lat, lon, role, source_corpus, confirmed)
		VALUES (?, ?, ?, ?, ?, ?, 'US', ?, ?, ?, 'site', ?, 1)
	`);
	const insertTl = db.prepare(`
		INSERT OR IGNORE INTO timeline_entries (id, dedupe_key, profile_id, event_date, date_precision, title, summary, angle, entry_kind, geo_key, geo_label, confidence, source_corpus, metadata_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 'infrastructure', 'observation', ?, ?, 0.92, ?, ?, ?)
	`);
	const insertLink = db.prepare(`
		INSERT OR IGNORE INTO profile_links (id, dedupe_key, from_profile_id, to_profile_id, relation_type, role_label, start_date, end_date, status, confidence, angle, source_corpus, evidence_note, created_at, updated_at)
		VALUES (?, ?, ?, ?, 'affiliated_with', ?, ?, NULL, 'observed', 0.92, 'infrastructure', ?, ?, ?, ?)
	`);

	const now = new Date().toISOString();
	const stats = {
		nbiProcessed: 0,
		nbiCreated: 0,
		nbiSkippedExisting: 0,
		nbiUsaceIencMatched: 0,
		nbiUscgCfrMatched: 0,
		fraProcessed: 0,
		fraCreated: 0,
		fraSkippedExisting: 0,
		fraUsaceIencMatched: 0,
		iencStandaloneCreated: 0,
		agencyLinksAdded: 0,
		priorityBreakdown: { 1: 0, 2: 0, 3: 0, 4: 0 },
	};

	const linkAgency = (profileId, slug, role, startDate, corpus, note) => {
		const agencyId = agencyMap.get(slug);
		if (!agencyId) return;
		const dedupe = crypto.createHash('md5').update(`${profileId}|${agencyId}|affiliated_with`).digest('hex');
		const info = insertLink.run(
			crypto.randomUUID(),
			dedupe,
			profileId,
			agencyId,
			role,
			startDate || null,
			corpus,
			note,
			now,
			now,
		);
		if (info.changes > 0) stats.agencyLinksAdded += 1;
	};

	const t0 = Date.now();
	const BATCH_SIZE = 2500;

	// =========================================================================
	// PHASE 1: Stream FHWA NBI 2025 (624,193 U.S. highway bridges)
	// =========================================================================
	if (!SKIP_NBI) {
		const rl = readline.createInterface({
			input: fs.createReadStream(NBI_TXT_PATH, { encoding: 'utf8' }),
			crlfDelay: Infinity,
		});
		let colIdx = null;
		let batch = [];

		const flushNbiBatch = () => {
			if (!batch.length || DRY_RUN) {
				batch = [];
				return;
			}
			db.exec('BEGIN IMMEDIATE');
			try {
				for (const rec of batch) {
					const srcKey = `NBI:${rec.nbiKey}`.toUpperCase();
					if (existingBySourceId.has(srcKey)) {
						stats.nbiSkippedExisting += 1;
						continue;
					}

					const displayTitle = buildNbiBridgeTitle(rec);
					let slug = `region:${slugify(displayTitle, 52)}-${slugify(rec.nbiKey, 20)}`;
					if (usedSlugs.has(slug)) {
						slug = `region:${slugify(displayTitle, 44)}-${slugify(rec.nbiKey, 18)}-${crypto.randomBytes(2).toString('hex')}`;
					}
					usedSlugs.add(slug);

					const { summary, milestones } = buildNbiSummaryAndMilestones(rec, displayTitle);
					const profileId = crypto.randomUUID();
					const structureLenFt = rec.structureLenM ? Number((rec.structureLenM * 3.28084).toFixed(1)) : null;
					const maxSpanFt = rec.maxSpanM ? Number((rec.maxSpanM * 3.28084).toFixed(1)) : null;
					const meta = {
						bridgeSource: 'fhwa-nbi',
						nbiId: rec.nbiKey,
						stateCode: rec.stateCode,
						structureNumber: rec.structureNumber,
						nbiPriorityRank: rec.priorityRank,
						regionCategory: rec.typeCode === '18' ? 'tunnel' : 'bridge',
						state: rec.stateName,
						stateAbbrev: rec.stateAbbrev,
						county: rec.county || null,
						locationDesc: rec.locationDesc || null,
						facilityCarried: rec.facilityClean || null,
						featureCrossed: rec.featuresClean || null,
						lat: rec.lat,
						lon: rec.lon,
						ownerCode: rec.ownerCode,
						ownerLabel: rec.ownerLabel,
						maintLabel: rec.maintLabel,
						structureKind: rec.kindLabel,
						structureType: rec.typeLabel,
						yearBuilt: rec.yearBuilt,
						yearReconstructed: rec.yearReconstructed,
						inspectDate: rec.inspectDate,
						condition: rec.conditionLabel,
						deckCond: rec.deckCond,
						superCond: rec.superCond,
						subCond: rec.subCond,
						culvertCond: rec.culvertCond,
						mainSpans: rec.mainSpans,
						structureLenFt,
						maxSpanFt,
						adt: rec.adt,
						yearAdt: rec.yearAdt,
						historyCode: rec.historyCode,
						historyLabel: rec.historyLabel,
						isNavigable: rec.isNavigable,
						navVertClrM: rec.ienc?.vertClrM ?? rec.navVertClrM,
						navHorizClrM: rec.ienc?.horizClrM ?? rec.navHorizClrM,
						usaceIencFeatureId: rec.ienc?.featureId || null,
						usaceIencRiverMile: rec.ienc?.riverMile || null,
						uscgCfrSection: rec.uscgCfr?.sec || null,
						uscgCfrUrl: rec.uscgCfr?.url || null,
						overviewStyle: 'lead_plus_timeline_rail',
						formatMode: 'dated_expressive',
						corpora: [
							SOURCE_NBI,
							...(rec.ienc ? [SOURCE_USACE] : []),
							...(rec.uscgCfr ? ['uscg-33cfr117'] : []),
						],
					};

					insertProfile.run(
						profileId,
						slug,
						displayTitle,
						normalizeText(displayTitle),
						summary,
						rec.yearBuilt || null,
						JSON.stringify(meta),
						now,
						now,
					);
					existingBySourceId.set(srcKey, profileId);
					stats.nbiCreated += 1;

					// Identifier
					insertIdent.run(
						crypto.randomUUID(),
						profileId,
						'source_id',
						`NBI:${rec.nbiKey}`,
						`nbi:${rec.nbiKey.toLowerCase()}`,
						SOURCE_NBI,
					);
					if (rec.ienc?.featureId) {
						insertIdent.run(
							crypto.randomUUID(),
							profileId,
							'source_id',
							`USACE-IENC:${rec.ienc.featureId}`,
							`usace-ienc:${rec.ienc.featureId.toLowerCase()}`,
							SOURCE_USACE,
						);
						if (rec.ienc.name && normalizeText(rec.ienc.name) !== normalizeText(displayTitle)) {
							insertAlias.run(
								crypto.randomUUID(),
								profileId,
								rec.ienc.name,
								normalizeText(rec.ienc.name),
								'official_name',
								SOURCE_USACE,
							);
						}
					}

					// Location
					const geoLabel = [rec.county, rec.stateAbbrev].filter(Boolean).join(', ');
					const fullLocationRaw =
						[rec.locationDesc, rec.county, rec.stateName].filter(Boolean).join(', ') ||
						geoLabel ||
						rec.stateName ||
						'United States';
					const geoKey = normalizeText(`${rec.county || ''} ${rec.stateAbbrev || ''} us`);
					if (geoLabel || rec.lat != null) {
						insertLoc.run(
							crypto.randomUUID(),
							profileId,
							fullLocationRaw,
							null,
							rec.county || null,
							rec.stateAbbrev || null,
							geoKey || 'us',
							rec.lat,
							rec.lon,
							SOURCE_NBI,
						);
					}

					// Timeline entries (write milestones for Priority 1-2 or all built/rebuilt/inspect milestones)
					for (const m of milestones) {
						const prec = /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? 'day' : /^\d{4}-\d{2}$/.test(m.date) ? 'month' : 'year';
						const dedupe = crypto.createHash('md5').update(`${profileId}|${m.date}|${m.title}`).digest('hex');
						insertTl.run(
							crypto.randomUUID(),
							dedupe,
							profileId,
							m.date,
							prec,
							m.title.slice(0, 140),
							m.summary.slice(0, 500),
							geoKey || null,
							geoLabel || null,
							SOURCE_NBI,
							JSON.stringify({ fromSummaryTimeline: true, rawDateLabel: m.date, nbiId: rec.nbiKey }),
							now,
						);
					}

					// Federal / Agency links (only targeted federal/navigable/landmark links so we don't bloat FHWA with 624k links!)
					const note = `FHWA NBI ${rec.nbiKey}${rec.ownerLabel ? ` · ${rec.ownerLabel}` : ''}`;
					if (rec.ownerCode === '70' || rec.ownerCode === '71' || rec.ienc) {
						linkAgency(
							profileId,
							'government:u-s-army-corps-of-engineers',
							rec.ownerCode === '70' || rec.ownerCode === '71' ? 'USACE-Owned Bridge' : 'USACE Navigable Waterway Bridge',
							rec.yearBuilt,
							rec.ienc ? SOURCE_USACE : SOURCE_NBI,
							note,
						);
					}
					if (rec.isNavigable || rec.uscgCfr || rec.ienc) {
						linkAgency(
							profileId,
							'government:united-states-coast-guard',
							rec.uscgCfr ? `USCG Drawbridge (33 CFR § ${rec.uscgCfr.sec})` : 'USCG Navigable Waterway Bridge',
							rec.yearBuilt,
							rec.uscgCfr ? 'uscg-33cfr117' : SOURCE_NBI,
							note,
						);
					}
					if (rec.ownerCode === '62') linkAgency(profileId, 'government:bureau-of-indian-affairs', 'BIA Bridge', rec.yearBuilt, SOURCE_NBI, note);
					if (rec.ownerCode === '64') linkAgency(profileId, 'government:united-states-forest-service-usfs', 'USFS Bridge', rec.yearBuilt, SOURCE_NBI, note);
					if (rec.ownerCode === '66') linkAgency(profileId, 'government:national-park-service-nps', 'NPS Bridge', rec.yearBuilt, SOURCE_NBI, note);
					if (rec.ownerCode === '67') linkAgency(profileId, 'government:tennessee-valley-authority-tva', 'TVA Bridge', rec.yearBuilt, SOURCE_NBI, note);
					if (rec.ownerCode === '68') linkAgency(profileId, 'government:bureau-of-land-management', 'BLM Bridge', rec.yearBuilt, SOURCE_NBI, note);
					if (rec.ownerCode === '69') linkAgency(profileId, 'government:bureau-of-reclamation', 'Bureau of Reclamation Bridge', rec.yearBuilt, SOURCE_NBI, note);
					if (['72', '73', '74'].includes(rec.ownerCode)) linkAgency(profileId, 'government:united-states-department-of-defense', `DOD Bridge (${rec.ownerLabel})`, rec.yearBuilt, SOURCE_NBI, note);
					if (rec.ownerCode === '27') linkAgency(profileId, 'government:federal-railroad-administration', 'Railroad-Owned Highway Bridge', rec.yearBuilt, SOURCE_NBI, note);
					if (rec.stateAbbrev === 'TX' && rec.ownerCode === '01' && rec.priorityRank === 1) {
						linkAgency(profileId, 'government:texas-department-of-transportation', 'TxDOT Major Bridge', rec.yearBuilt, SOURCE_NBI, note);
					}
					if (rec.priorityRank === 1) {
						linkAgency(profileId, 'government:federal-highway-administration', 'FHWA Priority/Landmark NBI Bridge', rec.yearBuilt, SOURCE_NBI, note);
					}
				}
				db.exec('COMMIT');
			} catch (err) {
				db.exec('ROLLBACK');
				throw err;
			}
			batch = [];
		};

		for await (const rawLine of rl) {
			if (!rawLine) continue;
			if (!colIdx) {
				const hdr = splitDelimitedLine(rawLine).map(unquote);
				colIdx = new Map();
				hdr.forEach((h, i) => colIdx.set(h, i));
				continue;
			}
			const row = splitDelimitedLine(rawLine);
			const get = (col) => {
				const i = colIdx.get(col);
				return i == null ? '' : unquote(row[i]);
			};

			const stateCode = get('STATE_CODE_001').padStart(2, '0');
			const structureNumber = get('STRUCTURE_NUMBER_008').replace(/\s+/g, '');
			if (!stateCode || !structureNumber) continue;
			const st = STATE_FIPS[stateCode] || { abbrev: stateCode, name: stateCode };
			const nbiKey = `${st.abbrev}-${structureNumber}`;

			const countyCode = get('COUNTY_CODE_003').padStart(3, '0');
			const county = countyMap.get(`${stateCode}${countyCode}`) || '';
			const lat = parseNbiCoord(get('LAT_016'), false);
			const lon = parseNbiCoord(get('LONG_017'), true);
			const facilityCarried = get('FACILITY_CARRIED_007');
			const featuresIntersected = get('FEATURES_DESC_006A');
			const locationDesc = titleCaseClean(get('LOCATION_009'));
			const ownerCode = get('OWNER_022').padStart(2, '0');
			const maintCode = get('MAINTENANCE_021').padStart(2, '0');
			const routePrefix = get('ROUTE_PREFIX_005B');
			const kindCode = get('STRUCTURE_KIND_043A');
			const typeCode = get('STRUCTURE_TYPE_043B').padStart(2, '0');
			const historyCode = get('HISTORY_037');
			const navCode = get('NAVIGATION_038');
			const navVertClrM = parsePosNum(get('NAV_VERT_CLR_MT_039'));
			const navHorizClrM = parsePosNum(get('NAV_HORR_CLR_MT_040'));
			const structureLenM = parsePosNum(get('STRUCTURE_LEN_MT_049'));
			const maxSpanM = parsePosNum(get('MAX_SPAN_LEN_MT_048'));
			const mainSpans = parsePosNum(get('MAIN_UNIT_SPANS_045'));
			const yearBuilt = parseYear(get('YEAR_BUILT_027'));
			const yearReconstructed = parseYear(get('YEAR_RECONSTRUCTED_106'));
			const inspectDate = parseNbiInspectDate(get('DATE_OF_INSPECT_090'));
			const fractureDate = parseNbiInspectDate(get('FRACTURE_LAST_DATE_093A'));
			const underwaterDate = parseNbiInspectDate(get('UNDWATER_LAST_DATE_093B'));
			const adt = parsePosNum(get('ADT_029'));
			const yearAdt = parseYear(get('YEAR_ADT_030'));
			const lanesOn = parsePosNum(get('TRAFFIC_LANES_ON_028A'));
			const pctTruck = parsePosNum(get('PERCENT_ADT_TRUCK_109'));
			const condCode = get('BRIDGE_CONDITION');
			const deckCond = get('DECK_COND_058');
			const superCond = get('SUPERSTRUCTURE_COND_059');
			const subCond = get('SUBSTRUCTURE_COND_060');
			const culvertCond = get('CULVERT_COND_062');

			const facilityClean = titleCaseClean(facilityCarried);
			const featuresClean = titleCaseClean(featuresIntersected);
			const isMovable = ['15', '16', '17'].includes(typeCode);
			const isLandmarkType = ['09', '10', '11', '12', '13', '14', '15', '16', '17', '18'].includes(typeCode);
			const isFederal = Number(ownerCode) >= 60 && Number(ownerCode) <= 76;
			const isHistoric = historyCode === '1' || historyCode === '2';

			// Cross-match USACE IENC navigable bridge by spatial proximity
			const ienc = findNearestUsaceIenc(iencGrid, lat, lon);
			if (ienc) {
				ienc.matched = true;
				stats.nbiUsaceIencMatched += 1;
			}

			// Cross-match USCG 33 CFR 117 Drawbridge regulations for movable/drawbridges
			const isNavigable = navCode === '1' || Boolean(ienc) || isMovable;
			const uscgCfr = isMovable || (ienc && /bascule|swing|lift|opening|draw/i.test(ienc.category))
				? matchUscgCfr(uscgByState, st.name, featuresClean || ienc?.name || '')
				: null;
			if (uscgCfr) stats.nbiUscgCfrMatched += 1;

			const isLongSpan = (structureLenM != null && structureLenM >= 152.4) || (maxSpanM != null && maxSpanM >= 61); // >=500 ft total or >=200 ft span
			const priorityRank =
				isFederal || isHistoric || isLandmarkType || isLongSpan || Boolean(ienc) || Boolean(uscgCfr) || navCode === '1'
					? 1
					: routePrefix === '1' || routePrefix === '2' || condCode === 'P' || (adt != null && adt >= 25000)
						? 2
						: routePrefix === '3' || condCode === 'F'
							? 3
							: 4;

			stats.priorityBreakdown[priorityRank] += 1;
			stats.nbiProcessed += 1;

			batch.push({
				nbiKey,
				stateCode,
				stateAbbrev: st.abbrev,
				stateName: st.name,
				structureNumber,
				county,
				locationDesc,
				lat,
				lon,
				facilityCarried,
				featuresIntersected,
				facilityClean,
				featuresClean,
				ownerCode,
				ownerLabel: OWNER_CODES[ownerCode] || `Agency Code ${ownerCode}`,
				maintLabel: OWNER_CODES[maintCode] || '',
				routePrefix,
				routePrefixLabel: ROUTE_PREFIX_CODES[routePrefix] || '',
				kindCode,
				kindLabel: KIND_CODES[kindCode] || '',
				typeCode,
				typeLabel: TYPE_CODES[typeCode] || '',
				historyCode,
				historyLabel: HISTORY_CODES[historyCode] || '',
				isNavigable,
				navVertClrM,
				navHorizClrM,
				structureLenM,
				maxSpanM,
				mainSpans,
				yearBuilt,
				yearReconstructed,
				inspectDate,
				fractureDate,
				underwaterDate,
				adt,
				yearAdt,
				lanesOn,
				pctTruck,
				conditionLabel: COND_MAP[condCode] || '',
				deckCond,
				superCond,
				subCond,
				culvertCond,
				ienc,
				uscgCfr,
				priorityRank,
			});

			if (batch.length >= BATCH_SIZE) {
				flushNbiBatch();
				if (stats.nbiProcessed % 25000 < BATCH_SIZE) {
					const el = ((Date.now() - t0) / 1000).toFixed(1);
					console.log(
						`[NBI] ${stats.nbiProcessed.toLocaleString()} processed (${el}s) — created: ${stats.nbiCreated.toLocaleString()}, IENC matched: ${stats.nbiUsaceIencMatched.toLocaleString()}, USCG CFR: ${stats.nbiUscgCfrMatched}, agency links: ${stats.agencyLinksAdded.toLocaleString()}`,
					);
				}
			}
			if (NBI_LIMIT > 0 && stats.nbiProcessed >= NBI_LIMIT) break;
		}
		flushNbiBatch();
		console.log(
			`[NBI Done] processed=${stats.nbiProcessed.toLocaleString()}, created=${stats.nbiCreated.toLocaleString()}, skippedExisting=${stats.nbiSkippedExisting.toLocaleString()}, usaceIencMatched=${stats.nbiUsaceIencMatched.toLocaleString()}, uscgCfrMatched=${stats.nbiUscgCfrMatched}`,
		);
	}

	// =========================================================================
	// PHASE 2: Stream FRA / USDOT BTS NTAD Railroad Bridges (69,510 bridges)
	// =========================================================================
	if (!SKIP_FRA && fs.existsSync(FRA_NDJSON_PATH)) {
		const rl = readline.createInterface({
			input: fs.createReadStream(FRA_NDJSON_PATH, { encoding: 'utf8' }),
			crlfDelay: Infinity,
		});
		let batch = [];

		const flushFraBatch = () => {
			if (!batch.length || DRY_RUN) {
				batch = [];
				return;
			}
			db.exec('BEGIN IMMEDIATE');
			try {
				for (const rec of batch) {
					const srcKey = `FRA-BRIDGE:${rec.uniqueId}`.toUpperCase();
					if (existingBySourceId.has(srcKey)) {
						stats.fraSkippedExisting += 1;
						continue;
					}

					const rrShort = rec.rrOwner || 'Railroad';
					const rrName = RR_OWNER_NAMES[rec.rrOwner] || rrShort;
					const locSuffix = [rec.county ? `${rec.county} County` : '', rec.state].filter(Boolean).join(', ');
					let displayTitle = '';
					if (rec.ienc?.name && rec.ienc.name.length >= 5) {
						const nm = rec.ienc.name.replace(/\s+/g, ' ').trim();
						displayTitle = /\bbridge\b/i.test(nm) ? nm : `${nm} Railroad Bridge`;
					} else if (rec.waterwayClean) {
						displayTitle = `${rrShort} Railroad Bridge over ${rec.waterwayClean}`;
					} else if (rec.subdivision && rec.subdivision !== 'Unknown') {
						displayTitle = `${rrShort} ${titleCaseClean(rec.subdivision)} Railroad Bridge`;
					} else {
						displayTitle = `${rrShort} Railroad Bridge ${rec.uniqueId}`;
					}
					if (locSuffix && !displayTitle.includes(rec.state || '__none__')) {
						displayTitle = `${displayTitle} (${locSuffix})`;
					}

					let slug = `region:${slugify(displayTitle, 52)}-fra-${slugify(rec.uniqueId, 18)}`;
					if (usedSlugs.has(slug)) {
						slug = `region:${slugify(displayTitle, 44)}-fra-${slugify(rec.uniqueId, 16)}-${crypto.randomBytes(2).toString('hex')}`;
					}
					usedSlugs.add(slug);

					const { summary, milestones } = buildFraBridgeSummary(rec, displayTitle);
					const profileId = crypto.randomUUID();
					const meta = {
						bridgeSource: 'fra-railroad',
						fraBridgeId: rec.uniqueId,
						nbiPriorityRank: rec.priorityRank,
						regionCategory: 'railroad_bridge',
						state: rec.stateName || rec.state,
						stateAbbrev: rec.state,
						county: rec.county ? `${rec.county} County` : null,
						city: rec.city || null,
						featureCrossed: rec.waterwayClean || null,
						rrOwner: rec.rrOwner,
						rrOwnerName: rrName,
						subdivision: rec.subdivision,
						railMilePost: rec.railMilePost,
						bridgeType: rec.bridgeType,
						designType: rec.designType,
						numTracks: rec.numTracks,
						structureLenFt: rec.lengthFt,
						gradeCrossingId: rec.gradeCrossingId,
						lat: rec.lat,
						lon: rec.lon,
						usaceIencFeatureId: rec.ienc?.featureId || null,
						usaceIencRiverMile: rec.ienc?.riverMile || null,
						uscgCfrSection: rec.uscgCfr?.sec || null,
						uscgCfrUrl: rec.uscgCfr?.url || null,
						overviewStyle: 'lead_plus_timeline_rail',
						formatMode: 'dated_expressive',
						corpora: [
							SOURCE_FRA,
							...(rec.ienc ? [SOURCE_USACE] : []),
							...(rec.uscgCfr ? ['uscg-33cfr117'] : []),
						],
					};

					insertProfile.run(
						profileId,
						slug,
						displayTitle,
						normalizeText(displayTitle),
						summary,
						null,
						JSON.stringify(meta),
						now,
						now,
					);
					existingBySourceId.set(srcKey, profileId);
					stats.fraCreated += 1;

					insertIdent.run(
						crypto.randomUUID(),
						profileId,
						'source_id',
						`FRA-BRIDGE:${rec.uniqueId}`,
						`fra-bridge:${rec.uniqueId.toLowerCase()}`,
						SOURCE_FRA,
					);
					if (rec.gradeCrossingId && !/^none$/i.test(rec.gradeCrossingId)) {
						insertIdent.run(
							crypto.randomUUID(),
							profileId,
							'source_id',
							`FRA-XING:${rec.gradeCrossingId}`,
							`fra-xing:${rec.gradeCrossingId.toLowerCase()}`,
							SOURCE_FRA,
						);
					}
					if (rec.ienc?.featureId) {
						insertIdent.run(
							crypto.randomUUID(),
							profileId,
							'source_id',
							`USACE-IENC:${rec.ienc.featureId}`,
							`usace-ienc:${rec.ienc.featureId.toLowerCase()}`,
							SOURCE_USACE,
						);
					}

					const geoLabel = [rec.county ? `${rec.county} County` : '', rec.state].filter(Boolean).join(', ');
					const geoKey = normalizeText(`${rec.county || ''} ${rec.state || ''} us`);
					if (geoLabel || rec.lat != null) {
						insertLoc.run(
							crypto.randomUUID(),
							profileId,
							[rec.city, geoLabel].filter(Boolean).join(', ') || 'United States',
							rec.city || null,
							rec.county ? `${rec.county} County` : null,
							rec.state || null,
							geoKey || 'us',
							rec.lat,
							rec.lon,
							SOURCE_FRA,
						);
					}

					for (const m of milestones) {
						const prec = /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? 'day' : 'year';
						const dedupe = crypto.createHash('md5').update(`${profileId}|${m.date}|${m.title}`).digest('hex');
						insertTl.run(
							crypto.randomUUID(),
							dedupe,
							profileId,
							m.date,
							prec,
							m.title.slice(0, 140),
							m.summary.slice(0, 500),
							geoKey || null,
							geoLabel || null,
							SOURCE_FRA,
							JSON.stringify({ fromSummaryTimeline: true, rawDateLabel: m.date, fraBridgeId: rec.uniqueId }),
							now,
						);
					}

					const note = `FRA Railroad Bridge ${rec.uniqueId} (${rrName})`;
					if (rec.priorityRank <= 2) {
						linkAgency(profileId, 'government:federal-railroad-administration', 'FRA Railroad Bridge', null, SOURCE_FRA, note);
					}
					if (rec.rrOwner === 'AMTK') {
						linkAgency(profileId, 'government:amtrak-national-railroad-passenger-corporation', 'Amtrak Railroad Bridge', null, SOURCE_FRA, note);
					}
					if (rec.ienc) {
						linkAgency(profileId, 'government:u-s-army-corps-of-engineers', 'USACE Navigable Waterway Railroad Bridge', null, SOURCE_USACE, note);
					}
					if (rec.ienc || rec.uscgCfr) {
						linkAgency(
							profileId,
							'government:united-states-coast-guard',
							rec.uscgCfr ? `USCG Drawbridge (33 CFR § ${rec.uscgCfr.sec})` : 'USCG Navigable Waterway Railroad Bridge',
							null,
							rec.uscgCfr ? 'uscg-33cfr117' : SOURCE_FRA,
							note,
						);
					}
				}
				db.exec('COMMIT');
			} catch (err) {
				db.exec('ROLLBACK');
				throw err;
			}
			batch = [];
		};

		for await (const line of rl) {
			if (!line) continue;
			let obj;
			try { obj = JSON.parse(line); } catch { continue; }
			const uniqueId = String(obj.UniqueID || `OBJ-${obj.OBJECTID_12 || ''}`).trim();
			if (!uniqueId) continue;
			const state = String(obj.State || '').trim().toUpperCase();
			const stateName = STATE_NAME_BY_ABBREV[state] || state;
			const county = titleCaseClean(obj.County || '').replace(/\s+county$/i, '').trim();
			const city = titleCaseClean(obj.City || '');
			const lat = Number.isFinite(Number(obj.Latitude)) ? Number(Number(obj.Latitude).toFixed(5)) : null;
			const lon = Number.isFinite(Number(obj.Longitude)) ? Number(Number(obj.Longitude).toFixed(5)) : null;
			const rawName = String(obj.Name || '').trim();
			const waterwayClean = rawName && !/^(?:none|unknown|unnamed|n\/a)$/i.test(rawName) ? titleCaseClean(rawName) : '';
			const rrOwner = String(obj.RROwner || '').trim().toUpperCase();
			const bridgeType = String(obj.Bridge_Type || '').trim();
			const designType = String(obj.Design_Type || '').trim();
			const isMovable = /movable|moveable|bascule|swing|lift|draw/i.test(`${bridgeType} ${designType}`);
			const isTrussOrArch = /truss|arch|viaduct|suspension|cantilever/i.test(designType);
			const lengthFt = parsePosNum(obj.Length);

			const ienc = findNearestUsaceIenc(iencGrid, lat, lon);
			if (ienc) {
				ienc.matched = true;
				stats.fraUsaceIencMatched += 1;
			}
			const uscgCfr = isMovable ? matchUscgCfr(uscgByState, stateName, waterwayClean || ienc?.name || '') : null;

			const createDateIso = obj.CreateDate ? new Date(Number(obj.CreateDate)).toISOString().slice(0, 10) : null;
			const priorityRank =
				Boolean(ienc) || Boolean(uscgCfr) || isMovable || rrOwner === 'AMTK' || (lengthFt != null && lengthFt >= 500)
					? 1
					: isTrussOrArch || Boolean(waterwayClean)
						? 2
						: 3;

			stats.priorityBreakdown[priorityRank] += 1;
			stats.fraProcessed += 1;

			batch.push({
				uniqueId,
				state,
				stateName,
				county,
				city,
				lat,
				lon,
				waterwayClean,
				rrOwner,
				subdivision: String(obj.Subdivision || '').trim(),
				railMilePost: String(obj.Rail_MilePost || '').trim(),
				bridgeType,
				designType,
				numTracks: String(obj.Num_Tracks || '').trim(),
				lengthFt,
				gradeCrossingId: String(obj.GradeCrossing_ID || '').trim(),
				source: String(obj.Source || '').trim(),
				createDateIso,
				ienc,
				uscgCfr,
				priorityRank,
			});

			if (batch.length >= BATCH_SIZE) {
				flushFraBatch();
				if (stats.fraProcessed % 15000 < BATCH_SIZE) {
					const el = ((Date.now() - t0) / 1000).toFixed(1);
					console.log(
						`[FRA] ${stats.fraProcessed.toLocaleString()} processed (${el}s) — created: ${stats.fraCreated.toLocaleString()}, IENC matched: ${stats.fraUsaceIencMatched.toLocaleString()}`,
					);
				}
			}
			if (FRA_LIMIT > 0 && stats.fraProcessed >= FRA_LIMIT) break;
		}
		flushFraBatch();
		console.log(
			`[FRA Done] processed=${stats.fraProcessed.toLocaleString()}, created=${stats.fraCreated.toLocaleString()}, skippedExisting=${stats.fraSkippedExisting.toLocaleString()}, usaceIencMatched=${stats.fraUsaceIencMatched.toLocaleString()}`,
		);
	}

	// =========================================================================
	// PHASE 3: Standalone USACE IENC Named Navigable Bridges not in NBI or FRA
	// =========================================================================
	const unmatchedIenc = iencItems.filter((it) => !it.matched && it.name && it.name.length >= 5);
	if (unmatchedIenc.length > 0 && !DRY_RUN) {
		db.exec('BEGIN IMMEDIATE');
		try {
			for (const it of unmatchedIenc) {
				const srcKey = `USACE-IENC:${it.featureId}`.toUpperCase();
				if (existingBySourceId.has(srcKey)) continue;
				const base = it.name.replace(/\s+/g, ' ').trim();
				const displayTitle = /\b(?:bridge|viaduct|crossing|span|drawbridge)\b/i.test(base)
					? base
					: `${base} Navigation Bridge`;
				let slug = `region:${slugify(displayTitle, 52)}-ienc-${slugify(it.featureId, 16)}`;
				if (usedSlugs.has(slug)) {
					slug = `region:${slugify(displayTitle, 44)}-ienc-${it.objectId}`;
				}
				usedSlugs.add(slug);

				const iDate = parseIencDate(it.sourceDate);
				const lead = `**${displayTitle}** (USACE IENC \`${it.featureId}\`) is a ${it.category ? `${it.category.toLowerCase()} ` : ''}navigable waterway bridge tracked by the U.S. Army Corps of Engineers${it.riverMile ? ` at River Mile ${it.riverMile}` : ''}${it.vertClrM ? ` with ${fmtMetersAndFeet(it.vertClrM)} vertical clearance` : ''}${it.horizClrM ? ` and ${fmtMetersAndFeet(it.horizClrM)} horizontal clearance` : ''}.`;
				const lines = [lead, ''];
				if (iDate) {
					lines.push(
						'## Timeline',
						`- **${iDate}** — **USACE IENC Survey Logged:** Navigation span clearances recorded (${it.sourceIndication || 'USACE IENC'}).`,
						'',
					);
				}
				lines.push(
					'### Bridge Specifications',
					'',
					'| Attribute | Value |',
					'| --- | --- |',
					`| **USACE Feature ID** | \`${it.featureId}\` |`,
					it.category ? `| **Bridge Category** | ${it.category} |` : null,
					it.riverMile ? `| **River Mile** | ${it.riverMile} |` : null,
					it.vertClrM ? `| **Vertical Clearance** | ${fmtMetersAndFeet(it.vertClrM)} |` : null,
					it.horizClrM ? `| **Horizontal Clearance** | ${fmtMetersAndFeet(it.horizClrM)} |` : null,
					`| **Coordinates** | ${it.lat.toFixed(5)}, ${it.lon.toFixed(5)} |`,
					'',
					'## Sources',
					'- https://navigation.usace.army.mil/',
				);
				const summary = lines.filter((l) => l !== null).join('\n').trim();
				const profileId = crypto.randomUUID();
				const meta = {
					bridgeSource: 'usace-ienc',
					usaceIencFeatureId: it.featureId,
					nbiPriorityRank: 1,
					regionCategory: 'bridge',
					lat: it.lat,
					lon: it.lon,
					navVertClrM: it.vertClrM,
					navHorizClrM: it.horizClrM,
					usaceIencRiverMile: it.riverMile || null,
					overviewStyle: 'lead_plus_timeline_rail',
					formatMode: 'dated_expressive',
					corpora: [SOURCE_USACE],
				};
				insertProfile.run(
					profileId,
					slug,
					displayTitle,
					normalizeText(displayTitle),
					summary,
					iDate,
					JSON.stringify(meta),
					now,
					now,
				);
				existingBySourceId.set(srcKey, profileId);
				stats.iencStandaloneCreated += 1;
				stats.priorityBreakdown[1] += 1;

				insertIdent.run(
					crypto.randomUUID(),
					profileId,
					'source_id',
					`USACE-IENC:${it.featureId}`,
					`usace-ienc:${it.featureId.toLowerCase()}`,
					SOURCE_USACE,
				);
				insertLoc.run(
					crypto.randomUUID(),
					profileId,
					`USACE Navigable Waterway (${it.lat.toFixed(4)}, ${it.lon.toFixed(4)})`,
					null,
					null,
					null,
					'us navigable waterway',
					it.lat,
					it.lon,
					SOURCE_USACE,
				);
				linkAgency(profileId, 'government:u-s-army-corps-of-engineers', 'USACE Navigable Waterway Bridge', iDate, SOURCE_USACE, `USACE IENC ${it.featureId}`);
				linkAgency(profileId, 'government:united-states-coast-guard', 'USCG Navigable Waterway Bridge', iDate, SOURCE_USACE, `USACE IENC ${it.featureId}`);
			}
			db.exec('COMMIT');
		} catch (err) {
			db.exec('ROLLBACK');
			throw err;
		}
	}

	// =========================================================================
	// PHASE 4: Create Fast Partial Indexes for Ollama Workers (Dams + Bridges)
	// =========================================================================
	if (!DRY_RUN) {
		console.log('Ensuring fast partial queue indexes for bridge & dam Ollama workers...');
		db.exec(`
			CREATE INDEX IF NOT EXISTS idx_profiles_nbi_queue
			ON profiles (
				COALESCE(CAST(json_extract(metadata_json, '$.nbiPriorityRank') AS INTEGER), 4),
				COALESCE(CAST(json_extract(metadata_json, '$.structureLenFt') AS REAL), 0) DESC
			)
			WHERE profile_type = 'region'
			  AND json_extract(metadata_json, '$.bridgeSource') IS NOT NULL
			  AND json_extract(metadata_json, '$.nbiOllamaEnrichedAt') IS NULL;
		`);
		db.exec(`
			CREATE INDEX IF NOT EXISTS idx_profiles_nid_queue
			ON profiles (
				COALESCE(CAST(json_extract(metadata_json, '$.nidPriorityRank') AS INTEGER), 4),
				COALESCE(CAST(json_extract(metadata_json, '$.nidStorageAcreFt') AS REAL), 0) DESC
			)
			WHERE profile_type = 'region'
			  AND json_extract(metadata_json, '$.nidId') IS NOT NULL
			  AND json_extract(metadata_json, '$.nidOllamaEnrichedAt') IS NULL;
		`);
	}

	const elapsedSec = Number(((Date.now() - t0) / 1000).toFixed(1));
	fs.mkdirSync(path.dirname(MONITOR_PATH), { recursive: true });
	fs.writeFileSync(
		MONITOR_PATH,
		JSON.stringify({ ok: true, finishedAt: new Date().toISOString(), elapsedSec, ...stats }, null, 2),
	);
	console.log(`=== US BRIDGES IMPORT COMPLETE (${elapsedSec}s) ===`, stats);
}

main().catch((err) => {
	console.error('[import-us-bridges-nbi] fatal:', err);
	process.exit(1);
});

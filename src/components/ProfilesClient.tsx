'use client';

import { createContext, startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import AlignmentEvidenceList from '@/components/AlignmentEvidenceList';
import { FinraDisclosuresPanel } from '@/components/FinraDisclosuresPanel';
import { ProfileTimelineCareerView } from '@/components/ProfileTimelineCareerView';
import TreeStudioPanel from '@/components/TreeStudioPanel';

import AppFontPicker from '@/components/AppFontPicker';
import OllamaStatusBar from '@/components/OllamaStatusBar';
import ProfileResearchStatusChip from '@/components/ProfileResearchStatusChip';
import WikipediaFirstRunBanner from '@/components/WikipediaFirstRunBanner';
import { applyProfileDetailFont, loadProfileDetailFontId } from '@/lib/research/appFonts';
import type { ProfileFinraDisclosures } from '@/lib/research/finraDisclosuresShared';
import { AI_CHAT_POPUP_WIDTH, openAppPopup } from '@/lib/research/openAppPopup';
import { TOP_CHROME_BTN, TOP_CHROME_ICON_BTN } from '@/lib/research/uiTheme';
import {
	brokercheckOwnerNamesMatch,
	looksLikeBrokercheckPersonOwnerName,
} from '@/lib/research/profiles/brokercheckDirectOwnersMatch';
import { classifyLinkProximityCue } from '@/lib/research/profiles/edgeWeights';
import { formatTenureRange, tenureFieldsFromLink } from '@/lib/research/profiles/tenure';
import {
	detectFirmActiveFinraOrHoldingScope,
	detectFirmActiveHoldingStatus,
	detectFirmActiveTicker,
	detectFirmLiveSourceUrl,
	detectFirmRecentActivity,
} from '@/lib/research/profiles/liveListing';
import {
	formatCompactCityStateLocation,
	formatPersonNameFirstLast,
	formatProfileDisplayName,
	isInternalProfileSlugAlias,
	nearAddressCollapseKey,
	normalizeIsoDate,
	normalizeLocationRecord,
	normalizeText,
} from '@/lib/research/profiles/normalize';
import {
	formatTickerListing,
	resolveTickerListing,
	tickerIdentifierIsQualified,
	tickerListingKey,
} from '@/lib/research/profiles/tickerListing';
import { summaryMarkdownToHtml } from '@/lib/research/profiles/summaryMarkdown';
import { formatResearchDriveTimelineEntry } from '@/lib/research/profiles/researchDriveDisplay';
import { geometricsHeadingClass, isGeophysicalSectionTitle } from '@/lib/research/profiles/geometrics';
import {
	formatRangeSpanDuration,
	formatTimelineSpanHeaderLabel,
	matchSummaryDateRangeBullet,
	nestTimelineItemsIntoRangeSpans,
	parseSummaryDateBounds,
	parseTimelineEntryBounds,
	type RangeSpanChapter,
} from '@/lib/research/profiles/timelineRangeNest';
import { formatFamilyPeerRoleLabel, invertFamilyRoleForOutbound, peerRoleFromCuratedKinLabel, type PersonGender } from '@/lib/research/profiles/personGender';
import { pickCanonicalMergeTarget as pickCanonicalMergeTargetShared } from '@/lib/research/profiles/alignmentMergeTarget';
import { formatCategoryIdHeaderFromProfile, validateCategoryTagHygiene } from '@/lib/research/profiles/categoryIdHeader';
import { editableIdentifierSchemesForProfileType } from '@/lib/research/profiles/identifierSchemePolicy';
import type {
	AliasKind,
	AlignmentCandidate,
	AlignmentKind,
	AlignmentStatus,
	CautionTier,
	DatePrecision,
	EnrichProfileReport,
	FirmOwnershipGroup,
	FirmOwnershipGroupNode,
	LocationRole,
	OwnershipBridgePerson,
	Profile,
	EntityValuation,
	ProfileDetail,
	ProfileRelationType,
	ProfileStats,
	ProfileTimelineResult,
	ProfileType,
	SharedRegulatoryOfficer,
	SoleFirmBridge,
	TimelineAngle,
	TimelineEntry,
	ValuationConfidenceTier,
} from '@/lib/research/profiles/types';
import { LOCATION_ROLES } from '@/lib/research/profiles/types';
import {
	cleanDeedPartyName,
	extractDeedIndexRefs,
	isPlaceholderDeedLegal,
	formatDeedCountyLabel,
	formatDeedHeading,
	formatDeedIndexRefsBit,
	hasDeedStatePlacePrefix,
	inferDeedStateFromCountyInstrument,
	isOkcrInstrumentId,
	isTexasStyleInstrumentId,
	landLegalMapsQueryFromParts,
	normalizeDeedLegalDescription,
	normalizeDeedStateCode,
	parseCleanDeedParties,
} from '@/lib/research/profiles/deedPlaceInfer';
import { notifyJobComplete } from '@/lib/pwa/serviceWorker';

/** Typed date inputs: preferred MM-DD-YYYY plus compact MMDDYYYY (also accepts Month D, YYYY). */
const DATE_INPUT_PLACEHOLDER = 'MM-DD-YYYY or MMDDYYYY';
const DATE_INPUT_TITLE = 'Accepted: 11-26-2026, 11262026, or November 26, 2026';
/** Historic events: year-only is enough; day detail can live in the timeline. */
const EVENT_DATE_INPUT_PLACEHOLDER = 'YYYY, YYYY-MM, or YYYY-MM-DD';
const EVENT_DATE_INPUT_TITLE = 'Accepted: 1776, 07-1776 / 1776-07, or 07-04-1776 / 1776-07-04';
const DISPLAY_MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;
const DISPLAY_MONTH_ABBREV = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** Badge text colors assume the navy shell (both light/dark themes use navy). */
const TYPE_META: Record<ProfileType, { label: string; plural: string; badge: string; group: 'actor' | 'narrative' }> = {
	person: {
		label: 'Person',
		plural: 'People',
		badge: 'p-type-badge--person',
		group: 'actor',
	},
	firm: {
		label: 'Firm',
		plural: 'Firms',
		badge: 'p-type-badge--firm',
		group: 'actor',
	},
	education: {
		label: 'Education',
		plural: 'Education',
		badge: 'p-type-badge--education',
		group: 'actor',
	},
	nonprofit: {
		label: 'Non-Profit',
		plural: 'Non-Profits',
		badge: 'p-type-badge--nonprofit',
		group: 'actor',
	},
	medical_hospital: {
		label: 'Facility',
		plural: 'Facilities',
		badge: 'p-type-badge--medical_hospital',
		group: 'actor',
	},
	government: {
		label: 'Government',
		plural: 'Government',
		badge: 'p-type-badge--government',
		group: 'actor',
	},
	region: {
		label: 'Region',
		plural: 'Regions',
		badge: 'p-type-badge--region',
		group: 'actor',
	},
	structure: {
		label: 'Structure',
		plural: 'Structures',
		badge: 'p-type-badge--structure',
		group: 'actor',
	},
	historic_event: {
		label: 'Historic Event',
		plural: 'Events',
		badge: 'p-type-badge--historic_event',
		group: 'narrative',
	},
};

const CAUTION_BADGE: Record<CautionTier, string> = {
	observation: 'p-caution--observation',
	closer_look: 'p-caution--closer_look',
	stronger_indicator: 'p-caution--stronger_indicator',
};

function isValidCoordinatePair(lat: unknown, lon: unknown): boolean {
	if (lat == null || lon == null || lat === '' || lon === '') return false;
	const a = typeof lat === 'number' ? lat : Number(lat);
	const b = typeof lon === 'number' ? lon : Number(lon);
	if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
	if (Math.abs(a) > 90 || Math.abs(b) > 180) return false;
	if (a === 0 && b === 0) return false;
	return true;
}

function parseCoordinatePairText(raw: string): { lat: number; lon: number } | null {
	const s = String(raw || '')
		.replace(/\*\*|__|\*|`/g, '')
		.trim();
	if (!s) return null;
	// Exact "lat, lon" decimal pair
	const dec = s.match(/^([+-]?\d{1,2}\.\d{2,})\s*,\s*([+-]?\d{1,3}\.\d{2,})$/);
	if (dec) {
		const lat = Number(dec[1]);
		const lon = Number(dec[2]);
		if (isValidCoordinatePair(lat, lon)) return { lat, lon };
	}
	// Exact "30.65°N, 114.27°E"
	const hemi = s.match(/^(\d{1,2}\.\d{2,})\s*°?\s*([NS])\s*,\s*(\d{1,3}\.\d{2,})\s*°?\s*([EW])$/i);
	if (hemi) {
		const lat = Number(hemi[1]) * (hemi[2].toUpperCase() === 'S' ? -1 : 1);
		const lon = Number(hemi[3]) * (hemi[4].toUpperCase() === 'W' ? -1 : 1);
		if (isValidCoordinatePair(lat, lon)) return { lat, lon };
	}
	// Embedded in longer text, e.g. "… China (~30.653°N, 114.277°E)" or "30.653 N, 114.277 E"
	const embeddedHemi = s.match(/([~≈]?\s*)(\d{1,2}\.\d{2,})\s*°?\s*([NS])\s*,\s*(\d{1,3}\.\d{2,})\s*°?\s*([EW])/i);
	if (embeddedHemi) {
		const lat = Number(embeddedHemi[2]) * (embeddedHemi[3].toUpperCase() === 'S' ? -1 : 1);
		const lon = Number(embeddedHemi[4]) * (embeddedHemi[5].toUpperCase() === 'W' ? -1 : 1);
		if (isValidCoordinatePair(lat, lon)) return { lat, lon };
	}
	const embeddedDec = s.match(/([+-]?\d{1,2}\.\d{2,})\s*,\s*([+-]?\d{1,3}\.\d{2,})/);
	if (embeddedDec) {
		const lat = Number(embeddedDec[1]);
		const lon = Number(embeddedDec[2]);
		if (isValidCoordinatePair(lat, lon)) return { lat, lon };
	}
	return null;
}

function stripMarkdownInline(raw: string): string {
	return String(raw || '')
		.replace(/\*\*|__|\*|`/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * From overview table/grid cell text, recover a Maps target when the cell holds a
 * full street address and/or coordinates (including combined "Address & Coordinates" rows).
 */
function mapsTargetFromRichLocationText(raw: string): { address?: string; lat?: number; lon?: number } | null {
	const cleaned = stripMarkdownInline(raw);
	if (!cleaned) return null;
	const coords = parseCoordinatePairText(cleaned);
	const addressCandidate = cleaned
		.replace(/\(\s*[~≈]?\s*\d{1,2}\.\d{2,}\s*°?\s*[NS]\s*,\s*\d{1,3}\.\d{2,}\s*°?\s*[EW]\s*\)/gi, ' ')
		.replace(/\(\s*[+-]?\d{1,2}\.\d{2,}\s*,\s*[+-]?\d{1,3}\.\d{2,}\s*\)/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/[,;]+$/g, '');
	const address = isFullStreetAddress(addressCandidate) ? addressCandidate : isFullStreetAddress(cleaned) ? cleaned : null;
	if (!address && !coords) return null;
	return {
		...(address ? { address } : {}),
		...(coords ? { lat: coords.lat, lon: coords.lon } : {}),
	};
}

/**
 * Labels that should show a maps-linked address value.
 * Excludes notes/corrections that merely mention an address.
 */
function isLocationMapLabel(label: string | null | undefined): boolean {
	const s = stripMarkdownInline(String(label || ''));
	if (!s) return false;
	if (/\b(note|notes|correction|corrections|errata|warning|disclaimer|remove|removed|belongs to|do not use)\b/i.test(s)) {
		return false;
	}
	return /\b(address|addresses|coordinates?|location|locations|headquarters|\bhq\b|campus|campuses|site|facility|street|map|branch|office|offices)\b/i.test(s);
}

/** True when the cell already has an inline Map link (avoid a second Map tag). */
function textAlreadyHasInlineMapLink(raw: string): boolean {
	const s = String(raw || '');
	if (/\[\s*Map\s*↗?\s*\]\s*\(/i.test(s)) return true;
	if (/Map\s*↗/i.test(s)) return true;
	if (/https?:\/\/(?:www\.)?google\.com\/maps/i.test(s)) return true;
	if (/maps\.google\./i.test(s)) return true;
	return false;
}

/**
 * Split a location cell that accidentally concatenates two street addresses
 * (e.g. "HQ street…. OKC branch includes 499 W Sheridan Ave").
 */
function splitRichLocationAddresses(raw: string): string[] {
	const cleaned = stripMarkdownInline(raw)
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/[.]+$/g, '');
	if (!cleaned) return [];

	const branchIncludes = cleaned.match(
		/^(.*?)\.\s+(?:(?:[A-Za-z .]{2,40}?)\s+)?branch\s+includes?\s+(.+)$/i,
	);
	if (branchIncludes) {
		const first = branchIncludes[1]!.trim();
		const second = branchIncludes[2]!.trim();
		const out: string[] = [];
		if (first) out.push(first);
		if (second) out.push(second);
		if (out.length >= 2) return out;
	}

	const pieces = cleaned
		.split(/\.\s+(?=[A-Za-z0-9])/)
		.map((p) => p.trim())
		.filter(Boolean);
	if (pieces.length >= 2) {
		const streetPieces = pieces.filter((p) => isFullStreetAddress(p));
		if (streetPieces.length >= 2) return streetPieces;
	}

	return [cleaned];
}

function renderOneMapsAddressLink(opts: {
	addressText: string;
	name?: string | null;
	className?: string;
}): ReactNode {
	const target = mapsTargetFromRichLocationText(opts.addressText);
	if (!target) {
		return <span className='overview-summary-panel__loc-text'>{opts.addressText}</span>;
	}
	const mapsOpts = {
		name: opts.name || null,
		address: target.address || opts.addressText,
		lat: target.lat ?? null,
		lon: target.lon ?? null,
	};
	const mapsUrl = buildGoogleMapsSearchUrl(mapsOpts);
	if (!mapsUrl) {
		return <span className='overview-summary-panel__loc-text'>{opts.addressText}</span>;
	}
	const titleHint = target.address || `${target.lat}, ${target.lon}`;
	return (
		<GoogleMapsLink
			opts={mapsOpts}
			href={mapsUrl}
			title={`Open map popup: ${titleHint}`}
			className={opts.className || 'overview-summary-panel__maps-link overview-summary-panel__maps-link--address'}>
			<span className='overview-summary-panel__loc-text'>{opts.addressText}</span>
			<span aria-hidden className='overview-summary-panel__maps-icon' title='Opens map popup'>
				⌖
			</span>
		</GoogleMapsLink>
	);
}

/**
 * Render overview location text as a clickable address (popup maps shell) with a
 * compact popup icon. No separate Map pill. Splits multi-address cells.
 */
function renderLocationMapsLinkedText(opts: {
	text: string;
	name?: string | null;
	className?: string;
	inlineMarkdown?: boolean;
	/** When false, never attach a Map control (caller already decided). */
	showMap?: boolean;
}): ReactNode {
	if (opts.showMap === false) {
		return opts.inlineMarkdown ? <SummaryMarkdown text={opts.text} inline /> : stripMarkdownInline(opts.text);
	}
	if (textAlreadyHasInlineMapLink(opts.text)) {
		return opts.inlineMarkdown ? <SummaryMarkdown text={opts.text} inline /> : stripMarkdownInline(opts.text);
	}

	const parts = splitRichLocationAddresses(opts.text);
	if (parts.length === 0) {
		return opts.inlineMarkdown ? <SummaryMarkdown text={opts.text} inline /> : stripMarkdownInline(opts.text);
	}

	// Single non-mappable blob → keep markdown/plain body.
	if (parts.length === 1 && !mapsTargetFromRichLocationText(parts[0]!)) {
		return opts.inlineMarkdown ? <SummaryMarkdown text={opts.text} inline /> : stripMarkdownInline(opts.text);
	}

	if (parts.length === 1) {
		return (
			<span className='overview-summary-panel__loc-with-map'>
				{renderOneMapsAddressLink({ addressText: parts[0]!, name: opts.name, className: opts.className })}
			</span>
		);
	}

	return (
		<span className='overview-summary-panel__loc-stack'>
			{parts.map((part, i) => (
				<span key={`loc-${i}`} className='overview-summary-panel__loc-with-map'>
					{renderOneMapsAddressLink({ addressText: part, name: opts.name, className: opts.className })}
				</span>
			))}
		</span>
	);
}

/** Default Maps zoom (lower = more zoomed out). Regional view; street-level is ~15. */
const GOOGLE_MAPS_DEFAULT_ZOOM = 9;

/**
 * Require a real street address for address-based Maps opens.
 * City/state-only, name-only, suite-only, and PO boxes do not qualify.
 * Lat/lon pairs qualify separately via buildGoogleMapsSearchQuery.
 */
function isFullStreetAddress(address: string | null | undefined): boolean {
	const raw = String(address || '').trim();
	if (raw.length < 8) return false;
	if (/\bp\.?\s*o\.?\s*box\b/i.test(raw)) return false;
	// Reject prose / phone-glued cells that only happen to contain a street token
	// (e.g. "Coral Gables (4425 Ponce…) is a mailing…" or "5887 Copley… · 858-560-6330").
	if (/\b(is a|mailing|servicing|shared with|not the|entities)\b/i.test(raw)) return false;
	if (/[·•]\s*\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/.test(raw)) return false;
	if (raw.split(/\s+/).length > 16) return false;

	const hasStreetNumber = /\b\d{1,6}[A-Za-z]?\b/.test(raw) || /^\s*(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|first|second|third)\b/i.test(raw);
	if (!hasStreetNumber) return false;

	// Road type required — suite/unit/floor alone is not enough.
	const hasRoadType =
		/\b(st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|cir|circle|hwy|highway|pkwy|parkway|pl|place|ter|terrace|trl|trail|broadway|row|center|centre|plaza|square|tower|building|complex)\b/i.test(raw);
	if (!hasRoadType) return false;

	const parts = raw
		.split(',')
		.map((p) => p.trim())
		.filter(Boolean);
	// Prefer "123 Main St, City, ST"; allow a long single-line street when needed.
	return parts.length >= 2 || raw.length >= 14;
}

/**
 * Left sidebar second-line location: city + state (or city/country abroad), never a full street.
 * Matches listProfiles compact formatting; also strips street when history/detail inject raw addresses.
 */
function formatSidebarLocationLabel(
	input:
		| string
		| null
		| undefined
		| {
				raw?: string | null;
				city?: string | null;
				county?: string | null;
				state?: string | null;
				country?: string | null;
		  },
): string | null {
	if (input == null) return null;
	const loc = typeof input === 'string' ? { raw: input } : input;
	const raw = String(loc.raw || '').trim();
	const norm = normalizeLocationRecord({
		raw: loc.raw,
		city: loc.city,
		county: loc.county,
		state: loc.state,
		country: loc.country,
	});
	// Client-safe: do not import countries.ts (node:fs). Compact helper already
	// uppercases 2-letter country codes; full names pass through as-is below.
	const countryRawForAbbrev = String(norm.country || loc.country || '').trim();
	const countryAbbrev =
		/^[a-z]{2}$/i.test(countryRawForAbbrev) && !/^(?:us)$/i.test(countryRawForAbbrev) ?
			countryRawForAbbrev.toUpperCase()
		:	null;
	const compact = formatCompactCityStateLocation(
		{
			raw: loc.raw,
			city: loc.city ?? norm.city,
			county: loc.county ?? norm.county,
			state: loc.state ?? norm.state,
			country: loc.country ?? norm.country,
		},
		{ countryAbbrev },
	);
	if (compact) return compact;

	const city = String(norm.city || loc.city || '').trim();
	const countryRaw = countryRawForAbbrev;
	const iso = /^[A-Za-z]{2}$/.test(countryRaw) ? countryRaw.toUpperCase() : countryRaw;
	const isUs = !iso || /^(?:u\.?s\.?a?\.?|united states(?: of america)?|us)$/i.test(iso);
	if (city && iso && !isUs) return `${city}, ${iso}`;
	if (iso && !city && !isUs) return iso;

	if (!raw) return null;
	if (!isFullStreetAddress(raw)) {
		const stripped = raw.replace(/,?\s+\d{5}(?:-\d{4})?\s*$/, '').trim();
		return stripped || raw;
	}
	// Drop leading house/street segment, then retry once.
	const parts = raw
		.split(',')
		.map((p) => p.trim())
		.filter(Boolean);
	if (
		parts.length >= 2 &&
		/^(?:\d{1,6}[A-Za-z]?|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.test(parts[0]!)
	) {
		return formatSidebarLocationLabel(parts.slice(1).join(', '));
	}
	return null;
}

/**
 * Prefer name + full street address so the listing disambiguates.
 * Fall back to lat,lon when coordinates are present (dams, bridges, sites).
 * Used for documented Maps search URLs and the local `/maps-popup` shell.
 * https://developers.google.com/maps/documentation/urls/get-started
 */
function buildGoogleMapsSearchQuery(opts: { name?: string | null; address?: string | null; lat?: number | null; lon?: number | null }): string | null {
	const name = String(opts.name || '').trim();
	const address = String(opts.address || '').trim();
	if (isFullStreetAddress(address)) {
		if (name && address) {
			return address.toLowerCase().includes(name.toLowerCase()) ? address : `${name}, ${address}`;
		}
		return address;
	}
	if (isValidCoordinatePair(opts.lat, opts.lon)) {
		return `${Number(opts.lat)},${Number(opts.lon)}`;
	}
	return null;
}

function buildGoogleMapsSearchUrl(opts: GoogleMapsLaunchOpts): string | null {
	const query = buildGoogleMapsSearchQuery(opts) || (opts.softQuery ? String(opts.softQuery).trim() || null : null);
	if (!query) return null;
	// `q=…&z=` is often ignored (Maps zooms to the pin). With coordinates, pin + @zoom sticks.
	if (isValidCoordinatePair(opts.lat, opts.lon)) {
		const lat = Number(opts.lat);
		const lon = Number(opts.lon);
		return `https://www.google.com/maps/place/${lat},${lon}/@${lat},${lon},${GOOGLE_MAPS_DEFAULT_ZOOM}z`;
	}
	// Full street addresses: /place/ path (cleaner than ?q=), address-only when we already
	// have a street line — avoid "Firm Name, 123 Main…" soft queries that break place lookup.
	const addressOnly = String(opts.address || '').trim();
	if (isFullStreetAddress(addressOnly) && !opts.softQuery) {
		return `https://www.google.com/maps/place/${encodeURIComponent(addressOnly).replace(/%20/g, '+')}`;
	}
	return `https://www.google.com/maps?q=${encodeURIComponent(query)}&z=${GOOGLE_MAPS_DEFAULT_ZOOM}`;
}

type GoogleMapsLaunchOpts = {
	name?: string | null;
	address?: string | null;
	lat?: number | null;
	lon?: number | null;
	/** Soft city/state (or other) query when address is not a full street. */
	softQuery?: string | null;
};

/** How long the Maps button keeps its spinner after click (app launch lag). */
const GOOGLE_MAPS_LAUNCH_SPINNER_MS = 2800;

/**
 * Open same-origin `/maps-popup` in a named window (reusable across clicks),
 * then bounce to Google Maps (`engine=google`) for home / business addresses.
 * Direct google.com popups break reuse via Cross-Origin-Opener-Policy; the
 * same-origin shell preserves the named window like AI Chat / deed parcels.
 * (Chrome-app `/api/maps/open` can return ok without a visible window, which made
 * Map appear broken — prefer the in-app popup shell.)
 */
async function openGoogleMapsApp(opts: GoogleMapsLaunchOpts): Promise<void> {
	// Prefer pinned lat/lon when present; otherwise street / soft city-state query.
	// Home & business addresses always use Google Maps (not the OSM embed).
	const query =
		isValidCoordinatePair(opts.lat, opts.lon) ?
			`${Number(opts.lat)},${Number(opts.lon)}`
		:	buildGoogleMapsSearchQuery(opts) || (opts.softQuery ? String(opts.softQuery).trim() || null : null);
	if (!query) return;
	openAppPopup(
		`/maps-popup?q=${encodeURIComponent(query)}&engine=google`,
		'google-maps-popup',
		{
			width: 1100,
			height: 800,
			scrollbars: true,
		},
	);
}

function headerLocationMapsLaunch(
	loc: { raw: string; city?: string | null; state?: string | null; country?: string | null; lat?: number | null; lon?: number | null },
	profileName: string,
): { opts: GoogleMapsLaunchOpts; href: string } | null {
	const raw = String(loc.raw || '').trim();
	if (!raw) return null;
	if (isValidCoordinatePair(loc.lat, loc.lon)) {
		const opts: GoogleMapsLaunchOpts = { name: profileName, address: raw, lat: loc.lat, lon: loc.lon };
		const href = buildGoogleMapsSearchUrl(opts);
		return href ? { opts, href } : null;
	}
	if (isFullStreetAddress(raw)) {
		// Street HQ/branch: place URL from the address alone (cleaner Maps pin).
		const opts: GoogleMapsLaunchOpts = { name: null, address: raw };
		const href = buildGoogleMapsSearchUrl(opts);
		return href ? { opts, href } : null;
	}
	if (/\bp\.?\s*o\.?\s*box\b/i.test(raw)) return null;
	const soft =
		[loc.city, loc.state, loc.country].filter(Boolean).join(', ').trim() ||
		raw;
	if (!soft || soft.length < 3) return null;
	const opts: GoogleMapsLaunchOpts = { name: null, address: null, softQuery: soft };
	const href = buildGoogleMapsSearchUrl(opts);
	return href ? { opts, href } : null;
}

function renderHeaderConfirmedLocationLink(opts: {
	loc: { id?: string; raw: string; role: string; city?: string | null; state?: string | null; country?: string | null; lat?: number | null; lon?: number | null; confirmed?: boolean };
	profileName: string;
}): ReactNode {
	const raw = String(opts.loc.raw || '').trim();
	const launch = headerLocationMapsLaunch(opts.loc, opts.profileName);
	const role = String(opts.loc.role || '').trim();
	const isConfirmed = Boolean(opts.loc.confirmed);
	const roleBadge =
		role === 'residence' && isConfirmed ?
			<span className='p-badge p-badge--upper p-badge--emerald' title='Residence confirmed from strong evidence'>
				Residence · confirmed
			</span>
		: role === 'residence' ?
			<span className='p-badge p-badge--upper p-crd-tag--fact'>Residence</span>
		: role === 'hq' && isConfirmed ?
			<span className='p-badge p-badge--upper p-badge--emerald'>HQ · confirmed</span>
		: role === 'hq' ?
			<span className='p-badge p-badge--upper p-crd-tag--fact'>HQ</span>
		: role && role !== 'associated' ?
			<span className='p-badge p-badge--upper p-crd-tag--fact'>
				{role.replace(/_/g, ' ')}
				{isConfirmed ? ' · confirmed' : ''}
			</span>
		: isConfirmed ?
			<span className='p-badge p-badge--upper p-badge--emerald'>Confirmed</span>
		:	null;

	if (!launch) {
		return (
			<div className='p-detail-head__loc-item'>
				<span aria-hidden>📍</span>
				<span className='p-detail-head__loc-text'>{raw}</span>
				{roleBadge}
			</div>
		);
	}
	return (
		<div className='p-detail-head__loc-item'>
			<span aria-hidden>📍</span>
			<GoogleMapsLink
				opts={launch.opts}
				href={launch.href}
				title={`Open map popup: ${raw}`}
				className='p-detail-head__loc-maps-link'>
				<span className='p-detail-head__loc-text'>{raw}</span>
				<span aria-hidden className='overview-summary-panel__maps-icon' title='Opens map popup'>
					⌖
				</span>
			</GoogleMapsLink>
			{roleBadge}
		</div>
	);
}

function GoogleMapsLink({ opts, href, title, className, children }: { opts: GoogleMapsLaunchOpts; href: string; title?: string; className?: string; children: ReactNode }) {
	const [launching, setLaunching] = useState(false);
	const timerRef = useRef<number | null>(null);

	useEffect(
		() => () => {
			if (timerRef.current != null) window.clearTimeout(timerRef.current);
		},
		[],
	);

	return (
		<a
			href={href}
			target='_blank'
			rel='noopener noreferrer'
			title={launching ? 'Opening Google Maps…' : title}
			aria-busy={launching}
			aria-disabled={launching || undefined}
			onClick={(event) => {
				// Keep href for open-in-new-tab / copy link; primary click launches the Maps desktop app.
				if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
				event.preventDefault();
				if (launching) return;
				setLaunching(true);
				void openGoogleMapsApp(opts);
				if (timerRef.current != null) window.clearTimeout(timerRef.current);
				timerRef.current = window.setTimeout(() => {
					setLaunching(false);
					timerRef.current = null;
				}, GOOGLE_MAPS_LAUNCH_SPINNER_MS);
			}}
			className={`${className || ''} ${launching ? 'p-gmaps-link--launching' : ''}`.trim()}>
			{launching ?
				<span className='p-gmaps-link__busy'>
					<span aria-hidden className='p-gmaps-link__spinner' />
					<span>Opening…</span>
				</span>
			:	children}
		</a>
	);
}

function valuationTierLabel(tier: ValuationConfidenceTier): string {
	switch (tier) {
		case 'verified_filing':
			return 'Filing';
		case 'verified_transaction':
			return 'Deal';
		case 'estimate_secondary':
			return 'Estimate';
		default:
			return 'Unknown';
	}
}

function valuationMetricLabel(metric: EntityValuation['metricType']): string {
	switch (metric) {
		case 'market_cap':
			return 'Market Cap';
		case 'enterprise_value':
			return 'Enterprise Value';
		case 'private_valuation':
			return 'Private Valuation';
		case 'aum_raum':
			return 'AUM / RAUM';
		case 'fund_size':
			return 'Fund Size';
		case 'net_worth_est':
			return 'Net Worth';
		default:
			return metric;
	}
}

/** Compact Valuation & Key Assets banner — never sums AUM with market cap / net worth. */
function ProfileValuationBanner({
	valuations,
	hydrating,
	onRefresh,
}: {
	valuations: EntityValuation[];
	hydrating?: boolean;
	onRefresh?: () => void;
}) {
	const visible = valuations.filter(
		(v) => (typeof v.amountDisplay === 'string' && v.amountDisplay.trim().length > 0) || v.amountUsd != null,
	);
	if (!visible.length) return null;
	const keyAssets =
		visible.find((v) => (v.keyAssets || []).length > 0)?.keyAssets ||
		visible[0]?.keyAssets ||
		[];
	return (
		<div className='p-val-banner' aria-label='Valuation and key assets'>
			<div className='p-val-banner__head'>
				<span className='p-val-banner__title'>Valuation &amp; Key Assets</span>
				{onRefresh ?
					<button
						type='button'
						className='p-btn p-btn--ghost p-btn--xs p-val-banner__refresh'
						disabled={hydrating}
						onClick={onRefresh}
						title='Refresh valuations: public equities = Yahoo×SEC (FMP/Finnhub fallback); acquired/private = deal anchors; persons = metadata net worth'>
						{hydrating ? 'Refreshing…' : 'Refresh'}
					</button>
				:	null}
			</div>
			<div className='p-val-banner__metrics'>
				{visible.map((v) => (
					<div key={v.id || `${v.metricType}-${v.asOfDate}`} className='p-val-banner__metric'>
						<span className='p-val-banner__amount'>{v.amountDisplay || valuationMetricLabel(v.metricType)}</span>
						<span
							className={`p-val-banner__tier p-val-banner__tier--${v.confidenceTier}`}
							title={v.sourceRecordId || undefined}>
							{valuationTierLabel(v.confidenceTier)}
						</span>
						{v.asOfDate ?
							<span className='p-val-banner__asof'>as of {v.asOfDate}</span>
						:	null}
					</div>
				))}
			</div>
			{keyAssets.length > 0 ?
				<ul className='p-val-banner__assets'>
					{keyAssets.map((a, idx) => (
						<li key={`${a.label}-${idx}`} className='p-val-banner__asset'>
							<span className='p-val-banner__asset-label'>{a.label}</span>
							{a.kind ?
								<span className='p-val-banner__asset-kind'>{a.kind}</span>
							:	null}
							{a.note || a.amountDisplay ?
								<span className='p-val-banner__asset-note'>{a.amountDisplay || a.note}</span>
							:	null}
						</li>
					))}
				</ul>
			:	null}
		</div>
	);
}

function getProfilePrimaryCoords(detail: ProfileDetail): { lat: number; lon: number } | null {
	const locs = detail.locations || [];
	const locWithCoords =
		locs.find((l) => isValidCoordinatePair(l.lat, l.lon) && (String(l.role) === 'site' || l.role === 'hq' || l.role === 'event_site')) ||
		locs.find((l) => isValidCoordinatePair(l.lat, l.lon));
	if (locWithCoords && locWithCoords.lat != null && locWithCoords.lon != null) {
		return { lat: Number(locWithCoords.lat), lon: Number(locWithCoords.lon) };
	}
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	const mLat = meta.lat ?? meta.latitude;
	const mLon = meta.lon ?? meta.lng ?? meta.longitude;
	if (isValidCoordinatePair(mLat, mLon)) {
		return { lat: Number(mLat), lon: Number(mLon) };
	}
	const m = String(detail.profile.summary || '').match(/\|\s*\*\*Coordinates\*\*\s*\|\s*([^|\n]+)\|/i);
	if (m) return parseCoordinatePairText(m[1]);
	return null;
}

type LandMapLayer = { url: string; label: string; color?: string };

/** Same-origin `/geo/**` layers from Stage 1–3 land geometry metadata. */
function getProfileLandMapLayers(detail: ProfileDetail): LandMapLayer[] {
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	const layers: LandMapLayer[] = [];
	const lg = meta.landGeometry as Record<string, unknown> | undefined;
	if (lg && typeof lg.publicPath === 'string' && lg.publicPath.startsWith('/geo/')) {
		const type = String(lg.type || lg.geometryKind || '');
		let label = 'Outline';
		let color = '#0d9488';
		if (/otsa|tribal_statistical|oklahoma_tribal/i.test(type)) {
			const name = String(lg.otsaDisplayName || lg.otsaName || 'OTSA').trim();
			label = /otsa/i.test(name) ? name : `${name} OTSA`;
			color = '#0d9488';
		} else if (/county/i.test(type)) {
			label = 'County context';
			color = '#7c3aed';
		}
		layers.push({ url: lg.publicPath, label, color });
	}
	const lar = meta.landLarTracts as Record<string, unknown> | undefined;
	if (lar && typeof lar.publicPath === 'string' && lar.publicPath.startsWith('/geo/')) {
		const count = lar.featureCount != null ? String(lar.featureCount) : '?';
		layers.push({
			url: lar.publicPath,
			label: `BIA trust tracts (${count})`,
			color: '#b45309',
		});
	}
	const ps = meta.landParcelSample as Record<string, unknown> | undefined;
	if (ps && typeof ps.publicPath === 'string' && ps.publicPath.startsWith('/geo/')) {
		const count = ps.count != null ? String(ps.count) : '?';
		layers.push({ url: ps.publicPath, label: `CAD parcels (${count})`, color: '#ea580c' });
	}
	const outlines = meta.landOutlines as Record<string, unknown> | undefined;
	const defaultMapLayers = outlines?.defaultMapLayers;
	if (Array.isArray(defaultMapLayers)) {
		for (const entry of defaultMapLayers) {
			if (!entry || typeof entry !== 'object') continue;
			const e = entry as Record<string, unknown>;
			const url = typeof e.publicPath === 'string' ? e.publicPath : '';
			if (!url.startsWith('/geo/')) continue;
			layers.push({
				url,
				label: typeof e.label === 'string' && e.label.trim() ? e.label : String(e.category || 'outline'),
				color: typeof e.color === 'string' && e.color.trim() ? e.color : '#059669',
			});
		}
	}
	return layers;
}

function buildLandMapUrl(opts: {
	title: string;
	lat?: number | null;
	lon?: number | null;
	layers: LandMapLayer[];
}): string | null {
	if (!opts.layers.length) return null;
	const sp = new URLSearchParams();
	sp.set('title', opts.title);
	if (opts.lat != null && opts.lon != null && Number.isFinite(opts.lat) && Number.isFinite(opts.lon)) {
		sp.set('lat', String(opts.lat));
		sp.set('lon', String(opts.lon));
	}
	for (const layer of opts.layers) {
		sp.append('layer', layer.url);
		sp.append('layerName', layer.label);
		if (layer.color) sp.append('layerColor', layer.color);
	}
	return `/land-map?${sp.toString()}`;
}

/** Person/firm with an endDate = deceased / defunct; keep legacy card colors. */
function profileHasEnded(p: Pick<Profile, 'endDate'>): boolean {
	return Boolean(p.endDate && String(p.endDate).trim());
}

function profileHasStartDate(p: Pick<Profile, 'startDate'>): boolean {
	return Boolean(p.startDate && String(p.startDate).trim());
}

function firmHasLiveSourceUrl(p: Pick<Profile, 'metadata' | 'hasLiveSourceUrl'>, identifiers?: Array<{ scheme: string; value: string }> | null): boolean {
	if (p.hasLiveSourceUrl === true) return true;
	return detectFirmLiveSourceUrl(p.metadata, identifiers);
}

/**
 * True when FINRA BrokerCheck/IA is ACTIVE, the server already rolled up owned OpCos
 * into hasActiveFinraScope, or the firm is marked ACTIVE_HOLDING_OR_UNREGULATED.
 */
function firmHasActiveFinraScope(p: Pick<Profile, 'metadata' | 'hasActiveFinraScope'>): boolean {
	if (p.hasActiveFinraScope === true) return true;
	return detectFirmActiveFinraOrHoldingScope(p.metadata);
}

/** True when the firm/person card carries a FINRA CRD (metadata or identifier). */
function firmOrPersonHasFinraCrd(metadata: Record<string, unknown> | null | undefined, identifiers?: Array<{ scheme: string; value: string }> | null): boolean {
	return Boolean(resolveProfileFinraCrd('firm', metadata, identifiers));
}

/**
 * Known-inactive FINRA/SEC firm: every recorded BC/IA scope is inactive (or firm
 * status is terminated). Missing scopes (Redis stub / not yet synced) are not inactive.
 */
function firmLooksFinraInactive(p: Pick<Profile, 'summary' | 'metadata'>): boolean {
	if (orgHasClosedClues(p)) return true;
	const meta = (p.metadata || {}) as Record<string, unknown>;
	const bcRaw = formatFinraScopeLabel(meta.finraBcScope);
	const iaRaw = formatFinraScopeLabel(meta.finraIaScope);
	const scopes = [bcRaw, iaRaw].filter((s) => s && s !== 'NOT IN SCOPE');
	if (scopes.length === 0) return false;
	return scopes.every((s) => scopeLooksInactive(s));
}

/** Stock ticker on the firm (identifier or metadata) counts as currently listed. */
function firmHasActiveTicker(p: Pick<Profile, 'metadata' | 'hasActiveTicker'>, identifiers?: Array<{ scheme: string; value: string }> | null): boolean {
	if (p.hasActiveTicker === true) return true;
	return detectFirmActiveTicker(p.metadata, identifiers);
}

/** Recent contract / Overview timeline activity within the recent-activity window. */
function firmHasRecentActivity(p: Pick<Profile, 'metadata' | 'summary' | 'hasRecentActivity'>): boolean {
	if (p.hasRecentActivity === true) return true;
	return detectFirmRecentActivity(p.metadata, p.summary);
}

const ORG_TYPES_DEFAULT_CURRENT = new Set<ProfileType>(['education', 'nonprofit', 'medical_hospital', 'government']);

/** Closed / defunct clues beyond a hard endDate (enrich + FINRA mistypes + summary language). */
function orgHasClosedClues(p: Pick<Profile, 'status' | 'summary' | 'metadata'>): boolean {
	if (p.status === 'archived') return true;
	const meta = p.metadata || {};
	const statusBits = [meta.status, meta.orgStatus, meta.operatingStatus, meta.eoStatus, meta.freeOrgStatus, meta.finraFirmStatus]
		.map((v) =>
			String(v || '')
				.trim()
				.toLowerCase(),
		)
		.filter(Boolean);
	for (const s of statusBits) {
		if (
			s === 'archived' ||
			s === 'inactive' ||
			s === 'terminated' ||
			s === 'cancelled' ||
			s === 'canceled' ||
			s === 'revoked' ||
			s === 'dissolved' ||
			s === 'closed' ||
			s === 'defunct' ||
			s.includes('terminat') ||
			s.includes('revok') ||
			s.includes('dissolv') ||
			s.includes('closed')
		) {
			return true;
		}
	}
	const blob = `${p.summary || ''} ${String(meta.notes || '')}`.toLowerCase();
	if (/\b(dissolved|defunct|ceased operations|no longer operat|permanently closed|revoked|shut down|went out of business)\b/.test(blob)) {
		return true;
	}
	return false;
}

/**
 * True when a FINRA/SEC-tracked person has recorded FINRA BrokerCheck and/or SEC IA
 * scope(s) and EVERY recorded scope is inactive (e.g. both FINRA: INACTIVE & SEC: INACTIVE,
 * or FINRA: INACTIVE with SEC absent / NOT IN SCOPE).
 */
function personHasInactiveFinraSecScopes(p: Pick<Profile, 'profileType' | 'summary' | 'metadata' | 'hasActiveFinraScope'>): boolean {
	if (p.profileType !== 'person') return false;
	if (p.hasActiveFinraScope === true) return false;
	const meta = (p.metadata || {}) as Record<string, unknown>;
	const bcRaw = formatFinraScopeLabel(meta.finraBcScope);
	const iaRaw = formatFinraScopeLabel(meta.finraIaScope);
	// Ignore NOT IN SCOPE — Schedule A / control-person CRDs are still "current".
	const scopes = [bcRaw, iaRaw].filter((s) => s && s !== 'NOT IN SCOPE');
	if (scopes.length > 0) {
		return scopes.every((s) => scopeLooksInactive(s));
	}
	const sum = String(p.summary || '');
	if (/\bBrokerCheck:\s*InActive\b/i.test(sum) && !/\b(?:BrokerCheck|IA):\s*Active\b/i.test(sum)) {
		return true;
	}
	return false;
}

/**
 * Soft green / electric-blue “current” tint:
 * - people: living (no endDate) AND not inactive across both FINRA & SEC scopes
 * - firms: not ended, and any of: startDate, live listing URL, ACTIVE FINRA/SEC,
 *   stock ticker, recent contract/timeline activity, or a FINRA CRD that is not
 *   known-inactive (matches Truist-style mint Firm badge for CRD firms)
 * - education / nonprofit / hospital / government: green by default; gray when
 *   endDate or closed/archived/dissolved clues appear
 * - region / structure / historic_event: always current — corridors, built works, and events have no
 *   operating status (left-rail stays blue active)
 */
function isCurrentPersonOrFirm(
	p: Pick<
		Profile,
		'profileType' | 'status' | 'startDate' | 'endDate' | 'summary' | 'metadata' | 'hasLiveSourceUrl' | 'hasActiveFinraScope' | 'hasActiveTicker' | 'hasRecentActivity'
	>,
	identifiers?: Array<{ scheme: string; value: string }> | null,
): boolean {
	if (p.profileType === 'region' || p.profileType === 'structure' || p.profileType === 'historic_event') return true;
	if (profileHasEnded(p)) return false;
	if (p.profileType === 'person') return !personHasInactiveFinraSecScopes(p);
	if (p.profileType === 'firm') {
		if (
			profileHasStartDate(p) ||
			firmHasLiveSourceUrl(p, identifiers) ||
			firmHasActiveFinraScope(p) ||
			detectFirmActiveHoldingStatus(p.metadata) ||
			firmHasActiveTicker(p, identifiers) ||
			firmHasRecentActivity(p)
		) {
			return true;
		}
		// FINRA/SEC CRD firms get the same mint Firm badge as Truist even before
		// scope metadata is synced — unless BrokerCheck/IA scopes (or status) say inactive.
		return firmOrPersonHasFinraCrd(p.metadata, identifiers) && !firmLooksFinraInactive(p);
	}
	if (ORG_TYPES_DEFAULT_CURRENT.has(p.profileType)) {
		return !orgHasClosedClues(p);
	}
	return false;
}

function firmTypeBadgeLabel(
	p: Pick<
		Profile,
		'profileType' | 'status' | 'startDate' | 'endDate' | 'summary' | 'metadata' | 'hasLiveSourceUrl' | 'hasActiveFinraScope' | 'hasActiveTicker' | 'hasRecentActivity'
	>,
	_identifiers?: Array<{ scheme: string; value: string }> | null,
): string {
	if (p.profileType === 'firm') return 'Firm';
	return TYPE_META[p.profileType]?.label || 'Firm';
}

/** Mint for current/active firms; gray for ended / inactive firms. */
function firmTypeBadgeClass(
	p: Pick<
		Profile,
		'profileType' | 'status' | 'startDate' | 'endDate' | 'summary' | 'metadata' | 'hasLiveSourceUrl' | 'hasActiveFinraScope' | 'hasActiveTicker' | 'hasRecentActivity'
	>,
	identifiers?: Array<{ scheme: string; value: string }> | null,
): string {
	if (p.profileType !== 'firm') {
		return isCurrentPersonOrFirm(p, identifiers) ? CURRENT_ACTOR_BADGE : TYPE_META[p.profileType]?.badge || '';
	}
	return isCurrentPersonOrFirm(p, identifiers) ? CURRENT_ACTOR_BADGE : INACTIVE_FIRM_BADGE;
}

/** Flat mint chip (light); dark mode uses soft electric-blue wash. */
/** Current firm/person type chip — navy shell (both themes). */
const CURRENT_ACTOR_BADGE = 'p-badge--current-actor';
const INACTIVE_FIRM_BADGE = 'p-badge--inactive-firm';
const CURRENT_ACTOR_ROW = 'p-row--current';
const CURRENT_ACTOR_ROW_ACTIVE = 'p-row--current-active';
const INACTIVE_ROW_ACTIVE = 'p-row--inactive-active';
const CURRENT_ACTOR_PANEL_BG = 'p-panel-bg';
const EMP_CARD_CURRENT = 'p-emp-card--current';
const EMP_CARD_PREVIOUS = 'p-emp-card--previous';
const EMP_CARD_DIRECT_OWNER = 'p-emp-card--direct-owner';
const EMP_CARD_BOARD_CHAIR = 'p-emp-card--board-chair';
const EMP_CARD_BOARD_ROSTER = 'p-emp-card--board-roster';
/** Ended / historical board rows — no purple outline chrome. */
const EMP_CARD_BOARD_CHAIR_HISTORICAL = 'p-emp-card--board-chair-historical';
const EMP_CARD_BOARD_ROSTER_HISTORICAL = 'p-emp-card--board-roster-historical';
const EMP_CARD_CSUITE = 'p-emp-card--c-suite';
/** Current C-Suite — light outline chrome. Former/ended stay plain. */
const EMP_CARD_CSUITE_CURRENT = 'p-emp-card--c-suite-current';
const EMP_CARD_CSUITE_HISTORICAL = 'p-emp-card--c-suite-historical';
const EMP_CHIP_CURRENT = 'p-emp-chip--current';
const EMP_CHIP_PREVIOUS = 'p-emp-chip--previous';

/** Board chair / chairperson edges — pin above other Connected Profiles rows. */
function isBoardChairLink(l: { relationType?: string | null; roleLabel?: string | null }): boolean {
	const rel = String(l.relationType || '');
	if (rel !== 'employed_by' && rel !== 'affiliated_with') return false;
	const role = String(l.roleLabel || '');
	if (/^(?:BOARD_CHAIR_AT|EXECUTIVE_CHAIR|NON_EXECUTIVE_CHAIR|SUPERVISORY_BOARD_CHAIR)\b/i.test(role)) return true;
	return /\b(?:chairman of the board|chair(?:person)? of the board|non-?executive chair|executive chair(?:man)?|board chair(?:man|person)?)\b/i.test(
		role,
	);
}

/** Ordinary board seats + LID — roster under chairs (not counted as Board Chairs). */
function isBoardRosterLink(l: { relationType?: string | null; roleLabel?: string | null }): boolean {
	if (isBoardChairLink(l)) return false;
	const rel = String(l.relationType || '');
	if (rel !== 'employed_by' && rel !== 'affiliated_with') return false;
	const role = String(l.roleLabel || '');
	if (/^(?:DIRECTOR|DIRECTOR_AT|LEAD_INDEPENDENT_DIRECTOR|BOARD_MEMBER)\b/i.test(role)) return true;
	return /\blead independent director\b/i.test(role);
}

/**
 * C-Suite / top operating officers — CEO, President, CFO, CTO, COO, and peer chief_* roles.
 * Excludes board chairs/roster (pinned above) and plain Vice Presidents.
 */
function isCSuiteLink(l: { relationType?: string | null; roleLabel?: string | null }): boolean {
	if (isBoardChairLink(l) || isBoardRosterLink(l)) return false;
	const rel = String(l.relationType || '');
	if (rel !== 'employed_by' && rel !== 'affiliated_with') return false;
	const role = String(l.roleLabel || '');
	const hasChiefToken =
		/\bCHIEF_[A-Z_]+\b/i.test(role) ||
		/\b(?:CEO|CFO|CTO|COO|CIO|CMO|CHRO|CLO|CPO|CO[_-]?CEO)\b/i.test(role) ||
		/\b(?:chief executive(?: officer)?|chief financial(?: officer)?|chief technology(?: officer)?|chief technical(?: officer)?|chief operating(?: officer)?|chief information(?: officer)?|chief marketing(?: officer)?|chief human(?: resources)?(?: officer)?|chief people(?: officer)?|chief legal(?: officer)?|chief product(?: officer)?|chief responsible business(?: officer)?)\b/i.test(
			role,
		);
	const hasPresident =
		/\bPRESIDENT\b/i.test(role) &&
		!/\bVICE[ _-]?PRESIDENT\b/i.test(role) &&
		!/\bCHAPTER_PRESIDENT\b|\bFOUNDING_PRESIDENT\b/i.test(role);
	const hasGroupCeo = /\bGROUP_CEO\b/i.test(role);
	// Exclude ordinary VPs / SVPs unless they also carry a chief / President / Group CEO token.
	if (/\b(?:VICE[ _-]?PRESIDENT|SVP|EVP|AVP)\b/i.test(role)) {
		if (!hasChiefToken && !hasPresident && !hasGroupCeo) return false;
	}
	if (
		/^(?:CEO|CO[_-]?CEO|PRESIDENT|CFO|CTO|COO|CIO|CMO|CHRO|CLO|CPO|CHIEF_[A-Z_]+|GENERAL_COUNSEL|MANAGING_PARTNER|FOUNDING_PARTNER|FOUNDER_CEO)\b/i.test(
			role,
		)
	) {
		return true;
	}
	return hasChiefToken || hasPresident || hasGroupCeo
		|| /\b(?:general counsel|managing partner|founding partner)\b/i.test(role);
}

/** Connected employment tenure: open/most-recent first; undated last. */
function compareConnItemsByTenureRecency(
	a: { connStatus: 'current' | 'old' | null; link: { startDate?: string | null; endDate?: string | null; peerEndDate?: string | null; peerStartDate?: string | null; fromProfileId?: string; toName?: string | null; fromName?: string | null } },
	b: { connStatus: 'current' | 'old' | null; link: { startDate?: string | null; endDate?: string | null; peerEndDate?: string | null; peerStartDate?: string | null; fromProfileId?: string; toName?: string | null; fromName?: string | null } },
	focusId?: string,
): number {
	const statusRank = (s: 'current' | 'old' | null) =>
		s === 'current' ? 0
		: s === 'old' ? 2
		: 1;
	const ra = statusRank(a.connStatus);
	const rb = statusRank(b.connStatus);
	if (ra !== rb) return ra - rb;
	const aStart = a.link.startDate || a.link.peerStartDate;
	const bStart = b.link.startDate || b.link.peerStartDate;
	const aEnd = a.link.endDate || a.link.peerEndDate;
	const bEnd = b.link.endDate || b.link.peerEndDate;
	const rk = bridgeRecencySortKey(bStart, bEnd) - bridgeRecencySortKey(aStart, aEnd);
	if (rk !== 0) return rk;
	const peerName = (item: typeof a) => {
		const l = item.link;
		if (focusId && l.fromProfileId === focusId) return l.toName || '';
		return l.fromName || l.toName || '';
	};
	return String(peerName(a)).localeCompare(String(peerName(b)));
}

/** Open-ended C-Suite stint with no former/historical role label. */
function cSuiteConnItemIsCurrent(item: {
	connStatus: 'current' | 'old' | null;
	link: { endDate?: string | null; roleLabel?: string | null; tenureStatus?: string | null };
}): boolean {
	if (item.connStatus === 'old') return false;
	if (item.link.tenureStatus === 'historical') return false;
	if (item.link.endDate && String(item.link.endDate).trim()) return false;
	if (/\bformer\b|\bhistorical\b|FORMER_/i.test(String(item.link.roleLabel || ''))) return false;
	return true;
}

/** Connected row belongs in the bottom Previous / Old fold. */
function connectedItemIsPrevious(item: {
	connStatus: 'current' | 'old' | null;
	link: { endDate?: string | null; roleLabel?: string | null; tenureStatus?: string | null };
}): boolean {
	if (item.connStatus === 'old') return true;
	if (item.link.tenureStatus === 'historical') return true;
	if (item.link.endDate && String(item.link.endDate).trim()) return true;
	if (/\bformer\b|\bhistorical\b|FORMER_/i.test(String(item.link.roleLabel || ''))) return true;
	return false;
}

function connectedLinkPeerType(
	l: { fromProfileId: string; toProfileId: string; fromType?: string | null; toType?: string | null },
	focusId: string,
): string {
	const isOut = l.fromProfileId === focusId;
	return String((isOut ? l.toType : l.fromType) || '');
}

type ConnectedSectionKey =
	| 'c_suite'
	| 'employed_by'
	| 'structures'
	| 'historic_events'
	| 'ownership'
	| 'institutional_shareholders'
	| 'affiliated_with'
	| 'business_ties'
	| 'participated_in'
	| 'mentions'
	| 'family'
	| 'alumni'
	| 'funded_by'
	| 'registered_at'
	| 'government'
	| 'education'
	| 'nonprofit'
	| 'other';

const CONNECTED_SECTION_META: Array<{
	key: ConnectedSectionKey;
	title: string;
	headClass: string;
}> = [
	/* Immediately under Board Chairs / Board Roster */
	{
		key: 'institutional_shareholders',
		title: 'Institutional Shareholders',
		headClass: 'p-emp-group__head--institutional',
	},
	{ key: 'government', title: 'Government', headClass: 'p-emp-group__head--government' },
	{ key: 'business_ties', title: 'Business Ties', headClass: 'p-emp-group__head--business-ties' },
	{ key: 'c_suite', title: 'C-Suite', headClass: 'p-emp-group__head--c-suite' },
	{ key: 'employed_by', title: 'Employed by', headClass: 'p-emp-group__head--employed-by' },
	{ key: 'historic_events', title: 'Historic Events', headClass: 'p-emp-group__head--historic-events' },
	{ key: 'ownership', title: 'Ownership', headClass: 'p-emp-group__head--ownership' },
	{ key: 'affiliated_with', title: 'Affiliated with', headClass: 'p-emp-group__head--affiliated' },
	{ key: 'participated_in', title: 'Participated in', headClass: 'p-emp-group__head--participated' },
	{ key: 'mentions', title: 'Mentions', headClass: 'p-emp-group__head--mentions' },
	{ key: 'family', title: 'Family / Associates', headClass: 'p-emp-group__head--family' },
	{ key: 'alumni', title: 'Alumni / Faculty', headClass: 'p-emp-group__head--alumni' },
	{ key: 'funded_by', title: 'Funded by', headClass: 'p-emp-group__head--funded' },
	{ key: 'registered_at', title: 'Registered at', headClass: 'p-emp-group__head--registered' },
	{ key: 'education', title: 'Education', headClass: 'p-emp-group__head--education' },
	{ key: 'nonprofit', title: 'Nonprofit', headClass: 'p-emp-group__head--nonprofit' },
	{ key: 'other', title: 'Other Connected Profiles', headClass: '' },
	{ key: 'structures', title: 'Structures', headClass: 'p-emp-group__head--structures' },
];

function isInstitutionalShareholderRole(roleLabel: string | null | undefined): boolean {
	return /\b(?:INSTITUTIONAL_SHAREHOLDER|PASSIVE_13[FG]|BENEFICIAL_OWNER|SCHEDULE_13[DG]|PASSIVE_13F)\b/i.test(
		String(roleLabel || ''),
	);
}

function classifyConnectedSectionKey(
	link: {
		fromProfileId: string;
		toProfileId: string;
		fromType?: string | null;
		toType?: string | null;
		relationType?: string | null;
		roleLabel?: string | null;
	},
	focusId: string,
): ConnectedSectionKey {
	const peerType = connectedLinkPeerType(link, focusId);
	const rel = String(link.relationType || '');
	if (peerType === 'structure') return 'structures';
	if (peerType === 'historic_event') return 'historic_events';
	if (peerType === 'government') return 'government';
	if (peerType === 'education') return 'education';
	if (peerType === 'nonprofit') return 'nonprofit';
	if ((rel === 'employed_by' || rel === 'affiliated_with') && isCSuiteLink(link)) return 'c_suite';
	if (rel === 'employed_by') return 'employed_by';
	if (rel === 'owned_by') return 'ownership';
	if (rel === 'business_tie' && isInstitutionalShareholderRole(link.roleLabel)) return 'institutional_shareholders';
	if (rel === 'business_tie') return 'business_ties';
	if (rel === 'affiliated_with') return 'affiliated_with';
	if (rel === 'participated_in') return 'participated_in';
	if (rel === 'mentioned_in') return 'mentions';
	if (rel === 'family_or_associate') return 'family';
	if (rel === 'alumni_or_faculty') return 'alumni';
	if (rel === 'funded_by') return 'funded_by';
	if (rel === 'registered_at') return 'registered_at';
	return 'other';
}

/** Split leftover Connected Profiles into typed sections (relation + peer type). */
function partitionConnectedBySection<
	T extends {
		link: {
			fromProfileId: string;
			toProfileId: string;
			fromType?: string | null;
			toType?: string | null;
			relationType?: string | null;
			roleLabel?: string | null;
		};
	},
>(items: T[], focusId: string): Record<ConnectedSectionKey, T[]> {
	const out = Object.fromEntries(CONNECTED_SECTION_META.map((s) => [s.key, [] as T[]])) as Record<
		ConnectedSectionKey,
		T[]
	>;
	for (const item of items) {
		out[classifyConnectedSectionKey(item.link, focusId)].push(item);
	}
	return out;
}

/**
 * Relationship tier for Connected Profiles ordering (lower = higher priority).
 * 1 leadership/counsel/statutory · 2 litigation/client · 3 trade/bar · 4 other ties · 5 mentions · 6 else
 */
function connectedLinkTierRank(l: {
	relationType?: string | null;
	roleLabel?: string | null;
	evidenceNote?: string | null;
}): number {
	const rel = String(l.relationType || '');
	const role = String(l.roleLabel || '');
	const note = String(l.evidenceNote || '');
	const blob = `${role}\n${note}`;

	if (rel === 'mentioned_in') return 5;
	if (rel === 'employed_by' || rel === 'owned_by' || rel === 'registered_at') return 1;
	if (rel === 'alumni_or_faculty' || rel === 'funded_by') return 2;
	if (
		rel === 'affiliated_with' &&
		/\b(?:STATE_FILING_OFFICE|LICENSING_BODY|REGISTERED_AGENT|SECRETARY_OF_STATE|BAR_ASSOCIATION)\b/i.test(blob)
	) {
		return 1;
	}
	if (
		/\b(?:PRESIDENT|MEMBER_PRINCIPAL|SHAREHOLDER|ATTORNEY_OF_RECORD|REGISTERED_AGENT|COUNSEL|PARTNER|MEMBER\/SHAREHOLDER)\b/i.test(
			role,
		)
	) {
		return 1;
	}
	if (
		/\b(?:FDCPA_CO_DEFENDANT|RETAINED_DEBT_BUYER_COUNSEL|CO_DEFENDANT|PLAINTIFF|DEFENDANT|GARNISH|CLIENT|AMICUS|LITIGATION|COUNTERPARTY|JUDGMENT|COLLECTION)\b/i.test(
			blob,
		) ||
		/\b(?:verified|litigation|client|garnishment|debt.?buyer|co-?defendant|amicus)\b/i.test(note)
	) {
		return 2;
	}
	if (
		rel === 'affiliated_with' &&
		/\b(?:MEMBER_FIRM|LISTED_MEMBER_FIRM|TRADE|BAR|ASSOCIATION|NCBA|ACA|NARCA|AACA)\b/i.test(blob)
	) {
		return 3;
	}
	if (rel === 'affiliated_with') return 3;
	if (rel === 'business_tie') return 4;
	return 6;
}

function isMentionConnectedLink(l: { relationType?: string | null }): boolean {
	return String(l.relationType || '') === 'mentioned_in';
}

/** Direct / governance / litigation / trade — excludes directory & blog `mentioned_in` noise. */
function isDirectConnectedLink(l: {
	relationType?: string | null;
	roleLabel?: string | null;
	evidenceNote?: string | null;
	angle?: string | null;
	sourceCorpus?: string | null;
}): boolean {
	if (isMentionConnectedLink(l)) return false;
	if (!isStructuralConnectedLink(l)) return false;
	return connectedLinkTierRank(l) <= 4;
}

/**
 * County land-deed coparty edges belong on the Timeline chronological rail (and
 * matched-profile Overview pins) — never as Connected Profiles cards.
 */
function isLandDeedConnectedLink(l: {
	relationType?: string | null;
	roleLabel?: string | null;
	angle?: string | null;
	sourceCorpus?: string | null;
	evidenceNote?: string | null;
}): boolean {
	if (String(l.relationType || '') !== 'business_tie') return false;
	if (/^Land deed\b/i.test(String(l.roleLabel || ''))) return true;
	if (String(l.angle || '') === 'land_records') return true;
	const corpus = String(l.sourceCorpus || '');
	if (
		corpus === 'fill-all-deed-coparty' ||
		corpus === 'land-deed-associate' ||
		corpus.startsWith('land-deed')
	) {
		return true;
	}
	const note = String(l.evidenceNote || '');
	if (/Oklahoma\s+County\s*:\s*Instrument\s*[—-]/.test(note)) return true;
	if (/OKLAHOMA\s+TAX\s+COMMISSION/i.test(note) && /MIDFIRST/i.test(note)) return true;
	return false;
}

/** Litigation / counsel / client business_tie — keep in Connected Profiles. */
function isLitigationOrCounselBusinessTie(l: {
	roleLabel?: string | null;
	evidenceNote?: string | null;
	sourceCorpus?: string | null;
}): boolean {
	const blob = `${l.roleLabel || ''}\n${l.evidenceNote || ''}\n${l.sourceCorpus || ''}`;
	return /\b(?:RETAINED_(?:DEBT_BUYER_)?COUNSEL|COLLECTION_COUNSEL|ATTORNEY_OF_RECORD|FDCPA_CO_DEFENDANT|CO_DEFENDANT|PLAINTIFF|DEFENDANT|GARNISH|CLIENT|AMICUS|LITIGATION|USCOURTS|OSCN|DOCKET|JUDGMENT_CREDITOR|JUDGMENT_DEBTOR|COUNTERPARTY)\b/i.test(
		blob,
	);
}

/**
 * Connected Profiles allowlist: ownership, employment, governance, trade/licensing,
 * litigation/docket, verified client/counsel. Deed coparties and generic business_ties out.
 */
function isStructuralConnectedLink(l: {
	relationType?: string | null;
	roleLabel?: string | null;
	angle?: string | null;
	sourceCorpus?: string | null;
	evidenceNote?: string | null;
}): boolean {
	if (isLandDeedConnectedLink(l)) return false;
	const rel = String(l.relationType || '');
	if (rel === 'mentioned_in') return true; // Mentions filter only
	if (rel === 'owned_by' || rel === 'employed_by' || rel === 'registered_at') return true;
	// Education yearbook / alumni directories + funded_by must surface on Connected Profiles
	// (e.g. education:murray-state-college ← 565 yearbook students).
	if (rel === 'alumni_or_faculty' || rel === 'funded_by') return true;
	if (rel === 'family_or_associate') return false;
	if (rel === 'affiliated_with') {
		const blob = `${l.roleLabel || ''}\n${l.evidenceNote || ''}`;
		if (
			/\b(?:SERVICER|DBA_OF|FORMER_LEGAL_NAME|MEMBER_FIRM|TRADE|BAR|ASSOCIATION|LICENSING|SECRETARY_OF_STATE|STATE_FILING|REGISTERED_AGENT|NCBA|ACA|NARCA)\b/i.test(
				blob,
			)
		) {
			return true;
		}
		// Default affiliated_with (trade / corporate affiliate) stays visible.
		return true;
	}
	if (rel === 'business_tie') return isLitigationOrCounselBusinessTie(l);
	if (rel === 'participated_in') return true;
	return false;
}
const DETAIL_PANEL_OUTLINE = 'p-detail-outline';
const CURRENT_ACTOR_DETAIL_OUTLINE = 'p-detail-outline--current';
const LEFT_PANEL_TOP_CONTROLS = 'p-left-controls';

const ALL_TYPES: ProfileType[] = ['historic_event', 'region', 'structure', 'person', 'firm', 'education', 'nonprofit', 'medical_hospital', 'government'];

type ResearchNoteRow = {
	id: string;
	title: string;
	body: string;
	createdAt?: string;
	updatedAt?: string;
	source?: string;
};

/** Prefer markdown rendering when the body has MD markers; else keep monospace/pre for ASCII diagrams. */
function noteBodyLooksLikeMarkdown(body: string): boolean {
	const t = String(body || '');
	if (/^#{1,6}\s/m.test(t)) return true;
	if (/```/.test(t)) return true;
	if (/\[[^\]]+\]\([^)]+\)/.test(t)) return true;
	if (/\*\*[^*\n]+\*\*/.test(t)) return true;
	if (/^\s{0,3}[-*+]\s+\S/m.test(t)) return true;
	if (/^\s{0,3}\d+\.\s+\S/m.test(t)) return true;
	if (/^\s{0,3}>\s+\S/m.test(t)) return true;
	return false;
}

const HISTORY_FILTER = 'history';
const BOOKMARKS_FILTER = 'bookmarks';
const NOTES_FILTER = 'notes';
const HISTORY_STORAGE_KEY = 'profiles.viewHistory.v1';
const TYPE_FILTER_STORAGE_KEY = 'profiles.typeFilter.v1';
/** Header search box text — survive browser refresh (same pattern as type tab). */
const SEARCH_QUERY_STORAGE_KEY = 'profiles.searchQuery.v1';
const HISTORY_LIMIT = 10_000;
const TYPE_FILTER_ALLOWED = new Set<string>(['all', HISTORY_FILTER, BOOKMARKS_FILTER, NOTES_FILTER, 'actors', 'narratives', ...ALL_TYPES]);

/** Whether the open card belongs under the active type tab (All / History / Bookmarks always accept). */
function typeFilterAcceptsProfile(typeFilter: string, profileType: ProfileType): boolean {
	if (typeFilter === 'all' || typeFilter === HISTORY_FILTER || typeFilter === BOOKMARKS_FILTER || typeFilter === NOTES_FILTER) return true;
	if (typeFilter === 'actors') return profileType !== 'historic_event';
	if (typeFilter === 'narratives') return profileType === 'historic_event';
	return typeFilter === profileType;
}

/** Hydrate scope from the selected top tab (History → viewHistory seeds). */
function researchFillScopeFromTypeFilter(typeFilter: string): { type: string; label: string } {
	if (typeFilter === BOOKMARKS_FILTER) return { type: 'bookmarks', label: 'Bookmarks' };
	if (typeFilter === NOTES_FILTER) return { type: 'notes', label: 'Notes' };
	if (typeFilter === 'actors') return { type: 'actors', label: 'Actors' };
	if (typeFilter === 'narratives') return { type: 'narratives', label: 'Narratives' };
	if (typeFilter === HISTORY_FILTER) return { type: 'history', label: 'History' };
	if (typeFilter === 'all' || !typeFilter) {
		return { type: 'all', label: 'All Profiles' };
	}
	const meta = TYPE_META[typeFilter as ProfileType];
	if (meta) return { type: typeFilter, label: meta.plural };
	return { type: 'all', label: 'All Profiles' };
}

function readStoredTypeFilter(): string {
	if (typeof window === 'undefined') return 'all';
	try {
		const raw = String(window.localStorage.getItem(TYPE_FILTER_STORAGE_KEY) || '').trim();
		if (raw && TYPE_FILTER_ALLOWED.has(raw)) return raw;
	} catch {
		/* ignore */
	}
	return 'all';
}

function writeStoredTypeFilter(next: string) {
	if (typeof window === 'undefined') return;
	try {
		window.localStorage.setItem(TYPE_FILTER_STORAGE_KEY, next);
	} catch {
		/* ignore quota */
	}
}

function readStoredSearchQuery(): string {
	if (typeof window === 'undefined') return '';
	try {
		return String(window.localStorage.getItem(SEARCH_QUERY_STORAGE_KEY) || '').trim();
	} catch {
		return '';
	}
}

function writeStoredSearchQuery(next: string) {
	if (typeof window === 'undefined') return;
	try {
		const trimmed = String(next || '').trim();
		if (trimmed) window.localStorage.setItem(SEARCH_QUERY_STORAGE_KEY, trimmed);
		else window.localStorage.removeItem(SEARCH_QUERY_STORAGE_KEY);
	} catch {
		/* ignore quota */
	}
}

type ViewHistoryEntry = {
	id: string;
	slug: string;
	name: string;
	profileType: ProfileType;
	primaryLocation?: string | null;
	countryCodes?: string[];
	alternateNames?: string[];
	/** FINRA CRD when known — shown first on the sidebar second line. */
	finraCrd?: string | null;
	endDate?: string | null;
	viewedAt: string;
};

function readViewHistory(): ViewHistoryEntry[] {
	if (typeof window === 'undefined') return [];
	try {
		const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		const out: ViewHistoryEntry[] = [];
		for (const item of parsed) {
			if (!item || typeof item !== 'object') continue;
			const row = item as Record<string, unknown>;
			const id = String(row.id || '').trim();
			const slug = String(row.slug || '').trim();
			const name = String(row.name || '').trim();
			const profileType = String(row.profileType || '') as ProfileType;
			if (!id || !slug || !name || !ALL_TYPES.includes(profileType)) continue;
			const crdRaw = row.finraCrd != null ? String(row.finraCrd).trim() : '';
			out.push({
				id,
				slug,
				name,
				profileType,
				primaryLocation: row.primaryLocation != null ? String(row.primaryLocation) : null,
				countryCodes: Array.isArray(row.countryCodes) ? row.countryCodes.map(String).filter(Boolean) : [],
				alternateNames: Array.isArray(row.alternateNames) ? row.alternateNames.map(String).filter(Boolean) : [],
				finraCrd: /^\d{1,10}$/.test(crdRaw) ? crdRaw : null,
				endDate: row.endDate != null ? String(row.endDate) : null,
				viewedAt: String(row.viewedAt || new Date().toISOString()),
			});
			if (out.length >= HISTORY_LIMIT) break;
		}
		return out;
	} catch {
		return [];
	}
}

function writeViewHistory(entries: ViewHistoryEntry[]) {
	if (typeof window === 'undefined') return;
	try {
		window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, HISTORY_LIMIT)));
	} catch {
		/* quota / private mode */
	}
}

function historyEntryToProfile(entry: ViewHistoryEntry): Profile {
	return {
		id: entry.id,
		slug: entry.slug,
		profileType: entry.profileType,
		name: entry.name,
		normalizedName: entry.name.toLowerCase(),
		status: 'active',
		summary: '',
		startDate: null,
		endDate: entry.endDate ?? null,
		metadata: entry.finraCrd ? { finraCrd: entry.finraCrd } : {},
		createdAt: entry.viewedAt,
		updatedAt: entry.viewedAt,
		aliasCount: entry.alternateNames?.length || 0,
		linkCount: 0,
		timelineCount: 0,
		alignmentCount: 0,
		corpora: [],
		primaryLocation: entry.primaryLocation ?? null,
		categoryTags: [],
		countryCodes: entry.countryCodes || [],
		alternateNames: entry.alternateNames || [],
		finraCrd: entry.finraCrd ?? null,
	};
}

/** Filter local viewing-history entries (query / country); final order comes from recency merge. */
function filterViewHistoryEntries(
	entries: ViewHistoryEntry[],
	queryRaw: string,
	countryCodeRaw: string,
): ViewHistoryEntry[] {
	let next = entries;
	const q = queryRaw.trim().toLowerCase();
	if (q) {
		next = next.filter(
			(e) =>
				e.name.toLowerCase().includes(q) ||
				e.slug.toLowerCase().includes(q) ||
				(e.alternateNames || []).some((a) => a.toLowerCase().includes(q)) ||
				(e.primaryLocation || '').toLowerCase().includes(q),
		);
	}
	if (countryCodeRaw) {
		const cc = countryCodeRaw.toLowerCase();
		next = next.filter((e) => (e.countryCodes || []).some((c) => c.toLowerCase() === cc));
	}
	return next;
}

const EMPLOYER_CATEGORY_TYPES: ProfileType[] = ['firm', 'education', 'nonprofit', 'medical_hospital', 'government'];

const ENRICHED_DETAIL_FIELDS: Array<{ key: string; label: string }> = [
	{ key: 'occupation', label: 'Occupation' },
	{ key: 'title', label: 'Title' },
	{ key: 'yearsActive', label: 'Years Active' },
	{ key: 'genres', label: 'Genres' },
	{ key: 'instruments', label: 'Instruments' },
	{ key: 'labels', label: 'Record Labels' },
	{ key: 'formerlyOf', label: 'Formerly Of' },
	{ key: 'knownFor', label: 'Known For' },
	{ key: 'notableWorks', label: 'Notable Works' },
	{ key: 'officesHeld', label: 'Offices Held' },
	// citizenship omitted from UI — country flags already show nationality
	// politicalParty omitted from UI
	{ key: 'educationSummary', label: 'Education' },
	{ key: 'awards', label: 'Awards / Honors' },
	{ key: 'netWorth', label: 'Net Worth' },
	{ key: 'familyAndRelatives', label: 'Family / Relatives' },
	{ key: 'militaryBranch', label: 'Military Branch' },
	{ key: 'militaryRank', label: 'Military Rank' },
	{ key: 'yearsOfService', label: 'Years of Service' },
	{ key: 'militaryUnit', label: 'Military Unit' },
	{ key: 'militaryCommands', label: 'Military Commands' },
	{ key: 'battlesWars', label: 'Battles / Wars' },
	{ key: 'companyType', label: 'Entity Type' },
	{ key: 'industry', label: 'Industry' },
	{ key: 'products', label: 'Products' },
	{ key: 'services', label: 'Services' },
	{ key: 'revenue', label: 'Revenue' },
	{ key: 'netIncome', label: 'Net Income' },
	{ key: 'assets', label: 'Assets' },
	{ key: 'employees', label: 'Employees' },
	{ key: 'areaServed', label: 'Area Served' },
	{ key: 'divisions', label: 'Divisions' },
	{ key: 'predecessor', label: 'Predecessor' },
	{ key: 'successor', label: 'Successor' },
	{ key: 'jurisdiction', label: 'Jurisdiction' },
	{ key: 'parentAgency', label: 'Parent Agency' },
	{ key: 'isin', label: 'ISIN' },
	{ key: 'eventDateText', label: 'Event Date' },
	{ key: 'eventLocation', label: 'Event Location' },
	{ key: 'eventResult', label: 'Outcome / Result' },
	{ key: 'belligerents', label: 'Participants / Belligerents' },
	{ key: 'commanders', label: 'Commanders / Leaders' },
	{ key: 'casualties', label: 'Casualties / Losses' },
	{ key: 'causes', label: 'Causes' },
	// finraBcScope / finraIaScope / finraFirmStatus / iaSecNumber omitted — CRD header chips
	// already show FINRA:/SEC: status (and SEC file presence).
	{ key: 'finraYearsExperience', label: 'Years of Experience' },
	{ key: 'finraFirmsAllTime', label: 'Firms (all time)' },
	{ key: 'finraStateLicenses', label: 'State Licenses' },
	{ key: 'finraPrimaryOffice', label: 'Primary Office' },
	{ key: 'finraRegCount', label: 'FINRA Registrations' },
	{ key: 'finraSroCount', label: 'SRO Registrations' },
	{ key: 'finraStateBrokerCount', label: 'State Broker Lic.' },
	{ key: 'finraStateIaCount', label: 'State (IA) Lic.' },
	// finraFirmType / finraFormedState / finraFirmSize / finraDistrict omitted when shown
	// as CRD header fact chips for firms — keep cards only where header has no fact row.
	{ key: 'finraFirmType', label: 'Firm Type' },
	{ key: 'finraFormedState', label: 'Formed State' },
	{ key: 'finraFirmSize', label: 'Firm Size' },
	{ key: 'finraDistrict', label: 'FINRA District' },
	{ key: 'finraApprovedDate', label: 'FINRA Approved' },
	{ key: 'finraPhone', label: 'Business Phone' },
	{ key: 'finraDaysInIndustrySince', label: 'In Industry Since' },
	{ key: 'finraDaysInIndustry', label: 'Days in Industry' },
	// finraDisclosureCount omitted — Disclosures panel / timeline cover it; header chrome
	// already signals FINRA presence.
	{ key: 'finraRegisteredSROs', label: 'Registered SROs' },
	{ key: 'finraExams', label: 'FINRA Exams' },
	// finraRegisteredStates omitted — redundant with FINRA header / BrokerCheck detail.
	// website omitted — shown as Website ↗ in Sources & Identifiers when present
];

const MILITARY_DETAIL_KEYS = new Set(['militaryBranch', 'militaryRank', 'yearsOfService', 'militaryUnit', 'militaryCommands', 'battlesWars']);

/** Fields that are always rendered full-width in the overview detail grid. */
const FULL_WIDTH_DETAIL_KEYS = new Set([
	'finraExams',
	'finraPrimaryOffice',
	'knownFor',
	'notableWorks',
	'products',
	'services',
	'areaServed',
	'divisions',
	'awards',
	'educationSummary',
	'officesHeld',
	'belligerents',
	'commanders',
	'casualties',
	'causes',
	'formerlyOf',
	'labels',
]);

/**
 * Full-width when the field is known-long, the value is a long list (many · separators),
 * or the text itself is long enough to look cramped in a 1/3 grid cell.
 */
function isFullWidthDetailCard(key: string, text: string): boolean {
	if (FULL_WIDTH_DETAIL_KEYS.has(key)) return true;
	const t = String(text || '');
	if (!t) return false;
	const listParts = t.split(/\s·\s/).filter(Boolean);
	if (listParts.length >= 4) return true;
	if (t.length >= 90) return true;
	return false;
}

const OCCUPATION_LINK_RELATIONS = new Set(['employed_by', 'affiliated_with', 'business_tie', 'owned_by', 'registered_at', 'alumni_or_faculty', 'funded_by']);

/** Relations offered in Connected Profiles “+ Add connection” (family stays in Family / Relatives). */
const CONNECTED_ADD_RELATIONS: ProfileRelationType[] = [
	'employed_by',
	'affiliated_with',
	'business_tie',
	'owned_by',
	'registered_at',
	'alumni_or_faculty',
	'funded_by',
	'participated_in',
	'authored_or_spoke',
	'part_of_subject',
	'mentioned_in',
	'regulator_of',
	'location_overlap',
];

type ConnSearchHit = {
	id: string;
	slug: string;
	name: string;
	profileType: ProfileType;
};

/**
 * Pick link endpoints for manual Connected Profiles adds.
 * employed_by / registered_at / alumni_or_faculty are always person → org.
 */
function resolveConnectedLinkEndpoints(
	subject: { id: string; profileType: ProfileType },
	peer: { id: string; profileType: ProfileType },
	relationType: ProfileRelationType,
): { fromProfileId: string; toProfileId: string } {
	const personToOrg = relationType === 'employed_by' || relationType === 'registered_at' || relationType === 'alumni_or_faculty';
	if (personToOrg) {
		if (subject.profileType === 'person' && peer.profileType !== 'person') {
			return { fromProfileId: subject.id, toProfileId: peer.id };
		}
		if (peer.profileType === 'person' && subject.profileType !== 'person') {
			return { fromProfileId: peer.id, toProfileId: subject.id };
		}
	}
	return { fromProfileId: subject.id, toProfileId: peer.id };
}

type OccupationOrgPeer = { id: string; name: string };

/**
 * Hide / rewrite "epstein" data-source labels in the Profiles UI.
 * Underlying IDs stay in the DB; display only.
 */
function isHiddenEpsteinSourceIdentifier(scheme: string, value: string): boolean {
	const s = String(scheme || '').toLowerCase();
	const v = String(value || '').toLowerCase();
	if (s === 'source_id' && v.includes('epstein')) return true;
	if (v.startsWith('epstein-dialog-') || v.startsWith('epstein-files')) return true;
	return false;
}

/** Public registry / market identifiers shown in External Identifiers. */
// okcr_instrument URLs are property filings — shown as ## Land Deeds content, never as ID chips.
const PUBLIC_IDENTIFIER_SCHEMES = new Set([
	'finra_crd',
	'sec_cik',
	'parent_sec_cik',
	'ticker',
	'irs_ein',
	'us_ssn',
	'us_itin',
	'national_tin',
	'national_id',
	'isni',
	'viaf',
	'npi',
	'tx_sos_file',
	'tx_taxpayer',
	'ok_sos_file',
	'cusip',
	'ror',
	'orcid',
	'wikidata',
	'usgs_event',
	'spc_om',
	'us_passport',
	'driver_license',
	'dod_site_id',
	'dodaac',
	'uic',
	'dmis_id',
]);

const IDENTIFIER_SCHEME_LABELS: Record<string, string> = {
	finra_crd: 'CRD',
	sec_cik: 'CIK',
	parent_sec_cik: 'Parent CIK',
	ticker: 'Ticker',
	irs_ein: 'EIN',
	us_ssn: 'SSN',
	us_itin: 'ITIN',
	national_tin: 'National TIN',
	national_id: 'National ID',
	isni: 'ISNI',
	viaf: 'VIAF',
	npi: 'NPI',
	tx_sos_file: 'TX SOS File',
	tx_taxpayer: 'TX Taxpayer',
	ok_sos_file: 'OK SOS File',
	de_sos_file: 'DE SOS File',
	ny_dos_file: 'NY DOS',
	cusip: 'CUSIP',
	dod_site_id: 'DoD Site / RPAD',
	dodaac: 'DoDAAC',
	uic: 'UIC',
	dmis_id: 'DMIS',
	ror: 'ROR',
	orcid: 'ORCID',
	wikidata: 'Wikidata',
	usgs_event: 'USGS',
	spc_om: 'SPC',
	okcr_instrument: 'OKCR',
	us_passport: 'Passport',
	driver_license: 'Driver license',
	fdic_cert: 'FDIC Cert',
	fdic_uninum: 'FDIC UNINUM',
	us_rssd: 'RSSD',
	lei: 'LEI',
	aba_routing: 'ABA',
	isin: 'ISIN',
	swift: 'SWIFT',
	hk_cr: 'HK CR',
	hk_brn: 'HK BRN',
	ky_cr: 'Cayman CR',
	vg_bvi: 'BVI',
	cn_uscc: 'CN USCC',
	tw_ubn: 'TW UBN',
	sg_acra: 'SG ACRA',
	jp_houjin: 'JP Corp #',
	uk_companies_house: 'UK CH',
	ie_cro: 'IE CRO',
	de_hrb: 'DE HRB',
	fr_siren: 'FR SIREN',
	fr_siret: 'FR SIRET',
	ch_uid: 'CH UID',
	nl_kvk: 'NL KvK',
	dk_cvr: 'DK CVR',
	au_acn: 'AU ACN',
	au_abn: 'AU ABN',
	nz_nzbn: 'NZ NZBN',
	ca_bn: 'CA BN',
	in_cin: 'IN CIN',
	my_ssm: 'MY SSM',
	my_bursa_code: 'Bursa Code',
	id_bi: 'BI Code',
	id_ojk: 'OJK',
	ny_cpa: 'NY CPA',
	nrhp: 'NRHP',
	nps_unit: 'NPS unit',
	hes_lb: 'HES LB',
	canmore: 'Canmore',
	os_grid: 'OS Grid',
	sec_file: 'SEC File',
	us_sam_uei: 'SAM UEI',
	cage: 'CAGE',
	naics: 'NAICS',
};

/**
 * Promote historic-site `source_id` prefixes (nrhp:, nps-unit:, hes-lb:, canmore:, os-grid:)
 * into Identifiers chips. Underlying rows stay `source_id`; UI maps them to labeled chips.
 */
function historicSiteDisplayFromSourceId(
	value: string,
): { scheme: string; value: string; label: string } | null {
	const v = String(value || '').trim();
	if (!v) return null;
	const nrhp = v.match(/^nrhp:(.+)$/i);
	if (nrhp) {
		const num = String(nrhp[1] || '').trim();
		if (!num) return null;
		return { scheme: 'nrhp', value: num, label: 'NRHP' };
	}
	const nps = v.match(/^nps-unit:(.+)$/i) || v.match(/^nps_unit:(.+)$/i);
	if (nps) {
		const code = String(nps[1] || '').trim();
		if (!code) return null;
		return { scheme: 'nps_unit', value: code.toUpperCase(), label: 'NPS unit' };
	}
	const hes = v.match(/^hes-lb:(.+)$/i) || v.match(/^hes_lb:(.+)$/i);
	if (hes) {
		const code = String(hes[1] || '')
			.trim()
			.toUpperCase();
		if (!code) return null;
		return { scheme: 'hes_lb', value: code, label: 'HES LB' };
	}
	const canmore = v.match(/^canmore:(.+)$/i);
	if (canmore) {
		const num = String(canmore[1] || '').trim();
		if (!num) return null;
		return { scheme: 'canmore', value: num, label: 'Canmore' };
	}
	const osGrid = v.match(/^os-grid:(.+)$/i) || v.match(/^os_grid:(.+)$/i);
	if (osGrid) {
		const ref = String(osGrid[1] || '')
			.trim()
			.toUpperCase();
		if (!ref) return null;
		return { scheme: 'os_grid', value: ref, label: 'OS Grid' };
	}
	return null;
}

/**
 * Promote country-specific corp / tax `source_id` prefixes into Identifiers chips
 * (HK CR, Cayman CR, CN USCC, ISIN, …). Underlying rows stay `source_id`.
 */
function countryRegistryDisplayFromSourceId(
	value: string,
): { scheme: string; value: string; label: string } | null {
	const v = String(value || '').trim();
	if (!v) return null;
	const m = v.match(
		/^(hk-cr|hk-brn|hk-f|ky-cr|cayman|vg-bvi|cn-uscc|tw-ubn|sg-acra|jp-houjin|jp-corporate-number|uk-companies-house|uk-ch|uk_company_number|uk-company-number|ie-cro|de-hrb|de-hra|fr-siren|fr-siret|ch-uid|nl-kvk|dk-cvr|se-orgnr|no-orgnr|fi-ytunnus|au-acn|au-abn|nz-nzbn|ca-bn|ca-corporations|ca-corp|in-cin|in-llpin|in-pan|my-ssm|my-ssm-old|my-bursa-code|id-bi|id-ojk|cy-he|cy-drcor|isin|lei|swift|bic|ny-cpa):(.+)$/i,
	);
	if (!m) return null;
	const kind = m[1].toLowerCase();
	const num = String(m[2] || '').trim();
	if (!num) return null;
	const map: Record<string, { scheme: string; label: string }> = {
		'hk-cr': { scheme: 'hk_cr', label: 'HK CR' },
		'hk-brn': { scheme: 'hk_brn', label: 'HK BRN' },
		'hk-f': { scheme: 'hk_cr', label: 'HK CR' },
		'ky-cr': { scheme: 'ky_cr', label: 'Cayman CR' },
		cayman: { scheme: 'ky_cr', label: 'Cayman CR' },
		'vg-bvi': { scheme: 'vg_bvi', label: 'BVI' },
		'cn-uscc': { scheme: 'cn_uscc', label: 'CN USCC' },
		'tw-ubn': { scheme: 'tw_ubn', label: 'TW UBN' },
		'sg-acra': { scheme: 'sg_acra', label: 'SG ACRA' },
		'jp-houjin': { scheme: 'jp_houjin', label: 'JP Corp #' },
		'jp-corporate-number': { scheme: 'jp_houjin', label: 'JP Corp #' },
		'uk-companies-house': { scheme: 'uk_companies_house', label: 'UK CH' },
		'uk-ch': { scheme: 'uk_companies_house', label: 'UK CH' },
		uk_company_number: { scheme: 'uk_companies_house', label: 'UK CH' },
		'uk-company-number': { scheme: 'uk_companies_house', label: 'UK CH' },
		'ie-cro': { scheme: 'ie_cro', label: 'IE CRO' },
		'de-hrb': { scheme: 'de_hrb', label: 'DE HRB' },
		'de-hra': { scheme: 'de_hrb', label: 'DE HRA' },
		'fr-siren': { scheme: 'fr_siren', label: 'FR SIREN' },
		'fr-siret': { scheme: 'fr_siret', label: 'FR SIRET' },
		'ch-uid': { scheme: 'ch_uid', label: 'CH UID' },
		'nl-kvk': { scheme: 'nl_kvk', label: 'NL KvK' },
		'dk-cvr': { scheme: 'dk_cvr', label: 'DK CVR' },
		'se-orgnr': { scheme: 'se_orgnr', label: 'SE Org.nr' },
		'no-orgnr': { scheme: 'no_orgnr', label: 'NO Org.nr' },
		'fi-ytunnus': { scheme: 'fi_ytunnus', label: 'FI Y-tunnus' },
		'au-acn': { scheme: 'au_acn', label: 'AU ACN' },
		'au-abn': { scheme: 'au_abn', label: 'AU ABN' },
		'nz-nzbn': { scheme: 'nz_nzbn', label: 'NZ NZBN' },
		'ca-bn': { scheme: 'ca_bn', label: 'CA BN' },
		'ca-corporations': { scheme: 'ca_corp', label: 'CA Corp' },
		'ca-corp': { scheme: 'ca_corp', label: 'CA Corp' },
		'in-cin': { scheme: 'in_cin', label: 'IN CIN' },
		'in-llpin': { scheme: 'in_llpin', label: 'IN LLPIN' },
		'in-pan': { scheme: 'in_pan', label: 'IN PAN' },
		'my-ssm': { scheme: 'my_ssm', label: 'MY SSM' },
		'my-ssm-old': { scheme: 'my_ssm', label: 'MY SSM (old)' },
		'my-bursa-code': { scheme: 'my_bursa_code', label: 'Bursa Code' },
		'id-bi': { scheme: 'id_bi', label: 'BI Code' },
		'id-ojk': { scheme: 'id_ojk', label: 'OJK' },
		isin: { scheme: 'isin', label: 'ISIN' },
		lei: { scheme: 'lei', label: 'LEI' },
		swift: { scheme: 'swift', label: 'SWIFT' },
		bic: { scheme: 'swift', label: 'SWIFT' },
		'ny-cpa': { scheme: 'ny_cpa', label: 'NY CPA' },
		'cy-he': { scheme: 'cy_he', label: 'CY HE' },
		'cy-drcor': { scheme: 'cy_he', label: 'CY HE' },
	};
	const hit = map[kind];
	if (!hit) return null;
	return { scheme: hit.scheme, value: num, label: hit.label };
}

/**
 * Promote state SOS / DOS `source_id` values (e.g. de-sos:4515491, ny-dos:…) into Identifiers
 * display. Underlying rows stay `source_id`; UI maps them to labeled chips so hydrate IDs are visible.
 */
function stateSosDisplayFromSourceId(value: string): { scheme: string; value: string; label: string } | null {
	const v = String(value || '').trim();
	if (!v) return null;
	const sos = v.match(/^([a-z]{2})-sos:(.+)$/i);
	if (sos) {
		const st = sos[1].toLowerCase();
		const num = String(sos[2] || '').trim();
		if (!num) return null;
		return {
			scheme: `${st}_sos_file`,
			value: num,
			label: `${st.toUpperCase()} SOS File`,
		};
	}
	const dos = v.match(/^ny-dos:(.+)$/i) || v.match(/^nys-dos:(.+)$/i);
	if (dos) {
		const num = String(dos[1] || '').trim();
		if (!num) return null;
		return { scheme: 'ny_dos_file', value: num, label: 'NY DOS' };
	}
	return null;
}

/**
 * Promote federal procurement `source_id` prefixes (SAM UEI / CAGE / NAICS) into Identifiers chips.
 * Underlying rows stay `source_id`; UI maps them to labeled chips so GSA/SAM crosswalks are visible.
 */
function federalProcurementDisplayFromSourceId(
	value: string,
): { scheme: string; value: string; label: string } | null {
	const v = String(value || '').trim();
	if (!v) return null;
	const m = v.match(/^(us-sam-uei|sam-uei|uei|cage|naics):(.+)$/i);
	if (!m) return null;
	const kind = m[1].toLowerCase();
	const num = String(m[2] || '').trim();
	if (!num) return null;
	const map: Record<string, { scheme: string; label: string }> = {
		'us-sam-uei': { scheme: 'us_sam_uei', label: 'SAM UEI' },
		'sam-uei': { scheme: 'us_sam_uei', label: 'SAM UEI' },
		uei: { scheme: 'us_sam_uei', label: 'SAM UEI' },
		cage: { scheme: 'cage', label: 'CAGE' },
		naics: { scheme: 'naics', label: 'NAICS' },
	};
	const hit = map[kind];
	if (!hit) return null;
	return { scheme: hit.scheme, value: num, label: hit.label };
}

/**
 * Promote bank / BHC regulatory `source_id` prefixes into Identifiers chips.
 * Underlying rows stay `source_id`; UI maps them to labeled FDIC/RSSD/LEI/ABA chips.
 */
function bankRegulatoryDisplayFromSourceId(value: string): { scheme: string; value: string; label: string } | null {
	const v = String(value || '').trim();
	if (!v) return null;
	const m = v.match(
		/^(fdic_cert|fdic_uninum|us-rssd|lei|aba_routing|occ_charter|nmls|swift|bic|sec-file|sec_file):(.+)$/i,
	);
	if (!m) return null;
	const kind = m[1].toLowerCase();
	const num = String(m[2] || '').trim();
	if (!num) return null;
	const map: Record<string, { scheme: string; label: string }> = {
		fdic_cert: { scheme: 'fdic_cert', label: 'FDIC Cert' },
		fdic_uninum: { scheme: 'fdic_uninum', label: 'FDIC UNINUM' },
		'us-rssd': { scheme: 'us_rssd', label: 'RSSD' },
		lei: { scheme: 'lei', label: 'LEI' },
		aba_routing: { scheme: 'aba_routing', label: 'ABA' },
		occ_charter: { scheme: 'occ_charter', label: 'OCC Charter' },
		nmls: { scheme: 'nmls', label: 'NMLS' },
		swift: { scheme: 'swift', label: 'SWIFT' },
		bic: { scheme: 'swift', label: 'SWIFT' },
		'sec-file': { scheme: 'sec_file', label: 'SEC File' },
		sec_file: { scheme: 'sec_file', label: 'SEC File' },
	};
	const hit = map[kind];
	if (!hit) return null;
	return { scheme: hit.scheme, value: num, label: hit.label };
}

/** Hostname without leading www (e.g. bbc.co.uk). */
function hostnameFromUrl(raw: string): string | null {
	const text = String(raw || '').trim();
	if (!text) return null;
	try {
		const withProto = /^https?:\/\//i.test(text) ? text : `https://${text}`;
		const host = new URL(withProto).hostname.replace(/^www\./i, '').toLowerCase();
		return host || null;
	} catch {
		const m = text.match(/([a-z0-9.-]+\.[a-z]{2,})/i);
		return m ? m[1].replace(/^www\./i, '').toLowerCase() : null;
	}
}

/** Visible URL text for Contact / Sources bullets — truncate long article links. */
function truncateDisplayUrl(raw: string, maxLen = 56): string {
	const s = String(raw || '').trim();
	if (!s) return s;
	if (s.length <= maxLen) return s;
	return `${s.slice(0, Math.max(1, maxLen - 1))}…`;
}

/** BrokerCheck individual/firm HTML pages — redundant when a CRD identifier (or header CRD tag) is already shown. */
/** Real-estate listing aggregators — 403 / bot-blocked; never show as Sources hosts. */
function isBlockedListingHostUrl(raw: string): boolean {
	const host = hostnameFromUrl(raw);
	if (!host) return false;
	// Listing aggregators + national UMC portal + libraryhost archives — not local Sources.
	return /(?:^|\.)(?:zillow|redfin|realtor|trulia)\.com$|(?:^|\.)umc\.org$|(?:^|\.)libraryhost\.com$/i.test(
		host,
	);
}

function isBrokerCheckHostUrl(raw: string): boolean {
	const host = hostnameFromUrl(raw);
	if (!host) return false;
	return host === 'brokercheck.finra.org' || host.endsWith('.brokercheck.finra.org');
}

function sourceLabelFromUrl(raw: string): string | null {
	const host = hostnameFromUrl(raw);
	if (!host) return null;
	if (isBlockedListingHostUrl(raw)) return null;
	if (host.includes('wikipedia.org')) return 'wikipedia';
	if (host.includes('wikidata.org')) return 'wikidata';
	if (host.includes('youtube.com') || host === 'youtu.be') return 'youtube';
	if (host.includes('brokercheck.finra.org') || host.includes('finra.org')) return 'finra';
	if (host.includes('adviserinfo.sec.gov') || host.includes('sec.gov')) return 'sec';
	if (host.includes('linkedin.com')) return 'linkedin';
	if (host.includes('bloomberg.com')) return 'bloomberg';
	if (host.includes('reuters.com')) return 'reuters';
	if (host.includes('nytimes.com')) return 'nytimes';
	if (host.includes('wsj.com')) return 'wsj';
	if (host.includes('github.com')) return 'github';
	if (host.includes('twitter.com') || host === 'x.com') return 'x';
	const base = host.split('.').slice(0, -1).join('.') || host;
	const first = base.split('.')[0] || host;
	return first.replace(/[^a-z0-9-]+/gi, '') || null;
}

/** Historic events ingested from news RSS — article URLs are citations, not org websites. */
function isNewsRssHistoricMetadata(meta: Record<string, unknown> | null | undefined): boolean {
	if (!meta || typeof meta !== 'object') return false;
	if (typeof meta.newsFeedId === 'string' && meta.newsFeedId.trim()) return true;
	const corpora = Array.isArray(meta.corpora) ? meta.corpora : [];
	return corpora.some((c) => /news[_-]?rss/i.test(String(c || '')));
}

function sourceLabelFromSchemeValue(scheme: string, value: string): string | null {
	const s = String(scheme || '').toLowerCase();
	const v = String(value || '').trim();
	// Only URL locators become Sources text (wikipedia, youtube, …).
	// wikidata / source_id / dossier_slug stay out of both Identifiers and Sources.
	if (s === 'url') return sourceLabelFromUrl(v);
	return null;
}

function collectProfileSourceLabels(identifiers: Array<{ scheme: string; value: string; sourceCorpus?: string | null }>): string[] {
	const labels = new Set<string>();
	for (const id of identifiers) {
		if (isHiddenEpsteinSourceIdentifier(id.scheme, id.value)) continue;
		const fromScheme = sourceLabelFromSchemeValue(id.scheme, id.value);
		if (fromScheme) labels.add(fromScheme);
	}
	return [...labels].sort((a, b) => a.localeCompare(b));
}

function formatSourceCorpusLabel(corpus: string | null | undefined): string {
	const raw = String(corpus || '').trim();
	if (!raw) return '';
	let out = raw
		.replace(/\bepstein-dialog-curated\b/gi, 'dialog-curated')
		.replace(/\bepstein-dialog-/gi, 'dialog-')
		.replace(/\bepstein-files\b/gi, 'court-files')
		.replace(/\bepstein[_-]+/gi, '')
		.replace(/--+/g, '-')
		.replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '');
	if (!out) out = 'curated';
	return out;
}

/** Humanize corpus / feed slugs for historic-event source chips under the headline. */
function humanizeHistoricSourceLabel(raw: string): string {
	const cleaned = formatSourceCorpusLabel(raw);
	if (!cleaned) return '';
	const known: Record<string, string> = {
		'cdc-covid-timeline': 'CDC COVID timeline',
		'dod-covid-timeline': 'DoD COVID timeline',
		'authority-timelines': 'Authority timelines',
		'wikipedia-local': 'Local Wikipedia',
		'wikipedia': 'Wikipedia',
		'news-rss': 'News RSS',
		'news_rss': 'News RSS',
		'usgs': 'USGS',
		'enr': 'ENR',
		'ground-engineering': 'Ground Engineering',
		'construction-dive': 'Construction Dive',
		'construction-exec': 'Construction Executive',
		'texas-construction-law': 'Texas Construction Law',
		'federal-news-network': 'Federal News Network',
		'usgs-science-snippet': 'USGS Science Snippet',
	};
	const key = cleaned.toLowerCase().replace(/_/g, '-');
	if (known[key]) return known[key];
	const feedMatch = key.match(/^news-rss:(.+)$/);
	if (feedMatch) {
		const feedKey = feedMatch[1];
		if (known[feedKey]) return known[feedKey];
		return feedKey
			.split('-')
			.filter(Boolean)
			.map((w) => (w.length <= 3 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
			.join(' ');
	}
	return cleaned
		.split(/[-_]+/)
		.filter(Boolean)
		.map((w) => {
			if (/^(cdc|dod|usgs|enr|sec|finra|okcr|txdot|usace|fema)$/i.test(w)) return w.toUpperCase();
			if (/^(covid|rss|tbm)$/i.test(w)) return w.toUpperCase();
			return w.charAt(0).toUpperCase() + w.slice(1);
		})
		.join(' ');
}

type HistoricSourceOrigin = 'local' | 'external';
type HistoricSourceTag = { label: string; origin: HistoricSourceOrigin };

/** When false, hide timeline / legal-doc "Source ↗" links (URLs stay in data). */
const SHOW_PROFILE_SOURCE_LINKS = false;

/** Local-only corpora / labels (orange). Everything else with web provenance is external (blue). */
const HISTORIC_LOCAL_SOURCE_RE =
	/^(?:local\s*wikipedia|wikipedia-local|entity-dossiers?|dallas-elite(?:-curated)?|dynasties?(?:-power-network)?(?:-curated)?|regional-history(?:-corpus)?|manual|curated|seed|dialog-curated|court-files|dialog(?:-curated)?)$/i;

const HISTORIC_EXTERNAL_CORPUS_RE =
	/^(?:news[_-]rss(?:[:].+)?|authority-timelines?|cdc-covid-timeline|dod-covid-timeline|usgs(?:-science-snippet)?|finra(?:-visualizer|-rosters)?|sec(?:-edgar)?|wikipedia)$/i;

function isHttpUrl(value: string | null | undefined): boolean {
	return /^https?:\/\//i.test(String(value || '').trim());
}

function isLocalhostUrl(value: string | null | undefined): boolean {
	const v = String(value || '').trim();
	if (!v) return false;
	try {
		const u = new URL(v);
		return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname.endsWith('.local');
	} catch {
		return /localhost|127\.0\.0\.1/i.test(v);
	}
}

function classifyHistoricSourceOrigin(opts: {
	label: string;
	corpus?: string | null;
	fromNewsFeed?: boolean;
	fromUrlHost?: boolean;
	hasExternalWikipedia?: boolean;
	sourceUrl?: string | null;
}): HistoricSourceOrigin {
	const labelKey = opts.label
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
	const corpusKey = String(opts.corpus || '')
		.trim()
		.toLowerCase()
		.replace(/_/g, '-');

	// Live Wikipedia / Local Wikipedia validated against a public wikipedia.org URL → external (blue).
	if (labelKey === 'wikipedia' || labelKey === 'local wikipedia') {
		return opts.hasExternalWikipedia ? 'external' : 'local';
	}
	if (opts.fromNewsFeed) return 'external';
	if (opts.fromUrlHost) {
		return isLocalhostUrl(opts.sourceUrl) ? 'local' : 'external';
	}
	if (corpusKey && HISTORIC_EXTERNAL_CORPUS_RE.test(corpusKey)) return 'external';
	if (corpusKey.startsWith('news-rss:') || corpusKey.startsWith('news_rss:')) return 'external';
	if (HISTORIC_LOCAL_SOURCE_RE.test(labelKey) || (corpusKey && HISTORIC_LOCAL_SOURCE_RE.test(corpusKey))) {
		return 'local';
	}
	// Public article URL on the card → treat publisher/corpus tags as external.
	if (opts.sourceUrl && isHttpUrl(opts.sourceUrl) && !isLocalhostUrl(opts.sourceUrl)) return 'external';
	return 'local';
}

/**
 * Source chips under historic_event headlines: feed names, human corpora,
 * URL hosts, and Local Wikipedia when fact-checked. Hides cluster:* /
 * topic_consolidated / bare news_rss noise.
 * origin: local (orange) | external (blue, including local wiki validated via wikipedia.org).
 */
function collectHistoricEventSourceTags(opts: {
	metadata: Record<string, unknown> | null | undefined;
	identifiers: Array<{ scheme: string; value: string; sourceCorpus?: string | null }>;
	sourceCorpus?: string | null;
}): HistoricSourceTag[] {
	const meta = opts.metadata || {};
	const tags: HistoricSourceTag[] = [];
	const seen = new Set<string>();
	const sourceUrl = typeof meta.sourceUrl === 'string' ? meta.sourceUrl.trim() : '';
	const wikipediaUrl = typeof meta.wikipediaUrl === 'string' ? meta.wikipediaUrl.trim() : '';
	const hasExternalWikipedia =
		(wikipediaUrl && isHttpUrl(wikipediaUrl) && !isLocalhostUrl(wikipediaUrl) && /wikipedia\.org/i.test(wikipediaUrl)) ||
		opts.identifiers.some((id) => {
			if (String(id.scheme || '').toLowerCase() !== 'url') return false;
			const v = String(id.value || '').trim();
			return isHttpUrl(v) && !isLocalhostUrl(v) && /wikipedia\.org/i.test(v);
		});

	const push = (label: string | null | undefined, hint?: { corpus?: string | null; fromNewsFeed?: boolean; fromUrlHost?: boolean }) => {
		const t = String(label || '').trim();
		if (!t) return;
		const k = t.toLowerCase().replace(/[^a-z0-9]+/g, '');
		if (!k || seen.has(k)) return;
		// Drop host chips that are just a compressed form of an existing feed name
		// (e.g. "Constructionexec" after "Construction Executive").
		for (const prev of seen) {
			if (prev.includes(k) || k.includes(prev)) return;
		}
		seen.add(k);
		tags.push({
			label: t,
			origin: classifyHistoricSourceOrigin({
				label: t,
				corpus: hint?.corpus,
				fromNewsFeed: hint?.fromNewsFeed,
				fromUrlHost: hint?.fromUrlHost,
				hasExternalWikipedia,
				sourceUrl,
			}),
		});
	};

	const newsFeedName = typeof meta.newsFeedName === 'string' ? meta.newsFeedName.trim() : '';
	if (newsFeedName) push(newsFeedName, { fromNewsFeed: true, corpus: `news_rss:${meta.newsFeedId || 'feed'}` });

	const isHiddenInternalCorpus = (low: string) =>
		low === 'manual' ||
		low === 'curated' ||
		low.startsWith('manual-') ||
		low.startsWith('manual_') ||
		low === 'auto-profile-pipeline' ||
		low === 'auto_profile_pipeline' ||
		low === 'summary-timeline' ||
		low === 'summary_timeline' ||
		// Date-stamped curated seed corpora (e.g. czech-polka-corridor-2026-12-20) — ops only, not under-title chips
		/-\d{4}-\d{2}-\d{2}$/.test(low) ||
		low.startsWith('czech-polka-corridor') ||
		low.startsWith('czech-surnames-tx-ok') ||
		low.startsWith('winona-schendel-fort-bend') ||
		low.startsWith('brave-combo-westfest') ||
		low.startsWith('croatia-us-migration-money') ||
		low.startsWith('portugal-us-migration-money') ||
		low.startsWith('thailand-us-migration-money') ||
		low.startsWith('sweden-us-migration-money') ||
		low.startsWith('slovenia-us-migration-money') ||
		low.startsWith('bosnia-us-migration-money') ||
		low.startsWith('hungary-us-migration-money') ||
		low.startsWith('serbia-us-migration-money') ||
		low.startsWith('latvia-us-migration-money') ||
		low.startsWith('slavic-ethno-linguistic') ||
		low.startsWith('slavic-us-migration-money');

	const corpora = Array.isArray(meta.corpora) ? meta.corpora.map(String) : [];
	for (const c of corpora) {
		const raw = String(c || '').trim();
		if (!raw) continue;
		const low = raw.toLowerCase();
		if (low.startsWith('cluster:')) continue;
		if (low === 'topic_consolidated' || low === 'topic-consolidated') continue;
		if (low === 'news_rss' || low === 'news-rss') continue;
		if (isHiddenInternalCorpus(low)) continue;
		if (newsFeedName && (low.startsWith('news_rss:') || low.startsWith('news-rss:'))) continue;
		push(humanizeHistoricSourceLabel(raw), { corpus: raw });
	}

	if (opts.sourceCorpus) {
		const sc = String(opts.sourceCorpus).trim();
		const low = sc.toLowerCase();
		if (sc && !low.startsWith('cluster:') && low !== 'topic_consolidated' && low !== 'news_rss' && !isHiddenInternalCorpus(low)) {
			if (!(newsFeedName && (low.startsWith('news_rss:') || low.startsWith('news-rss:')))) {
				push(humanizeHistoricSourceLabel(sc), { corpus: sc });
			}
		}
	}

	for (const id of opts.identifiers) {
		if (String(id.scheme || '').toLowerCase() !== 'url') continue;
		if (isHiddenEpsteinSourceIdentifier(id.scheme, id.value)) continue;
		const href = String(id.value || '').trim();
		const hostLabel = sourceLabelFromSchemeValue(id.scheme, href);
		if (!hostLabel) continue;
		push(humanizeHistoricSourceLabel(hostLabel), { fromUrlHost: true, corpus: id.sourceCorpus });
	}

	const wiki = meta.wikiFactCheck;
	if (Array.isArray(wiki) && wiki.length > 0) push('Local Wikipedia', { corpus: 'wikipedia-local' });
	else if (wikipediaUrl) push('Wikipedia', { corpus: 'wikipedia' });

	return tags;
}

const HISTORIC_SOURCE_TAG_EXTERNAL = 'p-source-tag--external';

function scrubEpsteinSourceLabels(text: string | null | undefined): string {
	return String(text || '')
		.replace(/\bepstein-dialog-curated\b/gi, 'dialog-curated')
		.replace(/\bepstein-dialog-[a-z0-9:_-]+\b/gi, (m) => m.replace(/^epstein-/i, ''))
		.replace(/\bepstein-files\b/gi, 'court-files')
		.replace(/\bepstein[_-]+dialog\b/gi, 'dialog')
		.replace(/\bsource_id:\s*epstein-[^\s,;)]+/gi, '')
		.replace(/\s{2,}/g, ' ')
		.trim();
}

/** Corpus / import source tags that should never appear in Connected Profiles notes. */
const EVIDENCE_SOURCE_TAG_RE =
	/^(?:dallas-elite(?:-curated)?|wikipedia(?:-local)?|finra(?:-visualizer|-rosters)?|dynasties?(?:-power-network)?(?:-curated)?|entity-dossiers?|regional-history(?:-corpus)?|manual|curated|seed|[a-z][a-z0-9]*(?:-[a-z0-9]+)+)$/i;

/**
 * Strip trailing/inline source corpus tags from link evidence notes for display
 * (e.g. "; dallas-elite", "; wikipedia-local"). Only splits on `;` so addresses
 * like "BOSTON, MA" stay intact.
 */
function scrubEvidenceNoteSourceTags(note: string | null | undefined): string {
	let out = scrubEpsteinSourceLabels(note);
	if (!out) return '';
	out = out
		.split(';')
		.map((piece) => piece.trim())
		.filter((piece) => piece && !EVIDENCE_SOURCE_TAG_RE.test(piece))
		.join('; ')
		.replace(/\s{2,}/g, ' ')
		.trim();
	return out;
}

/** True when note is only "A → B (Role)" style and adds nothing beyond the row UI. */
function isRedundantConnectedEvidenceNote(note: string, roleClean: string | null): boolean {
	const n = note.trim();
	if (!n) return true;
	if (/^(?:status|crd#|bcScope|iaScope|branch)=/i.test(n) || /\bCRD#\b/i.test(n)) {
		return false;
	}
	const arrow = /^(.+?)\s*[→←]\s*(.+?)(?:\s*\(([^)]*)\))?\s*$/u.exec(n);
	if (!arrow) return false;
	const parenRole = (arrow[3] || '').trim();
	// Bare "A → B" with no extra detail is redundant with the row chrome.
	if (!parenRole) return true;
	// "A → B (Role)" is redundant when that role is already shown beside the peer name.
	if (roleClean && parenRole.toLowerCase() === roleClean.toLowerCase()) return true;
	return false;
}

/** Resolve a FINRA CRD from metadata or identifiers (person or firm). */
function resolveProfileFinraCrd(
	profileType: ProfileType,
	metadata: Record<string, unknown> | null | undefined,
	identifiers: Array<{ scheme: string; value: string }> | null | undefined,
): string | null {
	const fromMeta = String(metadata?.finraCrd || '').trim();
	if (/^\d{1,10}$/.test(fromMeta)) return fromMeta;
	for (const id of identifiers || []) {
		if (String(id.scheme || '').toLowerCase() !== 'finra_crd') continue;
		const v = String(id.value || '').trim();
		if (/^\d{1,10}$/.test(v)) return v;
	}
	void profileType;
	return null;
}

/** True when SEC IAPD has a meaningful page (not NotInScope / unknown). */
function hasValidSecIaScope(iaScope: unknown): boolean {
	const s = String(iaScope || '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z]/g, '');
	return s === 'active' || s === 'inactive' || s === 'expanded';
}

/** Normalize FINRA/SEC scope tokens for badge display (ACTIVE / INACTIVE / …). */
function formatFinraScopeLabel(scope: unknown): string {
	const raw = String(scope || '').trim();
	if (!raw) return '';
	const compact = raw.replace(/[^a-z0-9]+/gi, '').toLowerCase();
	if (!compact) return '';
	if (compact === 'notinscope') return 'NOT IN SCOPE';
	if (compact === 'active') return 'ACTIVE';
	if (compact === 'inactive') return 'INACTIVE';
	if (compact === 'expanded') return 'EXPANDED';
	return raw.toUpperCase();
}

function scopeLooksInactive(scopeLabel: string): boolean {
	// NotInScope is "no retail BrokerCheck/IAPD page" (often Schedule A control person),
	// not an inactive/terminated registration — keep it out of the inactive regex.
	const compact = scopeLabel.replace(/[^a-z0-9]+/gi, '');
	if (/^notinscope$/i.test(compact)) return false;
	return /(inactive|terminated|revoked|suspended|withdrawn|barred|expelled|denied|ceased|closed|cancelled|canceled|previouslyregistered|nolongerregistered|notregistered|historical)/i.test(
		compact,
	);
}

/** Firm status tokens that are more specific than a bare INACTIVE bcScope (Timothy-style chip text). */
function specificFirmStatusLabel(firmStatus: unknown): string {
	const raw = String(firmStatus || '').trim();
	if (!raw) return '';
	const compact = raw.replace(/[^a-z0-9]+/gi, '').toLowerCase();
	if (/^(terminated|barred|banned|expelled|revoked|suspended|cancelled|canceled|withdrawn|denied|defunct|dissolved|closed)$/.test(compact)) {
		return raw.replace(/\s+/g, ' ').toUpperCase();
	}
	return '';
}

/**
 * FINRA chip label for firms: prefer BrokerCheck/IA scope (ACTIVE|INACTIVE) so the
 * header matches overview “BrokerCheck: …”. Specific firmStatus (TERMINATED|BARRED|…)
 * is shown as a separate Status fact chip when it differs from the scope.
 */
function firmFinraStatusChipLabel(bcScope: string, _firmStatus: unknown): string {
	return bcScope;
}

type FinraCrdHeaderTag =
	| { kind: 'entity' | 'crd' | 'role'; label: string; title?: string; className: string }
	| { kind: 'scope'; label: string; inactive: boolean; className: string }
	| { kind: 'fact'; label: string; value: string; className: string };

/**
 * Visualizer-style header tags for firm/person CRDs: CRD + FINRA:/SEC: scopes
 * (standalone FINRA/SEC presence chips, FIRM/INDIVIDUAL entity chips, and firm
 * B/IA role chips omitted), plus District/Type/State/Size facts for firms.
 * Type badge above the name already says Person/Firm.
 */
function personIsFinraControlPerson(meta: Record<string, unknown>): boolean {
	if (meta.finraControlPerson === true) return true;
	const reason = String(meta.finraNotInScopeReason || '').trim();
	if (reason) return true;
	if (meta.scheduleAOnly === true) return true;
	return false;
}

function buildFinraCrdHeaderTags(opts: { profileType: ProfileType; crd: string; metadata: Record<string, unknown> | null | undefined }): FinraCrdHeaderTag[] {
	const meta = opts.metadata || {};
	const bcScope = formatFinraScopeLabel(meta.finraBcScope);
	const iaScope = formatFinraScopeLabel(meta.finraIaScope);

	const tags: FinraCrdHeaderTag[] = [];
	// FIRM / INDIVIDUAL entity chips omitted — type badge above the name already says Person/Firm.
	tags.push({
		kind: 'crd',
		label: `CRD ${opts.crd}`,
		className: 'p-crd-tag p-crd-tag--sky',
	});

	// Person + NotInScope (Schedule A / control-person CRD with no retail BrokerCheck page):
	// amber CONTROL PERSON / OWNER ONLY — never rose FINRA: NOT IN SCOPE.
	const personBcNotInScope = opts.profileType === 'person' && bcScope === 'NOT IN SCOPE';
	if (personBcNotInScope && personIsFinraControlPerson(meta)) {
		const reason = String(meta.finraNotInScopeReason || '').trim();
		tags.push({
			kind: 'role',
			label: 'CONTROL PERSON / OWNER ONLY',
			title: reason || 'FINRA CRD is Schedule A / control-person only — no public retail BrokerCheck individual page',
			className: 'p-crd-tag p-crd-tag--amber',
		});
	} else if (personBcNotInScope) {
		// NotInScope without control-person flags: amber (not rose inactive).
		const reason = String(meta.finraNotInScopeReason || '').trim();
		tags.push({
			kind: 'role',
			label: 'FINRA: NOT IN SCOPE',
			title: reason || 'No public BrokerCheck individual registration page for this CRD',
			className: 'p-crd-tag p-crd-tag--amber',
		});
	}

	// Target chrome (U.S. Bancorp Advisors / Timothy Register): FINRA: ACTIVE|INACTIVE|
	// TERMINATED|BARRED + SEC: … Never invent ACTIVE. Bare FINRA presence only for CRD
	// stubs with no BC scope and no IA scope yet (IA-only firms show SEC: … alone).
	// Skip person NotInScope — handled above as control-person / amber chip.
	const firmStatusChip =
		opts.profileType === 'firm' ? firmFinraStatusChipLabel(bcScope, meta.finraFirmStatus)
		: personBcNotInScope ? ''
		: bcScope;
	if (firmStatusChip) {
		const inactive = scopeLooksInactive(firmStatusChip);
		tags.push({
			kind: 'scope',
			label: `FINRA: ${firmStatusChip}`,
			inactive,
			className: inactive ? 'p-crd-tag p-crd-tag--rose' : 'p-crd-tag p-crd-tag--emerald',
		});
	}

	// SEC chip only for real IA scopes (ACTIVE / INACTIVE / EXPANDED) — omit NOT IN SCOPE.
	if (iaScope && iaScope !== 'NOT IN SCOPE') {
		const inactive = scopeLooksInactive(iaScope);
		tags.push({
			kind: 'scope',
			label: `SEC: ${iaScope}`,
			inactive,
			className: inactive ? 'p-crd-tag p-crd-tag--rose' : 'p-crd-tag p-crd-tag--emerald',
		});
	} else if (meta.iaSecNumber != null && String(meta.iaSecNumber).trim()) {
		// Require an IA SEC file number — hasSecData alone is too noisy (BD firms often
		// set regulator=SEC without an AdviserInfo registration).
		tags.push({
			kind: 'role',
			label: 'SEC',
			title: 'SEC IA data on file — AdviserInfo scope not synced yet',
			className: 'p-crd-tag p-crd-tag--emerald',
		});
	}

	// CRD-only stub (no BC/status chip, no IA scope/presence): emerald FINRA presence.
	if (!firmStatusChip && !(iaScope && iaScope !== 'NOT IN SCOPE') && !(meta.iaSecNumber != null && String(meta.iaSecNumber).trim())) {
		tags.push({
			kind: 'role',
			label: 'FINRA',
			title: 'FINRA CRD on file — BrokerCheck scope not synced yet',
			className: 'p-crd-tag p-crd-tag--emerald',
		});
	}

	if (opts.profileType === 'firm') {
		const specificStatus = specificFirmStatusLabel(meta.finraFirmStatus);
		const facts: Array<{ label: string; value: string }> = [
			// When firmStatus is TERMINATED/BARRED/… and differs from bcScope, surface it
			// as Status so FINRA: INACTIVE stays aligned with BrokerCheck overview copy.
			...(specificStatus && specificStatus !== bcScope ?
				[{ label: 'Status', value: specificStatus }]
			:	[]),
			{ label: 'District', value: String(meta.finraDistrict || '').trim() },
			{ label: 'Type', value: String(meta.finraFirmType || '').trim() },
			{ label: 'State', value: String(meta.finraFormedState || '').trim() },
			{ label: 'Size', value: String(meta.finraFirmSize || '').trim() },
		].filter((f) => f.value !== '');
		for (const fact of facts) {
			tags.push({
				kind: 'fact',
				label: fact.label,
				value: fact.value,
				className: 'p-crd-tag p-crd-tag--fact',
			});
		}
	}

	return tags;
}

function finraSecSourceLinks(opts: { profileType: ProfileType; crd: string; iaScope?: unknown }): Array<{ href: string; label: string; className: string }> {
	const crd = encodeURIComponent(opts.crd);
	const sky = 'p-finra-link--sky';
	const emerald = 'p-finra-link--emerald';
	const includeSec = hasValidSecIaScope(opts.iaScope);
	const links: Array<{ href: string; label: string; className: string }> = [];
	if (opts.profileType === 'firm') {
		links.push(
			{
				href: `https://brokercheck.finra.org/firm/summary/${crd}`,
				label: 'FINRA Summary ↗',
				className: sky,
			},
			{
				href: `https://files.brokercheck.finra.org/firm/firm_${crd}.pdf`,
				label: 'FINRA PDF ↗',
				className: sky,
			},
		);
		if (includeSec) {
			links.push({
				href: `https://adviserinfo.sec.gov/firm/summary/${crd}`,
				label: 'SEC AdvisorInfo ↗',
				className: emerald,
			});
		}
		return links;
	}
	// person (and any other actor type that carries an individual CRD)
	links.push(
		{
			href: `https://brokercheck.finra.org/individual/summary/${crd}`,
			label: 'FINRA Summary ↗',
			className: sky,
		},
		{
			href: `https://files.brokercheck.finra.org/individual/individual_${crd}.pdf`,
			label: 'FINRA PDF ↗',
			className: sky,
		},
	);
	if (includeSec) {
		links.push({
			href: `https://adviserinfo.sec.gov/individual/summary/${crd}`,
			label: 'SEC AdvisorInfo ↗',
			className: emerald,
		});
	}
	return links;
}

/** Match linked org names inside occupation text (longest name first). */
function renderClickableOccupation(occupation: string, orgPeers: OccupationOrgPeer[], onJump: (id: string) => void): ReactNode {
	const text = String(occupation || '');
	if (!text) return null;
	if (!orgPeers.length) return text;

	const sorted = [...orgPeers].filter((p) => p.id && p.name && p.name.trim().length >= 3).sort((a, b) => b.name.length - a.name.length);

	type Hit = { start: number; end: number; id: string; label: string };
	const hits: Hit[] = [];
	const lower = text.toLowerCase();
	for (const peer of sorted) {
		const needle = peer.name.toLowerCase();
		let from = 0;
		while (from < lower.length) {
			const idx = lower.indexOf(needle, from);
			if (idx < 0) break;
			const end = idx + peer.name.length;
			const overlaps = hits.some((h) => idx < h.end && end > h.start);
			if (!overlaps) hits.push({ start: idx, end, id: peer.id, label: text.slice(idx, end) });
			from = idx + needle.length;
		}
	}

	if (!hits.length) {
		// No substring match — if a single clear employer peer exists, link the whole string
		if (sorted.length === 1) {
			return (
				<button
					type='button'
					onClick={() => onJump(sorted[0].id)}
					className='p-inline-accent-btn'
					title={`Open ${sorted[0].name}`}>
					{text}
				</button>
			);
		}
		return text;
	}

	hits.sort((a, b) => a.start - b.start);
	const parts: ReactNode[] = [];
	let cursor = 0;
	hits.forEach((hit, i) => {
		if (hit.start > cursor) parts.push(text.slice(cursor, hit.start));
		parts.push(
			<button
				key={`${hit.id}-${hit.start}-${i}`}
				type='button'
				onClick={() => onJump(hit.id)}
				className='p-inline-accent-btn'
				title={`Open ${hit.label}`}>
				{hit.label}
			</button>,
		);
		cursor = hit.end;
	});
	if (cursor < text.length) parts.push(text.slice(cursor));
	return parts;
}

type FamilyRelativePeer = {
	id: string;
	name: string;
	role: string | null;
	/** Peer profile life/operating span (for ASCII year suffixes). */
	startDate?: string | null;
	endDate?: string | null;
	/** Peer gender when known — peer-centric Family / Relatives labels. */
	gender?: 'female' | 'male' | null;
};

type FamilyTreeRow = { kind: 'person'; prefix: string; peer: FamilyRelativePeer; gen: number | null } | { kind: 'label'; prefix: string; text: string };

/** First 4-digit year in a date string, or null. */
function treeYearOf(raw?: string | null): number | null {
	const m = String(raw || '')
		.trim()
		.match(/((?:1[6-9]|20)\d{2})/);
	return m ? Number(m[1]) : null;
}

/** Compact year span for ASCII trees: `1936–`, `2002–2011`, `1962`. */
function ownershipNodeYearLabel(peer: {
	startDate?: string | null;
	endDate?: string | null;
	yearLabel?: string | null;
}): string | null {
	const custom = peer.yearLabel != null ? String(peer.yearLabel).trim() : '';
	if (custom) return custom;
	return formatTreeYearSpan(peer.startDate, peer.endDate);
}

function formatTreeYearSpan(startDate?: string | null, endDate?: string | null): string | null {
	const s = treeYearOf(startDate);
	const e = treeYearOf(endDate);
	if (s != null && e != null) return s === e ? String(s) : `${s}–${e}`;
	if (s != null) return `${s}–`;
	if (e != null) return String(e);
	return null;
}

function peerIsInactive(peer: { startDate?: string | null; endDate?: string | null }): boolean {
	return Boolean(peer.endDate && String(peer.endDate).trim());
}

/** Ended span or role labeled Former… (e.g. Former subsidiary) — Ownership / Group sorts these last. */
function ownershipPeerIsFormer(peer: { startDate?: string | null; endDate?: string | null; role?: string | null }): boolean {
	if (peerIsInactive(peer)) return true;
	return /\bformer\b/i.test(String(peer.role || '').trim());
}

/**
 * Sort key for hierarchy rows: most recent year first.
 * Active (no endDate) sort above ended; among actives later start wins;
 * among ended later end wins; undated last.
 */
function compareTreePeersByRecentYear(
	a: { name: string; startDate?: string | null; endDate?: string | null },
	b: { name: string; startDate?: string | null; endDate?: string | null },
): number {
	const aEnd = treeYearOf(a.endDate);
	const bEnd = treeYearOf(b.endDate);
	const aStart = treeYearOf(a.startDate);
	const bStart = treeYearOf(b.startDate);
	const aActive = aEnd == null;
	const bActive = bEnd == null;
	if (aActive !== bActive) return aActive ? -1 : 1;
	if (aActive && bActive) {
		if (aStart != null && bStart != null && aStart !== bStart) return bStart - aStart;
		if (aStart != null && bStart == null) return -1;
		if (aStart == null && bStart != null) return 1;
		// Same calendar year: later full startDate first (ICE TMC 2018-07 before BondPoint 2018-01).
		const aFull = String(a.startDate || '').trim();
		const bFull = String(b.startDate || '').trim();
		if (aFull && bFull && aFull !== bFull) return bFull.localeCompare(aFull);
	} else {
		if (aEnd != null && bEnd != null && aEnd !== bEnd) return bEnd - aEnd;
		if (aStart != null && bStart != null && aStart !== bStart) return bStart - aStart;
	}
	return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}

/** Ownership / Group: current units first; Former… / ended roles last; then recent-year order. */
function scheduleAShareholderTierRank(role: string | null | undefined): number | null {
	const r = String(role || '').toUpperCase();
	if (!/SCHEDULE_A_SHAREHOLDER/.test(r)) return null;
	if (/75_TO_100|WHOLLY|100/.test(r)) return 0;
	if (/50_TO_75/.test(r)) return 1;
	if (/25_TO_50/.test(r)) return 2;
	if (/10_TO_25/.test(r)) return 3;
	if (/5_TO_10/.test(r)) return 4;
	if (/UNDER_5|LESS_THAN_5/.test(r)) return 5;
	return 6;
}

const GOVERNANCE_HUB_SORT: Record<string, number> = {
	Chair: 0,
	"Lead Independent Director": 1,
	"Board Roster & Interlocks": 2,
	"Technical Committee": 3,
};

function compareOwnershipPeers(
	a: {
		name: string;
		startDate?: string | null;
		endDate?: string | null;
		role?: string | null;
		sortOrder?: number | null;
		groupBucket?: string | null;
	},
	b: {
		name: string;
		startDate?: string | null;
		endDate?: string | null;
		role?: string | null;
		sortOrder?: number | null;
		groupBucket?: string | null;
	},
): number {
	const aSort = a.sortOrder;
	const bSort = b.sortOrder;
	if (aSort != null && bSort != null && aSort !== bSort) return aSort - bSort;
	if (aSort != null && bSort == null) return -1;
	if (bSort != null && aSort == null) return 1;
	const aHub = GOVERNANCE_HUB_SORT[a.name];
	const bHub = GOVERNANCE_HUB_SORT[b.name];
	if (aHub != null && bHub != null && aHub !== bHub) return aHub - bHub;
	if (aHub != null && bHub == null) return -1;
	if (bHub != null && aHub == null) return 1;
	const aFormer = ownershipPeerIsFormer(a);
	const bFormer = ownershipPeerIsFormer(b);
	if (aFormer !== bFormer) return aFormer ? 1 : -1;
	const aTier = scheduleAShareholderTierRank(a.role);
	const bTier = scheduleAShareholderTierRank(b.role);
	if (aTier != null && bTier != null && aTier !== bTier) return aTier - bTier;
	return compareTreePeersByRecentYear(a, b);
}

/** FY-style business-group buckets parsed from owned_by role labels (Emerson, Palantir, similar). */
const OWNERSHIP_SEGMENT_ORDER = [
	'Corporate Venture & Low-Carbon Arms',
	'Strategic Infrastructure & Transition Investments',
	'Strategic Technology & Sensor Arms',
	'Capital Sponsors & Credit Facilities',
	'Board of Managers Governance',
	'Current Controlling Principals',
	'Previous / Exited Controlling & Strategic Shareholders',
	'Listed Operating Apex',
	'Financial Services & Distressed Asset Subsidiaries',
	'Hospitality & Rental Real Estate Subsidiaries',
	'Minority Listed Financial Stakes',
	'Joint Ventures & Associates',
	'Wholly Owned Active Subsidiaries',
	'Wholly Owned & Controlled Operating Platforms',
	'Strategic Real Estate Joint Ventures & Co-Investment Platforms',
	'Affiliated & Sister Platforms',
	'Flagship Owned Properties (Selected)',
	'Divested / Historical Landmark Assets',
	'Active Joint Ventures & Multi-Tier Project SPVs',
	'Sovereign Innovation & Financing Vehicles',
	'Major Canadian Defense & Aerospace Primes',
	'Foreign-Owned Canadian Defense Subsidiaries',
	'UK & European Defense Partners',
	'Energy Lending & Financing Portfolio — E&P Operators',
	'Energy Lending & Financing Portfolio — Midstream & Infrastructure',
	'Energy Lending & Financing Portfolio — Services & Drilling',
	'Energy Lending & Financing Portfolio — Utilities',
	'Defense & Aerospace Suppliers (financed / commercial ties)',
	'Real Estate & Industrial (energy + defense sites)',
	'Tech / Cybersecurity (defense-related)',
	'Law Firms (counsel on energy deals, financing, litigation)',
	'Collections / Secondary Debt',
	'Energy — E&P Operators',
	'Energy — Midstream & Infrastructure',
	'Energy — Services & Drilling',
	'Energy — Utilities',
	'Defense & Aerospace — Oklahoma Defense Consortium',
	'Defense & Aerospace — Major Primes & Contractors',
	'Defense & Aerospace — Installations & Parks',
	'Tech / Cybersecurity / Security',
	'Real Estate',
	'Finance / Banking / Collections',
	'Law Firms',
	'Founders & Historical Lineage',
	'Modern Revival & Key Figures',
	'Foundations, Nonprofits & Religious Institutions',
	'Key Places & Sites',
	'Public Bodies, Security & Research',
	'State-Backed Research & Sovereign AI Anchors',
	'Enterprise IT & Software Conglomerates',
	'Frontier AI & Commerce Platforms',
	'Maple-8 Public Pension & Investment Managers',
	'Insurance Float & Alt-Asset Conglomerates',
	'Universal Public Healthcare Governance',
	'Independent Canadian Sector Peers',
	'YieldCo & Public Infrastructure',
	'State-Owned & Public Estate Developers',
	'Major Acquired Corporate Shells',
	'Publicly Listed Operating Subsidiaries',
	'State-Regulated Utility Arms',
	'Core Operating & Regional Holdings',
	'Project & Country Exploration Subsidiaries',
	'U.S. Government & Intermediate Holdings',
	'Software & Systems',
	'Intelligent Devices',
	'Safety & Productivity',
	'International Operating Subsidiaries',
	'Governance & Board (non-ownership)',
	'Other units',
	'Sponsored Regional Rural Banks',
	'Joint Ventures',
	'Former / Divested',
] as const;

type OwnershipSegment = (typeof OWNERSHIP_SEGMENT_ORDER)[number];

function ownershipSegmentOf(peer: {
	role?: string | null;
	endDate?: string | null;
	groupBucket?: string | null;
}): OwnershipSegment {
	const bucket = String(peer.groupBucket || '').trim();
	if (bucket && (OWNERSHIP_SEGMENT_ORDER as readonly string[]).includes(bucket)) {
		return bucket as OwnershipSegment;
	}
	if (ownershipPeerIsFormer(peer) || /Historical Corporate Lineage/i.test(String(peer.role || ''))) return 'Former / Divested';
	const role = String(peer.role || '');
	if (/Strategic Infrastructure|Transition Investment/i.test(role)) {
		return 'Strategic Infrastructure & Transition Investments';
	}
	if (/Strategic Technology|Sensor Arm|Sensing & Monitoring|Uncrewed|\bUSV\b|Technology & Sensor/i.test(role)) {
		return 'Strategic Technology & Sensor Arms';
	}
	if (/Capital Sponsors? & Credit|Class A Preferred|Line of Equity|RBL\b|Reserve-Based Lending|Private Credit Facility|first-lien reserve|Ultimate Veto/i.test(role)) {
		return 'Capital Sponsors & Credit Facilities';
	}
	if (/Board of Managers|Sponsor-Appointed Managers|Management-Appointed Managers|Major Decisions|supermajority veto/i.test(role)) {
		return 'Board of Managers Governance';
	}
	if (/Current Controlling Principals/i.test(role)) {
		return 'Current Controlling Principals';
	}
	if (/Previous \/ Exited Controlling|Exited Controlling & Strategic Shareholders/i.test(role)) {
		return 'Previous / Exited Controlling & Strategic Shareholders';
	}
	if (/Listed Operating Apex/i.test(role)) {
		return 'Listed Operating Apex';
	}
	if (/Financial Services & Distressed Asset Subsidiaries/i.test(role)) {
		return 'Financial Services & Distressed Asset Subsidiaries';
	}
	if (/Hospitality & Rental Real Estate Subsidiaries/i.test(role)) {
		return 'Hospitality & Rental Real Estate Subsidiaries';
	}
	if (/Minority Listed Financial Stakes/i.test(role)) {
		return 'Minority Listed Financial Stakes';
	}
	if (/Joint Ventures & Associates/i.test(role)) {
		return 'Joint Ventures & Associates';
	}
	if (/Wholly Owned & Controlled Operating Platforms/i.test(role)) {
		return 'Wholly Owned & Controlled Operating Platforms';
	}
	if (/Strategic Real Estate Joint Ventures & Co-Investment Platforms/i.test(role)) {
		return 'Strategic Real Estate Joint Ventures & Co-Investment Platforms';
	}
	if (/Affiliated & Sister Platforms/i.test(role)) {
		return 'Affiliated & Sister Platforms';
	}
	if (/Flagship Owned Properties \(Selected\)|Flagship Owned Properties/i.test(role)) {
		return 'Flagship Owned Properties (Selected)';
	}
	if (/Divested \/ Historical Landmark Assets|Historical Landmark Assets/i.test(role)) {
		return 'Divested / Historical Landmark Assets';
	}
	if (/Wholly Owned Active Subsidiaries/i.test(role)) {
		return 'Wholly Owned Active Subsidiaries';
	}
	if (/Active Joint Ventures & Multi-Tier Project SPVs|Multi-Tier Project SPVs/i.test(role)) {
		return 'Active Joint Ventures & Multi-Tier Project SPVs';
	}
	if (/Sovereign Innovation & Financing Vehicles/i.test(role)) {
		return 'Sovereign Innovation & Financing Vehicles';
	}
	if (/Major Canadian Defense & Aerospace Primes/i.test(role)) {
		return 'Major Canadian Defense & Aerospace Primes';
	}
	if (/Foreign-Owned Canadian Defense Subsidiaries/i.test(role)) {
		return 'Foreign-Owned Canadian Defense Subsidiaries';
	}
	if (/UK & European Defense Partners/i.test(role)) {
		return 'UK & European Defense Partners';
	}
	if (/Energy Lending & Financing Portfolio — E&P Operators/i.test(role)) {
		return 'Energy Lending & Financing Portfolio — E&P Operators';
	}
	if (/Energy Lending & Financing Portfolio — Midstream & Infrastructure/i.test(role)) {
		return 'Energy Lending & Financing Portfolio — Midstream & Infrastructure';
	}
	if (/Energy Lending & Financing Portfolio — Services & Drilling/i.test(role)) {
		return 'Energy Lending & Financing Portfolio — Services & Drilling';
	}
	if (/Energy Lending & Financing Portfolio — Utilities/i.test(role)) {
		return 'Energy Lending & Financing Portfolio — Utilities';
	}
	if (/Defense & Aerospace Suppliers \(financed \/ commercial ties\)/i.test(role)) {
		return 'Defense & Aerospace Suppliers (financed / commercial ties)';
	}
	if (/Real Estate & Industrial \(energy \+ defense sites\)/i.test(role)) {
		return 'Real Estate & Industrial (energy + defense sites)';
	}
	if (/Tech \/ Cybersecurity \(defense-related\)/i.test(role)) {
		return 'Tech / Cybersecurity (defense-related)';
	}
	if (/Law Firms \(counsel on energy deals, financing, litigation\)/i.test(role)) {
		return 'Law Firms (counsel on energy deals, financing, litigation)';
	}
	if (/Collections \/ Secondary Debt/i.test(role)) {
		return 'Collections / Secondary Debt';
	}
	if (/Energy — E&P Operators/i.test(role)) {
		return 'Energy — E&P Operators';
	}
	if (/Energy — Midstream & Infrastructure/i.test(role)) {
		return 'Energy — Midstream & Infrastructure';
	}
	if (/Energy — Services & Drilling/i.test(role)) {
		return 'Energy — Services & Drilling';
	}
	if (/Energy — Utilities/i.test(role)) {
		return 'Energy — Utilities';
	}
	if (/Defense & Aerospace — Oklahoma Defense Consortium/i.test(role)) {
		return 'Defense & Aerospace — Oklahoma Defense Consortium';
	}
	if (/Defense & Aerospace — Major Primes & Contractors/i.test(role)) {
		return 'Defense & Aerospace — Major Primes & Contractors';
	}
	if (/Defense & Aerospace — Installations & Parks/i.test(role)) {
		return 'Defense & Aerospace — Installations & Parks';
	}
	if (/Tech \/ Cybersecurity \/ Security/i.test(role)) {
		return 'Tech / Cybersecurity / Security';
	}
	if (/Real Estate/i.test(role)) {
		return 'Real Estate';
	}
	if (/Finance \/ Banking \/ Collections/i.test(role)) {
		return 'Finance / Banking / Collections';
	}
	if (/Law Firms/i.test(role)) {
		return 'Law Firms';
	}
	if (/Founders & Historical Lineage/i.test(role)) {
		return 'Founders & Historical Lineage';
	}
	if (/Modern Revival & Key Figures/i.test(role)) {
		return 'Modern Revival & Key Figures';
	}
	if (/Foundations, Nonprofits & Religious Institutions/i.test(role)) {
		return 'Foundations, Nonprofits & Religious Institutions';
	}
	if (/Key Places & Sites/i.test(role)) {
		return 'Key Places & Sites';
	}
	if (/Public Bodies, Security & Research/i.test(role)) {
		return 'Public Bodies, Security & Research';
	}
	if (/State-Backed Research & Sovereign AI Anchors/i.test(role)) {
		return 'State-Backed Research & Sovereign AI Anchors';
	}
	if (/Enterprise IT & Software Conglomerates/i.test(role)) {
		return 'Enterprise IT & Software Conglomerates';
	}
	if (/Frontier AI & Commerce Platforms/i.test(role)) {
		return 'Frontier AI & Commerce Platforms';
	}
	if (/Maple-8 Public Pension & Investment Managers/i.test(role)) {
		return 'Maple-8 Public Pension & Investment Managers';
	}
	if (/Insurance Float & Alt-Asset Conglomerates/i.test(role)) {
		return 'Insurance Float & Alt-Asset Conglomerates';
	}
	if (/Universal Public Healthcare Governance/i.test(role)) {
		return 'Universal Public Healthcare Governance';
	}
	if (/Independent Canadian Sector Peers/i.test(role)) {
		return 'Independent Canadian Sector Peers';
	}
	if (/Sponsored Regional Rural Banks|\bRRB\b|Grameena Bank/i.test(role)) {
		return 'Sponsored Regional Rural Banks';
	}
	if (/\bjoint\s*ventures?\b|\bJV\b|50\/50/i.test(role)) return 'Joint Ventures';
	if (
		/Corporate Venture|Low-Carbon|\bCVC\b|Ventures|New Energies|Technology Ventures|bp ventures|bp pulse|Lightsource|EMTEC|Low Carbon (Solutions|Technologies)|TotalEnergies On|startup accelerator/i.test(
			role,
		)
	) {
		return 'Corporate Venture & Low-Carbon Arms';
	}
	if (/YieldCo|Public Infrastructure Affiliate|clean energy infrastructure LP/i.test(role)) {
		return 'YieldCo & Public Infrastructure';
	}
	if (/State-Owned|Public Estate Developer|Government of India|\bGoI\b|Promoter Equity|74\.76%|Welsh Ministers-owned|community.?social-enterprise project SPV|utility-scale public estate|Czech (State|Ministry)|Ministry of Finance|state enterprise|PRISKO|majority state-owned|~69\.8%|controlling shareholder.*Ministry|ÖBAG|OBAG|statutory majority|Republic of Austria|provincial (utility|state)|Bundesländer|Landesholding|NÖ Holding|NO Holding|Wiener Stadtwerke|Province of (Lower Austria|Upper Austria|Tyrol|Styria)|City of Vienna|Grand Duchy|Luxembourg (State|Public Block|Municipal)|SNCI|Spuerkeess|BCEE|POST Luxembourg|inter-municipal|China Southern Power Grid|Federal Republic of Germany|Baden-Württemberg|NECKARPRI|OEW|KfW|Stadtwerke|municipal utility|Zweckverband|Free and Hanseatic City|99\.12%|state-aid nationali|French State|Agence des participations|\\bAPE\\b|Caisse des Dépôts|Caisse des Depots|\\bCDC\\b|Bpifrance|CNP Assurances|\\bCEA\\b|renationali|Florange|100% State|state-owned nuclear|Électricité de France|Electricite de France|SEPI|Spanish State|Sociedad Estatal de Participaciones|Redeia|Red Eléctrica|Red Electrica|Enagás statutory|5% (private|ownership)|golden.?share|statutory (anchor|ceiling)|20% state|Parpública|Parpublica|Portuguese State|China Three Gorges|State Grid|Sonangol|\\bOQ\\b|Mazoon|25% voting|state concession|Redes Energéticas|Energias de Portugal|HCAP|Hellenic Republic|Hellenic Corporation of Assets|HRADF|ADMIE|IPTO|DESFA|\\bPPC\\b|Public Power Corporation|Growthfund|35\\.30%|31\\.18%|Romanian (State|Ministry)|Ministry of Energy|General Secretariat|\\bSGG\\b|GEO 109|Fondul Proprietatea|70\.01%|80\.06%|82\.49%|58\.51%|58\.69%|49\.79%|ANRMPSG|\\bANRM\\b|State of Georgia|Ministry of Economy and Sustainable Development|\\bMoESD\\b|\\bGOGC\\b|\\bGSE\\b|\\bGGTC\\b|\\bESCO\\b|Engurhesi|Georgian (State|Oil and Gas)|100% State|Republic of Bulgaria|Bulgarian Ministry of Energy|\\bBEH\\b|Bulgarian Energy Holding|Kozloduy|Bulgartransgaz|\\bNEK\\b|100% State|Holding Maritsa Iztok|Royal Government of Bhutan|\\bRGoB\\b|\\bDHI\\b|Druk Holding|\\bDGPC\\b|\\bBPC\\b|Ministry of Finance|100% State|sovereign (holding|commercial)|Kingdom of Bhutan|Kingdom of Norway|Norwegian (State|Ministry)|Ministry of Trade, Industry and Fisheries|Ministry of Energy|Petoro|SDFI|Statsforetak|\bSF\b|Statkraft|Statnett|Gassco|Folketrygdfondet|Hjemfallsrett|Sodir|Norwegian Offshore Directorate|100% State|67\.0%|municipal (utility|power)|City of Oslo|Regional Health Authority|\bRHF\b|Crown Corporation|Provincial Crown|Government of (Quebec|Ontario|British Columbia|Manitoba|Alberta|Saskatchewan)|Hydro-Québec|Hydro-Quebec|BC Hydro|Ontario Power Generation|\bOPG\b|Trans Mountain|\bCDEV\b|Canada Development Investment|Canada Energy Regulator|\bCER\b|100% Provincial|47\.1%|Maple-8|CPP Investments|\bCDPQ\b|\bOMERS\b|\bOTPP\b|\bHOOPP\b|\bPSP\b|\bAIMCo\b|\bBCI\b|Pemex|Petróleos Mexicanos|Petroleos Mexicanos|\bCFE\b|Comisión Federal de Electricidad|Comision Federal de Electricidad|LitioMx|Litio para México|Empresas Públicas del Estado|Empresa Pública del Estado|\bSENER\b|National Energy Commission|\bCNE\b|\bSECIHTI\b|\bCONAHCYT\b|\bIMSS\b|\bISSSTE\b|IMSS-Bienestar|Mexican Federal Government|Ministry of Energy|Secretaría de Energía|100% State|constitutional (hydrocarbon|state)|Public State Enterprise|Falkland Islands Government|\bFIG\b|British Overseas Territory|UK Crown|British Forces South Atlantic|\bBFSAI\b|Department of Mineral Resources|Stewart B\. McKinney|National Wildlife Refuge|U\.S\. Fish and Wildlife|United States Fish and Wildlife|U\.S\. Coast Guard|United States Coast Guard|U\.S\. Army Corps|Army Corps of Engineers|\bUSACE\b|\bUSFWS\b|\bUSCG\b|Oklahoma Board of Career|Oklahoma Department of Career|\bODCTE\b|CareerTech|technology center district|public technology center|Board of Education|ad valorem|local district voters|Perkins|Oklahoma State Department of Education|\bOSDE\b|Oklahoma Board of Nursing|Construction Industries Board|Board of Cosmetology/i.test(role)) {
		return 'State-Owned & Public Estate Developers';
	}
	if (/Major Acquired|\bAcquired Corporate Shell\b|\b[Aa]cq\.?\b|\bacquired\b|\bmerged\b|M&A shell|Bolt-Ons?/i.test(role)) {
		return 'Major Acquired Corporate Shells';
	}
	if (/Publicly Listed Operating Subsidiary|ADX:|listed (flagship|operating|industrial)|Bursa Malaysia|QSE:/i.test(role)) {
		return 'Publicly Listed Operating Subsidiaries';
	}
	if (/State-Regulated Utility|rate-regulated electric|PUC-approved|rate base/i.test(role)) {
		return 'State-Regulated Utility Arms';
	}
	if (
		/Core Operating|Regional Holding|Principal (domestic|U\.?S\.)|functional operating|E&P (unit|operating)|midstream|refining arm|trading arm|debt-issuing subsidiary/i.test(
			role,
		)
	) {
		return 'Core Operating & Regional Holdings';
	}
	if (/U\.?S\.?\s*Government|Intermediate Holdings?|Defense\s*&\s*Intelligence|Cleared support|holding (company|entity|co\.?)/i.test(role)) {
		return 'U.S. Government & Intermediate Holdings';
	}
	if (/Software\s*&\s*Systems/i.test(role)) return 'Software & Systems';
	if (/Intelligent\s*Devices/i.test(role)) return 'Intelligent Devices';
	if (/Safety\s*&\s*Productivity/i.test(role)) return 'Safety & Productivity';
	if (/Project & Country|Exploration Subsidiar|claim-holding SPV|country-level exploration/i.test(role)) {
		return 'Project & Country Exploration Subsidiaries';
	}
	if (/International Operating|operating subsidiary/i.test(role)) return 'International Operating Subsidiaries';
	if (/GOVERNANCE_HUB|Governance & Board \(non-ownership\)/i.test(role)) {
		return 'Governance & Board (non-ownership)';
	}
	return 'Other units';
}

const FAMILY_ROLE_GEN_RE = /^(\d+)(?:st|nd|rd|th)\s+Generation\s*[·•\-–—]\s*(.+)$/i;

function parseFamilyRelativeRole(role: string | null | undefined): { generation: number | null; branch: string } {
	const raw = String(role || '').trim();
	if (!raw) return { generation: null, branch: '' };
	const m = raw.match(FAMILY_ROLE_GEN_RE);
	if (!m) return { generation: null, branch: raw };
	return { generation: Number(m[1]), branch: m[2].trim() };
}

/** Kinship bucket for ASCII grouping when dynasty generation labels are sparse. */
type FamilyKinshipGroup =
	| 'spouse'
	| 'parent'
	| 'child'
	| 'sibling'
	| 'grandparent'
	| 'great_grandparent'
	| 'grandchild'
	| 'uncle_aunt'
	| 'great_uncle_aunt'
	| 'nephew_niece'
	| 'cousin'
	| 'in_law'
	| 'generation'
	| 'other';

const FAMILY_KINSHIP_ORDER: FamilyKinshipGroup[] = [
	'spouse',
	'parent',
	'grandparent',
	'great_grandparent',
	'child',
	'grandchild',
	'sibling',
	'uncle_aunt',
	'great_uncle_aunt',
	'nephew_niece',
	'cousin',
	'in_law',
	'generation',
	'other',
];

const FAMILY_KINSHIP_LABEL: Record<FamilyKinshipGroup, string> = {
	spouse: 'Spouse',
	parent: 'Parents',
	grandparent: 'Grandparents',
	great_grandparent: 'Great-grandparents',
	child: 'Children',
	grandchild: 'Grandchildren',
	sibling: 'Siblings',
	uncle_aunt: 'Uncles / Aunts',
	great_uncle_aunt: 'Great-uncles / Aunts',
	nephew_niece: 'Nephews / Nieces',
	cousin: 'Cousins',
	in_law: 'In-laws',
	generation: 'Lineage / branch',
	other: 'Other relatives',
};

function roleMentionsPeer(role: string, peerName: string | null | undefined): boolean {
	const peer = String(peerName || '').trim();
	if (!peer) return false;
	const r = role.toLowerCase();
	const full = peer.toLowerCase();
	if (r.includes(full)) return true;
	// Match first+last when middle names differ (e.g. role has "Laura (Lynn) McGee", peer "Laura E. McGee").
	const parts = full.split(/\s+/).filter((p) => p.length > 1 && !/^[a-z]\.?$/i.test(p));
	if (parts.length >= 2) {
		const first = parts[0];
		const last = parts[parts.length - 1];
		if (r.includes(first) && r.includes(last)) return true;
	}
	return false;
}

/**
 * Classify peer into a kinship bucket for ASCII grouping.
 * Links usually name the peer's relation to the subject ("father of …", "Great-uncle of Timothy").
 * Subject-of-peer phrasing ("Son of Laura") is inverted.
 */
function classifyFamilyKinship(role: string | null | undefined, peerName?: string | null): FamilyKinshipGroup {
	const raw = String(role || '')
		.trim()
		.replace(/\s*\(user-confirmed\)\s*$/i, '')
		.trim();
	if (!raw) return 'other';
	// Dynasty "Nth Generation · Branch" labels win only when no kinship phrase is present.
	// Otherwise e.g. a grandfather kept under a Gen·Branch role would hide under Lineage.
	const genOnly = FAMILY_ROLE_GEN_RE.test(raw);
	const r = raw.toLowerCase();
	const aboutPeer = roleMentionsPeer(raw, peerName);
	if (
		genOnly &&
		!/\b(?:grand(?:father|mother|parent|son|daughter|child)|father|mother|parent|son|daughter|child|spouse|wife|husband|uncle|aunt|nephew|niece|cousin|sibling|brother|sister)\b/i.test(
			raw,
		)
	) {
		return 'generation';
	}

	if (/\bspouses?\b|\bwife\b|\bhusband\b|\bmarried\b|\b(?:spouse|husband|wife)_of\b/.test(r)) return 'spouse';

	// Peer-is-X-of-subject.
	if (/^(?:adoptive\s+|step\s+)?great[- ]?grand(?:father|mother|parent)s?\s+of\b/i.test(raw)) {
		return 'great_grandparent';
	}
	if (/^(?:adoptive\s+|step\s+)?(?:maternal\s+|paternal\s+)?grand(?:father|mother|parent)s?\s+of\b/i.test(raw)) {
		return 'grandparent';
	}
	if (/^(?:adoptive\s+|step\s+)?(?:birth\s+)?(?:father|mother|parent)s?\s+of\b/i.test(raw)) {
		return 'parent';
	}
	if (/^(?:great[- ]?)?(?:uncle|aunt)s?\s+of\b/i.test(raw)) {
		return /great/i.test(raw) ? 'great_uncle_aunt' : 'uncle_aunt';
	}

	// Subject-is-X-of-peer → invert (role mentions the peer, or classic "Son of …").
	if (aboutPeer || /^(?:great[- ]?)?(?:son|daughter|child|nephew|niece|grandson|granddaughter|grandchild)\s+of\b/i.test(raw)) {
		if (/^(?:great[- ]?)?grand(?:son|daughter|child)\s+of\b/i.test(raw)) {
			return /great/i.test(raw) ? 'great_grandparent' : 'grandparent';
		}
		if (/^(?:son|daughter|child)\s+of\b/i.test(raw)) return 'parent';
		if (/^(?:great[- ]?)?(?:nephew|niece)\s+of\b/i.test(raw)) {
			return /great/i.test(raw) ? 'great_uncle_aunt' : 'uncle_aunt';
		}
		if (/^cousins?\s+of\b/i.test(raw)) return 'cousin';
	}

	if (/great[- ]?grand(?:father|mother|parent)/i.test(r)) return 'great_grandparent';
	if (/\bgrandparents?\b|\bgrandfather\b|\bgrandmother\b|\bgrandpa\b|\bgrandma\b/.test(r)) return 'grandparent';
	if (/\bparents?\b|\bfather\b|\bmother\b|\bdad\b|\bmom\b|\badoptive\s+(?:father|mother|parent)\b/.test(r)) {
		return 'parent';
	}
	if (/\bgrandchildren\b|\bgrandson\b|\bgranddaughter\b/.test(r)) return 'grandchild';
	if (/\b(sons?|daughters?|children|child)\b/.test(r)) return 'child';
	if (/\bsiblings?\b|\bbrothers?\b|\bsisters?\b/.test(r)) return 'sibling';
	if (/\bgreat[- ]?uncles?\b|\bgreat[- ]?aunts?\b/.test(r)) return 'great_uncle_aunt';
	if (/\buncles?\b|\baunts?\b/.test(r)) return 'uncle_aunt';
	if (/\bnephews?\b|\bnieces?\b/.test(r)) return 'nephew_niece';
	if (/\bcousins?\b/.test(r)) return 'cousin';
	if (/\bin[- ]laws?\b|\bfather[- ]in[- ]law\b|\bmother[- ]in[- ]law\b|\bson[- ]in[- ]law\b|\bdaughter[- ]in[- ]law\b/.test(r)) {
		return 'in_law';
	}
	return 'other';
}

function compareFamilyNames(a: string, b: string): number {
	return a.localeCompare(b, undefined, { sensitivity: 'base' });
}

/** Always-on ASCII family tree. Dynasty gen·branch layout when enough labels exist; otherwise kinship groups. */
function buildFamilyRelativeTreeRows(peers: FamilyRelativePeer[]): FamilyTreeRow[] | null {
	if (peers.length === 0) return null;

	const parsed = peers.map((peer) => {
		const { generation, branch } = parseFamilyRelativeRole(peer.role);
		return { peer, generation, branch, kinship: classifyFamilyKinship(peer.role, peer.name) };
	});
	const withGen = parsed.filter((p) => p.generation != null);

	/** Flat/grouped ASCII when dynasty structure is thin (< 2 generation labels). */
	const buildKinshipAsciiRows = (): FamilyTreeRow[] => {
		const rows: FamilyTreeRow[] = [];
		const byName = (a: (typeof parsed)[number], b: (typeof parsed)[number]) => compareFamilyNames(a.peer.name, b.peer.name);
		const groups = FAMILY_KINSHIP_ORDER.map((g) => ({
			g,
			items: parsed.filter((p) => p.kinship === g).sort(byName),
		})).filter((x) => x.items.length > 0);

		const multiGroup = groups.length > 1;
		groups.forEach((group, gi) => {
			const groupLast = gi === groups.length - 1;
			if (multiGroup) {
				rows.push({
					kind: 'label',
					prefix: groupLast ? '└── ' : '├── ',
					text: FAMILY_KINSHIP_LABEL[group.g],
				});
			}
			const rail =
				multiGroup ?
					groupLast ? '    '
					:	'│   '
				:	'';
			group.items.forEach((item, ii) => {
				const last = ii === group.items.length - 1;
				rows.push({
					kind: 'person',
					prefix: `${rail}${last ? '└── ' : '├── '}`,
					peer: item.peer,
					gen: item.generation,
				});
			});
		});
		return rows;
	};

	if (withGen.length < 2) {
		return buildKinshipAsciiRows();
	}

	const byName = (a: (typeof parsed)[number], b: (typeof parsed)[number]) => compareFamilyNames(a.peer.name, b.peer.name);
	const gen1 = parsed.filter((p) => p.generation === 1).sort(byName);
	const gen2 = parsed.filter((p) => p.generation === 2).sort(byName);
	const gen3 = parsed.filter((p) => p.generation === 3).sort(byName);
	const deeper = parsed.filter((p) => (p.generation ?? 0) >= 4);

	const branchOrder: string[] = [];
	for (const g of gen3) {
		if (g.branch && !branchOrder.includes(g.branch)) branchOrder.push(g.branch);
	}
	for (const g of deeper) {
		if (g.branch && !branchOrder.includes(g.branch)) branchOrder.push(g.branch);
	}

	const rows: FamilyTreeRow[] = [];
	const pushPerson = (prefix: string, item: (typeof parsed)[number]) => {
		rows.push({ kind: 'person', prefix, peer: item.peer, gen: item.generation });
	};
	const pushLabel = (prefix: string, text: string) => {
		rows.push({ kind: 'label', prefix, text });
	};

	const branchBodies = (branch: string) => {
		const g4 = deeper.filter((p) => p.generation === 4 && p.branch === branch).sort(byName);
		const g5 = deeper.filter((p) => (p.generation ?? 0) >= 5 && p.branch === branch).sort(byName);
		return { g4, g5 };
	};

	const renderBranch = (branch: string, rail: string, isLastBranch: boolean) => {
		const head = gen3.find((p) => p.branch === branch) || null;
		const { g4, g5 } = branchBodies(branch);
		const branchTee = isLastBranch ? '└── ' : '├── ';
		const branchRail = `${rail}${isLastBranch ? '    ' : '│   '}`;

		if (head) {
			pushPerson(`${rail}${branchTee}`, head);
		} else {
			pushLabel(`${rail}${branchTee}`, branch || 'Other');
		}

		const hasG4 = g4.length > 0;
		const hasG5 = g5.length > 0;
		if (hasG4) {
			const g4Last = !hasG5;
			pushLabel(`${branchRail}${g4Last ? '└── ' : '├── '}`, 'Gen 4');
			const g4Rail = `${branchRail}${g4Last ? '    ' : '│   '}`;
			g4.forEach((p, i) => {
				const last = i === g4.length - 1;
				pushPerson(`${g4Rail}${last ? '└── ' : '├── '}`, p);
			});
		}
		if (hasG5) {
			pushLabel(`${branchRail}└── `, `Gen ${Math.min(...g5.map((p) => p.generation || 5))}`);
			const g5Rail = `${branchRail}    `;
			g5.forEach((p, i) => {
				const last = i === g5.length - 1;
				pushPerson(`${g5Rail}${last ? '└── ' : '├── '}`, p);
			});
		}
	};

	const renderBranchesUnder = (rail: string) => {
		if (branchOrder.length === 0) return;
		branchOrder.forEach((branch, i) => {
			renderBranch(branch, rail, i === branchOrder.length - 1);
		});
	};

	// Prefer Gen1 → Gen2 → branches when those links exist.
	// Tee marks are among siblings only; descendants nest under the last sibling’s rail.
	if (gen1.length > 0) {
		gen1.forEach((g1, gi) => {
			const g1Last = gi === gen1.length - 1;
			pushPerson(`${g1Last ? '└── ' : '├── '}`, g1);
			const g1Rail = g1Last ? '    ' : '│   ';
			if (!g1Last) return;
			if (gen2.length > 0) {
				gen2.forEach((g2, g2i) => {
					const g2Last = g2i === gen2.length - 1;
					pushPerson(`${g1Rail}${g2Last ? '└── ' : '├── '}`, g2);
					if (g2Last) renderBranchesUnder(`${g1Rail}${g2Last ? '    ' : '│   '}`);
				});
			} else {
				renderBranchesUnder(g1Rail);
			}
		});
	} else if (gen2.length > 0) {
		gen2.forEach((g2, g2i) => {
			const g2Last = g2i === gen2.length - 1;
			pushPerson(`${g2Last ? '└── ' : '├── '}`, g2);
			if (g2Last) renderBranchesUnder(g2Last ? '    ' : '│   ');
		});
	} else {
		renderBranchesUnder('');
	}

	// Orphans: generation labeled but unmatched branch, or no generation.
	const placed = new Set(rows.filter((r): r is Extract<FamilyTreeRow, { kind: 'person' }> => r.kind === 'person').map((r) => r.peer.id));
	const orphans = parsed.filter((p) => !placed.has(p.peer.id)).sort(byName);
	if (orphans.length > 0) {
		const needHeader = rows.length > 0;
		if (needHeader) pushLabel('├── ', 'Other relatives');
		orphans.forEach((p, i) => {
			const last = i === orphans.length - 1;
			const rail = needHeader ? '│   ' : '';
			pushPerson(`${rail}${last ? '└── ' : '├── '}`, p);
		});
	}

	return rows.length > 0 ? rows : null;
}

function FamilyRelativesTree({
	peers,
	onJump,
	subject,
}: {
	peers: FamilyRelativePeer[];
	onJump: (id: string) => void;
	/** Optional subject root so life years (incl. ended/disabled) show above the tree. */
	subject?: { id: string; name: string; startDate?: string | null; endDate?: string | null } | null;
}): ReactNode {
	const rows = buildFamilyRelativeTreeRows(peers);
	if (!rows) {
		return (
			<div className='p-tree-flat'>
				{peers.map((peer) => (
					<span key={peer.id} className='p-tree-flat__item'>
						<button type='button' onClick={() => onJump(peer.id)} className='p-tree-flat__btn'>
							{peer.name}
						</button>
						{peer.role ?
							<span className='p-tree-flat__role'>({formatFamilyPeerRoleLabel(peer.role, peer.name, peer.gender) || peer.role})</span>
						:	null}
					</span>
				))}
			</div>
		);
	}

	const subjectYears = subject ? formatTreeYearSpan(subject.startDate, subject.endDate) : null;
	const subjectInactive = subject ? peerIsInactive(subject) : false;

	return (
		<div className='p-tree-box p-tree-box--family'>
			{subject ?
				<div className={`p-tree-box__head ${subjectInactive ? 'p-tree-box__head--inactive' : ''}`.trim()}>
					<span className={`p-tree-box__subject ${subjectInactive ? 'p-tree-box__subject--inactive' : ''}`.trim()}>{subject.name}</span>
					{subjectYears ?
						<span className={`p-tree-box__years ${subjectInactive ? 'p-tree-box__years--inactive' : ''}`.trim()}>{subjectYears}</span>
					:	null}
				</div>
			:	null}
			{rows.map((row, i) => {
				if (row.kind === 'label') {
					return (
						<div key={`lbl-${i}`} className='p-tree-box__row p-tree-box__row--label'>
							<span className='p-tree-box__guide'>{row.prefix}</span>
							<span className='p-tree-box__node'>{row.text}</span>
						</div>
					);
				}
				const kinshipRole = formatFamilyPeerRoleLabel(row.peer.role, row.peer.name, row.peer.gender);
				const shortRole = row.gen != null ? `Gen ${row.gen}${row.peer.role && row.gen <= 3 ? ` · ${parseFamilyRelativeRole(row.peer.role).branch}` : ''}` : kinshipRole;
				const years = formatTreeYearSpan(row.peer.startDate, row.peer.endDate);
				const inactive = peerIsInactive(row.peer);
				return (
					<div key={row.peer.id} className={`p-tree-box__row ${inactive ? 'p-tree-box__row--inactive' : ''}`.trim()}>
						<span className='p-tree-box__guide'>{row.prefix}</span>
						<div className='p-tree-box__node'>
							<button
								type='button'
								onClick={() => onJump(row.peer.id)}
								className={`p-tree-box__btn ${inactive ? 'p-tree-box__btn--inactive' : ''}`.trim()}>
								{row.peer.name}
							</button>
							{years ?
								<span className={`p-tree-box__years ${inactive ? 'p-tree-box__years--inactive' : ''}`.trim()}>{`  ${years}`}</span>
							:	null}
							{shortRole ?
								<span className={`p-tree-box__role ${inactive ? 'p-tree-box__role--inactive' : ''}`.trim()}>{`  [${shortRole}]`}</span>
							:	null}
						</div>
					</div>
				);
			})}
		</div>
	);
}

function soleBridgeCrdBit(crd: string | null | undefined): string {
	const v = String(crd || '').trim();
	return v ? ` (CRD #${v})` : '';
}

/** ASCII Ownership / Group CRD chip companion. */
function ownershipCrdBit(crd: string | null | undefined): string {
	const v = String(crd || '').trim();
	return v ? ` (CRD #${v})` : '';
}

/** Sky CRD pill for Ownership / Group tree rows. */
function OwnershipCrdTag({ crd }: { crd: string | null | undefined }) {
	const v = String(crd || '').trim();
	if (!v) return null;
	return (
		<span className='p-crd-tag p-crd-tag--sky p-tree-box__own-crd' title={`FINRA CRD #${v}`}>
			CRD {v}
		</span>
	);
}

function soleBridgeViaLabel(via: SoleFirmBridge['viaRelationTypes'] | undefined): string {
	const parts = (via || []).map((v) =>
		v === 'registered_at' ? 'Registered' : v === 'employed_by' ? 'Employed' : v,
	);
	return parts.length ? parts.join(' · ') : 'Career Overlap';
}

function soleBridgeTenureLabel(b: SoleFirmBridge): string {
	const from = String(b.validFrom || '').trim();
	const to = String(b.validTo || '').trim();
	if (from && to) return `${from}–${to}`;
	if (from) return `${from}–present`;
	if (to) return `through ${to}`;
	return '';
}

const SOLE_BRIDGE_VISIBLE_DEFAULT = 3;

/** Plaintext Rep & Officer Bridges for clipboard dossier copies (origin → person → target). */
function formatSoleBridgeAscii(
	bridges: SoleFirmBridge[],
	focus: 'firm' | 'person',
	focusFirmId?: string,
): string {
	if (!bridges.length) return '';
	const n = bridges.length;
	const lines: string[] = [
		`Rep & Officer Bridges (${n}) · Career overlap only — not corporate ownership`,
	];
	if (focus === 'person') {
		bridges.forEach((b) => {
			const tenure = soleBridgeTenureLabel(b);
			lines.push(
				`${b.firmA.name}${soleBridgeCrdBit(b.firmA.crd)} ─── ${b.person.name}${soleBridgeCrdBit(b.person.crd)} ───► ${b.firmB.name}${soleBridgeCrdBit(b.firmB.crd)}`,
			);
			lines.push(
				`     [Sole Bridge · ${soleBridgeViaLabel(b.viaRelationTypes)}${tenure ? ` · ${tenure}` : ''}]`,
			);
		});
		return lines.join('\n');
	}
	bridges.forEach((b) => {
		const origin =
			focusFirmId && b.firmA.id === focusFirmId ? b.firmA
			: focusFirmId && b.firmB.id === focusFirmId ? b.firmB
			: b.firmA;
		const other = origin.id === b.firmA.id ? b.firmB : b.firmA;
		const tenure = soleBridgeTenureLabel(b);
		lines.push(`${origin.name}${soleBridgeCrdBit(origin.crd)} · Current`);
		lines.push(
			`  └─── ${b.person.name}${soleBridgeCrdBit(b.person.crd)} ───► ${other.name}${soleBridgeCrdBit(other.crd)}`,
		);
		lines.push(
			`       [Sole Bridge · ${soleBridgeViaLabel(b.viaRelationTypes)}${tenure ? ` · ${tenure}` : ''}]`,
		);
	});
	return lines.join('\n');
}

function sharedOfficerCrdBit(crd: string | null | undefined): string {
	const v = String(crd || '').trim();
	return v ? ` (CRD #${v})` : '';
}

/** Append Shared Regulatory Officers overlay to Ownership / Group ASCII. */
function formatSharedRegulatoryOverlayAscii(officers: SharedRegulatoryOfficer[], asOnlyBranch: boolean): string {
	if (!officers.length) return '';
	const lines: string[] = [];
	const overlayBranch = asOnlyBranch ? '└── ' : '├── ';
	lines.push(`${overlayBranch}Shared Regulatory & Compliance Officers · Service overlay (Non-equity)`);
	officers.forEach((o, i) => {
		const last = i === officers.length - 1;
		const branch = last ? '└── ' : '├── ';
		const hub = `[Shared Hub: ${o.sharedFirmDegree} Active firms in current dataset]`;
		lines.push(
			`    ${branch}[${o.roleSummary}] ${o.person.name}${sharedOfficerCrdBit(o.person.crd)} · ${o.roleSummary} · 0% Equity ${hub}`,
		);
	});
	return lines.join('\n');
}

function ownershipBridgeCrdBit(crd: string | null | undefined): string {
	const v = String(crd || '').trim();
	return v ? ` (CRD #${v})` : '';
}

/** interlock vs sequential lineage vs inactive/merged predecessor. */
function ownershipBridgeKindLabel(b: OwnershipBridgePerson): string {
	if (b.bridgeKind === 'sequential_lineage') return 'lineage';
	if (b.targetIsLegacy) return 'legacy lineage';
	return 'interlock';
}

/** Compact ISO tenure for PERSON BRIDGE rows (keeps day/month when present). */
function formatBridgeTenure(startDate?: string | null, endDate?: string | null): string | null {
	const fmt = (raw: string): string => {
		const d = String(raw || '').trim();
		if (/^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
		if (/^\d{4}-\d{2}/.test(d)) return d.slice(0, 7);
		if (/^\d{4}/.test(d)) return d.slice(0, 4);
		return d;
	};
	const s = String(startDate || '').trim();
	const e = String(endDate || '').trim();
	if (!s && !e) return null;
	if (s && e) return `${fmt(s)} → ${fmt(e)}`;
	if (s) return `${fmt(s)} → present`;
	return `→ ${fmt(e)}`;
}

function ownershipBridgeRoleDisplay(compact: string | null | undefined, full: string | null | undefined): string {
	const c = String(compact || '').trim();
	const f = String(full || '').trim();
	if (!f) return c;
	const clause = f.split('·')[0]?.trim() || f;
	// Prefer curated clause when compact is a bare taxonomy token that dropped context.
	if (c && clause.length <= 64 && clause.toUpperCase() !== c.toUpperCase() && !/^[A-Z][A-Z0-9_\s\-/]{0,40}$/.test(clause)) {
		return clause;
	}
	return c || clause.slice(0, 56);
}

/** Higher = more recent. Open (no end) ranks above closed; then end/start desc. */
function bridgeRecencySortKey(startDate?: string | null, endDate?: string | null): number {
	const toNum = (raw: string): number => {
		const t = String(raw || '').trim();
		if (!t) return 0;
		// YYYY-MM-DD / YYYY-MM / YYYY
		const iso = t.match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/);
		if (iso) return Number(`${iso[1]}${iso[2] || '01'}${iso[3] || '01'}`);
		// MM-YYYY
		const my = t.match(/^(\d{2})-(\d{4})$/);
		if (my) return Number(`${my[2]}${my[1]}01`);
		return Number(t.replace(/-/g, '').slice(0, 8)) || 0;
	};
	const s = String(startDate || '').trim();
	const e = String(endDate || '').trim();
	if (!e) return 900_000_000 + (s ? toNum(s) : 0);
	return toNum(e);
}

function ownershipBridgeDatePrecision(raw: string | null | undefined): DatePrecision {
	const d = String(raw || '').trim();
	if (/^\d{4}-\d{2}-\d{2}/.test(d)) return 'day';
	if (/^\d{4}-\d{2}/.test(d)) return 'month';
	if (/^\d{4}/.test(d)) return 'year';
	return 'unknown';
}

/**
 * Ownership / Group PERSON BRIDGE tenures → Timeline tab / dossier rows.
 * Bridge dates live on the overlay (not timeline_entries); fold them into the page rail.
 * Only the tenure at this card's firm is folded in — target-firm tenures (sister interlocks,
 * legacy lineage) stay in the Ownership / Group PERSON BRIDGE output, not the timeline rail.
 */
function ownershipBridgesToTimelineEntries(
	bridges: OwnershipBridgePerson[],
	profileId: string,
): TimelineEntry[] {
	const out: TimelineEntry[] = [];
	const seen = new Set<string>();
	const pushSpan = (
		b: OwnershipBridgePerson,
		start: string | null | undefined,
		end: string | null | undefined,
		title: string,
		summary: string,
		dedupeSuffix: string,
	) => {
		const s = String(start || '').trim() || null;
		const e = String(end || '').trim() || null;
		if (!s && !e) return;
		const eventDate = s || e;
		const endDate = s ? e : null;
		const dedupeKey = `ownership-bridge:${b.person.id}:${dedupeSuffix}:${eventDate || ''}:${e || ''}`;
		if (seen.has(dedupeKey)) return;
		seen.add(dedupeKey);
		const personName = formatProfileDisplayName(b.person.name);
		const angle: TimelineAngle = b.person.crd || b.targetFirm.crd ? 'regulatory_finra' : 'corporate';
		out.push({
			id: dedupeKey,
			dedupeKey,
			profileId,
			eventDate,
			datePrecision: ownershipBridgeDatePrecision(eventDate),
			endDate,
			title,
			summary,
			angle,
			entryKind: 'employment',
			geoKey: null,
			geoLabel: null,
			confidence: 0.85,
			sourceCorpus: 'ownership-bridge',
			sourceRecordId: null,
			linkedProfileId: b.person.id,
			linkedProfileSlug: b.person.slug,
			linkedProfileName: personName,
			originProfileId: b.person.id,
			originProfileName: personName,
			originProfileType: 'person',
			originProfileSlug: b.person.slug,
			metadata: {
				kind: 'ownership_person_bridge',
				bridgeKind: b.bridgeKind,
				roleAtAnchor: b.roleAtAnchor,
				anchorFirmId: b.anchorFirmId,
				targetFirmId: b.targetFirm.id,
				targetIsLegacy: b.targetIsLegacy,
			},
			createdAt: new Date().toISOString(),
		});
	};

	const anchorSpanKey = (b: OwnershipBridgePerson) =>
		`${b.person.id}:${String(b.startDateAtAnchor || '').trim()}:${String(b.endDateAtAnchor || '').trim()}`;
	const targetsByAnchorSpan = new Map<string, Set<string>>();
	for (const b of bridges) {
		const k = anchorSpanKey(b);
		const set = targetsByAnchorSpan.get(k) || new Set<string>();
		set.add(b.targetFirm.id);
		targetsByAnchorSpan.set(k, set);
	}

	for (const b of bridges) {
		const personName = formatProfileDisplayName(b.person.name);
		const roleBit = ownershipBridgeRoleDisplay(b.roleAtAnchor, b.roleLabelAtAnchor);
		const crdBit = ownershipBridgeCrdBit(b.person.crd);
		const anchorRole = roleBit || b.roleAtAnchor || 'PERSON BRIDGE';
		const linkedCount = targetsByAnchorSpan.get(anchorSpanKey(b))?.size || 0;
		let bridgeBit = '';
		if (linkedCount === 1) {
			const targetName = formatProfileDisplayName(b.targetFirm.name);
			bridgeBit = targetName ?
					`⇄ ${targetName}${ownershipBridgeCrdBit(b.targetFirm.crd)} (${ownershipBridgeKindLabel(b)})`
				:	'';
		} else if (linkedCount > 1) {
			bridgeBit = `⇄ ${linkedCount} linked firms (see Ownership / Group)`;
		}
		pushSpan(
			b,
			b.startDateAtAnchor,
			b.endDateAtAnchor,
			`${personName}${crdBit} · ${anchorRole}`,
			['PERSON BRIDGE', bridgeBit].filter(Boolean).join(' · '),
			'anchor',
		);
	}
	return out;
}

/** Group PERSON BRIDGE leaves by person; newest target tenure first within each group. */
function groupOwnershipBridgesByPerson(bridges: OwnershipBridgePerson[]): OwnershipBridgePerson[][] {
	const byPerson = new Map<string, OwnershipBridgePerson[]>();
	for (const b of bridges) {
		const id = b.person.id;
		if (!byPerson.has(id)) byPerson.set(id, []);
		byPerson.get(id)!.push(b);
	}
	const groups = [...byPerson.values()].map((list) =>
		[...list].sort((a, b) => {
			const rk = bridgeRecencySortKey(b.startDateAtTarget, b.endDateAtTarget) - bridgeRecencySortKey(a.startDateAtTarget, a.endDateAtTarget);
			if (rk !== 0) return rk;
			return formatProfileDisplayName(a.targetFirm.name).localeCompare(formatProfileDisplayName(b.targetFirm.name));
		}),
	);
	groups.sort((a, b) => {
		const ar = Math.max(...a.map((x) => bridgeRecencySortKey(x.startDateAtTarget, x.endDateAtTarget)));
		const br = Math.max(...b.map((x) => bridgeRecencySortKey(x.startDateAtTarget, x.endDateAtTarget)));
		if (ar !== br) return br - ar;
		return formatProfileDisplayName(a[0]?.person.name || '').localeCompare(formatProfileDisplayName(b[0]?.person.name || ''));
	});
	return groups;
}

/** GOVERNANCE_AND_LINEAGE bridge-person leaves under an ownership-tree firm. */
function formatOwnershipBridgeLeavesAscii(
	bridges: OwnershipBridgePerson[],
	guides: boolean[],
	parentContinues: boolean,
): string {
	if (!bridges.length) return '';
	const lines: string[] = [];
	const groups = groupOwnershipBridgesByPerson(bridges);
	groups.forEach((group, gi) => {
		const lastGroup = gi === groups.length - 1;
		const branch = lastGroup && !parentContinues ? '└── ' : '├── ';
		const prefix = guides.map((g) => (g ? '│   ' : '    ')).join('') + branch;
		const head = group[0];
		const personName = formatProfileDisplayName(head.person.name);
		const roleBit = ownershipBridgeRoleDisplay(head.roleAtAnchor, head.roleLabelAtAnchor);
		const anchorTenure = formatBridgeTenure(head.startDateAtAnchor, head.endDateAtAnchor);
		const personBits = [
			roleBit ? ` · ${roleBit}` : '',
			anchorTenure ? ` [${anchorTenure}]` : '',
		].join('');
		lines.push(`${prefix}[PERSON BRIDGE] ${personName}${ownershipBridgeCrdBit(head.person.crd)}${personBits}`);
		const subGuides = [...guides, !(lastGroup && !parentContinues)];
		group.forEach((b, ti) => {
			const lastTarget = ti === group.length - 1;
			const subBranch = lastTarget ? '└── ' : '├── ';
			const subPrefix = subGuides.map((g) => (g ? '│   ' : '    ')).join('') + subBranch;
			const kindBit = ownershipBridgeKindLabel(b);
			const targetName = formatProfileDisplayName(b.targetFirm.name);
			const targetRole = ownershipBridgeRoleDisplay(b.roleAtTarget, b.roleLabelAtTarget);
			const targetTenure = formatBridgeTenure(b.startDateAtTarget, b.endDateAtTarget);
			const tenureBit = targetTenure ? ` [${targetTenure}]` : '';
			lines.push(
				`${subPrefix}⇄ ${targetName}${ownershipBridgeCrdBit(b.targetFirm.crd)} · ${targetRole}${tenureBit} (${kindBit})`,
			);
		});
	});
	return lines.join('\n');
}

/** Plaintext Ownership / Group tree for clipboard dossier copies. */
function formatOwnershipGroupAscii(
	group: FirmOwnershipGroup,
	sharedOfficers: SharedRegulatoryOfficer[] = [],
	bridgePeople: OwnershipBridgePerson[] = [],
): string {
	const lines: string[] = ['Ownership / Group'];
	const rootYears = ownershipNodeYearLabel(group.root);
	lines.push(`${group.root.name}${ownershipCrdBit(group.root.crd)}${rootYears ? ` (${rootYears})` : ''}`);
	const officersFollow = sharedOfficers.length > 0;
	const bridgesByAnchor = new Map<string, OwnershipBridgePerson[]>();
	for (const b of bridgePeople) {
		const list = bridgesByAnchor.get(b.anchorFirmId) || [];
		list.push(b);
		bridgesByAnchor.set(b.anchorFirmId, list);
	}

	const walk = (peer: FirmOwnershipGroupNode, guides: boolean[], isLast: boolean) => {
		const years = ownershipNodeYearLabel(peer);
		const branch = isLast ? '└── ' : '├── ';
		const prefix = guides.map((g) => (g ? '│   ' : '    ')).join('') + branch;
		const role = peer.role ? ` · ${peer.role}` : '';
		const yearBit = years ? ` (${years})` : '';
		lines.push(`${prefix}${peer.name}${ownershipCrdBit(peer.crd)}${yearBit}${role}`);
		const kids = [...(peer.children || [])].sort(compareOwnershipPeers);
		const anchored = bridgesByAnchor.get(peer.id) || [];
		kids.forEach((child, i) => {
			const childLast = i === kids.length - 1 && !anchored.length;
			walk(child, [...guides, !isLast], childLast);
		});
		if (anchored.length) {
			const leaf = formatOwnershipBridgeLeavesAscii(anchored, [...guides, !isLast], false);
			if (leaf) lines.push(leaf);
		}
	};

	const subsidiaries = [...group.subsidiaries].sort(compareOwnershipPeers);
	const segmentBuckets = OWNERSHIP_SEGMENT_ORDER.map((label) => ({
		label,
		peers: subsidiaries.filter((p) => ownershipSegmentOf(p) === label),
	})).filter((b) => b.peers.length > 0);
	const useSegments = segmentBuckets.length > 1;
	const rootBridges = bridgesByAnchor.get(group.root.id) || [];

	if (useSegments) {
		segmentBuckets.forEach((bucket, bi) => {
			lines.push(bucket.label);
			const lastBucket = bi === segmentBuckets.length - 1;
			bucket.peers.forEach((peer, i) => {
				const last =
					i === bucket.peers.length - 1 &&
					!(officersFollow && lastBucket) &&
					!(rootBridges.length && lastBucket);
				walk(peer, [], last);
			});
		});
	} else {
		subsidiaries.forEach((peer, i) => {
			const last = i === subsidiaries.length - 1 && !officersFollow && !rootBridges.length;
			walk(peer, [], last);
		});
	}

	if (rootBridges.length) {
		const leaf = formatOwnershipBridgeLeavesAscii(rootBridges, [], officersFollow);
		if (leaf) lines.push(leaf);
	}
	if (sharedOfficers.length) {
		lines.push(formatSharedRegulatoryOverlayAscii(sharedOfficers, true));
	}
	return lines.join('\n');
}

/** Plaintext Family / Group tree for clipboard dossier copies. */
function formatFamilyGroupAscii(
	peers: FamilyRelativePeer[],
	subject?: { id: string; name: string; startDate?: string | null; endDate?: string | null } | null,
): string {
	const lines: string[] = ['Family / Group'];
	if (subject) {
		const years = formatTreeYearSpan(subject.startDate, subject.endDate);
		lines.push(`${subject.name}${years ? ` (${years})` : ''}`);
	}
	const rows = buildFamilyRelativeTreeRows(peers);
	if (!rows) {
		for (const peer of peers) {
			const role = formatFamilyPeerRoleLabel(peer.role, peer.name, peer.gender) || peer.role;
			lines.push(`- ${peer.name}${role ? ` (${role})` : ''}`);
		}
		return lines.join('\n');
	}
	for (const row of rows) {
		if (row.kind === 'label') {
			lines.push(`${row.prefix}${row.text}`);
			continue;
		}
		const kinshipRole = formatFamilyPeerRoleLabel(row.peer.role, row.peer.name, row.peer.gender);
		const shortRole =
			row.gen != null ?
				`Gen ${row.gen}${row.peer.role && row.gen <= 3 ? ` · ${parseFamilyRelativeRole(row.peer.role).branch}` : ''}`
			:	kinshipRole;
		const years = formatTreeYearSpan(row.peer.startDate, row.peer.endDate);
		const bits = [row.peer.name];
		if (years) bits.push(years);
		if (shortRole) bits.push(`[${shortRole}]`);
		lines.push(`${row.prefix}${bits.join('  ')}`);
	}
	return lines.join('\n');
}

/** Drop shorter names that are just the longer name with a parenthetical acronym removed. */
function dedupeProfileCopyNames(names: string[]): string[] {
	const cleaned = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
	const baseOf = (n: string) =>
		n
			.replace(/\s*\([^)]*\)\s*$/g, '')
			.replace(/\s+/g, ' ')
			.trim()
			.toLowerCase();
	return cleaned.filter((n, i, arr) => {
		const base = baseOf(n);
		if (!base) return true;
		return !arr.some((other, j) => {
			if (i === j) return false;
			if (baseOf(other) !== base) return false;
			return other.length > n.length;
		});
	});
}

function isGenericAgencyListUrl(raw: string): boolean {
	try {
		const u = new URL(String(raw || '').trim());
		const path = u.pathname.toLowerCase();
		return (
			u.hostname.replace(/^www\./, '') === 'en.wikipedia.org' &&
			/list_of_federal_agencies/i.test(path)
		);
	} catch {
		return false;
	}
}

/** Plain HTTP LAN origin for dossier clipboard links (Gemini / tools that cannot use https://creater.local). */
const DOSSIER_COPY_HTTP_ORIGIN = 'http://192.168.1.146:3333';

/** Prefer Cloudflare public tunnel base (static or quick) when ensure-cloudflare-tunnel recorded one. */
async function resolveDossierCopyOrigin(): Promise<string> {
	try {
		const res = await fetch('/api/public-base', { cache: 'no-store' });
		if (res.ok) {
			const data = (await res.json()) as { baseUrl?: string | null };
			const base = String(data.baseUrl || '')
				.trim()
				.replace(/\/$/, '');
			if (base.startsWith('https://')) return base;
		}
	} catch {
		/* LAN fallback */
	}
	return DOSSIER_COPY_HTTP_ORIGIN;
}

/** Gemini-fetchable share URL: tunnel (or LAN) + /api/profiles/{url-encoded type:slug}.
 * HTML /profiles/… is a JS shell — cloud Gemini cannot read the dossier from it.
 * Never creater.local. Example: https://….trycloudflare.com/api/profiles/person%3Adavid-roland-bishop
 */
function profileDossierCopyPageUrl(slug: string, origin: string = DOSSIER_COPY_HTTP_ORIGIN): string {
	const base = origin.replace(/\/$/, '') || DOSSIER_COPY_HTTP_ORIGIN;
	const raw = String(slug || '').trim();
	if (!raw) return `${base}/api/profiles`;
	return `${base}/api/profiles/${encodeURIComponent(raw)}`;
}

function dossierCopyPeerName(link: ProfileLink, focusId: string): string {
	const outbound = link.fromProfileId === focusId;
	return String((outbound ? link.toName : link.fromName) || '').trim() || 'Unknown';
}

function dossierCopyPeerCrd(link: ProfileLink): string {
	const v = String(link.peerFinraCrd || '').trim();
	return v ? ` (CRD #${v})` : '';
}

/** Plaintext Board Chairs + indented Board Roster for clipboard dossier copies. */
function formatBoardChairsCopyAscii(detail: ProfileDetail): string {
	if (detail.profile.profileType !== 'firm') return '';
	const chairs = (detail.links || []).filter((l) => isBoardChairLink(l));
	const roster = (detail.links || []).filter((l) => isBoardRosterLink(l));
	if (!chairs.length && !roster.length) return '';
	const focusId = detail.profile.id;
	const lines: string[] = [];
	if (chairs.length) {
		lines.push(`Board Chairs (${chairs.length})`);
		for (const l of chairs) {
			const name = dossierCopyPeerName(l, focusId);
			const rawRole = String(l.roleLabel || '').trim();
			// Prefer taxonomy token (BOARD_CHAIR_AT / …) before evidence em-dash.
			const role =
				(rawRole.split(/\s*[—–-]\s*/)[0] || '').trim() ||
				rawRole ||
				'BOARD_CHAIR_AT';
			const span = formatDateSpan(l.startDate, l.endDate, !l.endDate);
			const bits = [`- ${name}${dossierCopyPeerCrd(l)}`, role];
			if (span) bits.push(span);
			lines.push(bits.join(' · '));
		}
	}
	if (roster.length) {
		lines.push(`${chairs.length ? '  ' : ''}Board Roster (${roster.length})`);
		for (const l of roster) {
			const name = dossierCopyPeerName(l, focusId);
			const rawRole = String(l.roleLabel || '').trim();
			const role =
				(rawRole.split(/\s*[—–-]\s*/)[0] || '').trim() ||
				rawRole ||
				'DIRECTOR';
			const span = formatDateSpan(l.startDate, l.endDate, !l.endDate);
			const indent = chairs.length ? '  ' : '';
			const bits = [`${indent}- ${name}${dossierCopyPeerCrd(l)}`, role];
			if (span) bits.push(span);
			lines.push(bits.join(' · '));
		}
	}
	return lines.join('\n');
}

/**
 * Plaintext Direct Owners & Executive Officers for clipboard dossier copies.
 * Matches BrokerCheck cache rows to linked peers the same way as the Connected Profiles pin.
 */
function formatDirectOwnersCopyAscii(detail: ProfileDetail): string {
	if (detail.profile.profileType !== 'firm') return '';
	const bcOwners = detail.brokercheckDirectOwners || [];
	if (!bcOwners.length) return '';
	const focusId = detail.profile.id;
	// Include board-chair links in the match pool (Riley-style EXECUTIVE CHAIRMAN may only
	// surface as BOARD_CHAIR_AT after link merge). Count them matched; pin only non-chairs.
	const links = detail.links || [];
	const byPeer = new Map<string, ProfileLink[]>();
	for (const l of links) {
		const peerId = l.fromProfileId === focusId ? l.toProfileId : l.fromProfileId;
		if (!peerId) continue;
		const arr = byPeer.get(peerId);
		if (arr) arr.push(l);
		else byPeer.set(peerId, [l]);
	}
	const peerNameOf = (items: ProfileLink[]) => dossierCopyPeerName(items[0]!, focusId);
	const peerTypeOf = (items: ProfileLink[]) => {
		const l = items[0];
		if (!l) return '';
		return String((l.fromProfileId === focusId ? l.toType : l.fromType) || '');
	};
	const rankOwnerLink = (l: ProfileLink, position: string | null) => {
		const rel = l.relationType;
		const role = String(l.roleLabel || '').toUpperCase();
		const pos = String(position || '')
			.toUpperCase()
			.replace(/\s+/g, ' ')
			.trim();
		if (rel === 'employed_by' && pos) {
			const roleN = role.replace(/\s+/g, ' ').trim();
			if (roleN === pos || roleN.includes(pos) || pos.includes(roleN)) return 0;
			const posTok = pos.slice(0, Math.min(24, pos.length));
			if (posTok && roleN.includes(posTok)) return 1;
		}
		if (rel === 'business_tie' && /MANAGING MEMBER|DIRECT OWNER|OWNER/.test(role)) return 2;
		if (rel === 'employed_by') return 3;
		if (rel === 'owned_by') return 4;
		if (rel === 'business_tie') return 5;
		if (rel === 'registered_at') return 6;
		return 7;
	};

	const pinned: { name: string; crd: string; position: string | null; span: string | null }[] = [];
	const matchedKeys = new Set<string>();
	const usedLinkIds = new Set<string>();
	for (const owner of bcOwners) {
		const crd = String(owner.crdNumber || '').trim();
		const ownerKey = `${crd || ''}|${owner.legalName.toUpperCase()}`;
		let peerItems: ProfileLink[] | undefined;
		if (crd) {
			for (const items of byPeer.values()) {
				if (items.some((i) => String(i.peerFinraCrd || '').trim() === crd)) {
					peerItems = items;
					break;
				}
			}
		}
		if (!peerItems) {
			for (const items of byPeer.values()) {
				const pType = peerTypeOf(items);
				// Person-shaped Schedule A names (with or without Individual CRD) match person peers
				// and skip firm/structure (avoids "Judith Schultz" ⊆ trust titles). Entity owners
				// (no CRD, corporate legal name) match firm/structure peers only.
				const personShaped = Boolean(crd) || looksLikeBrokercheckPersonOwnerName(owner.legalName);
				if (personShaped) {
					if (pType === 'firm' || pType === 'structure') continue;
				} else if (pType === 'person') {
					continue;
				}
				if (brokercheckOwnerNamesMatch(peerNameOf(items), owner.legalName)) {
					peerItems = items;
					break;
				}
			}
		}
		if (!peerItems?.length) continue;
		const best = [...peerItems].sort((a, b) => rankOwnerLink(a, owner.position) - rankOwnerLink(b, owner.position))[0];
		if (!best) continue;
		matchedKeys.add(ownerKey);
		// Board chairs are listed in their own section — still count as matched for DO headcount.
		if (isBoardChairLink(best)) continue;
		const posNorm = String(owner.position || '')
			.toUpperCase()
			.replace(/\s+/g, ' ')
			.trim();
		if (usedLinkIds.has(best.id)) {
			// Same peer, distinct Schedule A position — keep a second dossier line.
			if (!posNorm) continue;
			if (pinned.some((r) => r.name === dossierCopyPeerName(best, focusId) && String(r.position || '').toUpperCase().replace(/\s+/g, ' ').trim() === posNorm)) {
				continue;
			}
			pinned.push({
				name: dossierCopyPeerName(best, focusId),
				crd: String(best.peerFinraCrd || owner.crdNumber || '').trim(),
				position: owner.position || best.roleLabel || null,
				span: formatDateSpan(best.startDate, best.endDate, !best.endDate),
			});
			continue;
		}
		usedLinkIds.add(best.id);
		pinned.push({
			name: dossierCopyPeerName(best, focusId),
			crd: String(best.peerFinraCrd || owner.crdNumber || '').trim(),
			position: owner.position || best.roleLabel || null,
			span: formatDateSpan(best.startDate, best.endDate, !best.endDate),
		});
	}
	const unmatched = bcOwners.filter((owner) => {
		const crd = String(owner.crdNumber || '').trim();
		return !matchedKeys.has(`${crd || ''}|${owner.legalName.toUpperCase()}`);
	});
	const total = pinned.length + unmatched.length;
	if (total === 0) return '';
	const head =
		unmatched.length > 0 ?
			`Direct Owners & Executive Officers (${total} · ${unmatched.length} unlinked)`
		:	`Direct Owners & Executive Officers (${total})`;
	const lines: string[] = [head];
	for (const row of pinned) {
		const bits = [`- ${row.name}${row.crd ? ` (CRD #${row.crd})` : ''}`];
		if (row.position) bits.push(row.position);
		if (row.span) bits.push(row.span);
		lines.push(bits.join(' · '));
	}
	for (const owner of unmatched) {
		const crd = String(owner.crdNumber || '').trim();
		const bits = [`- ${owner.legalName}${crd ? ` (CRD #${crd})` : ' · Entity'}`];
		if (owner.position) bits.push(owner.position);
		bits.push('unlinked');
		lines.push(bits.join(' · '));
	}
	return lines.join('\n');
}

function formatLocationsCopyAscii(detail: ProfileDetail): string {
	const locs = detail.locations || [];
	if (!locs.length) return '';
	const lines: string[] = [`Locations (${locs.length})`];
	const seen = new Set<string>();
	for (const loc of locs) {
		const raw = String(loc.raw || '').trim();
		const city = String(loc.city || '').trim();
		const state = String(loc.state || '').trim();
		const role = String(loc.role || '').trim();
		const label = raw || [city, state].filter(Boolean).join(', ');
		if (!label) continue;
		const key = `${role}|${label}`.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		const bits = [`- ${label}`];
		if (role) bits.push(role);
		if (loc.confirmed) bits.push('CONFIRMED');
		lines.push(bits.join(' · '));
	}
	return lines.length > 1 ? lines.join('\n') : '';
}

function formatConnectedProfilesCopyAscii(detail: ProfileDetail): string {
	const links = detail.links || [];
	if (!links.length) return '';
	const focusId = detail.profile.id;
	const lines: string[] = [`Connected Profiles (${links.length})`];
	const sorted = [...links].sort((a, b) => {
		const ar = String(a.relationType || '');
		const br = String(b.relationType || '');
		if (ar !== br) return ar.localeCompare(br);
		return dossierCopyPeerName(a, focusId).localeCompare(dossierCopyPeerName(b, focusId));
	});
	for (const l of sorted) {
		const outbound = l.fromProfileId === focusId;
		const peerName = dossierCopyPeerName(l, focusId);
		const peerType = String((outbound ? l.toType : l.fromType) || '').trim();
		const rel = String(l.relationType || 'linked').trim();
		const role = String(l.roleLabel || '').trim();
		const span = formatDateSpan(l.startDate, l.endDate, !l.endDate);
		const note = scrubEvidenceNoteSourceTags(l.evidenceNote || '').trim();
		const head = `- ${peerName}${dossierCopyPeerCrd(l)}${peerType ? ` [${peerType}]` : ''}`;
		const bits = [head, outbound ? `→ ${rel}` : `← ${rel}`];
		if (role) bits.push(role);
		if (span) bits.push(span);
		lines.push(bits.join(' · '));
		if (note) lines.push(`  ${note}`);
	}
	return lines.join('\n');
}

/** Timeline milestones for dossier copy — skip bulk land-deed noise; cap length for clipboard. */
function formatTimelineMilestonesCopyAscii(
	detail: ProfileDetail,
	loadedEntries: TimelineEntry[] | null | undefined,
): string {
	const total = Number(detail.counts?.timelineEntries || 0);
	const basePool = (loadedEntries && loadedEntries.length ? loadedEntries : detail.recentTimeline || []) as TimelineEntry[];
	const bridgePool = ownershipBridgesToTimelineEntries(detail.ownershipBridgePeople || [], detail.profile.id);
	const seenDedupe = new Set(basePool.map((e) => String(e.dedupeKey || e.id || `${e.eventDate}|${e.title}`)));
	const pool: TimelineEntry[] = [...basePool];
	for (const e of bridgePool) {
		const key = String(e.dedupeKey || e.id);
		if (seenDedupe.has(key)) continue;
		// Also skip when an existing employment row already covers the same person+start.
		const peerKey = e.linkedProfileId ? `peer:${e.linkedProfileId}|${e.eventDate || ''}` : '';
		if (peerKey && basePool.some((x) => x.linkedProfileId === e.linkedProfileId && (x.eventDate || '') === (e.eventDate || ''))) {
			continue;
		}
		seenDedupe.add(key);
		pool.push(e);
	}
	if (!pool.length && total <= 0) return '';

	const isLand = (e: TimelineEntry) => String(e.angle || '').toLowerCase() === 'land_records';
	const isMilestone = (e: TimelineEntry) => {
		const kind = String(e.entryKind || '').toLowerCase();
		const angle = String(e.angle || '').toLowerCase();
		const corpus = String(e.sourceCorpus || '').toLowerCase();
		if (isLand(e)) return false;
		if (kind === 'milestone' || kind === 'employment' || kind === 'funding') return true;
		if (['corporate', 'financial', 'regulatory_finra', 'policy', 'academic_research', 'defense_dod'].includes(angle)) {
			return true;
		}
		if (/curated|hierarchy|refine|overview-milestones|bhc|charter|massey/.test(corpus)) return true;
		return false;
	};

	const milestones = pool.filter(isMilestone);
	const otherNonLand = pool.filter((e) => !isLand(e) && !isMilestone(e));
	const landTotalInPool = pool.filter(isLand).length;
	// Only sample deeds when the card is not deed-dominated (keeps Gemini/clipboard dumps readable).
	const landSample =
		landTotalInPool > 0 && landTotalInPool < 40 && milestones.length + otherNonLand.length < 10 ?
			pool.filter(isLand).slice(0, 10)
		:	[];

	const MAX_MILESTONES = 80;
	const MAX_OTHER = 40;
	const picked = [
		...milestones.slice(0, MAX_MILESTONES),
		...otherNonLand.slice(0, MAX_OTHER),
		...landSample,
	];

	const lines: string[] = [
		`Timeline (${total || pool.length} total` +
			(loadedEntries && loadedEntries.length ? `; ${loadedEntries.length} loaded` : `; ${detail.recentTimeline?.length || 0} recent`) +
			')',
	];
	if (!picked.length) {
		lines.push('- (no non-deed milestones in loaded/recent timeline)');
		if (total > 0) lines.push(`- Land / deed-heavy rows omitted from clipboard (${total.toLocaleString()} timeline entries on card).`);
		return lines.join('\n');
	}

	const byDate = new Map<string, TimelineEntry[]>();
	for (const e of picked) {
		const d = String(e.eventDate || '').trim() || '';
		const list = byDate.get(d) || [];
		list.push(e);
		byDate.set(d, list);
	}
	const dates = [...byDate.keys()].sort((a, b) => {
		if (!a) return 1;
		if (!b) return -1;
		return b.localeCompare(a);
	});
	for (const d of dates) {
		// Dated groups keep the ISO/date header; undated claims stay timeline-formatted without an "Undated" label.
		if (d) lines.push(d);
		for (const e of byDate.get(d) || []) {
			const title = String(e.title || '').trim() || '(untitled)';
			const summary = String(e.summary || '').trim().replace(/\s+/g, ' ');
			const angle = String(e.angle || '').trim();
			const kind = String(e.entryKind || '').trim();
			const tag = [kind, angle].filter(Boolean).join('/');
			lines.push(`- ${title}${tag ? ` [${tag}]` : ''}`);
			if (summary && summary !== title) {
				lines.push(`  ${summary.slice(0, 400)}${summary.length > 400 ? '…' : ''}`);
			}
		}
	}
	if (total > picked.length || landTotalInPool > landSample.length) {
		lines.push(
			`- … omitted ${Math.max(0, total - picked.length).toLocaleString()} additional timeline rows (mostly land deeds / bulk filings) from clipboard dump.`,
		);
	}
	return lines.join('\n');
}

function formatEmploymentHistoryCopyAscii(detail: ProfileDetail): string {
	const rows = detail.employmentHistory || [];
	if (!rows.length) return '';
	const lines: string[] = [`Employment History (${rows.length})`];
	for (const e of rows) {
		const org = String(e.orgName || '').trim() || 'Unknown org';
		const role = String(e.role || '').trim();
		const span = formatDateSpan(e.startDate, e.endDate, e.isCurrent ?? !e.endDate);
		const bits = [`- ${org}`];
		if (role) bits.push(role);
		if (span) bits.push(span);
		lines.push(bits.join(' · '));
	}
	return lines.join('\n');
}

function buildProfileDossierCopyText(
	detail: ProfileDetail,
	pageUrl: string,
	opts?: { timelineEntries?: TimelineEntry[] | null },
): string {
	const p = detail.profile;
	const names = [
		p.name,
		...(detail.aliases || [])
			.filter((a) => a.aliasKind !== 'slug' && !isInternalProfileSlugAlias(a.alias))
			.map((a) => String(a.alias || '').trim())
			.filter(Boolean),
	];
	const uniqueNames = dedupeProfileCopyNames(names);

	const categoryIdHeader = formatCategoryIdHeaderFromProfile({
		profileType: p.profileType,
		slug: p.slug,
		profileId: p.id,
		identifiers: detail.identifiers,
		metadata: (p.metadata || {}) as Record<string, unknown>,
	});
	const tagHygiene = validateCategoryTagHygiene({
		profileType: p.profileType,
		categoryTags: (p as { categoryTags?: string[] }).categoryTags || (p.metadata as { categoryTags?: string[] } | undefined)?.categoryTags,
		categoryTagsExclusive: (p.metadata as { categoryTagsExclusive?: boolean } | undefined)?.categoryTagsExclusive,
		allowFirmBridge: (p.metadata as { allowFirmBridge?: boolean } | undefined)?.allowFirmBridge,
	});
	const idLines: string[] = [`profile_id: ${p.id}`, `slug: ${p.slug}`];
	const seenId = new Set(idLines.map((l) => l.toLowerCase()));
	for (const ident of detail.identifiers || []) {
		const scheme = String(ident.scheme || '').trim();
		const value = String(ident.value || '').trim();
		if (!scheme || !value) continue;
		// Wikipedia "list of federal agencies" pages are corpus provenance, not the entity URL.
		if (scheme.toLowerCase() === 'url' && isGenericAgencyListUrl(value)) continue;
		// Promote bank / country / historic-site source_id prefixes to readable ID lines.
		const promoted =
			scheme.toLowerCase() === 'source_id'
				? bankRegulatoryDisplayFromSourceId(value) ||
					federalProcurementDisplayFromSourceId(value) ||
					countryRegistryDisplayFromSourceId(value) ||
					historicSiteDisplayFromSourceId(value) ||
					stateSosDisplayFromSourceId(value)
				: null;
		const line = promoted ? `${promoted.label}: ${promoted.value}` : `${scheme}: ${value}`;
		const key = line.toLowerCase();
		if (seenId.has(key)) continue;
		seenId.add(key);
		idLines.push(line);
	}

	const typeLabel = TYPE_META[p.profileType]?.label || p.profileType;
	// Historical / archived people without a known death date: show birth only — not "→ Present".
	const lifeOpen =
		Boolean(p.endDate) ? false
		: p.status === 'archived' || Boolean((p.metadata as { deceased?: boolean; deathDateUnknown?: boolean } | undefined)?.deceased) || Boolean((p.metadata as { deathDateUnknown?: boolean } | undefined)?.deathDateUnknown) ? false
		: true;
	const life = formatDateSpan(p.startDate, p.endDate, lifeOpen);
	const headerBits = [typeLabel, p.status || null, life].filter(Boolean);

	const blocks: string[] = [
		pageUrl,
		'',
		`${p.name}${headerBits.length ? ` (${headerBits.join(' · ')})` : ''}`,
		'',
		'Names',
		...uniqueNames.map((n) => `- ${n}`),
		'',
		'Category IDs',
		categoryIdHeader,
		...(tagHygiene.ok ? [] : [`category_tag_hygiene: FAIL — ${tagHygiene.reason}`]),
		'',
		'IDs',
		...idLines.map((n) => `- ${n}`),
	];

	const locsAscii = formatLocationsCopyAscii(detail);
	if (locsAscii) blocks.push('', locsAscii);

	const summary = String(p.summary || '').trim();
	if (summary) {
		blocks.push('', 'Overview / Summary', summary);
	}

	// Family peers (person↔person family_or_associate), same filter as the dossier card.
	const familyPeers = (detail.links || [])
		.map((l) => {
			if (l.relationType !== 'family_or_associate') return null;
			const outbound = l.fromProfileId === p.id;
			const peerId = outbound ? l.toProfileId : l.fromProfileId;
			const peerName = outbound ? l.toName : l.fromName;
			const peerType = outbound ? l.toType : l.fromType;
			if (peerType && peerType !== 'person') return null;
			if (!peerId || !peerName) return null;
			const peerGender: PersonGender | null =
				l.peerGender === 'female' || l.peerGender === 'male' ? l.peerGender : null;
			if (String(l.status) === 'rejected' || String(l.status) === 'archived') return null;
			const rawRole = l.roleLabel || null;
			const role =
				(rawRole && peerRoleFromCuratedKinLabel(rawRole, outbound, peerGender)) ||
				(outbound && rawRole ? invertFamilyRoleForOutbound(rawRole, peerGender) || rawRole : rawRole);
			const peer: FamilyRelativePeer = {
				id: peerId,
				name: peerName,
				role,
				startDate: l.peerStartDate ?? null,
				endDate: l.peerEndDate ?? null,
				gender: peerGender,
			};
			return peer;
		})
		.filter((x): x is FamilyRelativePeer => x !== null)
		.filter((peer, i, arr) => arr.findIndex((x) => x.id === peer.id) === i);

	const sharedOfficers = detail.sharedRegulatoryOfficers || [];
	const ownershipBridgePeople = detail.ownershipBridgePeople || [];
	const ownershipGroup =
		hasOwnershipRelations(detail.ownershipGroup) ||
		sharedOfficers.length > 0 ||
		ownershipBridgePeople.length > 0 ?
			detail.ownershipGroup
		:	null;
	if (ownershipGroup) {
		blocks.push('', formatOwnershipGroupAscii(ownershipGroup, sharedOfficers, ownershipBridgePeople));
	}
	if (familyPeers.length > 0) {
		blocks.push(
			'',
			formatFamilyGroupAscii(familyPeers, {
				id: p.id,
				name: p.name,
				startDate: p.startDate,
				endDate: p.endDate,
			}),
		);
	}

	const boardChairsAscii = formatBoardChairsCopyAscii(detail);
	if (boardChairsAscii) blocks.push('', boardChairsAscii);

	const directOwnersAscii = formatDirectOwnersCopyAscii(detail);
	if (directOwnersAscii) blocks.push('', directOwnersAscii);

	const bridges = detail.soleFirmBridges || [];
	if (bridges.length > 0) {
		const focus = p.profileType === 'firm' ? 'firm' : 'person';
		blocks.push('', formatSoleBridgeAscii(bridges, focus, focus === 'firm' ? p.id : undefined));
	}

	const empAscii = formatEmploymentHistoryCopyAscii(detail);
	if (empAscii) blocks.push('', empAscii);

	const connectedAscii = formatConnectedProfilesCopyAscii(detail);
	if (connectedAscii) blocks.push('', connectedAscii);

	const timelineAscii = formatTimelineMilestonesCopyAscii(detail, opts?.timelineEntries);
	if (timelineAscii) blocks.push('', timelineAscii);

	const cats = detail.categoryTags || [];
	if (cats.length) {
		blocks.push('', 'Category Tags', ...cats.map((c) => `- ${TYPE_META[c]?.label || c}`));
	}

	return blocks.join('\n').trim() + '\n';
}

const PROFILE_PEER_JUMP_LINK_CLASS = 'p-peer-jump-link';
const PROFILE_PEER_JUMP_LINK_INACTIVE_CLASS = 'p-peer-jump-link--inactive';

/** ASCII ownership tree from expanded FirmOwnershipGroup (parent root + all subsidiaries). */
/** True when Ownership / Group has a parent and/or subsidiaries (hide solo-root shells). */
function hasOwnershipRelations(group: FirmOwnershipGroup | null | undefined): group is FirmOwnershipGroup {
	if (!group) return false;
	if (group.subsidiaries.length > 0) return true;
	return group.root.id !== group.currentProfileId;
}

function FirmOwnershipTree({
	group,
	onJump,
	currentInactive = false,
	sharedRegulatoryOfficers = [],
	ownershipBridgePeople = [],
}: {
	group: FirmOwnershipGroup;
	onJump: (id: string) => void;
	/** Focused profile is FINRA/SEC inactive / NotInScope / ended — yellow you-are-here (not accent orange). */
	currentInactive?: boolean;
	/** Non-equity FINOP/CCO hubs injected under the focused firm (never owned_by). */
	sharedRegulatoryOfficers?: SharedRegulatoryOfficer[];
	/** GOVERNANCE_AND_LINEAGE bridge people anchored under ownership-tree firms (never owned_by). */
	ownershipBridgePeople?: OwnershipBridgePerson[];
}): ReactNode {
	const currentRef = useRef<HTMLSpanElement | null>(null);
	const subsidiaries = [...group.subsidiaries].sort(compareOwnershipPeers);
	const segmentBuckets = OWNERSHIP_SEGMENT_ORDER.map((label) => ({
		label,
		peers: subsidiaries.filter((p) => ownershipSegmentOf(p) === label),
	})).filter((b) => b.peers.length > 0);
	const useSegments = segmentBuckets.length > 1;
	const officers = sharedRegulatoryOfficers || [];
	const bridgesByAnchor = useMemo(() => {
		const m = new Map<string, OwnershipBridgePerson[]>();
		for (const b of ownershipBridgePeople || []) {
			const list = m.get(b.anchorFirmId) || [];
			list.push(b);
			m.set(b.anchorFirmId, list);
		}
		return m;
	}, [ownershipBridgePeople]);

	const rootYears = ownershipNodeYearLabel(group.root);
	const rootIsCurrent = group.root.id === group.currentProfileId;
	const rootIsVirtual = Boolean(group.rootIsVirtual || group.root.virtual);
	const rootInactive = peerIsInactive(group.root) || (rootIsCurrent && currentInactive);
	const rootBridges = bridgesByAnchor.get(group.root.id) || [];

	const renderSharedOfficers = (guides: boolean[], isLastBranch: boolean): ReactNode => {
		if (!officers.length) return null;
		const branch = isLastBranch ? '└── ' : '├── ';
		const prefix = guides.map((g) => (g ? '│   ' : '    ')).join('') + branch;
		const childGuides = [...guides, !isLastBranch];
		return (
			<div key='shared-regulatory-officers' className='p-tree-box__service-overlay'>
				<div className='p-tree-box__row p-tree-box__row--own'>
					<span className='p-tree-box__guide p-tree-box__guide--own'>{prefix}</span>
					<span className='p-tree-box__node--own p-tree-box__service-label'>
						Shared Regulatory & Compliance Officers · Service overlay (Non-equity)
					</span>
				</div>
				{officers.map((o, ii) => {
					const last = ii === officers.length - 1;
					const ob = last ? '└── ' : '├── ';
					const op = childGuides.map((g) => (g ? '│   ' : '    ')).join('') + ob;
					const hub = `[Shared Hub: ${o.sharedFirmDegree} Active firms]`;
					return (
						<div key={o.person.id} className='p-tree-box__row p-tree-box__row--own'>
							<span className='p-tree-box__guide p-tree-box__guide--own'>{op}</span>
							<span className='p-tree-box__node--own'>
								<span className='p-service-badge'>{o.roleSummary}</span>{' '}
								<button
									type='button'
									onClick={() => onJump(o.person.id)}
									className={PROFILE_PEER_JUMP_LINK_CLASS}
									title={`${o.roleSummary} · 0% Equity · ${hub}`}>
									{o.person.name}
									{sharedOfficerCrdBit(o.person.crd)}
								</button>
								<span className='p-tree-box__own-role'> · {o.roleSummary} · 0% Equity {hub}</span>
							</span>
						</div>
					);
				})}
			</div>
		);
	};

	const renderBridgePeople = (bridges: OwnershipBridgePerson[], guides: boolean[], isLastBranch: boolean): ReactNode => {
		if (!bridges.length) return null;
		const groups = groupOwnershipBridgesByPerson(bridges);
		return (
			<div key={`bridge-people-${bridges[0]?.anchorFirmId || 'root'}`} className='p-tree-box__governance-overlay'>
				{groups.map((group, gi) => {
					const lastGroup = gi === groups.length - 1;
					const useLast = lastGroup && isLastBranch;
					const branch = useLast ? '└── ' : '├── ';
					const prefix = guides.map((g) => (g ? '│   ' : '    ')).join('') + branch;
					const childGuides = [...guides, !useLast];
					const head = group[0];
					const roleBit = ownershipBridgeRoleDisplay(head.roleAtAnchor, head.roleLabelAtAnchor);
					const anchorTenure = formatBridgeTenure(head.startDateAtAnchor, head.endDateAtAnchor);
					const personName = formatProfileDisplayName(head.person.name);
					const headTitle = [roleBit || 'Governance bridge', anchorTenure, 'GOVERNANCE_AND_LINEAGE']
						.filter(Boolean)
						.join(' · ');
					return (
						<div key={`${head.person.id}|${head.anchorFirmId}|group`} className='p-tree-box__bridge-block'>
							<div className='p-tree-box__row p-tree-box__row--own'>
								<span className='p-tree-box__guide p-tree-box__guide--own'>{prefix}</span>
								<span className='p-tree-box__node--own'>
									<span className='p-bridge-badge p-bridge-badge--inline'>PERSON BRIDGE</span>{' '}
									<button
										type='button'
										onClick={() => onJump(head.person.id)}
										className={PROFILE_PEER_JUMP_LINK_CLASS}
										title={headTitle}>
										{personName}
										{ownershipBridgeCrdBit(head.person.crd)}
									</button>
									{roleBit ? <span className='p-tree-box__own-role'> · {roleBit}</span> : null}
									{anchorTenure ?
										<span
											className={`p-tree-box__bridge-date-tag ${head.endDateAtAnchor ? 'p-tree-box__bridge-date-tag--inactive' : ''}`.trim()}
											title={anchorTenure}>
											{anchorTenure}
										</span>
									:	null}
								</span>
							</div>
							{group.map((b, ti) => {
								const lastTarget = ti === group.length - 1;
								const subBranch = lastTarget ? '└── ' : '├── ';
								const subPrefix = childGuides.map((g) => (g ? '│   ' : '    ')).join('') + subBranch;
								const kindBit = ownershipBridgeKindLabel(b);
								const targetName = formatProfileDisplayName(b.targetFirm.name);
								const targetRole = ownershipBridgeRoleDisplay(b.roleAtTarget, b.roleLabelAtTarget);
								const targetTenure = formatBridgeTenure(b.startDateAtTarget, b.endDateAtTarget);
								const targetTitle = [targetName, targetRole, targetTenure, kindBit].filter(Boolean).join(' · ');
								return (
									<div
										key={`${b.person.id}|${b.anchorFirmId}|${b.targetFirm.id}`}
										className='p-tree-box__row p-tree-box__row--own'>
										<span className='p-tree-box__guide p-tree-box__guide--own'>{subPrefix}⇄ </span>
										<span className='p-tree-box__node--own'>
											<button
												type='button'
												onClick={() => onJump(b.targetFirm.id)}
												className={PROFILE_PEER_JUMP_LINK_CLASS}
												title={targetTitle}>
												{targetName}
												{ownershipBridgeCrdBit(b.targetFirm.crd)}
											</button>
											<span className='p-tree-box__own-role'>
												{' '}
												· {targetRole} ({kindBit})
											</span>
											{targetTenure ?
												<span
													className={`p-tree-box__bridge-date-tag ${b.endDateAtTarget ? 'p-tree-box__bridge-date-tag--inactive' : ''}`.trim()}
													title={targetTenure}>
													{targetTenure}
												</span>
											:	null}
										</span>
									</div>
								);
							})}
						</div>
					);
				})}
			</div>
		);
	};

	const renderNode = (peer: FirmOwnershipGroupNode, guides: boolean[], isLast: boolean): ReactNode => {
		const years = ownershipNodeYearLabel(peer);
		const isCurrent = peer.id === group.currentProfileId;
		const isVirtual = Boolean(peer.virtual);
		const inactive = peerIsInactive(peer) || ownershipPeerIsFormer(peer) || (isCurrent && currentInactive);
		const kids = [...(peer.children || [])].sort(compareOwnershipPeers);
		const injectOfficers = isCurrent && officers.length > 0;
		const anchored = bridgesByAnchor.get(peer.id) || [];
		const injectBridges = anchored.length > 0;
		// When this is the last equity sibling but officers/bridges follow, use ├── for the firm row.
		const firmIsLast = isLast && !injectOfficers && !injectBridges;
		const firmBranch = firmIsLast ? '└── ' : '├── ';
		const prefix = guides.map((g) => (g ? '│   ' : '    ')).join('') + firmBranch;
		const yearTitle = peer.yearLabel
			? peer.yearLabel
			: years
				? `Ownership span ${years}${peer.role ? ` · ${peer.role}` : ''}`
				: peer.role || peer.name;
		return (
			<div key={peer.id}>
				<div className={`p-tree-box__row p-tree-box__row--own ${inactive && !isCurrent ? 'p-tree-box__row--own-inactive' : ''}`.trim()}>
					<span className='p-tree-box__guide p-tree-box__guide--own'>{prefix}</span>
					<span className='p-tree-box__node--own'>
						{isCurrent || isVirtual ?
							<span
								ref={isCurrent ? currentRef : undefined}
								className={`${isCurrent ? 'p-tree-box__current' : 'p-tree-box__service-label'} ${inactive && isCurrent ? 'p-tree-box__current--inactive' : ''}`.trim()}>
								{peer.name}
							</span>
						:	<button
								type='button'
								onClick={() => onJump(peer.id)}
								title={yearTitle}
								className={inactive ? PROFILE_PEER_JUMP_LINK_INACTIVE_CLASS : PROFILE_PEER_JUMP_LINK_CLASS}>
								{peer.name}
							</button>
						}
						{isVirtual ? null : <OwnershipCrdTag crd={peer.crd} />}
						{years ?
							<span
								className={`p-tree-box__own-years ${inactive ? 'p-tree-box__own-years--inactive' : ''}`.trim()}
								title={
									peer.yearLabel
										? 'FINRA membership vs corporate formation'
										: 'Parent ownership span (not unit founding year)'
								}>
								{years}
							</span>
						:	null}
						{peer.role ?
							<span className={`p-tree-box__own-role ${inactive ? 'p-tree-box__own-role--inactive' : ''}`.trim()}>· {peer.role}</span>
						:	null}
					</span>
				</div>
				{kids.map((child, ii) => {
					const childLast = ii === kids.length - 1 && !injectOfficers && !injectBridges;
					return renderNode(child, [...guides, !firmIsLast], childLast);
				})}
				{injectBridges ? renderBridgePeople(anchored, [...guides, !firmIsLast], !injectOfficers) : null}
				{injectOfficers ? renderSharedOfficers([...guides, !firmIsLast], true) : null}
			</div>
		);
	};

	const showRootOfficers = rootIsCurrent && officers.length > 0;
	const showRootBridges = rootBridges.length > 0;
	const trailingOverlay = showRootOfficers || showRootBridges;

	const renderFlat = (peers: FirmOwnershipGroupNode[], overlayFollows: boolean) =>
		peers.map((peer, ii) => {
			const lastEquity = ii === peers.length - 1 && !overlayFollows;
			return renderNode(peer, [], lastEquity);
		});

	return (
		<div className='p-tree-box p-tree-box--ownership'>
			<div className={`p-tree-box__head ${rootInactive ? 'p-tree-box__head--own-inactive' : ''}`.trim()}>
				{rootIsCurrent || rootIsVirtual ?
					<span className={`p-tree-box__current ${rootInactive ? 'p-tree-box__current--inactive' : ''}`.trim()}>{group.root.name}</span>
				:	<button
						type='button'
						onClick={() => onJump(group.root.id)}
						className={`${rootInactive ? PROFILE_PEER_JUMP_LINK_INACTIVE_CLASS : PROFILE_PEER_JUMP_LINK_CLASS} p-peer-jump-link--wrap`}>
						{group.root.name}
					</button>
				}
				{rootIsVirtual ? null : <OwnershipCrdTag crd={group.root.crd} />}
				{rootYears ?
					<span
						className={`p-tree-box__own-years p-tree-box__own-years--head ${rootInactive ? 'p-tree-box__own-years--inactive' : ''}`.trim()}
						title={
							group.root.yearLabel
								? 'FINRA membership vs corporate formation'
								: 'Parent ownership span (not unit founding year)'
						}>
						{rootYears}
					</span>
				:	null}
			</div>
			{useSegments ?
				segmentBuckets.map((bucket, bi) => {
					const lastBucket = bi === segmentBuckets.length - 1;
					return (
						<div
							key={bucket.label}
							className={bi === 0 ? 'p-tree-box__segment p-tree-box__segment--first' : 'p-tree-box__segment'}>
							<div className='p-tree-box__segment-title'>{bucket.label}</div>
							{renderFlat(bucket.peers, trailingOverlay && lastBucket)}
						</div>
					);
				})
			:	renderFlat(subsidiaries, trailingOverlay)}
			{/* Root-anchored governance bridges, then shared regulatory service overlay. */}
			{showRootBridges ? renderBridgePeople(rootBridges, [], !showRootOfficers) : null}
			{showRootOfficers ? renderSharedOfficers([], true) : null}
		</div>
	);
}

/** Derived sole-firm bridges — sibling to Ownership / Group, never merged into owned_by. */
function SoleFirmBridgesPanel({
	bridges,
	focus,
	focusFirmId,
	onJump,
}: {
	bridges: SoleFirmBridge[];
	focus: 'firm' | 'person';
	focusFirmId?: string;
	onJump: (id: string) => void;
}): ReactNode {
	const [showAll, setShowAll] = useState(false);
	if (!bridges.length) return null;

	const total = bridges.length;
	const overflow = total > SOLE_BRIDGE_VISIBLE_DEFAULT;
	const visible =
		showAll || !overflow ? bridges : bridges.slice(0, SOLE_BRIDGE_VISIBLE_DEFAULT);

	return (
		<div className='p-tree-box p-tree-box--bridge'>
			{visible.map((b) => {
				const via = soleBridgeViaLabel(b.viaRelationTypes);
				const tenure = soleBridgeTenureLabel(b);
				if (focus === 'person') {
					return (
						<div key={b.bridgePairKey} className='p-tree-box__bridge-block'>
							<div className='p-tree-box__row p-tree-box__bridge-path'>
								<span className='p-tree-box__bridge-line'>
									<button type='button' className={PROFILE_PEER_JUMP_LINK_CLASS} onClick={() => onJump(b.firmA.id)}>
										{b.firmA.name}
										{soleBridgeCrdBit(b.firmA.crd)}
									</button>
									{' ─── '}
									<span className='p-tree-box__bridge-person'>
										{b.person.name}
										{soleBridgeCrdBit(b.person.crd)}
									</span>
									{' ───► '}
									<button type='button' className={PROFILE_PEER_JUMP_LINK_CLASS} onClick={() => onJump(b.firmB.id)}>
										{b.firmB.name}
										{soleBridgeCrdBit(b.firmB.crd)}
									</button>
								</span>
							</div>
							<div className='p-tree-box__row p-tree-box__bridge-meta'>
								<span className='p-bridge-badge p-bridge-badge--inline'>Sole Bridge</span>
								<span className='p-tree-box__bridge-via'>{via}</span>
								{tenure ?
									<span className='p-tree-box__bridge-tenure'>{tenure}</span>
								:	null}
							</div>
						</div>
					);
				}
				const origin =
					focusFirmId && b.firmA.id === focusFirmId ? b.firmA
					: focusFirmId && b.firmB.id === focusFirmId ? b.firmB
					: b.firmA;
				const other = origin.id === b.firmA.id ? b.firmB : b.firmA;
				return (
					<div key={`${b.bridgePairKey}|${b.person.id}`} className='p-tree-box__bridge-block'>
						<div className='p-tree-box__row'>
							<span className='p-tree-box__bridge-origin p-tree-box__bridge-origin--pill'>
								<span className='p-tree-box__bridge-origin-name'>
									{origin.name}
									{soleBridgeCrdBit(origin.crd)}
								</span>
								<span className='p-bridge-current'>Current</span>
							</span>
						</div>
						<div className='p-tree-box__row p-tree-box__bridge-path'>
							<span className='p-tree-box__guide'>└─── </span>
							<span className='p-tree-box__bridge-line'>
								<button type='button' className={PROFILE_PEER_JUMP_LINK_CLASS} onClick={() => onJump(b.person.id)}>
									{b.person.name}
									{soleBridgeCrdBit(b.person.crd)}
								</button>
								{' ───► '}
								<button type='button' className={PROFILE_PEER_JUMP_LINK_CLASS} onClick={() => onJump(other.id)}>
									{other.name}
									{soleBridgeCrdBit(other.crd)}
								</button>
							</span>
						</div>
						<div className='p-tree-box__row p-tree-box__bridge-meta'>
							<span className='p-tree-box__guide'>     </span>
							<span className='p-bridge-badge p-bridge-badge--inline'>Sole Bridge</span>
							<span className='p-tree-box__bridge-via'>{via}</span>
							{tenure ?
								<span className='p-tree-box__bridge-tenure'>{tenure}</span>
							:	null}
						</div>
					</div>
				);
			})}
			{overflow ?
				<button
					type='button'
					className='p-bridge-show-all'
					onClick={() => setShowAll((v) => !v)}
					aria-expanded={showAll}
				>
					{showAll ? 'Show fewer bridges' : `Show all ${total} bridges`}
				</button>
			:	null}
		</div>
	);
}

/** Color accents for Captured Entity Details cards (by field key). */
const FINANCIAL_DETAIL_KEYS = new Set(['revenue', 'netIncome', 'assets', 'netWorth', 'marketCap']);

const CURRENCY_SYMBOL_NOTES: Array<{ pattern: RegExp; symbol: string; code: string; name: string }> = [
	{ pattern: /₪|\bNIS\b/i, symbol: '₪', code: 'ILS', name: 'Israeli New Shekel' },
	{ pattern: /€/, symbol: '€', code: 'EUR', name: 'Euro' },
	{ pattern: /£/, symbol: '£', code: 'GBP', name: 'British Pound' },
	{ pattern: /₹/, symbol: '₹', code: 'INR', name: 'Indian Rupee' },
	{ pattern: /₩/, symbol: '₩', code: 'KRW', name: 'South Korean Won' },
	{ pattern: /₽/, symbol: '₽', code: 'RUB', name: 'Russian Ruble' },
	{ pattern: /₺/, symbol: '₺', code: 'TRY', name: 'Turkish Lira' },
	{ pattern: /฿/, symbol: '฿', code: 'THB', name: 'Thai Baht' },
	{ pattern: /₫/, symbol: '₫', code: 'VND', name: 'Vietnamese Dong' },
	{ pattern: /₱/, symbol: '₱', code: 'PHP', name: 'Philippine Peso' },
	{ pattern: /₴/, symbol: '₴', code: 'UAH', name: 'Ukrainian Hryvnia' },
	{ pattern: /₦/, symbol: '₦', code: 'NGN', name: 'Nigerian Naira' },
	{ pattern: /\bzł\b/i, symbol: 'zł', code: 'PLN', name: 'Polish Zloty' },
	{ pattern: /CN¥|\bRMB\b|\bCNY\b/, symbol: 'CN¥', code: 'CNY', name: 'Chinese Yuan' },
	{ pattern: /JP¥|\bJPY\b/, symbol: 'JP¥', code: 'JPY', name: 'Japanese Yen' },
	{ pattern: /¥/, symbol: '¥', code: 'JPY / CNY', name: 'Japanese Yen / Chinese Yuan' },
	{ pattern: /\bAU?\$|\bAUD\b/, symbol: 'A$', code: 'AUD', name: 'Australian Dollar' },
	{ pattern: /\bCA?\$|\bCAD\b/, symbol: 'C$', code: 'CAD', name: 'Canadian Dollar' },
	{ pattern: /\bHK\$|\bHKD\b/, symbol: 'HK$', code: 'HKD', name: 'Hong Kong Dollar' },
	{ pattern: /\bSG?\$|\bSGD\b/, symbol: 'S$', code: 'SGD', name: 'Singapore Dollar' },
	{ pattern: /\bNT\$|\bTWD\b/, symbol: 'NT$', code: 'TWD', name: 'New Taiwan Dollar' },
	{ pattern: /\bNZ\$|\bNZD\b/, symbol: 'NZ$', code: 'NZD', name: 'New Zealand Dollar' },
	{ pattern: /\bR\$|\bBRL\b/, symbol: 'R$', code: 'BRL', name: 'Brazilian Real' },
	{ pattern: /\bMex\$|\bMXN\b/, symbol: 'Mex$', code: 'MXN', name: 'Mexican Peso' },
	{ pattern: /\bCHF\b/, symbol: 'CHF', code: 'CHF', name: 'Swiss Franc' },
	{ pattern: /\bSEK\b/, symbol: 'SEK', code: 'SEK', name: 'Swedish Krona' },
	{ pattern: /\bNOK\b/, symbol: 'NOK', code: 'NOK', name: 'Norwegian Krone' },
	{ pattern: /\bDKK\b/, symbol: 'DKK', code: 'DKK', name: 'Danish Krone' },
	{ pattern: /\bZAR\b/, symbol: 'ZAR', code: 'ZAR', name: 'South African Rand' },
	{ pattern: /\bSAR\b/, symbol: 'SAR', code: 'SAR', name: 'Saudi Riyal' },
	{ pattern: /\bAED\b/, symbol: 'AED', code: 'AED', name: 'UAE Dirham' },
];

function getFinancialCurrencyNote(key: string, value: string): string | null {
	if (!FINANCIAL_DETAIL_KEYS.has(key) || !value) return null;
	const notes: string[] = [];
	const seenCodes = new Set<string>();
	for (const entry of CURRENCY_SYMBOL_NOTES) {
		if (!entry.pattern.test(value)) continue;
		if (entry.code === 'JPY / CNY' && (seenCodes.has('JPY') || seenCodes.has('CNY'))) continue;
		if (seenCodes.has(entry.code)) continue;
		if (new RegExp(`\\b${entry.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(value)) continue;
		seenCodes.add(entry.code);
		const label = entry.symbol === entry.code ? `${entry.code} (${entry.name})` : `${entry.symbol} = ${entry.code} (${entry.name})`;
		notes.push(label);
	}
	return notes.length > 0 ? notes.join(' · ') : null;
}

function enrichedDetailCardClass(key: string): string {
	if (MILITARY_DETAIL_KEYS.has(key)) {
		return 'p-detail-card--military';
	}
	switch (key) {
		case 'occupation':
		case 'title':
		case 'yearsActive':
		case 'officesHeld':
			return 'p-detail-card--orange';
		case 'knownFor':
		case 'notableWorks':
		case 'genres':
		case 'instruments':
		case 'labels':
		case 'formerlyOf':
			return 'p-detail-card--violet';
		case 'educationSummary':
		case 'awards':
			return 'p-detail-card--sky';
		case 'netWorth':
		case 'revenue':
		case 'netIncome':
		case 'assets':
		case 'employees':
			return 'p-detail-card--amber';
		case 'familyAndRelatives':
			return 'p-detail-card--rose';
		case 'ownershipHierarchy':
			return 'p-detail-card--sky';
		case 'soleFirmBridges':
			return 'p-detail-card--bridge';
		case 'companyType':
		case 'industry':
		case 'products':
		case 'services':
		case 'areaServed':
		case 'divisions':
		case 'predecessor':
		case 'successor':
		case 'jurisdiction':
		case 'parentAgency':
		case 'isin':
			return 'p-detail-card--slate';
		default:
			return 'p-detail-card--default';
	}
}

const SPECIAL_FLAG_LABELS: Record<string, string> = {
	'eu': 'European Union',
	'un': 'United Nations',
	'xk': 'Kosovo',
	'gb-eng': 'England',
	'gb-sct': 'Scotland',
	'gb-wls': 'Wales',
	'gb-nir': 'Northern Ireland',
};

function getFlagLabel(code: string): string {
	const c = String(code || '').toLowerCase();
	if (SPECIAL_FLAG_LABELS[c]) return SPECIAL_FLAG_LABELS[c];
	try {
		if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function' && /^[a-z]{2}$/.test(c)) {
			const dn = new Intl.DisplayNames(['en'], { type: 'region' });
			return dn.of(c.toUpperCase()) || c.toUpperCase();
		}
	} catch {
		/* ignore */
	}
	return c.toUpperCase();
}

/** Compact display / input canonical form: MM-DD-YYYY (partial → MM-YYYY or YYYY). */

/** Humanize enrich/hydrate wall time for the Enrichment results chip. */
function formatEnrichDurationMs(ms: number | null | undefined): string {
	const n = Math.max(0, Math.round(Number(ms) || 0));
	const totalSec = Math.floor(n / 1000);
	const m = Math.floor(totalSec / 60);
	const s = totalSec % 60;
	if (m <= 0) return `${s}s`;
	return `${m}m ${s}s`;
}

function formatDisplayDateShort(iso?: string | null): string {
	const raw = String(iso || '').trim();
	if (!raw) return '';
	const parsed = normalizeIsoDate(raw).date || raw;
	const ymd = parsed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (ymd) return `${ymd[2]}-${ymd[3]}-${ymd[1]}`;
	const us = parsed.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
	if (us) {
		return `${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}-${us[3]}`;
	}
	const ym = parsed.match(/^(\d{4})-(\d{2})$/);
	if (ym) return `${ym[2]}-${ym[1]}`;
	const y = parsed.match(/^(\d{4})$/);
	if (y) return y[1];
	return raw;
}

/** Spacious display: November 26, 2026 / November 2026 / 2026. */
function formatDisplayDateLong(iso?: string | null): string {
	const raw = String(iso || '').trim();
	if (!raw) return '';
	const parsed = normalizeIsoDate(raw).date || raw;
	const ymd = parsed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (ymd) {
		const month = Number(ymd[2]);
		const day = Number(ymd[3]);
		if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
			return `${DISPLAY_MONTH_NAMES[month - 1]} ${day}, ${ymd[1]}`;
		}
	}
	const us = parsed.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
	if (us) {
		const month = Number(us[1]);
		const day = Number(us[2]);
		if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
			return `${DISPLAY_MONTH_NAMES[month - 1]} ${day}, ${us[3]}`;
		}
	}
	const ym = parsed.match(/^(\d{4})-(\d{2})$/);
	if (ym) {
		const month = Number(ym[2]);
		if (month >= 1 && month <= 12) return `${DISPLAY_MONTH_NAMES[month - 1]} ${ym[1]}`;
	}
	const mmYyyy = parsed.match(/^(\d{2})-(\d{4})$/);
	if (mmYyyy) {
		const month = Number(mmYyyy[1]);
		if (month >= 1 && month <= 12) return `${DISPLAY_MONTH_NAMES[month - 1]} ${mmYyyy[2]}`;
	}
	const y = parsed.match(/^(\d{4})$/);
	if (y) return y[1];
	return formatDisplayDateShort(raw) || raw;
}

/** Header status chip dates: Dec 11, 2025 / Dec 2025 / 2025. */
function formatDisplayDateAbbrev(iso?: string | null): string {
	const raw = String(iso || '').trim();
	if (!raw) return '';
	const parsed = normalizeIsoDate(raw).date || raw;
	const ymd = parsed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (ymd) {
		const month = Number(ymd[2]);
		const day = Number(ymd[3]);
		if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
			return `${DISPLAY_MONTH_ABBREV[month - 1]} ${String(day).padStart(2, '0')}, ${ymd[1]}`;
		}
	}
	const us = parsed.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
	if (us) {
		const month = Number(us[1]);
		const day = Number(us[2]);
		if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
			return `${DISPLAY_MONTH_ABBREV[month - 1]} ${String(day).padStart(2, '0')}, ${us[3]}`;
		}
	}
	const ym = parsed.match(/^(\d{4})-(\d{2})$/);
	if (ym) {
		const month = Number(ym[2]);
		if (month >= 1 && month <= 12) return `${DISPLAY_MONTH_ABBREV[month - 1]} ${ym[1]}`;
	}
	const mmYyyy = parsed.match(/^(\d{2})-(\d{4})$/);
	if (mmYyyy) {
		const month = Number(mmYyyy[1]);
		if (month >= 1 && month <= 12) return `${DISPLAY_MONTH_ABBREV[month - 1]} ${mmYyyy[2]}`;
	}
	const y = parsed.match(/^(\d{4})$/);
	if (y) return y[1];
	return formatDisplayDateShort(raw) || raw;
}

type ProfileInactiveReason = 'banned' | 'barred' | 'terminated' | 'deceased' | 'liquidated';

/**
 * Reason chip for inactive dossiers. People with an endDate default to deceased;
 * firms pick banned|barred|terminated|liquidated from status / FINRA / summary clues.
 */
function profileInactiveReason(
	p: Pick<Profile, 'profileType' | 'status' | 'summary' | 'metadata'>,
): ProfileInactiveReason {
	if (p.profileType === 'person') return 'deceased';
	const meta = (p.metadata || {}) as Record<string, unknown>;
	const blob = [
		p.status,
		meta.status,
		meta.orgStatus,
		meta.operatingStatus,
		meta.operationalStatus,
		meta.finraFirmStatus,
		meta.eoStatus,
		meta.freeOrgStatus,
		meta.notes,
		p.summary,
	]
		.map((v) =>
			String(v || '')
				.trim()
				.toLowerCase(),
		)
		.filter(Boolean)
		.join(' ');
	if (/\bbanned\b/.test(blob)) return 'banned';
	if (/\bbarred\b/.test(blob)) return 'barred';
	if (/\b(liquidat|dissolv|defunct|wound\s+up|ceased\s+operations)\b/.test(blob)) return 'liquidated';
	if (/\b(terminat|expelled|revoked|withdrawn|cancelled|canceled|closed|inactive_terminated)\b/.test(blob)) {
		return 'terminated';
	}
	return 'terminated';
}

/**
 * Left-of-Edit status line:
 * - active / active since Dec 11, 2025
 * - inactive (terminated) / inactive since Dec 01, 2077 (banned|barred|terminated|deceased|liquidated)
 *
 * Defaults to active unless endDate, closed clues, or known-inactive FINRA/SEC scopes say otherwise.
 */
function profileLifecycleStatusChip(
	p: Pick<
		Profile,
		| 'profileType'
		| 'status'
		| 'startDate'
		| 'endDate'
		| 'summary'
		| 'metadata'
		| 'hasLiveSourceUrl'
		| 'hasActiveFinraScope'
		| 'hasActiveTicker'
		| 'hasRecentActivity'
	>,
	_identifiers?: Array<{ scheme: string; value: string }> | null,
): { active: boolean; label: string; title: string } {
	const personInactive = personHasInactiveFinraSecScopes(p);
	const firmInactive =
		p.profileType === 'firm' && firmLooksFinraInactive(p) && !firmHasActiveFinraScope(p);
	const ended = profileHasEnded(p) || orgHasClosedClues(p) || personInactive || firmInactive;
	if (ended) {
		const reason = profileInactiveReason(p);
		const since = formatDisplayDateAbbrev(p.endDate);
		const label = since ? `inactive since ${since} (${reason})` : `inactive (${reason})`;
		return {
			active: false,
			label,
			title: since
				? `Inactive since ${since} — ${reason}`
				: `Inactive (${reason}); set an end date to show “inactive since …”`,
		};
	}
	const since = formatDisplayDateAbbrev(p.startDate);
	const label = since ? `active since ${since}` : 'active';
	return {
		active: true,
		label,
		title: since ? `Active since ${since}` : 'Active; set a start date to show “active since …”',
	};
}

/** Default string helper: compact MM-DD-YYYY (inputs, titles, fallbacks). */
function formatDisplayDate(iso?: string | null): string {
	return formatDisplayDateShort(iso);
}

/** Normalize typed date input to MM-DD-YYYY when parseable (keeps MMDDYYYY / long names accepted). */
function formatDateDraftOnBlur(raw: string): string {
	const trimmed = String(raw || '').trim();
	if (!trimmed) return '';
	const iso = normalizeIsoDate(trimmed).date;
	if (!iso) return trimmed;
	return formatDisplayDateShort(iso) || trimmed;
}

function sameProfileDate(a?: string | null, b?: string | null): boolean {
	const na = normalizeIsoDate(String(a || '').trim()).date || String(a || '').trim() || null;
	const nb = normalizeIsoDate(String(b || '').trim()).date || String(b || '').trim() || null;
	return na === nb;
}

/** Responsive date: long form from `sm` up, compact MM-DD-YYYY on narrow viewports. */
function ProfileDate({
	iso,
	className,
	precision,
}: {
	iso?: string | null;
	className?: string;
	/** When set (historic_event), truncate display to year/month so coarse dates do not look exact. */
	precision?: string | null;
}) {
	const p = String(precision || '').toLowerCase();
	const trimmed =
		p === 'year' ?
			String(iso || '')
				.trim()
				.slice(0, 4)
		: p === 'month' ?
			String(iso || '').trim().length >= 7 ?
				String(iso || '')
					.trim()
					.slice(0, 7)
			:	String(iso || '')
					.trim()
					.slice(0, 4)
		:	iso;
	const short = formatDisplayDateShort(trimmed);
	const long = formatDisplayDateLong(trimmed);
	if (!short && !long) return null;
	const precisionLabel =
		p === 'year' ? 'year'
		: p === 'month' ? 'month'
		: p === 'unknown' ? '~'
		: null;
	const body =
		!long || long === short ?
			<span className={className}>{short || long}</span>
		:	<span className={className}>
				<span className='p-date-short'>{short}</span>
				<span className='p-date-long'>{long}</span>
			</span>;
	if (!precisionLabel || p === 'day') return body;
	return (
		<span className='p-date-precision-wrap'>
			{body}
			<span className='p-date-precision-tag' title={`Date precision: ${p}`}>
				{precisionLabel}
			</span>
		</span>
	);
}

const SUMMARY_MONTH_NAMES = DISPLAY_MONTH_NAMES;

/** Summary-section only: November 22, 2026 / June 2026 / 1995 – 1999 / October 2008 – present. */
function formatSummaryDatePart(part: string): string {
	const s = String(part || '').trim();
	if (!s) return '';
	if (/^present$/i.test(s)) return 'present';
	const long = formatDisplayDateLong(s);
	if (long && long !== s) return long;
	const seasonYear = s.match(/^(Spring|Summer|Fall|Autumn|Winter)\s+((?:1[6-9]|20)\d{2})$/i);
	if (seasonYear) return `${seasonYear[1]} ${seasonYear[2]}`;
	return s;
}

function summaryDatePartHasMonth(part: string): boolean {
	const s = String(part || '').trim();
	const hasNamedMonth = SUMMARY_MONTH_NAMES.some((month) => new RegExp(`\\b${month.slice(0, 3)}(?:${month.slice(3)})?\\b`, 'i').test(s));
	return hasNamedMonth || /\b(?:0?[1-9]|1[0-2])[-/](?:\d{1,2}[-/])?\d{2,4}\b/.test(s) || /\b(?:1[6-9]|20)\d{2}[-/](?:0?[1-9]|1[0-2])\b/.test(s);
}

function formatSummaryDateLabel(label: string): string {
	const raw = String(label || '').trim();
	if (!raw) return '';
	let formatted = '';
	// En/em dash ranges (preferred in curated summaries).
	const enRange = raw.match(/^(.+?)\s*[–—]\s*(.+)$/);
	if (enRange) {
		const start = enRange[1];
		const end = enRange[2];
		formatted = `${formatSummaryDatePart(start)} – ${formatSummaryDatePart(end)}`;
	} else {
		// Hyphen year–year / year–present only (avoid splitting MM-DD-YYYY).
		const yearRange = raw.match(/^((?:1[6-9]|20)\d{2})\s*-\s*((?:1[6-9]|20)\d{2}|present|Present)$/i);
		if (yearRange) {
			formatted = `${formatSummaryDatePart(yearRange[1])} – ${formatSummaryDatePart(yearRange[2])}`;
		} else {
			const mmYyyyRange = raw.match(/^(\d{2}-(?:1[6-9]|20)\d{2})\s*-\s*((?:1[6-9]|20)\d{2}|\d{2}-(?:1[6-9]|20)\d{2}|present|Present)$/i);
			if (mmYyyyRange) {
				formatted = `${formatSummaryDatePart(mmYyyyRange[1])} – ${formatSummaryDatePart(mmYyyyRange[2])}`;
			} else {
				formatted = formatSummaryDatePart(raw);
			}
		}
	}
	// Summary dates render in capital case (AUGUST 14, 2026).
	// Keep decade plural "s" lowercase (1950s, Mid-1840s) — not 1950S.
	return formatted.toUpperCase().replace(/\b((?:1[6-9]|20)\d{2})S\b/g, '$1s');
}

function formatExactDate(iso?: string | null): string {
	return formatDisplayDateShort(iso);
}

function formatMonthYear(iso?: string | null): string {
	return formatDisplayDateShort(iso);
}

function buildDateSpanText(
	formatOne: (iso?: string | null) => string,
	startDate?: string | null,
	endDate?: string | null,
	isCurrent?: boolean | null,
	opts?: { employedSince?: boolean; isEducation?: boolean },
): string | null {
	const s = formatOne(startDate);
	const e = formatOne(endDate);
	if (s && e) return s === e ? s : `${s} → ${e}`;
	if (s) {
		if (opts?.employedSince) {
			return (
				isCurrent === true ? `Employed since ${s}`
				: isCurrent === false ? s
				: `${s} → Present`
			);
		}
		return isCurrent === false ? s : `${s} → Present`;
	}
	if (e) return opts?.isEducation ? `Grad. ${e}` : `Ended ${e}`;
	return null;
}

function formatEmploymentDateSpan(startDate?: string | null, endDate?: string | null, isCurrent?: boolean | null): string | null {
	return buildDateSpanText(formatDisplayDateShort, startDate, endDate, isCurrent, { employedSince: true });
}

function formatDateSpan(startDate?: string | null, endDate?: string | null, isCurrent?: boolean | null, isEducation?: boolean): string | null {
	return buildDateSpanText(formatDisplayDateShort, startDate, endDate, isCurrent, { isEducation });
}

/** Responsive span text for employment / education / connected-event chips. */
function ProfileDateSpanText({
	startDate,
	endDate,
	isCurrent,
	isEducation,
	employedSince,
	className,
}: {
	startDate?: string | null;
	endDate?: string | null;
	isCurrent?: boolean | null;
	isEducation?: boolean;
	employedSince?: boolean;
	className?: string;
}) {
	const short = buildDateSpanText(formatDisplayDateShort, startDate, endDate, isCurrent, { employedSince, isEducation });
	const long = buildDateSpanText(formatDisplayDateLong, startDate, endDate, isCurrent, { employedSince, isEducation });
	if (!short && !long) return null;
	if (!long || long === short) return <span className={className}>{short || long}</span>;
	return (
		<span className={className}>
			<span className='p-date-short'>{short}</span>
			<span className='p-date-long'>{long}</span>
		</span>
	);
}

const SUMMARY_YEAR_TOKEN =
	'(?:1[6-9]|20)\\d{2}(?:\\s*[–—-]\\s*(?:(?:1[6-9]|20)\\d{2}|present|Present))?|\\d{4}-\\d{2}-\\d{2}|\\d{2}-\\d{2}-\\d{4}|\\d{2}-\\d{4}(?:\\s*[–—-]\\s*(?:(?:1[6-9]|20)\\d{2}|\\d{2}-\\d{4}|present|Present))?|\\d{4}-\\d{2}(?:\\s*[–—-]\\s*(?:(?:1[6-9]|20)\\d{2}|\\d{4}-\\d{2}|present|Present))?';
const SUMMARY_YEAR_RE = new RegExp(`\\b(?:${SUMMARY_YEAR_TOKEN})\\b`, 'g');
const SUMMARY_YEAR_CONNECTOR_RE = /(?:In|From|During|By|Until|Since|After|Before)\s+$/i;
const SUMMARY_HEADING_RE = /^#{1,3}\s+(.+)$/;
const SUMMARY_BULLET_RE = /^(?:[-*•]|\d+[.)])\s+(.+)$/;
// Prefer full dates (YYYY-MM-DD / MM-DD-YYYY) before bare years so
// "2025-06-09 — …" does not split into date=2025 + text="06-09 — …".
/** Date labels include Post/Pre/After/Before + year and optional trailing `(title)`. */
const SUMMARY_DATED_BULLET_RE =
	/^(?:\*\*)?((?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+(?:1[6-9]|20)\d{2}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(?:1[6-9]|20)\d{2}|(?:Spring|Summer|Fall|Autumn|Winter)\s+(?:1[6-9]|20)\d{2}|(?:1[6-9]|20)\d{2}-\d{2}-\d{2}|\d{2}-\d{2}-(?:1[6-9]|20)\d{2}|(?:1[6-9]|20)\d{2}-\d{2}(?:-\d{2})?\s*[–—-]\s*(?:(?:1[6-9]|20)\d{2}-\d{2}(?:-\d{2})?|present|Present)|(?:(?:Late|Early|Mid)(?:-|\s+))?(?:1[6-9]|20)\d{2}s?\s*[–—-]\s*(?:(?:(?:Late|Early|Mid)(?:-|\s+))?(?:1[6-9]|20)\d{2}s?|present|Present)|(?:1[6-9]|20)\d{2}\s*[–—-]\s*(?:(?:1[6-9]|20)\d{2}|present|Present)|(?:1[6-9]|20)\d{2}-\d{2}|\d{2}-(?:1[6-9]|20)\d{2}|(?:(?:Late|Early|Mid)(?:-|\s+))?(?:1[6-9]|20)\d{2}s?|(?:Post|Pre|After|Before)(?:-|\s+)(?:1[6-9]|20)\d{2}s?|(?:1[6-9]|20)\d{2}\+|(?:1[6-9]|20)\d{2})(?:\s*\([^)]*\))?(?:\*\*)?\s*[—–:\-]\s*(.+)$/i;
const SUMMARY_TITLED_BULLET_RE = /^\*\*([^*]+)\*\*\s*[—–:\-]\s*(.+)$/;
const SUMMARY_URL_RE = /^(https?:\/\/\S+)$/i;

/** Pull trailing `Source(s): research-drive/…` off claim text (no trailing period). */
function splitTrailingResearchDriveCitation(text: string): { body: string; citation: string | null } {
	const raw = String(text || '').trim();
	if (!raw) return { body: '', citation: null };
	const m = raw.match(/^(.*?)\s+((?:_*)?(?:Sources?):\s*research-drive\/[^\n_]+?)(?:_*)\.?\s*$/is);
	if (!m || !m[1]?.trim()) return { body: raw, citation: null };
	const citation = m[2]
		.replace(/^_+|_+$/g, '')
		.replace(/\.\s*$/, '')
		.trim();
	return { body: m[1].trim(), citation: citation || null };
}

/** Style research-drive source citations italic + teal inside markdown HTML. */
function styleResearchDriveCitationsInHtml(html: string): string {
	return String(html || '').replace(
		/((?:Sources?):\s*research-drive\/[^<]+?)(\.?)/gi,
		(_m, cite: string, _dot: string) => `<span class="p-cite-teal">${cite.replace(/\.\s*$/, '').trim()}</span>`,
	);
}

type PeerHighlightTarget = {
	target: string;
	name: string;
	href: string;
};

type ProfileHighlightMatcher = {
	regex: RegExp;
	exactCaseTerms: Set<string>;
	peerRegex: RegExp | null;
	peerExactCaseTerms: Set<string>;
	peerTargets: Map<string, PeerHighlightTarget>;
	peerAcronymTargets: Map<string, Array<{ target: PeerHighlightTarget; contextName: string }>>;
	onJumpProfile?: (idOrSlug: string) => void;
};

const ProfileHighlightContext = createContext<ProfileHighlightMatcher | null>(null);

const HIGHLIGHT_STOP_TERMS = new Set([
	'the',
	'and',
	'inc',
	'llc',
	'corp',
	'ltd',
	'bank',
	'company',
	'group',
	'trust',
	'partners',
	'holdings',
	'financial',
	'capital',
	'services',
	'management',
	'fund',
	'state',
	'united states',
	'america',
	'american',
	'national',
	'federal',
	'general',
	'first',
	'public',
	'us',
	'uk',
	'ok',
	'tx',
	'ca',
	'ny',
	'co',
	'na',
	'pc',
	'lp',
	'llp',
	'hired',
	'found',
	'founded',
	'known',
	'media',
	'network',
	'global',
	'world',
	'union',
	'energy',
	'power',
	'market',
	'markets',
	'ventures',
	'technologies',
	'technology',
]);

const INFOBOX_BLEED_ALIAS_RE =
	/\b(?:Type\s+(?:Public|Private)|Traded\s+as|Industry\s+[A-Z]|Founded\s+\d{4}|Headquarters\s+[A-Z]|Predecessor\s+[A-Z]|President\s+[A-Z]|Established\s+\d{4})\b/;

const HIGHLIGHT_RECORD_CORPUS_RE = /(?:okcr|deed|land|knowledge-sqlite|legal-docs|bryan-ucc|govinfo|oscn|cfpb|courtlistener|finra|sec|edgar|filing|ocr)/i;

const RAW_URL_SPLIT_RE = /(https?:\/\/[^\s<>"')]+|www\.[A-Za-z0-9.-]+\.[A-Za-z]{2,}[^\s<>"')]*|\b[A-Za-z0-9.-]+\.(?:com|org|gov|edu|net|io|us|co)\/[^\s<>"')]+)/gi;
const IS_RAW_URL_RE = /^(?:https?:\/\/|www\.|[A-Za-z0-9.-]+\.(?:com|org|gov|edu|net|io|us|co)\/)/i;

function isStructuredRecordText(text: string): boolean {
	if (!text) return false;
	if (/\bI-\d{4}-\d{3,}\b/.test(text)) return true;
	// OKCR-style ALL-CAPS party arrow, or labeled Grantor → Grantee (TX PublicSearch).
	if (/\b[A-Z][A-Z0-9.,'&/\s]{2,}\s→\s[A-Z][A-Z0-9.,'&/\s]{2,}\b/.test(text)) return true;
	if (/\bGrantor\s*:\s*.+?\s*→\s*Grantee\s*:/i.test(text)) return true;
	if (/\b(?:Texas|Oklahoma)\s*[·•]\s*[^·:\n]+\sCounty\b/i.test(text)) return true;
	if (
		/\b(?:DEED OF TRUST|RELEASE(?: OF LIEN)?|ASSIGNMENT OF LIEN|WARRANTY DEED|SPECIAL WARRANTY DEED|QUITCLAIM|TRUSTEE DEED|ABSTRACT OF JUDGMENT|FINANCING STATEMENT|MTG|QCD|WD|REL MTG)\b/i.test(
			text,
		)
	) {
		return true;
	}
	if (/\bLegal\s*:\s*(?:Subdivision|S\d{1,2}\s+T\d{1,2}|Lot\b|Block\b)/i.test(text)) return true;
	PLSS_LAND_AREA_RE.lastIndex = 0;
	return PLSS_LAND_AREA_RE.test(text);
}

function isHighlightableTimelineEntry(entry: { angle?: string | null; entryKind?: string | null; sourceCorpus?: string | null }, title: string, summary: string): boolean {
	if (entry.angle === 'land_records') return true;
	if (entry.entryKind === 'filing') return true;
	if (entry.sourceCorpus && HIGHLIGHT_RECORD_CORPUS_RE.test(entry.sourceCorpus)) return true;
	return isStructuredRecordText(`${title} ${summary}`);
}

type LandDeedBatchFields = {
	state: string;
	county: string;
	docType: string;
	side: 'Grantor' | 'Grantee' | 'Party';
	instrument: string;
	instNum: number | null;
	grantor: string;
	grantee: string;
};

const US_STATE_ABBR_TO_NAME_CLIENT: Record<string, string> = {
	AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
	CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho',
	IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
	ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
	MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
	NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma',
	OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
	TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
	WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', DC: 'District of Columbia',
};

function expandUsStateNameClient(raw: string | null | undefined): string {
	const s = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!s) return '';
	const upper = s.toUpperCase();
	if (US_STATE_ABBR_TO_NAME_CLIENT[upper]) return US_STATE_ABBR_TO_NAME_CLIENT[upper]!;
	// Canonicalize ALL-CAPS / odd-case full names ("OKLAHOMA" → "Oklahoma") so
	// company strings like "… OF OKLAHOMA INC" cannot leak into place prefixes.
	for (const name of Object.values(US_STATE_ABBR_TO_NAME_CLIENT)) {
		if (name.toUpperCase() === upper) return name;
	}
	if (/^[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*$/.test(s)) return s;
	return US_STATE_ABBR_TO_NAME_CLIENT[s.replace(/\./g, '').toUpperCase()] || s;
}

/** Pull state from geo_label ("Dallas County, TX") or metadata for deed place labels. */
function deedStateFromEntry(entry: {
	title?: string | null;
	summary?: string | null;
	geoLabel?: string | null;
	sourceCorpus?: string | null;
	metadata?: Record<string, unknown> | null;
}): string {
	const meta = (entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}) as Record<string, unknown>;
	if (typeof meta.state === 'string' && meta.state.trim()) return expandUsStateNameClient(meta.state);
	if (typeof meta.stateCode === 'string' && meta.stateCode.trim()) return expandUsStateNameClient(meta.stateCode);
	const geo = String(entry.geoLabel || meta.geoLabel || '').trim();
	if (geo) {
		const afterComma = geo.match(/,\s*([^,]+)\s*$/)?.[1]?.trim();
		const expanded = expandUsStateNameClient(afterComma);
		if (expanded) return expanded;
	}
	const blob = `${entry.title || ''}\n${entry.summary || ''}`;
	// Prefer explicit place cues; avoid matching "… OF OKLAHOMA INC" inside party names.
	const named =
		blob.match(/\b(?:State\s+of\s+)?(Oklahoma|Texas|California|Kansas|Arkansas|New Mexico|Colorado)\s*(?:·|•|,|\s+County)\b/i)?.[1] ||
		blob.match(/(?<!\bOF\s)\b(Oklahoma|Texas|California|Kansas|Arkansas|New Mexico|Colorado)\b/i)?.[1];
	if (named) return expandUsStateNameClient(named);
	const corpus = String(entry.sourceCorpus || meta.sourceCorpus || '').toLowerCase();
	if (
		corpus.startsWith('publicsearch') ||
		corpus.startsWith('tyler-deeds') ||
		/\bPublicSearch\b/i.test(blob)
	) {
		return 'Texas';
	}
	const county =
		String(meta.county || '')
			.replace(/,\s*[A-Za-z]{2}$/i, '')
			.trim() ||
		blob.match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+County)\b/)?.[1] ||
		'';
	const instrument =
		String(meta.instrument || '').trim() ||
		blob.match(/\b(I-\d{4}-\d+)\b/i)?.[1] ||
		blob.match(/\b([A-Z]\d{6,14})\b/i)?.[1] ||
		blob.match(/\b(\d{8,14})\b/)?.[1] ||
		'';
	const inferred = inferDeedStateFromCountyInstrument({ county, instrument, blob });
	if (inferred) return inferred;
	// OKCR I-YYYY-NNNNNN only — never treat bare TX numeric / D-prefix ids as Oklahoma.
	if (isOkcrInstrumentId(instrument) || /\bI-\d{4}-\d+\b/i.test(blob)) return 'Oklahoma';
	if (isTexasStyleInstrumentId(instrument)) return 'Texas';
	if (corpus.includes('okcr') || corpus.includes('knowledge-sqlite') || corpus.includes('fill-all-deed')) {
		return 'Oklahoma';
	}
	return '';
}

function formatDeedPlacePrefixClient(state: string, county: string): string {
	const st = expandUsStateNameClient(state);
	const coRaw = String(county || '')
		.replace(/,\s*[A-Za-z]{2}$/i, '')
		.trim();
	const co = coRaw ? formatDeedCountyLabel(coRaw) : '';
	if (st && co) return `${st} · ${co}`;
	if (co) return co;
	if (st) return st;
	return '';
}

function abbreviateUsStateClient(raw: string | null | undefined): string {
	const full = expandUsStateNameClient(raw);
	if (!full) return '';
	const upper = full.toUpperCase();
	for (const [abbr, name] of Object.entries(US_STATE_ABBR_TO_NAME_CLIENT)) {
		if (name.toUpperCase() === upper) return abbr;
	}
	const s = String(raw || '').trim();
	if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
	return '';
}

type SelCreateDeedPlace = {
	city: string | null;
	county: string | null;
	state: string | null;
	stateCode: string | null;
	raw: string;
	instrument: string | null;
};

/** Walk from a right-click target up to a land-deed card and pull State · County (+ city when present). */
function extractDeedPlaceFromSelectionTarget(targetEl: HTMLElement | null): SelCreateDeedPlace | null {
	if (!targetEl) return null;
	const deedEl = targetEl.closest('.p-summary-tl-deed, .p-tl-point.p-summary-tl-deed') as HTMLElement | null;
	if (!deedEl) {
		// Timeline land_records cards use p-summary-tl-deed; also accept any p-tl-point whose title looks like a deed place.
		const point = targetEl.closest('.p-tl-point') as HTMLElement | null;
		if (!point) return null;
		const blob = (point.innerText || '').replace(/\s+/g, ' ').trim();
		if (
			!/\b(?:Texas|Oklahoma)\s*[·•]\s*[^·:\n]+\sCounty\b/i.test(blob) &&
			!/\bI-\d{4}-\d+\b/i.test(blob) &&
			!/\b(?:Grantor|Grantee|Warranty Deed|Deed of Trust|Mortgage)\b/i.test(blob)
		) {
			return null;
		}
		return parseDeedPlaceBlob(blob);
	}
	return parseDeedPlaceBlob((deedEl.innerText || '').replace(/\s+/g, ' ').trim());
}

function parseDeedPlaceBlob(blob: string): SelCreateDeedPlace | null {
	const raw = String(blob || '').replace(/\s+/g, ' ').trim();
	if (!raw) return null;
	const parsed = parseSummaryLandDeedPresentation(raw);
	let county = (parsed?.county || '').trim() || null;
	let state = (parsed?.state || '').trim() || null;
	const instrument = (parsed?.instrument || raw.match(/\b(I-\d{4}-\d+)\b/i)?.[1] || '').trim() || null;
	if (!county) {
		county =
			raw.match(/(?:^|[·•]\s*)([^·:]+\sCounty)\b/i)?.[1]?.trim() ||
			raw.match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+County)\b/)?.[1]?.trim() ||
			null;
	}
	if (!state) {
		state =
			expandUsStateNameClient(
				raw.match(
					/^((?:Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|District of Columbia))\s*[·•]/i,
				)?.[1],
			) ||
			inferDeedStateFromCountyInstrument({ county, instrument, blob: raw }) ||
			null;
	}
	state = expandUsStateNameClient(state) || state;
	const stateCode = abbreviateUsStateClient(state) || null;
	// Soft city from subdivision / "City of X" when present on the legal line.
	let city: string | null =
		raw.match(/\bCity of ([A-Z][A-Za-z.'’\-]+(?:\s+[A-Z][A-Za-z.'’\-]+){0,2})\b/i)?.[1]?.trim() ||
		raw.match(/\b(?:in|of)\s+([A-Z][A-Za-z.'’\-]+(?:\s+[A-Z][A-Za-z.'’\-]+)?),\s*(?:[A-Z]{2}|Oklahoma|Texas)\b/)?.[1]?.trim() ||
		null;
	if (city && /\bCounty\b/i.test(city)) city = null;
	if (!county && !state) return null;
	const placeRaw =
		[city, county, stateCode || state].filter(Boolean).join(', ') ||
		formatDeedPlacePrefixClient(state || '', county || '') ||
		raw.slice(0, 120);
	return {
		city,
		county,
		state: state || null,
		stateCode,
		raw: placeRaw,
		instrument,
	};
}

function formatSelCreateDeedPlaceHint(place: SelCreateDeedPlace | null): string {
	if (!place) return '';
	const co = String(place.county || '').replace(/\s+County$/i, '').trim();
	const st = place.stateCode || abbreviateUsStateClient(place.state) || place.state || '';
	if (place.city && co && st) return `Search scoped to ${place.city}, ${co} County, ${st}`;
	if (co && st) return `Search scoped to ${co} County, ${st}`;
	if (st) return `Search scoped to ${st}`;
	if (co) return `Search scoped to ${co} County`;
	return '';
}

/** Option 1 compact place: "Washington County, OK". */
function formatDeedCompactPlaceClient(state: string, county: string): string {
	const co = String(county || '')
		.replace(/,\s*[A-Za-z]{2}$/i, '')
		.trim();
	const abbr = abbreviateUsStateClient(state);
	if (co && abbr) return `${co}, ${abbr}`;
	if (co) return co;
	if (abbr) return abbr;
	return '';
}

/** Option 1 header: County, ST · Type · Instrument (once — no tag/pill echoes). */
function formatDeedCompactHeaderClient(opts: {
	state?: string | null;
	county?: string | null;
	docType?: string | null;
	instrument?: string | null;
	fallbackTitle?: string | null;
}): string {
	const place = formatDeedCompactPlaceClient(opts.state || '', opts.county || '');
	const type = String(opts.docType || '').trim() || null;
	const inst = String(opts.instrument || '').trim() || null;
	const parts = [place || null, type, inst].filter(Boolean) as string[];
	if (parts.length >= 2 || (parts.length === 1 && (type || inst))) return parts.join(' · ');
	if (place) return place;
	return String(opts.fallbackTitle || '').trim();
}

/** Overview / Timeline party line: grantor ↔ grantee. */
function formatDeedPartiesDisplay(parties: string): string {
	return String(parties || '')
		.replace(/\s*→\s*/g, ' ↔ ')
		.replace(/\s*<->\s*/g, ' ↔ ')
		.replace(/\s+/g, ' ')
		.trim();
}

/** Ensure land_records timeline titles lead with State · County. */
function formatLandDeedDisplayTitle(entry: {
	angle?: string | null;
	title?: string | null;
	summary?: string | null;
	geoLabel?: string | null;
	sourceCorpus?: string | null;
	metadata?: Record<string, unknown> | null;
}, fallbackTitle: string): string {
	if (String(entry.angle || '').toLowerCase() !== 'land_records') return fallbackTitle;
	let title = String(fallbackTitle || entry.title || '').trim();
	if (!title) return title;
	// Normalize bracket OKCR titles: "[Bryan County] MTG …" → "Bryan County: MTG …"
	title = title.replace(/^\[([^\]\n]+\sCounty)\]\s*/i, '$1: ');
	const meta = (entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}) as Record<string, unknown>;
	const county =
		String(meta.county || '')
			.replace(/,\s*[A-Za-z]{2}$/i, '')
			.trim() ||
		(title.match(/(?:^|·\s*)([^·:]+\sCounty)\b/i)?.[1] || '').trim() ||
		(title.match(/^([^:]+County)\s*:/i)?.[1] || '').trim();
	const state = deedStateFromEntry(entry);
	const stateCode =
		normalizeDeedStateCode(String(meta.stateCode || meta.state || state || ''), {
			corpus: entry.sourceCorpus,
		}) || '';
	// Bare titles with enough metadata → rebuild canonical `{State} · {County}: …`
	if (
		!hasDeedStatePlacePrefix(title) &&
		county &&
		(meta.docType || meta.instrument) &&
		(stateCode || state)
	) {
		const heading = formatDeedHeading({
			stateCode: stateCode || undefined,
			state,
			county,
			docType: String(meta.docType || '') || null,
			instrument: String(meta.instrument || '') || null,
			partyRole: String(meta.partyRole || '') || null,
			corpus: entry.sourceCorpus,
		});
		if (heading && hasDeedStatePlacePrefix(heading)) return heading;
	}
	const place = formatDeedPlacePrefixClient(state, county);
	if (!place) return title;
	const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	// Already has "Oklahoma · Beckham County" (exact place prefix)
	if (new RegExp(`^${esc(place)}\\b`, 'i').test(title)) return title;
	// "Beckham County: …" or "Beckham County · …"
	if (county && new RegExp(`^${esc(county)}\\b`, 'i').test(title)) {
		return title.replace(new RegExp(`^${esc(county)}`), place);
	}
	// "State of Oklahoma · Beckham County: …" / "Oklahoma · Beckham County: …"
	// → normalize leading party/state + county into geographic "Oklahoma · Beckham County"
	if (county && state) {
		const leadingStateCounty = new RegExp(
			`^(?:State\\s+of\\s+)?${esc(state)}\\s*[·•]\\s*${esc(county)}\\b`,
			'i',
		);
		if (leadingStateCounty.test(title)) {
			return title.replace(leadingStateCounty, place);
		}
		// Any other "… · Beckham County" → insert state immediately before county
		const beforeCounty = new RegExp(`(^|[·•]\\s*)${esc(county)}\\b`, 'i');
		if (beforeCounty.test(title) && !new RegExp(`${esc(state)}\\s*[·•]\\s*${esc(county)}\\b`, 'i').test(title)) {
			return title.replace(beforeCounty, `$1${place}`);
		}
	}
	return `${place} · ${title}`;
}

function parseLandDeedBatchFields(entry: {
	angle?: string | null;
	title?: string | null;
	summary?: string | null;
	geoLabel?: string | null;
	metadata?: Record<string, unknown> | null;
}): LandDeedBatchFields | null {
	if (String(entry.angle || '').toLowerCase() !== 'land_records') return null;
	const title = String(entry.title || '');
	const summary = String(entry.summary || '');
	const meta = (entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}) as Record<string, unknown>;
	const county =
		String(meta.county || '').trim() ||
		(title.match(/·\s*([^:]+\sCounty)\s*:/i)?.[1] || '').trim() ||
		(title.match(/^([^:]+County)\s*:/i)?.[1] || '').trim() ||
		'County';
	const state = deedStateFromEntry(entry);
	const docType =
		String(meta.docType || '').trim() ||
		(summary.match(/^Type:\s*(.+)$/im)?.[1] || '').trim() ||
		(title.match(/:\s*(.+?)\s+I-\d{4}-/i)?.[1] || '').trim() ||
		'Filing';
	const role = String(meta.partyRole || '');
	const arrow = summary.match(/Grantor:\s*(.+?)\s*→\s*Grantee:\s*(.+)/i);
	const grantor = (arrow?.[1] || summary.match(/^Grantor:\s*(.+)$/im)?.[1] || '').trim();
	const grantee = (arrow?.[2] || summary.match(/^Grantee:\s*(.+)$/im)?.[1] || '').trim();
	const instrument =
		String(meta.instrument || '').trim().toUpperCase() ||
		(title.match(/\b(I-\d{4}-\d+)\b/i)?.[1] || summary.match(/\b(I-\d{4}-\d+)\b/i)?.[1] || '').toUpperCase();
	const instNumMatch = instrument.match(/^I-\d{4}-(\d+)$/i);
	const instNum = instNumMatch ? Number(instNumMatch[1]) : null;
	const grantorU = grantor.toUpperCase();
	const granteeU = grantee.toUpperCase();
	let side: LandDeedBatchFields['side'] = 'Party';
	if (/grantor/i.test(role) && !/grantee/i.test(role)) side = 'Grantor';
	else if (/grantee/i.test(role) && !/grantor/i.test(role)) side = 'Grantee';
	else if (grantorU.includes('STATE OF OKLAHOMA') && !granteeU.includes('STATE OF OKLAHOMA')) side = 'Grantor';
	else if (granteeU.includes('STATE OF OKLAHOMA')) side = 'Grantee';
	return { state, county, docType, side, instrument, instNum, grantor, grantee };
}

function landDeedBatchKey(fields: LandDeedBatchFields): string {
	return `${fields.state}|${fields.county}|${fields.docType}|${fields.side}`.toLowerCase();
}

const LAND_DEED_ORG_HINT_RE =
	/\b(?:LLC|L\.?L\.?C\.?|INC|INCORPORATED|CORP|CORPORATION|LTD|LP|LLP|PLLC|TRUST|BANK|N\.?A\.?|AGENCY|AUTHORITY|DEPARTMENT|COMMISSION|COUNTY|CITY|TOWN|SOCIETY|ASSOCIATION|ASSOC|CHURCH|MINISTRY|MINISTRIES|FOUNDATION|HOLDINGS|PROPERTIES|PROPERTY|ENTERPRISES|SERVICES?|GROUP|PARTNERS|PARTNERSHIP|FARM|RANCH|ESTATE|HOA|DBA|PLUS)\b/i;

const LAND_DEED_TRUNC_EXPAND: Record<string, string> = {
	AROU: 'AROUND',
	EVERYTHIN: 'EVERYTHING',
	SOCIET: 'SOCIETY',
	SERVIC: 'SERVICE',
	COMPAN: 'COMPANY',
	ASSOCIATIO: 'ASSOCIATION',
	ASSOCIATI: 'ASSOCIATION',
	PROPERTIE: 'PROPERTIES',
	ENTERPRISE: 'ENTERPRISES',
	MANAGEMEN: 'MANAGEMENT',
	DEVELOPMEN: 'DEVELOPMENT',
};

function landDeedTitleTok(t: string): string {
	if (/^(II|III|IV|V)$/i.test(t)) return t.toUpperCase();
	if (/^(JR|SR)\.?$/i.test(t)) return `${t[0]!.toUpperCase()}${t.slice(1, 2).toLowerCase()}.`;
	if (/^[A-Za-z]\.?$/.test(t)) return `${t[0]!.toUpperCase()}.`;
	if (/^(LLC|INC|LP|LLP|PLLC|NA|DBA|AKA|FKA|HOA|USA|OK)$/i.test(t)) return t.toUpperCase().replace(/\./g, '');
	if (/^(OF|AND|THE|FOR|TO)$/i.test(t)) return t.toLowerCase();
	if (t.includes('-')) return t.split('-').map(landDeedTitleTok).join('-');
	if (/^Mc[a-z]{2,}$/i.test(t)) return `Mc${t[2]!.toUpperCase()}${t.slice(3).toLowerCase()}`;
	return `${t[0]!.toUpperCase()}${t.slice(1).toLowerCase()}`;
}

function formatLandDeedPersonTokens(tokens: string[]): string {
	const toks = tokens.filter(Boolean);
	if (!toks.length) return '';
	const suffixes = new Set(['JR', 'SR', 'II', 'III', 'IV', 'V', 'JR.', 'SR.']);
	let suffix = '';
	if (toks.length >= 2) {
		const lastTok = toks[toks.length - 1]!.toUpperCase();
		if (suffixes.has(lastTok) || suffixes.has(lastTok.replace(/\.$/, '') + '.')) {
			suffix = landDeedTitleTok(toks.pop()!);
		}
	}
	if (toks.length === 1) return landDeedTitleTok(toks[0]!);
	const last = landDeedTitleTok(toks[0]!);
	const given = toks.slice(1).map(landDeedTitleTok).join(' ');
	return suffix ? `${last}, ${given} ${suffix}` : `${last}, ${given}`;
}

function formatLandDeedPartyLabel(raw: string): string {
	const parsed = parseLandDeedParty(raw);
	return parsed.labels.join('; ') || '—';
}

type LandDeedPartyParsed = {
	labels: string[];
	displayMd: string;
	isOrg: boolean;
	entityKind: string;
	personCount: number;
	normKeys: string[];
	truncNote: string | null;
};

function parseLandDeedParty(raw: string): LandDeedPartyParsed {
	const empty: LandDeedPartyParsed = {
		labels: [],
		displayMd: '—',
		isOrg: false,
		entityKind: '—',
		personCount: 0,
		normKeys: [],
		truncNote: null,
	};
	let s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s || s === '—' || s === '-' || /^UNKNOWN$/i.test(s)) return empty;
	if (/state of oklahoma/i.test(s) && !/[;,]/.test(s) && s.split(/\s+/).length <= 6) {
		return {
			labels: ['State of Oklahoma'],
			displayMd: '**State of Oklahoma**',
			isOrg: true,
			entityKind: 'Firm',
			personCount: 0,
			normKeys: ['state of oklahoma'],
			truncNote: null,
		};
	}

	let truncNote: string | null = null;
	const expandToks = (toks: string[]) => {
		if (!toks.length) return toks;
		const last = toks[toks.length - 1]!.toUpperCase().replace(/\.$/, '');
		const expanded = LAND_DEED_TRUNC_EXPAND[last];
		if (expanded) {
			truncNote = `Raw index truncated "${landDeedTitleTok(last)}" → "${landDeedTitleTok(expanded)}"`;
			return [...toks.slice(0, -1), expanded];
		}
		return toks;
	};

	const suffixes = new Set(['JR', 'SR', 'II', 'III', 'IV', 'V', 'JR.', 'SR.']);
	let people: string[] = [];
	let isOrg = LAND_DEED_ORG_HINT_RE.test(s) || /\b(?:RULES|EVERYTHING|SOCIETY|AID|CANNABIS|PLUMBING)\b/i.test(s);

	if (s.includes(',') && !LAND_DEED_ORG_HINT_RE.test(s)) {
		for (const part of s.split(/\s*;\s*/)) {
			const p = part.trim();
			if (!p) continue;
			if (p.includes(',')) {
				const [left, right = ''] = p.split(',', 2);
				people.push(formatLandDeedPersonTokens([left!.trim(), ...right.trim().split(/\s+/).filter(Boolean)]));
			} else {
				const sub = parseLandDeedParty(p);
				people.push(...sub.labels);
			}
		}
	} else if (isOrg || (!/^[A-Z0-9 .'\-/&]+$/.test(s) && s.includes(','))) {
		let toks = expandToks(s.replace(/\//g, ' ').split(/\s+/).filter(Boolean));
		const label = toks
			.map((t) => (t.length === 1 && /[A-Za-z]/.test(t) ? `${t.toUpperCase()}.` : landDeedTitleTok(t)))
			.join(' ');
		people = [label];
		isOrg = true;
	} else if (/^[A-Z0-9 .'\-/&]+$/.test(s)) {
		let toks = expandToks(s.replace(/\//g, ' ').split(/\s+/).filter(Boolean));
		if (isOrg) {
			people = [
				toks.map((t) => (t.length === 1 && /[A-Za-z]/.test(t) ? `${t.toUpperCase()}.` : landDeedTitleTok(t))).join(' '),
			];
		} else {
			const seenSurnames = new Set<string>();
			let flipped = false;
			let i = 0;
			while (i < toks.length) {
				if (i + 1 >= toks.length) {
					people.push(landDeedTitleTok(toks[i]!));
					break;
				}
				const a = toks[i]!;
				const b = toks[i + 1]!;
				if ((seenSurnames.has(b.toUpperCase()) && !seenSurnames.has(a.toUpperCase())) || (flipped && !seenSurnames.has(a.toUpperCase()))) {
					people.push(formatLandDeedPersonTokens([b, a]));
					seenSurnames.add(b.toUpperCase());
					flipped = true;
					i += 2;
					continue;
				}
				let j = i + 2;
				const chunk = [a, b];
				if (j < toks.length && (toks[j]!.length <= 2 || suffixes.has(toks[j]!.toUpperCase()))) {
					chunk.push(toks[j]!);
					j += 1;
					if (j < toks.length && suffixes.has(toks[j]!.toUpperCase())) {
						chunk.push(toks[j]!);
						j += 1;
					}
				} else if (j + 1 < toks.length && toks[j + 1]!.toUpperCase() === a.toUpperCase() && toks[j]!.length > 2 && !suffixes.has(toks[j]!.toUpperCase())) {
					// leave next first-name for FIRST LAST flip
				} else if (j < toks.length && j + 1 >= toks.length) {
					chunk.push(toks[j]!);
					j += 1;
				}
				people.push(formatLandDeedPersonTokens(chunk));
				seenSurnames.add(a.toUpperCase());
				i = j;
			}
		}
	} else {
		people = s
			.split(/\s*;\s*/)
			.map((p) => p.trim())
			.filter(Boolean);
	}

	// Dedupe alias subsets
	if (people.length > 1) {
		const norms = people.map((p) => new Set(p.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean)));
		const keep = people.map(() => true);
		for (let i = 0; i < people.length; i++) {
			if (!keep[i]) continue;
			for (let j = 0; j < people.length; j++) {
				if (i === j || !keep[j]) continue;
				const a = norms[i]!;
				const b = norms[j]!;
				const subset = [...a].every((t) => b.has(t));
				if (subset && (a.size < b.size || (a.size === b.size && people[i]!.length < people[j]!.length))) {
					if (!/\*?\(alias:/i.test(people[j]!)) {
						people[j] = `${people[j]} *(alias: ${people[i]})*`;
					}
					keep[i] = false;
					break;
				}
			}
		}
		people = people.filter((_, idx) => keep[idx]);
	}

	if (!people.length) return empty;
	const org = isOrg;
	const entityKind = org ? 'Firm' : people.length >= 2 ? 'Person (Joint)' : 'Person';
	const displayParts = people.map((p) => {
		const m = p.match(/^(.*?)(\s*\*\(alias:.*\)\*)\s*$/);
		if (m) return `**${m[1]!.trim()}**${m[2]}`;
		if (org && truncNote) return `**${p}** *(DBA / Entity)*`;
		return `**${p}**`;
	});
	const normKeys = people.map((p) =>
		p
			.replace(/\*\(alias:.*?\)\*/gi, ' ')
			.toLowerCase()
			.replace(/[^a-z0-9\s]/g, ' ')
			.split(/\s+/)
			.filter(Boolean)
			.join(' '),
	);
	return {
		labels: people,
		displayMd: displayParts.join('; '),
		isOrg: org,
		entityKind,
		personCount: org ? 0 : people.length,
		normKeys: normKeys.filter(Boolean),
		truncNote,
	};
}

function pluralLandDeedType(docType: string, n: number): string {
	const t = (docType || 'Filing').trim();
	if (n === 1) return t;
	if (/lien$/i.test(t)) return `${t}s`;
	if (/y$/i.test(t) && !/ey$/i.test(t)) return `${t.slice(0, -1)}ies`;
	if (!/s$/i.test(t)) return `${t}s`;
	return t;
}

type LandDeedBatchRow = {
	instrument: string;
	partyDisplay: string;
	entryId?: string;
};

function buildLandDeedBatchModel(
	entries: Array<{
		id?: string;
		angle?: string | null;
		title?: string | null;
		summary?: string | null;
		metadata?: Record<string, unknown> | null;
	}>,
): {
	head: string;
	meta: string;
	varyHeader: string;
	rows: LandDeedBatchRow[];
} | null {
	const parsed = entries
		.map((e) => ({ entry: e, fields: parseLandDeedBatchFields(e) }))
		.filter((x): x is { entry: (typeof entries)[number]; fields: LandDeedBatchFields } => Boolean(x.fields));
	if (parsed.length < 2) return null;
	const first = parsed[0]!.fields;
	const side = first.side;
	const docType = first.docType;
	const county = first.county;
	const varyHeader = side === 'Grantor' ? 'Grantee(s)' : 'Grantor(s)';
	const rows: LandDeedBatchRow[] = parsed.map(({ entry, fields }) => {
		const raw = side === 'Grantor' ? fields.grantee : fields.grantor;
		return {
			instrument: fields.instrument || '—',
			partyDisplay: formatLandDeedPartyLabel(raw),
			entryId: entry.id,
		};
	});

	const nums = parsed.map((p) => p.fields.instNum).filter((n): n is number => n != null);
	const insts = parsed.map((p) => p.fields.instrument).filter(Boolean);
	let rangeBit = '';
	if (nums.length >= 2 && nums.every((n, i) => n === nums[0]! + i)) {
		rangeBit = ` · **Instrument range:** \`${insts[0]}\` – \`${insts[insts.length - 1]}\``;
	} else if (insts.length >= 2) {
		rangeBit = ` · **Instruments:** \`${insts[0]}\` … \`${insts[insts.length - 1]}\``;
	} else if (insts.length === 1) {
		rangeBit = ` · **Instrument:** \`${insts[0]}\``;
	}

	const n = parsed.length;
	const typeLabel = pluralLandDeedType(docType, n);
	const place = formatDeedPlacePrefixClient(first.state, county) || county;
	const head = `${place} · ${typeLabel} (${n} filing${n === 1 ? '' : 's'})`;
	const meta = `**${side}:** State of Oklahoma${rangeBit}`;
	return { head, meta, varyHeader, rows };
}

/** Partition same-date timeline entries into land-deed batches + leftover singles. */
function partitionLandDeedBatches<T extends { angle?: string | null; title?: string | null; summary?: string | null; metadata?: Record<string, unknown> | null; id?: string }>(
	entries: T[],
	minBatch = 2,
): Array<{ kind: 'batch'; key: string; entries: T[] } | { kind: 'single'; entry: T }> {
	const out: Array<{ kind: 'batch'; key: string; entries: T[] } | { kind: 'single'; entry: T }> = [];
	const buckets = new Map<string, T[]>();
	const order: string[] = [];
	const singles: T[] = [];
	for (const entry of entries) {
		const fields = parseLandDeedBatchFields(entry);
		if (!fields) {
			singles.push(entry);
			continue;
		}
		const key = landDeedBatchKey(fields);
		if (!buckets.has(key)) {
			buckets.set(key, []);
			order.push(key);
		}
		buckets.get(key)!.push(entry);
	}
	for (const key of order) {
		const list = buckets.get(key) || [];
		list.sort((a, b) => {
			const fa = parseLandDeedBatchFields(a);
			const fb = parseLandDeedBatchFields(b);
			const na = fa?.instNum;
			const nb = fb?.instNum;
			if (na != null && nb != null && na !== nb) return na - nb;
			return String(fa?.instrument || '').localeCompare(String(fb?.instrument || ''));
		});
		if (list.length >= minBatch) out.push({ kind: 'batch', key, entries: list });
		else singles.push(...list);
	}
	for (const entry of singles) out.push({ kind: 'single', entry });
	return out;
}

/** Section-Township-Range PLSS tracts + Subdivision/Block/Lot legal land descriptions (including comma/hyphen/& lot lists, e.g. "SOUTH BENTLEY ADDITION L1, 2, 3, 4, 5, 6, 7, 8, 9 & 10", "KEOTA B36 L1,2,3,4,9,10,11,12", "ALL OF LOTS 4-6 AND PART OF LOT 7 BLK 51 TALIHINA"). */
const PLSS_QTR_SRC = '(?:NE4?|NW4?|SE4?|SW4?|N2|S2|E2|W2|ne4?|nw4?|se4?|sw4?|n2|s2|e2|w2)';
const PLSS_LAND_AREA_SRC = `\\b(?:(?:[Pp][Tt]\\.?\\s+)?(?:[Ss]\\d{1,2}\\s+[Tt]\\d{1,2}[NnSs]?\\s+[Rr]\\d{1,2}[EeWw]?(?:\\s+(?:${PLSS_QTR_SRC}|L\\d+|Partial|partial|Part|part)){0,6}|${PLSS_QTR_SRC}(?:\\s+${PLSS_QTR_SRC}){0,3}\\s+[Ss]\\d{1,2}\\s+[Tt]\\d{1,2}[NnSs]?\\s+[Rr]\\d{1,2}[EeWw]?|${PLSS_QTR_SRC}(?:[-\\s]+${PLSS_QTR_SRC}){0,3}\\s+[Ss][Ee][Cc]\\.?\\s+\\d{1,2}-\\d{1,2}[NnSs]?-\\d{1,2}[EeWw]?))\\b`;
/** Digit lots (12, 12A) or letter lots common on TX plats (Lot: H). */
const LOT_NUM_SRC = '(?:\\d+[A-Z]?|[A-Z]\\d*)(?:\\s*-\\s*(?:\\d+[A-Z]?|[A-Z]\\d*))*';
const LOT_LIST_SRC = `${LOT_NUM_SRC}(?:(?:\\s*,\\s*|\\s+(?:and|AND|&amp;|&)\\s+)(?:[Ll](?:ots?)?\\s*)?${LOT_NUM_SRC})*`;
const SUBDIV_LOT_WORD_SRC =
	"(?!Partial\\b|Part\\b|PART\\b|Legal\\b|Book\\b|Pages\\b|BOKF\\b|GRANTOR\\b|GRANTEE\\b|NOTICE\\b|MTG\\b|QCD\\b|WD\\b|REL\\b|OG\\b|UCC\\b|SEE\\b|INST\\b|AND\\b|B\\d+[A-Z]?\\b|L\\d+[A-Z]?\\b|Blots?\\b)[A-Z][A-Z0-9'’./#-]{0,18}";
// Require a digit after bare "L" lot markers so firm suffixes like "CO LP" / "L.P." are not treated as Lot P.
const SUBDIV_LOT_AREA_SRC = `(?<![A-Za-z0-9])(?:${SUBDIV_LOT_WORD_SRC}\\s+){1,5}(?:(?:B\\d+[A-Z]?\\s+(?:L(?=\\d)|Blots?\\s*)${LOT_LIST_SRC})|(?:BLK\\.?\\s*\\d+[A-Z]?\\s+LOTS?\\s*${LOT_LIST_SRC})|(?:(?:L(?=\\d)|Blots?\\s+)${LOT_LIST_SRC}))(?:\\s+(?:Partial|partial|Part|PART|E2|W2|N2|S2|NE|NW|SE|SW|[NSEW]\\s+\\d+['"]?)){0,3}(?![A-Za-z0-9])`;
const LOT_KW_SRC = '(?:[Ll][Oo][Tt][Ss]?)';
const BLK_KW_SRC = '(?:[Bb][Ll][Kk]\\.?|[Bb][Ll][Oo][Cc][Kk])';
const LOT_PREFIX_KW_SRC = '(?:(?:[Aa][Ll][Ll]\\s+[Oo][Ff]|[Pp][Aa][Rr][Tt]\\s+[Oo][Ff]|[Pp][Tt]\\.?)\\s+)';
const LOT_AND_KW_SRC = '(?:[Aa][Nn][Dd]|&amp;|&)';
const LOT_BLK_AREA_SRC = `(?<![A-Za-z0-9])${LOT_PREFIX_KW_SRC}?${LOT_KW_SRC}\\s+${LOT_LIST_SRC}(?:\\s+${LOT_AND_KW_SRC}\\s+${LOT_PREFIX_KW_SRC}?${LOT_KW_SRC}\\s+${LOT_LIST_SRC})*\\s+${BLK_KW_SRC}\\s*\\d+[A-Z]?\\s+(?:[A-Za-z0-9#][A-Za-z0-9'’./#-]{0,18}(?:\\s+[A-Za-z0-9#][A-Za-z0-9'’./#-]{0,18}){0,4})(?![A-Za-z0-9])`;
const LOT_FIRST_AREA_SRC = `(?<![A-Za-z0-9])${LOT_PREFIX_KW_SRC}?${LOT_KW_SRC}\\s+${LOT_LIST_SRC}(?:\\s+${LOT_AND_KW_SRC}\\s+${LOT_PREFIX_KW_SRC}?${LOT_KW_SRC}\\s+${LOT_LIST_SRC})*(?:\\s+${BLK_KW_SRC}\\s*\\d+[A-Z]?)?\\s+(?:(?:[A-Z0-9#][A-Z0-9'’./#-]{0,18}(?:\\s+[A-Z0-9#][A-Z0-9'’./#-]{0,18}){0,4})|(?:(?:tsadd|tsa|fourche|osi)[a-z0-9'’./#-]{0,18}(?:\\s+[a-z0-9'’./#-]{1,18}){0,3}))(?![A-Za-z0-9])`;
const PLSS_LAND_AREA_RE = new RegExp(`(?:${PLSS_LAND_AREA_SRC}|${SUBDIV_LOT_AREA_SRC}|${LOT_BLK_AREA_SRC}|${LOT_FIRST_AREA_SRC})`, 'g');

function escapeRegExpChars(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function profileSlugToHref(idOrSlug: string): string {
	const raw = String(idOrSlug || '').trim();
	const colonIdx = raw.indexOf(':');
	if (colonIdx > 0) {
		return `/profiles/${encodeURIComponent(raw.slice(0, colonIdx))}/${encodeURIComponent(raw.slice(colonIdx + 1))}`;
	}
	return `/profiles/${encodeURIComponent(raw)}`;
}

function escapeHtmlAttrValue(s: string): string {
	return String(s || '')
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

function normalizePeerLookupKey(s: string): string {
	return String(s || '')
		.replace(/&amp;/gi, ' and ')
		.replace(/&/g, ' and ')
		.replace(/\s*\([^)]*\)\s*/g, ' ')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

function contextualAcronymTarget(matched: string, matcher: ProfileHighlightMatcher, contextText?: string, matchStart?: number): PeerHighlightTarget | null {
	const key = normalizePeerLookupKey(matched);
	const candidates = matcher.peerAcronymTargets.get(key);
	if (!candidates?.length || contextText === undefined || matchStart === undefined) return null;

	const start = Math.max(0, matchStart - 180);
	const end = Math.min(contextText.length, matchStart + matched.length + 180);
	const nearbyText = ` ${normalizePeerLookupKey(contextText.slice(start, end))} `;
	const matches = new Map<string, PeerHighlightTarget>();
	for (const candidate of candidates) {
		const context = normalizePeerLookupKey(candidate.contextName);
		if (!context || context.split(' ').length < 2) continue;
		const withoutLeadingArticle = context.replace(/^the\s+/, '');
		if (nearbyText.includes(` ${context} `) || nearbyText.includes(` ${withoutLeadingArticle} `)) {
			matches.set(candidate.target.target, candidate.target);
		}
	}
	return matches.size === 1 ? [...matches.values()][0]! : null;
}

function lookupPeerTarget(matched: string, matcher: ProfileHighlightMatcher, contextText?: string, matchStart?: number): PeerHighlightTarget | null {
	const contextualAcronym = contextualAcronymTarget(matched, matcher, contextText, matchStart);
	if (matcher.peerAcronymTargets.has(normalizePeerLookupKey(matched))) return contextualAcronym;

	const direct = matcher.peerTargets.get(normalizePeerLookupKey(matched));
	if (direct) return direct;
	const stripped = matched
		.replace(
			/,?\s+\b(?:incorporated|inc\.?|l\.?l\.?c\.?|corporation|corp\.?|limited|ltd\.?|l\.?l\.?p\.?|l\.?p\.?|p\.?l\.?l\.?c\.?|p\.?c\.?|p\.?l\.?c\.?|n\.?a\.?|co\.?|company)\s*$/i,
			'',
		)
		.trim();
	if (stripped) {
		const hit = matcher.peerTargets.get(normalizePeerLookupKey(stripped));
		if (hit) return hit;
	}
	return null;
}


/** County-recorder inverted person forms from "First [Middle] Last [Jr]". */
function personRecorderFormVariants(fullName: string): string[] {
	const cleaned = String(fullName || '')
		.replace(/[\[\]]+/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!cleaned || cleaned.includes(',')) return [];
	const toks = cleaned.split(/\s+/).filter(Boolean);
	if (toks.length < 2) return [];
	let suffix: string | null = null;
	const lastTok = toks[toks.length - 1]!;
	if (toks.length >= 3 && /^(?:jr\.?|sr\.?|ii|iii|iv|v)$/i.test(lastTok)) {
		suffix = toks.pop()!.replace(/\.$/, '');
	}
	const surname = toks.pop()!;
	const given = toks.join(' ');
	const givenNoDot = given.replace(/\./g, '').replace(/\s+/g, ' ').trim();
	if (surname.length < 2 || given.length < 2) return [];
	const variants = new Set<string>([
		`${surname}, ${given}`,
		`${surname} ${given}`,
		`${surname}, ${givenNoDot}`,
		`${surname} ${givenNoDot}`,
	]);
	if (suffix) {
		variants.add(`${surname}, ${given} ${suffix}`);
		variants.add(`${surname} ${suffix}, ${given}`);
		variants.add(`${surname}, ${givenNoDot} ${suffix}`);
		variants.add(`${surname} ${suffix}, ${givenNoDot}`);
	}
	return [...variants].filter((v) => v.length >= 5);
}

function buildProfileHighlightMatcher(
	detail: ProfileDetail | null,
	onJumpProfile?: (idOrSlug: string) => void,
	resolvedOverviewProfiles?: Record<string, OverviewEventLink> | null,
): ProfileHighlightMatcher | null {
	if (!detail?.profile?.name) return null;
	const terms = new Map<string, { pattern: string; length: number; exactCase: boolean; raw: string }>();

	const addTermInto = (
		target: Map<string, { pattern: string; length: number; exactCase: boolean; raw: string }>,
		raw: string,
		opts?: { exactCase?: boolean; minLen?: number; suffixOptional?: boolean },
	): string | null => {
		const clean = String(raw || '')
			.replace(/\s*\([^)]*\)\s*/g, ' ')
			.replace(/[,;:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!clean || clean.length < 2) return null;
		const low = clean.toLowerCase();
		if (HIGHLIGHT_STOP_TERMS.has(low)) return null;
		const exactCase = Boolean(opts?.exactCase || (clean.length <= 3 && !clean.includes(' ')));
		if (exactCase && !/^[A-Za-z0-9&.-]{2,20}$/.test(clean)) return null;
		if (!exactCase && clean.length < (opts?.minLen ?? 4)) return null;
		const words = clean.split(/[\s,]+/).filter(Boolean);
		if (words.length === 0) return null;
		let pattern = words
			.map((w) => {
				if (w === '&' || w.toLowerCase() === 'and') return '(?:&(?:amp;)?|and)';
				// Match initials like "R.D." across "R.D.", "R. D.", "R D", "RD"
				if (/^[A-Za-z]\.[A-Za-z]\.?$/.test(w)) {
					const a = escapeRegExpChars(w[0]!);
					const b = escapeRegExpChars(w[2]!);
					return `${a}\\.?\\s*${b}\\.?`;
				}
				return escapeRegExpChars(w);
			})
			.join('[\\s,]+');
		if (opts?.suffixOptional) {
			pattern += '(?:,?\\s+(?:Inc\\.?|LLC|L\\.L\\.C\\.?|Corp\\.?|Corporation|Ltd\\.?|Limited|LP|L\\.P\\.?|LLP|Company|Co\\.?))?';
		}
		const key = exactCase ? `EXACT:${clean}` : `CI:${low}`;
		if (!target.has(key)) {
			target.set(key, { pattern, length: clean.length, exactCase, raw: clean });
		}
		return low;
	};

	const addTerm = (raw: string, opts?: { exactCase?: boolean; suffixOptional?: boolean }) => addTermInto(terms, raw, opts);

	const activeIsOrg =
		detail.profile.profileType !== 'person' &&
		detail.profile.profileType !== 'historic_event' &&
		detail.profile.profileType !== 'region' &&
		detail.profile.profileType !== 'structure';
	const rawActiveName = detail.profile.name.replace(/\s+/g, ' ').trim();
	// Preserve full active title including optional leading "The " and parenthetical acronym
	// (e.g. "The Housing Authority of the Choctaw Nation of Oklahoma (HACNO)") as the longest active span
	// so nested peer substrings like "Choctaw Nation of Oklahoma" inside the title are never linked separately.
	const activeParenM = rawActiveName.match(/^(.+?)\s*\(([A-Za-z0-9&.-]{2,12})\)\s*$/);
	if (activeParenM) {
		const baseTitle = activeParenM[1]!.trim();
		const parenAcro = activeParenM[2]!.trim();
		const baseWords = baseTitle
			.split(/[\s,]+/)
			.filter(Boolean)
			.map((w) => (w === '&' || w.toLowerCase() === 'and' ? '(?:&(?:amp;)?|and)' : escapeRegExpChars(w)))
			.join('[\\s,]+');
		const fullPat = `(?:The\\s+)?${baseWords}\\s*\\(${escapeRegExpChars(parenAcro)}\\)`;
		terms.set(`CI:${rawActiveName.toLowerCase()}`, {
			pattern: fullPat,
			length: rawActiveName.length + 4,
			exactCase: false,
			raw: rawActiveName,
		});
		if (activeIsOrg && baseTitle.length >= 5) {
			const theBasePat = `(?:The\\s+)?${baseWords}`;
			terms.set(`CI:the ${baseTitle.toLowerCase()}`, {
				pattern: theBasePat,
				length: baseTitle.length + 4,
				exactCase: false,
				raw: `The ${baseTitle}`,
			});
		}
		if (/^[A-Z][A-Z0-9&-]{1,7}$/.test(parenAcro)) {
			addTerm(parenAcro, { exactCase: true });
		}
	} else if (activeIsOrg && rawActiveName.length >= 5 && !/^the\s+/i.test(rawActiveName)) {
		addTerm(`The ${rawActiveName}`, { suffixOptional: true });
	}
	addTerm(detail.profile.name, { suffixOptional: activeIsOrg });
	const stripped = detail.profile.name
		.replace(
			/,?\s+\b(?:incorporated|inc\.?|l\.?l\.?c\.?|corporation|corp\.?|limited|ltd\.?|l\.?l\.?p\.?|l\.?p\.?|p\.?l\.?l\.?c\.?|p\.?c\.?|p\.?l\.?c\.?|n\.?a\.?|co\.?|company)\s*$/i,
			'',
		)
		.trim();
	if (stripped && stripped.length >= 4 && stripped.toLowerCase() !== detail.profile.name.toLowerCase()) {
		addTerm(stripped, { suffixOptional: activeIsOrg });
	}

	const allowedAliasKinds = new Set(['name', 'other_name', 'former_name', 'formerly', 'aka', 'legal_name', 'acronym', 'ticker', 'recorder_variant', 'deed_party']);
	for (const a of detail.aliases || []) {
		const kind = String(a.aliasKind || 'name').toLowerCase();
		if (!allowedAliasKinds.has(kind)) continue;
		const val = String(a.alias || '').trim();
		if (!val || val.length > 75 || INFOBOX_BLEED_ALIAS_RE.test(val)) continue;
		const isCode = kind === 'ticker' || kind === 'acronym';
		const normalizedCode = isCode && val.includes(':') ? val.split(':').pop()!.trim() : val;
		const hadWikiDisambig = /\s*\([^)]+\)\s*$/.test(normalizedCode);
		const strippedDisambig = normalizedCode.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
		const singleWordDisambig = hadWikiDisambig && strippedDisambig && !strippedDisambig.includes(' ');
		addTerm(normalizedCode, { exactCase: (isCode && normalizedCode.length <= 3) || Boolean(singleWordDisambig) });
	}

	for (const ident of detail.identifiers || []) {
		if (String(ident.scheme || '').toLowerCase() !== 'ticker') continue;
		const rawVal = String(ident.value || '').trim();
		const sym = rawVal.includes(':') ? rawVal.split(':').pop()!.trim() : rawVal;
		if (sym) addTerm(sym, { exactCase: sym.length <= 3 });
	}

	// Active person: auto-highlight county-recorder inverted forms (SIMPSON, MATTHEW).
	if (detail.profile.profileType === 'person') {
		const seedNames = new Set<string>([detail.profile.name]);
		for (const a of detail.aliases || []) {
			const kind = String(a.aliasKind || 'name').toLowerCase();
			if (!allowedAliasKinds.has(kind)) continue;
			const val = String(a.alias || '').trim();
			if (val) seedNames.add(val);
		}
		for (const seed of seedNames) {
			for (const v of personRecorderFormVariants(seed)) {
				addTerm(v);
			}
		}
	}

	if (terms.size === 0) return null;
	const sorted = [...terms.values()].sort((a, b) => b.length - a.length);
	const exactCaseTerms = new Set(sorted.filter((t) => t.exactCase).map((t) => t.raw));
	const union = sorted.map((t) => t.pattern).join('|');

	// Build clickable blue-tag matcher for connected peer profiles (capped at 120 distinctive names)
	const peerTerms = new Map<string, { pattern: string; length: number; exactCase: boolean; raw: string }>();
	const peerTargets = new Map<string, PeerHighlightTarget>();
	const peerAcronymTargets = new Map<string, Array<{ target: PeerHighlightTarget; contextName: string }>>();

	const registerPeerVariant = (
		variant: string,
		info: PeerHighlightTarget,
		opts?: {
			minLen?: number;
			suffixOptional?: boolean;
			exactCase?: boolean;
			contextualAcronym?: boolean;
			contextName?: string;
		},
	) => {
		const normK = normalizePeerLookupKey(variant);
		const low = variant
			.replace(/\s*\([^)]*\)\s*/g, ' ')
			.replace(/[,;:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim()
			.toLowerCase();
		if (!low || !normK) return;
		const words = low.split(' ').filter(Boolean);
		const isSingleWord = words.length === 1;
		const isAcronym = isSingleWord && /^[A-Z][A-Z0-9&-]{1,11}$/.test(variant.trim());
		const contextName = opts?.contextName || info.name;
		// Avoid ambiguous single-word matches unless they are exact-case names or context-validated acronyms.
		if (isSingleWord && (isAcronym ? !opts?.contextualAcronym || normalizePeerLookupKey(contextName).split(' ').length < 2 : low.length < 8 || !opts?.exactCase)) {
			return;
		}
		// Skip matching the active profile's own name/alias (unless it's a different resolved profile hit)
		if (info.target === detail.profile.slug || info.target === detail.profile.id) return;
		if (terms.has(`CI:${low}`) || (opts?.exactCase && terms.has(`EXACT:${variant.trim()}`))) return;
		const addedLow = addTermInto(peerTerms, variant, opts);
		if (addedLow && isAcronym) {
			const contexts = peerAcronymTargets.get(normK) || [];
			if (!contexts.some((candidate) => candidate.target.target === info.target)) {
				contexts.push({ target: info, contextName });
				peerAcronymTargets.set(normK, contexts);
			}
		}
		if (addedLow && !peerTargets.has(normK)) {
			peerTargets.set(normK, info);
		}
	};

	const registerParentheticalAcronyms = (raw: string, info: PeerHighlightTarget) => {
		for (const m of String(raw || '').matchAll(/\(([A-Z][A-Z0-9&-]{1,11})\)/g)) {
			const acro = m[1]?.trim();
			if (acro && acro.length >= 2) {
				const contextName = String(raw)
					.replace(/\s*\([^)]+\)\s*$/, '')
					.trim();
				registerPeerVariant(acro, info, {
					exactCase: true,
					minLen: 2,
					contextualAcronym: true,
					contextName,
				});
			}
		}
	};

	const registerSubnames = (raw: string, info: PeerHighlightTarget, isOrg: boolean) => {
		const base = String(raw || '')
			.replace(/\s*\([^)]+\)\s*$/, '')
			.trim();
		// Strip leading "United States " / "U.S. " / "The " for distinctive agency/org subnames
		const sub = base.replace(/^(?:the\s+|united states\s+|u\.s\.\s+)/i, '').trim();
		if (sub.length >= 10 && sub.split(/\s+/).length >= 2 && sub.toLowerCase() !== base.toLowerCase()) {
			registerPeerVariant(sub, info, { minLen: 10, suffixOptional: isOrg });
		}
	};

	const registerPeer = (peerId: string, peerSlug: string | null | undefined, peerNameRaw: string | null | undefined, peerType?: string | null, peerAliases?: string[] | null) => {
		const peerName = String(peerNameRaw || '').trim();
		if (!peerName || peerName.length < 3) return;
		const targetKey = String(peerSlug || peerId || '').trim();
		if (!targetKey) return;
		const info: PeerHighlightTarget = {
			target: targetKey,
			name: peerName,
			href: profileSlugToHref(targetKey),
		};
		const isOrg = peerType !== 'person' && peerType !== 'historic_event' && peerType !== 'region' && peerType !== 'structure';
		const isShortAcronymName = /^[A-Z][A-Z0-9&-]{1,11}$/.test(peerName);
		const peerNameWordCount = normalizePeerLookupKey(peerName).split(' ').filter(Boolean).length;
		const isDistinctiveSingleWordName = peerNameWordCount === 1 && !isShortAcronymName && peerName.length >= 8;
		registerPeerVariant(peerName, info, {
			minLen: isShortAcronymName || isDistinctiveSingleWordName ? 2 : 5,
			exactCase: isShortAcronymName || isDistinctiveSingleWordName,
			suffixOptional: isOrg && !isShortAcronymName,
		});
		registerParentheticalAcronyms(peerName, info);
		if (isOrg) registerSubnames(peerName, info, isOrg);
		// Base name before parenthetical qualifiers, e.g. "Salem Tube (TUBACEX America)" → "Salem Tube"
		const parenBase = peerName.replace(/\s*\([^)]+\)\s*$/, '').trim();
		if (parenBase.length >= 5 && parenBase.toLowerCase() !== peerName.toLowerCase()) {
			registerPeerVariant(parenBase, info, { minLen: 5, suffixOptional: isOrg });
		}
		const peerStripped = peerName
			.replace(
				/,?\s+\b(?:incorporated|inc\.?|l\.?l\.?c\.?|corporation|corp\.?|limited|ltd\.?|l\.?l\.?p\.?|l\.?p\.?|p\.?l\.?l\.?c\.?|p\.?c\.?|p\.?l\.?c\.?|n\.?a\.?|co\.?|company)\s*$/i,
				'',
			)
			.trim();
		if (peerStripped.length >= 5 && peerStripped.toLowerCase() !== peerName.toLowerCase()) {
			registerPeerVariant(peerStripped, info, { minLen: 5, suffixOptional: isOrg });
		}
		// Former / alternate names hydrated from profile_aliases (e.g. "Sankaty Advisors", "Brookside Capital", "HUD", "DOI")
		const registerPersonRecorderForms = (fullName: string) => {
			for (const v of personRecorderFormVariants(fullName)) {
				registerPeerVariant(v, info, { minLen: 5, suffixOptional: false });
			}
		};
		if (peerType === 'person') {
			registerPersonRecorderForms(peerName);
		}
		if (Array.isArray(peerAliases)) {
			for (const rawAl of peerAliases) {
				const al = String(rawAl || '').trim();
				if (!al || al.toLowerCase() === peerName.toLowerCase()) continue;
				registerParentheticalAcronyms(al, info);
				if (isOrg) registerSubnames(al, info, isOrg);
				const isAcronymAl = /^[A-Z][A-Z0-9&-]{1,11}$/.test(al);
				if (isAcronymAl) {
					registerPeerVariant(al, info, { exactCase: true, minLen: 2, contextualAcronym: true });
					continue;
				}
				const words = al.split(/\s+/).filter(Boolean);
				if (words.length >= 2 ? al.length >= 5 : al.length >= 7) {
					registerPeerVariant(al, info, {
						minLen: words.length === 1 ? 8 : 5,
						exactCase: words.length === 1,
						suffixOptional: isOrg,
					});
					if (peerType === 'person') registerPersonRecorderForms(al);
				}
			}
		}
		// CamelCase compound brand variants like "ExxonMobil" → "Exxon Mobil"
		if (/^[A-Z][a-z]+[A-Z][a-z]+$/.test(peerName)) {
			const spaced = peerName.replace(/([a-z])([A-Z])/g, '$1 $2');
			registerPeerVariant(spaced, info, { minLen: 6, suffixOptional: isOrg });
		}
		// "Railroad Commission of Texas" ↔ "Texas Railroad Commission"
		const ofStateM = peerName.match(/^(.+?)\s+of\s+(Texas|Oklahoma|New Mexico|Kansas|Delaware|California|New York)$/i);
		if (ofStateM) {
			registerPeerVariant(`${ofStateM[2]} ${ofStateM[1]}`, info, { minLen: 8 });
		}
	};

	for (const l of (detail.links || []).slice(0, 350)) {
		const isOut = l.fromProfileId === detail.profile.id;
		const peerId = isOut ? l.toProfileId : l.fromProfileId;
		const peerSlug = isOut ? l.toSlug : l.fromSlug;
		const peerName = isOut ? l.toName : l.fromName;
		const peerType = isOut ? l.toType : l.fromType;
		registerPeer(peerId, peerSlug, peerName, peerType, l.peerAliases);
		if (peerTerms.size >= 450) break;
	}
	for (const emp of detail.employmentHistory || []) {
		if (emp.orgProfileId && emp.orgName) {
			registerPeer(emp.orgProfileId, null, emp.orgName, 'firm');
		}
		if (peerTerms.size >= 450) break;
	}
	// Register any unlinked profiles resolved from summary tables, bold names, subnames, and acronyms
	if (resolvedOverviewProfiles) {
		for (const [queryText, hit] of Object.entries(resolvedOverviewProfiles)) {
			if (!hit?.id || hit.id === detail.profile.id) continue;
			const pType = hit.slug?.includes(':') ? hit.slug.split(':')[0] : 'firm';
			// Only attach queryText as an alias when it isn't a multi-entity sentence/clause swallowing another entity
			const isSafeAlias =
				Boolean(queryText) &&
				queryText.toLowerCase() !== hit.name.toLowerCase() &&
				!/\b(?:opinion|ruling|decision|by\s+(?:justice|judge|chief|president|senator|rep\.?|gov\.?)|versus|vs\.?)\b/i.test(queryText) &&
				queryText.length <= Math.max(hit.name.length + 12, 24);
			const extraAliases = isSafeAlias ? [queryText] : [];
			registerPeer(hit.id, hit.slug, hit.name, pType, extraAliases);
			if (peerTerms.size >= 520) break;
		}
	}

	const peerSorted = [...peerTerms.values()].sort((a, b) => b.length - a.length);
	const peerExactCaseTerms = new Set(peerSorted.filter((t) => t.exactCase).map((t) => t.raw));
	let peerRegex: RegExp | null = null;
	if (peerSorted.length > 0) {
		try {
			peerRegex = new RegExp(`(?<![A-Za-z0-9])(?:${peerSorted.map((t) => t.pattern).join('|')})(?![A-Za-z0-9])`, 'gi');
		} catch {
			peerRegex = null;
		}
	}

	try {
		return {
			regex: new RegExp(`(?<![A-Za-z0-9])(?:${union})(?![A-Za-z0-9])`, 'gi'),
			exactCaseTerms,
			peerRegex,
			peerExactCaseTerms,
			peerTargets,
			peerAcronymTargets,
			onJumpProfile,
		};
	} catch {
		return null;
	}
}

function textMatchesActiveProfile(text: string, matcher: ProfileHighlightMatcher | null): boolean {
	if (!text || !matcher) return false;
	matcher.regex.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = matcher.regex.exec(text))) {
		const matched = m[0];
		if (matched.length <= 3 && !matcher.exactCaseTerms.has(matched)) {
			if (m.index === matcher.regex.lastIndex) matcher.regex.lastIndex += 1;
			continue;
		}
		return true;
	}
	return false;
}

function renderPeerChipHtml(peerHit: string, matcher: ProfileHighlightMatcher, variant: 'chip' | 'link' = 'chip', contextText?: string, matchStart?: number): string {
	const info = lookupPeerTarget(peerHit, matcher, contextText, matchStart);
	if (info) {
		return `<a href="${escapeHtmlAttrValue(info.href)}" data-jump-profile="${escapeHtmlAttrValue(info.target)}" title="Open profile: ${escapeHtmlAttrValue(info.name)}" class="p-hl-html-peer-link">${peerHit}</a>`;
	}
	if (variant === 'link') return peerHit;
	return `<mark class="p-hl-html-peer-mark">${peerHit}</mark>`;
}

function mapNonUrlTextSegments(text: string, fn: (segment: string) => string): string {
	return text
		.split(RAW_URL_SPLIT_RE)
		.map((part) => (!part || IS_RAW_URL_RE.test(part) ? part : fn(part)))
		.join('');
}

type HighlightSpan = {
	start: number;
	end: number;
	kind: 'active' | 'peer' | 'area';
	text: string;
};

/**
 * Collect non-overlapping highlight spans with longest-match priority so a longer
 * connected peer name (e.g. "XTO CT TXOK NEWMEX LLC") is never chopped in half by
 * a short active-profile alias (e.g. "XTO").
 */
function collectHighlightSpans(
	text: string,
	matcher: ProfileHighlightMatcher | null,
	opts: { includeActive: boolean; includePeers: boolean; includeAreas: boolean },
): HighlightSpan[] {
	if (!text) return [];
	const candidates: HighlightSpan[] = [];

	if (opts.includeAreas) {
		PLSS_LAND_AREA_RE.lastIndex = 0;
		let m: RegExpExecArray | null;
		let count = 0;
		while ((m = PLSS_LAND_AREA_RE.exec(text))) {
			candidates.push({ start: m.index, end: m.index + m[0].length, kind: 'area', text: m[0] });
			if (++count > 160) break;
		}
	}

	if (opts.includePeers && matcher?.peerRegex) {
		matcher.peerRegex.lastIndex = 0;
		let m: RegExpExecArray | null;
		let count = 0;
		while ((m = matcher.peerRegex.exec(text))) {
			const hit = m[0];
			const hitUpper = hit.toUpperCase();
			const isExactCaseOnly = matcher.peerExactCaseTerms.has(hitUpper);
			if ((hit.length <= 3 || isExactCaseOnly) && !matcher.peerExactCaseTerms.has(hit)) {
				if (m.index === matcher.peerRegex.lastIndex) matcher.peerRegex.lastIndex += 1;
				continue;
			}
			if (matcher.peerAcronymTargets.has(normalizePeerLookupKey(hit)) && !contextualAcronymTarget(hit, matcher, text, m.index)) {
				if (m.index === matcher.peerRegex.lastIndex) matcher.peerRegex.lastIndex += 1;
				continue;
			}
			// Never split hyphenated compound acronyms/tokens (e.g. "HUD" inside "HUD-VASH")
			if (isExactCaseOnly) {
				const prevCh = m.index > 0 ? text[m.index - 1] : '';
				const nextCh = text[m.index + hit.length] || '';
				if (prevCh === '-' || prevCh === '–' || nextCh === '-' || nextCh === '–') {
					if (m.index === matcher.peerRegex.lastIndex) matcher.peerRegex.lastIndex += 1;
					continue;
				}
			}
			candidates.push({ start: m.index, end: m.index + hit.length, kind: 'peer', text: hit });
			if (++count > 200) break;
		}
	}

	if (opts.includeActive && matcher) {
		matcher.regex.lastIndex = 0;
		let m: RegExpExecArray | null;
		let count = 0;
		while ((m = matcher.regex.exec(text))) {
			const hit = m[0];
			const hitUpper = hit.toUpperCase();
			const isExactActiveAcro = matcher.exactCaseTerms.has(hitUpper);
			if ((hit.length <= 3 || (hit.length <= 7 && isExactActiveAcro && !matcher.exactCaseTerms.has(hit))) && !matcher.exactCaseTerms.has(hit)) {
				if (m.index === matcher.regex.lastIndex) matcher.regex.lastIndex += 1;
				continue;
			}
			if (isExactActiveAcro && hit.length <= 7) {
				const prevCh = m.index > 0 ? text[m.index - 1] : '';
				const nextCh = text[m.index + hit.length] || '';
				if (prevCh === '-' || prevCh === '–' || nextCh === '-' || nextCh === '–') {
					if (m.index === matcher.regex.lastIndex) matcher.regex.lastIndex += 1;
					continue;
				}
			}
			candidates.push({ start: m.index, end: m.index + hit.length, kind: 'active', text: hit });
			if (++count > 200) break;
		}
	}

	if (candidates.length === 0) return [];
	// Prefer profile peer/active links over PLSS/lot area marks when spans tie
	// (e.g. "CO LP" must not steal "Devon Energy Production Co LP" as Lot P).
	const kindRank = (k: HighlightSpan['kind']) =>
		k === 'peer' ? 0
		: k === 'active' ? 1
		: 2;
	candidates.sort((a, b) => {
		if (a.start !== b.start) return a.start - b.start;
		const lenDiff = b.end - b.start - (a.end - a.start);
		if (lenDiff !== 0) return lenDiff;
		return kindRank(a.kind) - kindRank(b.kind);
	});

	const selected: HighlightSpan[] = [];
	let cursor = 0;
	for (const c of candidates) {
		if (c.start < cursor) continue;
		selected.push(c);
		cursor = c.end;
	}
	return selected;
}

function renderSpansToHtml(plain: string, spans: HighlightSpan[], matcher: ProfileHighlightMatcher | null, peerVariant: 'chip' | 'link'): string {
	if (spans.length === 0) return plain;
	let out = '';
	let cursor = 0;
	for (const sp of spans) {
		if (sp.start > cursor) out += plain.slice(cursor, sp.start);
		if (sp.kind === 'active') {
			out += `<mark class="p-hl-html-active">${sp.text}</mark>`;
		} else if (sp.kind === 'area') {
			out += `<mark class="p-hl-html-area">${sp.text}</mark>`;
		} else if (sp.kind === 'peer' && matcher) {
			out += renderPeerChipHtml(sp.text, matcher, peerVariant, plain, sp.start);
		} else {
			out += sp.text;
		}
		cursor = sp.end;
	}
	if (cursor < plain.length) out += plain.slice(cursor);
	return out;
}

function highlightProfileMatchesInHtml(html: string, matcher: ProfileHighlightMatcher | null): string {
	if (!html || !matcher) return html;
	const tokens = html.split(/(<[^>]+>)/g);
	let insideAnchor = 0;
	let insideMark = 0;
	let insideCode = 0;
	return tokens
		.map((tok) => {
			if (!tok) return tok;
			if (tok.startsWith('<')) {
				if (/^<a\b/i.test(tok)) insideAnchor += 1;
				else if (/^<\/a>/i.test(tok)) insideAnchor = Math.max(0, insideAnchor - 1);
				else if (/^<mark\b/i.test(tok)) insideMark += 1;
				else if (/^<\/mark>/i.test(tok)) insideMark = Math.max(0, insideMark - 1);
				else if (/^<code\b/i.test(tok)) insideCode += 1;
				else if (/^<\/code>/i.test(tok)) insideCode = Math.max(0, insideCode - 1);
				return tok;
			}
			if (insideAnchor > 0 || insideMark > 0 || insideCode > 0) return tok;

			return mapNonUrlTextSegments(tok, (plain) => {
				const spans = collectHighlightSpans(plain, matcher, {
					includeActive: true,
					includePeers: true,
					includeAreas: true,
				});
				return renderSpansToHtml(plain, spans, matcher, 'chip');
			});
		})
		.join('');
}


/** Clean PACER/GovInfo OCR for display + clipboard (keep caption structure, drop junk). */
function formatLegalOcrDisplayText(raw: string): string {
	let t = String(raw || '')
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '\n');
	if (!t.trim()) return '';
	// Drop PACER page-id placeholders
	t = t.replace(/\s*[-–—]?\s*Page\s*ID\s*#\s*<pageID>/gi, '');
	t = t.replace(/\bPageID\s*\.\s*<pageID>/gi, '');
	t = t.replace(/<pageID>/gi, '');
	// Compact running headers onto one readable banner line
	t = t.replace(
		/^(.{6,140}?)\s+Doc\s*#\s*(\d+)\s+Filed:\s*([\d/.-]+)\s+Page\s+(\d+)\s+of\s+(\d+)\s*$/gim,
		'── $1 · Doc #$2 · Filed $3 · Page $4 of $5 ──',
	);
	t = t.replace(
		/^Case\s+([^\n]+?)\s+Document\s+(\d+)\s+Filed\s+([\d/.-]+)\s+Page\s+(\d+)\s+of\s+(\d+)\s*$/gim,
		'── Case $1 · Document $2 · Filed $3 · Page $4 of $5 ──',
	);
	const lines = t.split('\n').map((l) => l.replace(/[ \t]+$/g, ''));
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? '';
		const prev = out.length ? out[out.length - 1]! : '';
		const next = lines[i + 1] ?? '';
		// Drop blank lines that only separate a mid-sentence wrap across a page break
		if (
			line === '' &&
			prev.trim() &&
			next.trim() &&
			/[a-z,;]$/.test(prev.trimEnd()) &&
			/^[a-z]/.test(next.trimStart())
		) {
			continue;
		}
		// Join soft-wrapped continuation onto previous line
		if (
			prev.trim() &&
			line.trim() &&
			/[a-z,;]$/.test(prev.trimEnd()) &&
			/^[a-z]/.test(line.trimStart()) &&
			!/^\s*\d+\.\s/.test(line) &&
			!/^\s*[A-Z][A-Z\s,]{4,}\s*$/.test(line.trim())
		) {
			out[out.length - 1] = `${prev.replace(/\s+$/g, '')} ${line.trim()}`;
			continue;
		}
		out.push(line);
	}
	return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function HighlightProfileText({ text, className }: { text: string; className?: string }) {
	const matcher = useContext(ProfileHighlightContext);
	if (!text) {
		return className ? <span className={className}>{text}</span> : <>{text}</>;
	}
	const renderNonUrlSegment = (seg: string, segKey: string): ReactNode => {
		const spans = collectHighlightSpans(seg, matcher, {
			includeActive: Boolean(matcher),
			includePeers: Boolean(matcher?.peerRegex),
			includeAreas: true,
		});
		if (spans.length === 0) return seg;
		const parts: ReactNode[] = [];
		let cursor = 0;
		let idx = 0;
		for (const sp of spans) {
			if (sp.start > cursor) parts.push(seg.slice(cursor, sp.start));
			if (sp.kind === 'active') {
				parts.push(
					<mark key={`${segKey}-hl-${idx++}`} className='p-hl-active'>
						{sp.text}
					</mark>,
				);
			} else if (sp.kind === 'area') {
				parts.push(
					<mark key={`${segKey}-area-${idx++}`} className='p-hl-area'>
						{sp.text}
					</mark>,
				);
			} else if (sp.kind === 'peer' && matcher) {
				const info = lookupPeerTarget(sp.text, matcher, seg, sp.start);
				if (info && matcher.onJumpProfile) {
					parts.push(
						<a
							key={`${segKey}-peer-${idx++}`}
							href={info.href}
							title={`Open profile: ${info.name}`}
							onClick={(e) => {
								if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
								e.preventDefault();
								e.stopPropagation();
								matcher.onJumpProfile?.(info.target);
							}}
							className='p-hl-peer-link'>
							{sp.text}
						</a>,
					);
				} else {
					parts.push(
						<mark key={`${segKey}-peer-${idx++}`} className='p-hl-peer-mark'>
							{sp.text}
						</mark>,
					);
				}
			}
			cursor = sp.end;
		}
		if (cursor < seg.length) parts.push(seg.slice(cursor));
		return parts;
	};

	const urlParts = text.split(RAW_URL_SPLIT_RE);
	const rendered: ReactNode =
		urlParts.length === 1 ?
			renderNonUrlSegment(text, 'u0')
		:	urlParts.map((seg, idx) =>
				!seg ? null
				: IS_RAW_URL_RE.test(seg) ? <span key={`url-${idx}`}>{seg}</span>
				: <span key={`txt-${idx}`}>{renderNonUrlSegment(seg, `u${idx}`)}</span>,
			);
	return className ? <span className={className}>{rendered}</span> : <>{rendered}</>;
}

function highlightPeersAndLandAreasInHtml(html: string, matcher: ProfileHighlightMatcher | null): string {
	if (!html) return html;
	const tokens = html.split(/(<[^>]+>)/g);
	let insideAnchor = 0;
	let insideMark = 0;
	let insideCode = 0;
	return tokens
		.map((tok) => {
			if (!tok) return tok;
			if (tok.startsWith('<')) {
				if (/^<a\b/i.test(tok)) insideAnchor += 1;
				else if (/^<\/a>/i.test(tok)) insideAnchor = Math.max(0, insideAnchor - 1);
				else if (/^<mark\b/i.test(tok)) insideMark += 1;
				else if (/^<\/mark>/i.test(tok)) insideMark = Math.max(0, insideMark - 1);
				else if (/^<code\b/i.test(tok)) insideCode += 1;
				else if (/^<\/code>/i.test(tok)) insideCode = Math.max(0, insideCode - 1);
				return tok;
			}
			if (insideAnchor > 0 || insideMark > 0 || insideCode > 0) return tok;
			return mapNonUrlTextSegments(tok, (plain) => {
				const spans = collectHighlightSpans(plain, matcher, {
					includeActive: Boolean(matcher),
					includePeers: Boolean(matcher?.peerRegex),
					includeAreas: true,
				});
				return renderSpansToHtml(plain, spans, matcher, 'link');
			});
		})
		.join('');
}

function SummaryMarkdown({
	text,
	inline = false,
	className,
	highlightMatches = false,
	disableAutoLinks = false,
}: {
	text: string;
	inline?: boolean;
	className?: string;
	highlightMatches?: boolean;
	disableAutoLinks?: boolean;
}) {
	const highlightMatcher = useContext(ProfileHighlightContext);
	// Do not auto-bold year/date tokens inside summary prose — timeline rail date
	// chips already carry the date styling via summaryTimelineDateLabel.
	const rawHtml = styleResearchDriveCitationsInHtml(summaryMarkdownToHtml(String(text || ''), { inline }));
	const html =
		disableAutoLinks ? rawHtml
		: highlightMatches ? highlightProfileMatchesInHtml(rawHtml, highlightMatcher)
		: highlightPeersAndLandAreasInHtml(rawHtml, highlightMatcher);
	if (!html) return null;
	const handleClick = (e: React.MouseEvent<HTMLElement>) => {
		if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
		const el = (e.target as HTMLElement | null)?.closest?.('[data-jump-profile]') as HTMLElement | null;
		const target = el?.getAttribute('data-jump-profile');
		if (target && highlightMatcher?.onJumpProfile) {
			e.preventDefault();
			e.stopPropagation();
			highlightMatcher.onJumpProfile(target);
		}
	};
	const summaryClass = ['profile-summary', className].filter(Boolean).join(' ');
	if (inline) {
		return (
			<span
				className={summaryClass}
				onClick={handleClick}
				dangerouslySetInnerHTML={{ __html: html }}
			/>
		);
	}
	return (
		<div
			className={summaryClass}
			onClick={handleClick}
			dangerouslySetInnerHTML={{ __html: html }}
		/>
	);
}

type SummaryLandDeedPresentation = {
	title: string;
	summary: string;
	instrument: string | null;
	legal: string | null;
	/** Display label for the parcel line: Survey (TX original survey) vs Legal (default). */
	legalLabel: 'Survey' | 'Legal';
	bookPages: string | null;
	county: string | null;
	state: string | null;
	mapQuery: string | null;
	/** Modification / Assignment / Mortgage / … — rendered as a tag, not only title text. */
	docType: string | null;
};

/** OKCR / PublicSearch instrument-type tokens for Land deed type tags. */
const LAND_DEED_DOC_TYPE_RE =
	/\b(Construction\s+Mtg|Release\s+Of\s+Mortgage|Partial\s+Release|Release\s+Mortgage|Assignment\s+Of\s+Rents|PAR\s+REL|REL\s+MTG|MOD\s+MTG|MEC\s+LIEN|ASSUMPTION(?:\s+(?:WD|AGRE))?|FORECLOS|ASSGMENT|RENTS|Modification|Assignment|Subordination|Agreement|Waiver|Mortgage|Release|POA|Fixture\s+Filing|Filing|Deed\s+Of\s+Trust|Warranty\s+Deed|Quitclaim|QCD|WD|MTG|REL|DEED)\b/i;

function extractLandDeedDocType(...blobs: Array<string | null | undefined>): string | null {
	for (const blob of blobs) {
		const m = String(blob || '').match(LAND_DEED_DOC_TYPE_RE);
		if (m?.[1]) {
			const t = m[1].replace(/\s+/g, ' ').trim();
			// Title-case multi-word; keep short ALLCAPS codes
			if (/^(QCD|WD|MTG|POA|REL|PAR REL|REL MTG|MOD MTG|MEC LIEN|FORECLOS|ASSGMENT|RENTS)$/i.test(t)) return t.toUpperCase().replace(/\s+/g, ' ');
			return t.replace(/\b\w/g, (c) => c.toUpperCase());
		}
	}
	return null;
}

/** Drop the type token from a place·type·(I-…) title once it is shown as a tag. */
function stripLandDeedDocTypeFromTitle(title: string, docType: string | null): string {
	if (!docType) return title;
	const esc = docType.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return String(title || '')
		.replace(new RegExp(`\\s*[·•]\\s*${esc}\\s*(?=\\(|$)`, 'i'), ' · ')
		.replace(new RegExp(`\\s+${esc}\\s*(?=\\()`, 'i'), ' ')
		.replace(/\s*·\s*·\s*/g, ' · ')
		.replace(/\s{2,}/g, ' ')
		.trim()
		.replace(/\s*·\s*$/g, '')
		.trim();
}

/** Expand PLSS shorthand for Maps search (shared canonicalize → human + IM for OK). */
function landLegalMapsQueryClient(
	legal: string,
	county: string | null,
	state: string | null = null,
): string | null {
	const raw = normalizeDeedLegalDescription(legal);
	if (!raw) return null;
	const inferred =
		expandUsStateNameClient(state) ||
		inferDeedStateFromCountyInstrument({ county, blob: `${county || ''} ${raw}` }) ||
		'';
	return landLegalMapsQueryFromParts(raw, county, inferred || 'Oklahoma');
}

/** Party names from Grantor/Grantee lines for overview peer resolve (skip PUBLIC / noise). */
function extractDeedPartyNameCandidates(text: string): string[] {
	const out: string[] = [];
	const push = (raw: string) => {
		const t = cleanDeedPartyName(String(raw || ''))
			.replace(/\s+/g, ' ')
			.trim();
		if (t.length < 3 || t.length > 100) return;
		if (/^(?:PUBLIC|N\/?A|SEE INSTRUMENT|UNKNOWN|NONE|—|-)$/i.test(t)) return;
		if (/^https?:\/\//i.test(t)) return;
		if (!out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
	};
	const cleaned = parseCleanDeedParties(text);
	for (const side of [cleaned.grantor, cleaned.grantee]) {
		if (!side) continue;
		for (const seg of side.split(/\s*;\s*/)) push(seg);
	}
	// Overview pin shape: "Grantor: A; B → Grantee: C (note)."
	const labeled = String(text || '').match(
		/\bGrantor\s*:\s*(.+?)\s*→\s*Grantee\s*:\s*(.+?)(?=\s*(?:\(|Legal:|Book:|Pages?:|$))/i,
	);
	if (labeled) {
		for (const seg of labeled[1]!.split(/\s*;\s*/)) push(seg);
		for (const seg of labeled[2]!.split(/\s*;\s*/)) push(seg.replace(/\s*\([^)]*\)\s*$/g, ''));
	}
	return out;
}

/**
 * Pull Grantor → Grantee from deed summary bodies (OKCR dashes, TX arrows, labeled lines).
 * Also returns Book/Pages when present for the Record row.
 */
function extractDeedPartiesFromSummary(summary: string): {
	parties: string | null;
	bookPages: string | null;
	docType: string | null;
} {
	const raw = String(summary || '')
		.replace(/\bExact name match on[^.]*\.\s*/gi, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!raw) return { parties: null, bookPages: null, docType: null };
	const docType =
		raw.match(/\bType:\s*([A-Z][A-Z0-9/ ]{0,30}?)(?:\s*[-–—]|\s+County:|\s+Grantor:|\s*$)/im)?.[1]?.trim() ||
		null;
	const bookPages =
		(() => {
			const refs = extractDeedIndexRefs(raw);
			const book = String(refs.book || '').trim();
			const page = String(refs.page || '').trim();
			if (book && !/^-+$|^--\/--\/--$/i.test(book)) {
				if (page && !/^-+$|^--\/--\/--$/i.test(page)) return `Book ${book}, Pages ${page}`;
				return `Book ${book}`;
			}
			const bookLine = raw.match(/\bBook:\s*([0-9][\d\s-]*)/i)?.[1]?.replace(/\s+/g, ' ').trim();
			const pageLine = raw.match(/\bPage:\s*([0-9][\d\s-]*)/i)?.[1]?.replace(/\s+/g, ' ').trim();
			// Ignore bare Pages:/pageCount — not a recorder Book/Page citation.
			if (bookLine && pageLine) return `Book ${bookLine}, Pages ${pageLine}`;
			if (bookLine) return `Book ${bookLine}`;
			return null;
		})() || null;
	const cleaned = parseCleanDeedParties(raw);
	if (cleaned.grantor || cleaned.grantee) {
		return {
			parties: `${cleaned.grantor || '—'} → ${cleaned.grantee || '—'}`,
			bookPages,
			docType,
		};
	}
	// Sparse coparty stubs: "Grantee: VISION BANK. With U.S. Bank …"
	const roleOnly = raw.match(/^(Grantor|Grantee)\s*:\s*([^.]+)\.\s*(.+)$/i);
	if (roleOnly) {
		const role = roleOnly[1]!.trim();
		const name = cleanDeedPartyName(roleOnly[2]!);
		const rest = roleOnly[3]!.replace(/\s+/g, ' ').trim();
		return {
			parties: rest ? `${name} (${role}) · ${rest}` : `${name} (${role})`,
			bookPages,
			docType,
		};
	}
	const withPeer = raw.match(/\bWith\s+(.+?)\s+on\s+(MTG|WD|QCD|REL|I-\d{4}-\d+)/i);
	const selfRole = raw.match(/\b(Grantor|Grantee)\s*:\s*([^.\n]+)/i);
	if (withPeer && selfRole) {
		return {
			parties: `${selfRole[2]!.trim()} (${selfRole[1]}) · with ${withPeer[1]!.trim()}`,
			bookPages,
			docType,
		};
	}
	return { parties: null, bookPages, docType };
}

/** Clean Collin/Dallas-style subdivision name (path, city+year+volume tails). */
function cleanTxSubdivisionNameClient(raw: string): string {
	let name = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!name) return '';
	// Drop nested PublicSearch debris that leaked into the name capture.
	name = name
		.replace(/\bCITY\s*:\s*[^;,.]*/gi, '')
		.replace(/^[-–—·•,;\s]+/, '')
		.replace(/\bSubdivision\s*[-–—:]?\s*(?:Name\s*:)?\s*/gi, '')
		.replace(/^(?:Name\s*:)\s*/i, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (name.includes('/')) name = name.split('/')[0]!.trim();
	name = name
		.replace(/\s+(?:19|20)\d{2}(?:\s+\d{1,6}(?:\s*[-–—]\s*\d{1,6})?)?\s*$/g, '')
		.trim();
	name = name
		.replace(
			/\b(ADDITION|ADDN\.?|ESTATES?|HOMESITES?|HOMES|PLAT|SUBDIVISION|VILLAGE|CROSSING|PARK)\s+[A-Z][A-Za-z.'-]{1,24}$/i,
			'$1',
		)
		.trim();
	return name.replace(/\s+/g, ' ').trim();
}

/** Normalize TX PublicSearch "Subdivision: Name Lot: Y Block: Z" into mappable parcels (keep subdivision). */
function normalizeTxSubdivisionParcels(legal: string): string[] {
	const text = normalizeDeedLegalDescription(legal)
		.replace(/\s*,?\s*Reference\s*[-–—:]\s*[^;]*/gi, '')
		.replace(/\bCITY\s*:\s*[^;,.]*/gi, '')
		.replace(/;?\s*Subdivision\s*[-–—]?\s*(?:CITY|TOWN|COUNTY)\s*:?\s*[^;]*/gi, '')
		.replace(/;\s*;+/g, ';')
		.trim();
	if (!text) return [];
	const out: string[] = [];
	// Prefer semicolon chunks so CITY/orphan stubs cannot glue into the next Name.
	const chunks = text
		.split(/\s*;\s*/)
		.map((c) => c.trim())
		.filter(Boolean);
	const scan = chunks.length > 1 ? chunks : [text];
	const re =
		/Subdivision\s*[-–—:]?\s*(?:Name\s*:)?\s*(.+?)\s+Lot\s*:?\s*([A-Za-z0-9-]+)(?:\s*,?\s*Block\s*:?\s*([A-Za-z0-9-]+))?(?:\s+CBLK:\s*([A-Za-z0-9-]+))?(?:\s+Section:\s*([A-Za-z0-9-]+))?/gi;
	for (const chunk of scan) {
		re.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = re.exec(chunk))) {
			const name = cleanTxSubdivisionNameClient(String(m[1] || '').replace(/,\s*$/, ''));
			const lot = String(m[2] || '').trim();
			const block = String(m[3] || m[4] || '').trim();
			const section = String(m[5] || '').trim();
			if (!name || !lot) continue;
			if (/^(?:CITY|TOWN|COUNTY|SURVEY)$/i.test(name)) continue;
			const bits = [name, `Lot ${lot}`];
			if (block) bits.push(`Block ${block}`);
			if (section) bits.push(`Section ${section}`);
			const label = bits.join(' ').replace(/\s+/g, ' ').trim();
			if (!out.some((x) => x.toLowerCase() === label.toLowerCase())) out.push(label);
			if (out.length > 24) break;
		}
		if (out.length > 24) break;
	}
	return out;
}

/** TX PublicSearch / Grayson: strip Survey- Name: and keep name + Survey: N + Acres: N. */
function normalizeTxSurveyParcels(legal: string): string[] {
	const text = normalizeDeedLegalDescription(legal).trim();
	if (!text) return [];
	if (/\bLOT\s*:/i.test(text) && /Subdivision/i.test(text)) return [];
	const out: string[] = [];
	const chunks = text.split(/\s*;\s*/).map((c) => c.trim()).filter(Boolean);
	const re =
		/^(.+?)(?:\s+Survey\s*:\s*(\d{1,6}))?(?:\s+Acres\s*:\s*(PT\s*)?([\d.]+))?\.?\s*$/i;
	for (const chunk of chunks) {
		if (/^Survey-\s*\.?$/i.test(chunk)) continue;
		const m = chunk.match(re);
		if (!m) continue;
		const name = String(m[1] || '').replace(/\s+/g, ' ').trim();
		if (!name || /^Subdivision\b/i.test(name)) continue;
		const surveyNumber = m[2] ? String(m[2]).trim() : '';
		const acresPartial = Boolean(m[3]);
		const acresRaw = m[4] ? String(m[4]).trim() : '';
		const hasSurveySignal =
			/\b(?:SUR|SURVEY|SRVY|SY)\b/i.test(name) || Boolean(surveyNumber) || Boolean(acresRaw);
		if (!hasSurveySignal) continue;
		const bits = [name];
		if (surveyNumber) bits.push(`Survey: ${surveyNumber}`);
		if (acresRaw) bits.push(`Acres: ${acresPartial ? `PT ${acresRaw}` : acresRaw}`);
		out.push(bits.join(' ').replace(/\s+/g, ' ').trim());
		if (out.length > 24) break;
	}
	return out;
}

/** Prefer structured metadata.parcels labels (subdivision/display) over raw Legal re-split. */
function parcelLabelsFromDeedMetadata(meta: Record<string, unknown> | null | undefined): string[] {
	const parcels = meta?.parcels;
	if (!Array.isArray(parcels) || !parcels.length) return [];
	const out: string[] = [];
	for (const raw of parcels) {
		if (!raw || typeof raw !== 'object') continue;
		const p = raw as Record<string, unknown>;
		const display = String(p.display || '').replace(/\s+/g, ' ').trim();
		if (display) {
			out.push(display);
			continue;
		}
		const subdiv = String(p.subdivision || '').replace(/\s+/g, ' ').trim();
		const block = String(p.block || '').replace(/\s+/g, ' ').trim();
		const lot = String(p.lot || '').replace(/\s+/g, ' ').trim();
		const lotEnd = String(p.lotEnd || '').replace(/\s+/g, ' ').trim();
		const aliquot = String(p.aliquot || '').replace(/\s+/g, ' ').trim();
		const section = p.section != null ? String(p.section).trim() : '';
		const township = String(p.township || '').trim();
		const range = String(p.range || '').trim();
		if (subdiv && (lot || block)) {
			const lotBit = lotEnd && lot ? `Lots ${lot}-${lotEnd}` : lot ? `Lot ${lot}` : '';
			out.push([subdiv, block ? `Block ${block}` : '', lotBit].filter(Boolean).join(', '));
			continue;
		}
		if (section && township && range) {
			out.push(
				`S${section} T${township} R${range}${aliquot ? ` ${aliquot}` : ''}${
					p.partial ? ' Partial' : ''
				}`.trim(),
			);
			continue;
		}
		const surveyName = String(p.surveyName || '').replace(/\s+/g, ' ').trim();
		const surveyNumber = p.surveyNumber != null ? String(p.surveyNumber).trim() : '';
		const acresRaw =
			p.acresRaw != null ? String(p.acresRaw).trim() : p.acres != null ? String(p.acres) : '';
		if (surveyName) {
			const bits = [surveyName];
			if (surveyNumber) bits.push(`Survey: ${surveyNumber}`);
			if (acresRaw) bits.push(`Acres: ${p.acresPartial ? `PT ${acresRaw}` : acresRaw}`);
			out.push(bits.join(' ').replace(/\s+/g, ' ').trim());
		}
		if (out.length > 24) break;
	}
	return out;
}

/** Split a Legal line into individually mappable PLSS / lot parcels. */
function splitDeedLegalParcels(legal: string): string[] {
	const text = normalizeDeedLegalDescription(legal);
	if (!text) return [];
	const txSubdiv = normalizeTxSubdivisionParcels(text);
	if (txSubdiv.length) return txSubdiv;
	const txSurvey = normalizeTxSurveyParcels(text);
	if (txSurvey.length) return txSurvey;
	PLSS_LAND_AREA_RE.lastIndex = 0;
	const hits: string[] = [];
	let m: RegExpExecArray | null;
	while ((m = PLSS_LAND_AREA_RE.exec(text))) {
		const hit = m[0].replace(/\s+/g, ' ').trim();
		if (hit) hits.push(hit);
		if (hits.length > 24) break;
	}
	return hits.length ? hits : [text];
}

/**
 * Deeds only: open Google Maps in a named app popup (same chrome as AI Chat).
 * Uses a same-origin `/maps-popup?…&engine=google` bounce so the named window
 * can be reused; the shell then navigates to google.com/maps (parcel/plot view).
 */
function openDeedParcelGoogleMapsPopup(query: string): void {
	const q = String(query || '').trim();
	if (!q) return;
	openAppPopup(
		`/maps-popup?q=${encodeURIComponent(q)}&engine=google`,
		'deed-land-map',
		{ width: 1100, height: 800, scrollbars: true },
	);
}

/**
 * Instrument id pill — display only (never Maps).
 * Parcel / Legal text is the clickable Maps target, not I-* / TX instrument numbers.
 */
function DeedInstrumentMapsPill({
	instrument,
}: {
	instrument: string;
	/** @deprecated Ignored — instrument ids are not parcel Maps links. */
	mapQuery?: string | null;
}) {
	const id = String(instrument || '').trim();
	if (!id) return null;
	return (
		<span className='p-tl-point__pill p-tl-point__pill--summary-pin' title={`Instrument ${id}`}>
			<code>{id}</code>
		</span>
	);
}

/** Parse Overview ## Timeline deed bullets into Timeline-tab-like title + body. */
function parseSummaryLandDeedPresentation(text: string): SummaryLandDeedPresentation | null {
	const raw = String(text || '')
		.replace(/\*\*/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!raw) return null;
	if (
		!/\bI-\d{4}-\d+\b/i.test(raw) &&
		!/\b(?:grantor|grantee|warranty deed|tax lien|quit ?claim|mortgage|waiver of lien|deed of trust|release(?: of lien)?|assignment of lien|trustee deed|financing statement)\b/i.test(
			raw,
		) &&
		!/\b(?:Texas|Oklahoma)\s*[·•]\s*[^·:\n]+\sCounty\b/i.test(raw)
	) {
		return null;
	}
	const instrument =
		raw.match(/\b(I-\d{4}-\d+)\b/i)?.[1]?.toUpperCase() ||
		// TX PublicSearch / Tyler numeric instrument beside a doc-type token or in (parens)
		raw.match(
			/\b(?:DEED OF TRUST|RELEASE(?: OF LIEN)?|ASSIGNMENT OF LIEN|WARRANTY DEED|SPECIAL WARRANTY DEED|QUITCLAIM|TRUSTEE DEED|ABSTRACT OF JUDGMENT|FINANCING STATEMENT|MTG|QCD|WD)\s+(\d{8,14})\b/i,
		)?.[1] ||
		raw.match(/\((\d{8,14})\)/)?.[1] ||
		null;
	// Strip leading date labels already shown by the rail chip.
	let withoutDate = raw
		.replace(
			/^(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+)?(?:1[6-9]|20)\d{2}(?:-\d{2}(?:-\d{2})?)?\s*[—–:\-]\s*/i,
			'',
		)
		.trim();
	// OK pins use "· Legal:"; TX survey pins use "· Survey:"; older TX used "— Legal:".
	const legalMatch = withoutDate.match(/\s*(?:[·•]|[—–\-])\s*(Legal|Survey|Record):\s*(.+)$/i);
	const legalLabel: 'Survey' | 'Legal' =
		legalMatch && /^survey$/i.test(legalMatch[1] || '') ? 'Survey' : 'Legal';
	const isRecordLabel = Boolean(legalMatch && /^record$/i.test(legalMatch[1] || ''));
	let legal: string | null = null;
	let indexRefsBit: string | null = null;
	if (legalMatch) {
		const legalRaw = String(legalMatch[2] || '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
		const refs = extractDeedIndexRefs(legalRaw);
		indexRefsBit = formatDeedIndexRefsBit(refs) || null;
		if (isRecordLabel) {
			// Persisted Record: GF / Inst / Book — never treat as parcel Legal.
			if (!indexRefsBit) indexRefsBit = legalRaw.replace(/\s+/g, ' ').trim() || null;
			legal = null;
		} else {
			// Only peel when index refs were found — otherwise remainder mangles Lot:/Name: colons.
			const hasIndexRefs = refs.pairs.length > 0;
			const remainder = hasIndexRefs ? refs.remainder : legalRaw;
			legal = normalizeDeedLegalDescription(remainder) || null;
			if (legal && isPlaceholderDeedLegal(legal)) legal = null;
		}
		withoutDate = withoutDate.slice(0, legalMatch.index).trim();
	}
	const bookMatch = withoutDate.match(/\s*(?:[·•]|[—–\-])\s*(Book\s+\d[\d\s\-]*(?:,\s*Pages?\s+[\d\s\-]+)?)\s*$/i);
	let bookPages = bookMatch ? bookMatch[1]!.replace(/\s+/g, ' ').trim() : null;
	if (bookMatch) withoutDate = withoutDate.slice(0, bookMatch.index).trim();
	if (!bookPages && indexRefsBit) bookPages = indexRefsBit;
	// Prefer "Oklahoma · Beckham County" / "Texas · Dallas County" place prefix.
	const placePrefix = withoutDate.match(
		/^((?:Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|District of Columbia)\s*[·•]\s*[^·:]+\sCounty)\b/i,
	)?.[1]?.trim() || null;
	const stateFromPrefix = placePrefix
		? expandUsStateNameClient(placePrefix.split(/\s*[·•]\s*/)[0])
		: '';
	const county =
		(placePrefix ? placePrefix.split(/\s*[·•]\s*/).slice(1).join(' · ').trim() : '') ||
		withoutDate.match(/^([^·:]+?\sCounty)\b/i)?.[1]?.trim() ||
		withoutDate.match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+County)\b/)?.[1] ||
		null;
	const namedState = expandUsStateNameClient(
		withoutDate.match(
			/\b(Oklahoma|Texas|California|Kansas|Arkansas|New Mexico|Colorado|Alabama|Alaska|Arizona|Florida|Georgia|Louisiana|Missouri|Nebraska|Nevada|North Carolina|South Carolina|Tennessee|Virginia|Washington|Wyoming)\b/i,
		)?.[1],
	);
	// Deterministic county+instrument inference — never treat TX numeric / D-prefix ids as Oklahoma.
	const inferredState = inferDeedStateFromCountyInstrument({
		county,
		instrument,
		blob: raw,
		namedState: stateFromPrefix || namedState || null,
	});
	const state =
		stateFromPrefix ||
		namedState ||
		inferredState ||
		(isOkcrInstrumentId(instrument) ? 'Oklahoma' : '') ||
		(isTexasStyleInstrumentId(instrument) ? 'Texas' : '') ||
		((/\bPublicSearch\b/i.test(raw) ||
			(/\b(?:Dallas|Denton|Collin|Tarrant|Harris|Travis|Bexar|Hays|Kendall|Montgomery|Rockwall)\s+County\b/i.test(raw) &&
				/\b(?:\d{8,14}|D\d{6,})\b/i.test(raw)))
			? 'Texas'
			: '') ||
		null;

	const finish = (title: string, summaryBody: string): SummaryLandDeedPresentation => {
		// Parties may still carry a trailing Book/Pages bit before Legal was stripped.
		let summary = summaryBody;
		let book = bookPages;
		if (!book) {
			const embedded = summary.match(/\s*(?:[·•]|[—–\-])\s*(Book\s+\d[\d\s\-]*(?:,\s*Pages?\s+[\d\s\-]+)?)\s*$/i);
			if (embedded) {
				book = embedded[1]!.replace(/\s+/g, ' ').trim();
				summary = summary.slice(0, embedded.index).trim();
			}
		}
		// Prefer normalized Grantor → Grantee when the body still has labeled sides.
		// Use summary alone when it already has an arrow so place·type·(I-…) in the title
		// does not leak into the grantor side of a title+summary concat.
		const extracted = extractDeedPartiesFromSummary(
			/\s*→\s*/.test(summary) ? summary : `${title} ${summary}`,
		);
		if (extracted.parties) summary = extracted.parties;
		if (!book && extracted.bookPages) book = extracted.bookPages;
		const docType =
			extracted.docType ||
			extractLandDeedDocType(title, summary, withoutDate) ||
			null;
		// Option 1: one header line — County, ST · Type · Instrument (no tag/pill echoes).
		const compact = formatDeedCompactHeaderClient({
			state,
			county,
			docType,
			instrument,
			fallbackTitle: title,
		});
		let displayTitle = compact;
		if (!formatDeedCompactPlaceClient(state || '', county || '')) {
			const place = formatDeedPlacePrefixClient(state || '', county || '');
			const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			displayTitle = title;
			if (place && !new RegExp(`^${esc(place)}\\b`, 'i').test(displayTitle)) {
				if (county && new RegExp(`^${esc(county)}\\b`, 'i').test(displayTitle)) {
					displayTitle = displayTitle.replace(new RegExp(`^${esc(county)}`), place);
				} else if (!placePrefix) {
					displayTitle = `${place} · ${displayTitle}`;
				}
			}
			// Keep type + instrument in the title text (not as separate badges).
			if (docType && !new RegExp(`\\b${docType.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(displayTitle)) {
				displayTitle = `${displayTitle} · ${docType}`;
			}
			if (instrument && !displayTitle.includes(instrument)) {
				displayTitle = `${displayTitle} · ${instrument}`;
			}
		}
		if (summary) summary = formatDeedPartiesDisplay(summary);
		// Infer Survey label from TX survey-name legales when the pin still says Legal:
		const inferredLabel: 'Survey' | 'Legal' =
			legalLabel === 'Survey' ||
			(/\bSURVEY\b/i.test(String(legal || '')) &&
				!/\b(?:LOT|BLOCK|L\d+|B\d+)\b/i.test(String(legal || '')) &&
				(/texas/i.test(String(state || '')) || /dallas|ellis|collin|tarrant|harris/i.test(String(county || ''))))
				? 'Survey'
				: legalLabel;
		return {
			title: displayTitle,
			summary,
			instrument,
			legal,
			legalLabel: inferredLabel,
			bookPages: book,
			county,
			state: state || null,
			mapQuery: legal ? landLegalMapsQueryClient(legal, county, state) : null,
			docType,
		};
	};

	// Preferred OK pin shape already uses middle dots:
	// "Oklahoma · Beckham County · Waiver (I-…): parties"
	const matched = withoutDate.match(/^(.+?)\s*[·•]\s*matched\s+(.+?):\s*(.+)$/i);
	if (matched) {
		return finish(`${matched[1]!.trim()} · matched ${matched[2]!.trim()}`, matched[3]!.trim());
	}
	// Option 1 / Durant pins: "Texas · Dallas County · MOD MTG (`201800260207`): parties → Co-Parties"
	const option1ColonParties = withoutDate.match(
		/^((?:Texas|Oklahoma)\s*[·•]\s*[^·:\n]+\sCounty\s*[·•]\s*.+?)\s*:\s*(.+)$/i,
	);
	if (option1ColonParties) {
		return finish(option1ColonParties[1]!.trim(), option1ColonParties[2]!.trim());
	}
	// TX PublicSearch / OK dense pins:
	// "Texas · Dallas County: RELEASE 201600275012 (Grantor) — Grantor: X → Grantee: Y"
	// "Oklahoma · Bryan County: PAR REL I-2011-636800 (Grantor) · Grantor: X → Grantee: Y"
	const txCountyDoc = withoutDate.match(
		/^((?:Texas|Oklahoma)\s*[·•]\s*[^·:\n]+\sCounty)\s*:\s*(.+?)\s*(?:\((?:Grantor|Grantee|Party)\))?\s*(?:[—–]|[·•])\s*(Grantor\s*:.*→\s*Grantee\s*:.*)$/i,
	);
	if (txCountyDoc) {
		const place = txCountyDoc[1]!.trim();
		const docBit = txCountyDoc[2]!.trim().replace(/\s*\((?:Grantor|Grantee|Party)\)\s*$/i, '');
		const parties = txCountyDoc[3]!.trim().replace(/^Grantor\s*:\s*/i, '').replace(/\s*Grantee\s*:\s*/i, ' → ');
		return finish(`${place} · ${docBit}`, parties);
	}
	const arrow = withoutDate.match(/^(.+?):\s*(.+?\s*→\s*.+)$/);
	if (arrow) {
		return finish(arrow[1]!.trim(), arrow[2]!.trim());
	}
	const countyInst = withoutDate.match(/^(.+?County)\s*:\s*(.+)$/i);
	if (countyInst) {
		const parts = withoutDate.split(/\s*[—–]\s+/);
		if (parts.length >= 2) {
			return finish(parts[0]!.trim(), parts.slice(1).join(' — ').trim());
		}
		return finish(withoutDate, '');
	}
	if (instrument || /→/.test(withoutDate)) {
		const parts = withoutDate.split(/\s*[—–]\s+/);
		if (parts.length >= 2) {
			return finish(parts[0]!.trim(), parts.slice(1).join(' — ').trim());
		}
		return finish(withoutDate, '');
	}
	return null;
}

function TimelineEntryMarkdown({ text, className }: { text: string; className?: string }) {
	const highlightMatcher = useContext(ProfileHighlightContext);
	const { body, citation } = splitTrailingResearchDriveCitation(text);
	const isDeedOrFilingLine = isStructuredRecordText(body || text);
	const isMatchedRow = isDeedOrFilingLine && textMatchesActiveProfile(body || text, highlightMatcher);
	const deed = isDeedOrFilingLine ? parseSummaryLandDeedPresentation(body || text) : null;
	if (deed) {
		const legalParcels = deed.legal ? splitDeedLegalParcels(deed.legal) : [];
		return (
			<div
				className={[
					'p-tl-point',
					'p-summary-tl-deed',
					isMatchedRow ? 'p-tl-point--matched' : '',
					className || '',
				]
					.filter(Boolean)
					.join(' ')}>
				<div className='p-tl-point__head'>
					<div className='p-tl-point__title'>
						{isDeedOrFilingLine ?
							<HighlightProfileText text={deed.title} />
						:	deed.title}
					</div>
				</div>
				{deed.summary ?
					<p className='p-tl-point__summary'>
						{isDeedOrFilingLine ?
							<SummaryMarkdown text={deed.summary} inline />
						:		deed.summary}
					</p>
				:	null}
				{legalParcels.length ?
					<p className='p-tl-point__summary p-summary-tl-deed__legal'>
						<span className='p-summary-tl-deed__legal-label'>{deed.legalLabel || 'Legal'}</span>{' '}
						{legalParcels.map((parcel, i) => {
							const mapState =
								deed.state ||
								inferDeedStateFromCountyInstrument({ county: deed.county, blob: `${deed.title} ${parcel}` }) ||
								'';
							const mapQuery =
								landLegalMapsQueryClient(parcel, deed.county, mapState || null) ||
								`${parcel}${deed.county ? `, ${deed.county}` : ''}${mapState ? `, ${mapState}` : ''}`;
							const href = `https://www.google.com/maps?q=${encodeURIComponent(mapQuery)}&z=${GOOGLE_MAPS_DEFAULT_ZOOM}`;
							return (
								<span key={`${parcel}-${i}`}>
									{i > 0 ?
										<span className='p-summary-tl-deed__legal-sep'> · </span>
									:	null}
									<a
										href={href}
										target='_blank'
										rel='noopener noreferrer'
										title={`Google Maps: ${mapQuery}`}
										className='p-summary-tl-deed__parcel'
										onClick={(event) => {
											if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
											event.preventDefault();
											event.stopPropagation();
											openDeedParcelGoogleMapsPopup(mapQuery);
										}}>
										{parcel}
									</a>
								</span>
							);
						})}
					</p>
				: deed.bookPages ?
					<p className='p-tl-point__summary p-summary-tl-deed__legal'>
						<span className='p-summary-tl-deed__legal-label'>Record</span>{' '}
						<span className='p-summary-tl-deed__book'>{deed.bookPages}</span>
					</p>
				:	null}
				{citation ?
					<div className='p-tl-entry__cite'>{citation}</div>
				:	null}
			</div>
		);
	}
	return (
		<div className={isMatchedRow ? `${className ? `${className} ` : ''}p-tl-entry--matched` : className}>
			{body ?
				<SummaryMarkdown
					text={body}
					inline
					highlightMatches={isDeedOrFilingLine}
					className='p-tl-entry__body'
				/>
			:	null}
			{citation ?
				<div className='p-tl-entry__cite'>{citation}</div>
			:	null}
		</div>
	);
}

/**
 * Drop pronunciation / phonetic guides from overview summaries.
 * Keeps birth/death parentheticals: "Name ( / tiːl /; born 1967)" → "Name (born 1967)".
 * http(s) URLs are masked first so path segments like /news/ or /content/ are not treated as phonetics.
 */
function stripPronunciationGuides(text: string): string {
	const src = String(text || '');
	const fences: string[] = [];
	// Preserve fenced ASCII / code blocks (family trees) before space collapsing.
	const withFencesMasked = src.replace(/```[\s\S]*?```/g, (block) => {
		const token = `__FENCE_PH${fences.length}__`;
		fences.push(block);
		return token;
	});
	const urls: string[] = [];
	const masked = withFencesMasked.replace(/https?:\/\/[^\s)]+/gi, (url) => {
		const token = `__URL_PH${urls.length}__`;
		urls.push(url);
		return token;
	});
	// Mask markdown pipe-table rows — slash phonetics must not eat "Well / … / Verification" headers.
	const tables: string[] = [];
	const maskedTables = masked.replace(/^\|.*\|$/gm, (row) => {
		const token = `__TABLE_PH${tables.length}__`;
		tables.push(row);
		return token;
	});
	let out = maskedTables
		// Labels only — do not drop the whole parenthetical (birth dates live there too).
		.replace(/\b(?:pronounced|pronunciation|IPA)\s*[:–—-]?\s*/gi, '')
		// Slash phonetics after space/paren only (keeps owner/design/utility path-style phrases).
		// Includes spaced letters: /tiːl/ or / t iː l /
		.replace(/(^|[\s(])\/\s*[^/\n.]{1,48}?\//g, '$1')
		.replace(/\(\s*listen\s*\)/gi, ' ')
		// After removing phonetics inside a paren: "( ; born …)" → "(born …)"
		.replace(/\(\s*[;,:]\s*/g, '(')
		.replace(/\(\s+/g, '(')
		.replace(/\(\s*\)/g, ' ')
		// Collapse horizontal runs only — keep newlines for labeled / year sections.
		.replace(/[^\S\n]{2,}/g, ' ')
		.replace(/[^\S\n]+([,.;:])/g, '$1')
		.replace(/[^\S\n]+\n/g, '\n')
		.trim();
	for (let i = 0; i < tables.length; i++) {
		out = out.replace(`__TABLE_PH${i}__`, tables[i]);
	}
	for (let i = 0; i < urls.length; i++) {
		out = out.replace(`__URL_PH${i}__`, urls[i]);
	}
	for (let i = 0; i < fences.length; i++) {
		out = out.replace(`__FENCE_PH${i}__`, fences[i]);
	}
	return out;
}

const SUMMARY_LABEL_RE = /^(?:\*\*)?([^*:\n]{1,48})(?:\*\*)?\s*:\s*(.+)$/;
const SUMMARY_DISCLAIMER_RE =
	/(?:appearance in this curated|does not allege|does not imply|records public|disclaimer|appearing in .{0,40}does not|\bfenced from\b|\bpossible matches?\b|\bneeds[_ ]disambiguation\b|\bname collisions?\b|\bcannot be established\b|\bno single verified\b|\bpending (?:clerk|deed|marriage|assessor|verification|confirmation|images?)\b)/i;
/** Fence / collision / draft-lease quarantine disclaimers — bottom legal-style container (same font size). */
const SUMMARY_COLLISION_DISCLAIMER_RE =
	/^(?:\*\*)?(?:Identity\s+[Ff]ences?|LEXICAL_COLLISION(?:_ONLY)?|LEXICAL[_\s-]?fenced|Soft\s+collision(?:\s+notes?)?|PLACE_NOISE|NEGATIVE_RESEARCH|DISTINCT_CORRIDOR|DISTINCT_FROM|NO_PUBLIC_LINK|Disambiguation|Lexical\s+Fences?|Collision\s+Fences?|Area[_\s-]?[Cc]ode\s+[Ff]ence|Homonym|Name\s+Collision|Unverified(?:\s*\([^)]*\))?|UNVERIFIED(?:_QUARANTINE)?|Draft terms(?:\s*\([^)]*\))?|Quarantine|409 token|Corpus|PENDING(?:_VERIFICATION)?|POSSIBLE_MATCH(?:ES)?|Fenced from|Fence)(?:\*\*)?\s*:/i;

/** True when SUMMARY_LABEL_RE split a clock time ("Born 3" + "15 PM…") instead of a field label. */
function isClockTimeColonSplit(label: string, value: string): boolean {
	const lab = String(label || '')
		.replace(/\*\*/g, '')
		.trim();
	const val = String(value || '').trim();
	if (!lab || !val) return false;
	// Label ends with hour digits; value continues minutes (and optional seconds / AM|PM).
	if (!/\d{1,2}$/.test(lab)) return false;
	return /^\d{2}(?::\d{2})?(?:\s*(?:AM|PM|a\.m\.|p\.m\.))?\b/i.test(val);
}

/** True when SUMMARY_LABEL_RE split on a colon inside parentheses (e.g. "Corp (NYSE: GD) is…"). */
function isParentheticalColonSplit(label: string, value: string): boolean {
	const lab = String(label || '')
		.replace(/\*\*/g, '')
		.trim();
	const val = String(value || '').trim();
	if (!lab || !val) return false;
	// Unclosed "(" in the label means the matched colon sat inside a parenthetical.
	if (!/\([^)]*$/.test(lab)) return false;
	// Value closes that paren (ticker / exchange / formerly-name clause), then may continue as prose.
	return /^[^)\n]*\)/.test(val);
}

type OverviewEventLink = { id: string; slug: string; name: string };

type SummaryTimelineEntry = {
	date: string;
	text: string;
	sourceTag?: string | null;
	/** Peeled from trailing `(entryKind: milestone)` in curated overview bullets. */
	entryKind?: string | null;
	/** Optional peer profile for Historic Events & Regions folded into the overview Timeline. */
	linkedProfile?: OverviewEventLink | null;
	/** Secondary body under the peer title (evidence note / peer summary). */
	detailText?: string | null;
};
type SummaryBulletEntry = { title?: string | null; text: string; href?: string | null };

type HistoricEventRegionLink = ProfileDetail['links'][number];

/** Location / HQ / aviation / phrase-mention ties — keep on Connected Profiles, out of Timeline rails. */
function historicLinkIsLocationAffiliation(link: HistoricEventRegionLink): boolean {
	const rel = String(link.relationType || '').toLowerCase();
	if (rel === 'mentioned_in') return true;
	const role = String(link.roleLabel || '');
	const note = String(link.evidenceNote || '');
	const hay = `${role} ${note}`;
	if (/\[HQ\]|\[Banking pillar\]|\[Corporate aviation\]|\[Family\]|\[Region\]/i.test(hay)) return true;
	if (/headquarters|regional presence|banking pillar|corporate aviation|North Texas regional presence/i.test(hay)) return true;
	if (/(?:^|[\s\[\(])HQ(?:$|[\s\]\):])/i.test(hay)) return true;
	// Vendor / staffing ecosystem soft scaffolding (places, role layers, client sites) — not chronology.
	if (
		/\b(?:SUBJECT_PLACE|MARKET_PLACE|ROLE_LAYER|STRUCTURAL_CLIENT(?:_SITE)?(?:_SOFT)?|SITE_CONTEXT)\b/i.test(
			hay,
		)
	) {
		return true;
	}
	// Lexical / distinct_from collision fences stay on Connected Profiles — do not inherit peerStartDate into Timeline
	// (e.g. Caddo OK Craighead's 5&10 1905 must not appear on Monroe County TN Craighead Lake Dam NID TN12303).
	if (
		/\b(?:LEXICAL_COLLISION_ONLY|PLACE_NOISE|NEGATIVE_RESEARCH|DISTINCT_CORRIDOR|DISTINCT_FROM|distinct_from)\b/i.test(
			hay,
		)
	) {
		return true;
	}
	return false;
}

/** historic_event / region / structure peers (land-deed ties, regions, events) for Timeline fold-in. */
function collectHistoricEventAndRegionLinks(
	profile: ProfileDetail['profile'],
	links: ProfileDetail['links'],
	aliases: ProfileDetail['aliases'] | undefined,
	empPeerIds?: Set<string>,
): HistoricEventRegionLink[] {
	const nameNeedles = Array.from(
		new Set(
			[profile.name, ...(aliases || []).map((a) => a.alias || '')]
				.map((s) =>
					String(s || '')
						.toLowerCase()
						.replace(/[^\p{L}\p{N}&]+/gu, ' ')
						.replace(/\s+/g, ' ')
						.trim(),
				)
				.filter((s) => s.length >= 4 && s !== 'inc' && s !== 'llc' && s !== 'corp'),
		),
	);
	return links
		.filter((l) => {
			const peerId = l.fromProfileId === profile.id ? l.toProfileId : l.fromProfileId;
			if (empPeerIds?.has(peerId)) return false;
			const peerType = (l.fromProfileId === profile.id ? l.toType : l.fromType) || 'firm';
			if (peerType !== 'historic_event' && peerType !== 'region' && peerType !== 'structure') return false;
			const rel = String(l.relationType || '').toLowerCase();
			const role = String(l.roleLabel || '');
			// Ownership / Group structure hubs are equity-tree nodes, not Historic Events peers.
			if (peerType === 'structure' && rel === 'owned_by') return false;
			if (peerType === 'structure' && /BUCKET|presentation bucket/i.test(`${role} ${l.evidenceNote || ''}`)) return false;
			// HQ / region presence / aviation-user / mentioned_in — not Timeline events (stay in Connected Profiles).
			if (historicLinkIsLocationAffiliation(l)) return false;
			if ((l.roleLabel || '') === 'Related news / historic event') {
				const peerName = (l.fromProfileId === profile.id ? l.toName : l.fromName) || '';
				const hay = `${l.evidenceNote || ''} ${l.peerSummary || ''} ${peerName}`.toLowerCase();
				if (!nameNeedles.some((n) => hay.includes(n))) return false;
			}
			return true;
		})
		.sort((a, b) => {
			const da = a.startDate || a.peerStartDate || a.endDate || a.peerEndDate || '';
			const dbDate = b.startDate || b.peerStartDate || b.endDate || b.peerEndDate || '';
			if (da && !dbDate) return -1;
			if (!da && dbDate) return 1;
			if (da !== dbDate) return dbDate.localeCompare(da);
			const na = (a.fromProfileId === profile.id ? a.toName : a.fromName) || '';
			const nb = (b.fromProfileId === profile.id ? b.toName : b.fromName) || '';
			return na.localeCompare(nb);
		});
}

function historicLinkPeer(link: HistoricEventRegionLink, profileId: string) {
	const isOut = link.fromProfileId === profileId;
	return {
		id: isOut ? link.toProfileId : link.fromProfileId,
		name: (isOut ? link.toName : link.fromName) || 'Related profile',
		slug: (isOut ? link.toSlug : link.fromSlug) || '',
		type: ((isOut ? link.toType : link.fromType) || 'historic_event') as ProfileType,
	};
}

/** Overview summary Timeline bullets: peer name as title + evidence note as body. */
function historicLinkShouldInheritPeerDates(link: HistoricEventRegionLink): boolean {
	if (historicLinkIsLocationAffiliation(link)) return false;
	return true;
}

/**
 * Short plain blurb from a peer profile summary for Timeline fold-in.
 * Full peer markdown (### headings, tables, ## Timeline) must not dump into the rail.
 */
function peerSummaryBlurb(raw: string | null | undefined, maxLen = 280): string | null {
	let s = String(raw || '').trim();
	if (!s) return null;
	// Drop fenced blocks, pipe tables, and horizontal rules.
	s = s.replace(/```[\s\S]*?```/g, '\n');
	s = s.replace(/^\|.+\|[ \t]*$/gm, '');
	s = s.replace(/^[-*_]{3,}\s*$/gm, '');
	// Cut at Timeline / Sources chapters — those belong on the peer page.
	s = s.replace(/\n#{1,3}\s+(?:Timeline|Chronolog(?:y|ies)|Milestones?|Key dates|History|Sources?|References?)\b[\s\S]*$/i, '\n');
	// Strip remaining markdown headings to plain lines.
	s = s.replace(/^#{1,6}\s+/gm, '');
	// Prefer the first non-empty prose paragraph after optional title line.
	const paras = s
		.split(/\n\s*\n/)
		.map((p) =>
			p
				.replace(/^[-*•]\s+/gm, '')
				.replace(/\*\*|__/g, '')
				.replace(/^[ \t]+|[ \t]+$/gm, '')
				.replace(/\s+/g, ' ')
				.trim(),
		)
		.filter((p) => p.length >= 24 && !/^\|/.test(p));
	let blurb = paras[0] || '';
	if (!blurb) {
		blurb = s
			.replace(/\*\*|__/g, '')
			.replace(/\s+/g, ' ')
			.trim();
	}
	if (blurb.length < 24) return null;
	if (blurb.length > maxLen) {
		const cut = blurb.slice(0, maxLen - 1);
		const at = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '), cut.lastIndexOf(', '), cut.lastIndexOf(' '));
		blurb = `${(at > 80 ? cut.slice(0, at) : cut).trim()}…`;
	}
	return blurb;
}

function historicPeerDetailText(link: HistoricEventRegionLink): string | null {
	const noteClean = scrubEvidenceNoteSourceTags(link.evidenceNote || '');
	if (noteClean) return noteClean;
	return peerSummaryBlurb(link.peerSummary);
}

function historicLinksToSummaryTimelineEntries(
	links: HistoricEventRegionLink[],
	profileId: string,
): SummaryTimelineEntry[] {
	return links.map((l) => {
		const peer = historicLinkPeer(l, profileId);
		const inheritPeer = historicLinkShouldInheritPeerDates(l);
		const date = inheritPeer
			? l.startDate || l.peerStartDate || l.endDate || l.peerEndDate || ''
			: l.startDate || l.endDate || '';
		const detail = historicPeerDetailText(l);
		const typeLabel = TYPE_META[peer.type]?.label || peer.type;
		return {
			date: date || 'Undated',
			text: peer.name,
			sourceTag: typeLabel,
			linkedProfile: { id: peer.id, slug: peer.slug || peer.id, name: peer.name },
			detailText: detail,
		};
	});
}

/** Timeline-tab synthetic rows for the same historic/region/structure peers. */
function historicLinksToTimelineEntries(links: HistoricEventRegionLink[], profileId: string): TimelineEntry[] {
	return links.map((l) => {
		const peer = historicLinkPeer(l, profileId);
		const inheritPeer = historicLinkShouldInheritPeerDates(l);
		const eventDate = inheritPeer ? l.startDate || l.peerStartDate || null : l.startDate || null;
		const endDate = inheritPeer ? l.endDate || l.peerEndDate || null : l.endDate || null;
		const summary = historicPeerDetailText(l) || '';
		const role = String(l.roleLabel || '');
		const angle: TimelineAngle = /land\s*deed/i.test(role) ? 'land_records' : 'general';
		const created = l.createdAt || l.updatedAt || new Date().toISOString();
		return {
			id: `hist-peer-${l.id}`,
			dedupeKey: `hist-peer:${l.id}`,
			profileId,
			eventDate,
			datePrecision: eventDate && /^\d{4}$/.test(eventDate) ? 'year' : eventDate && /^\d{4}-\d{2}$/.test(eventDate) ? 'month' : 'day',
			endDate,
			title: peer.name,
			summary,
			angle,
			entryKind: 'event' as const,
			geoKey: null,
			geoLabel: l.peerPrimaryLocation || null,
			confidence: typeof l.confidence === 'number' ? l.confidence : 0.7,
			sourceCorpus: l.sourceCorpus || 'profile-link',
			sourceRecordId: l.sourceRecordId || null,
			originProfileId: peer.id,
			originProfileName: peer.name,
			originProfileType: peer.type,
			originProfileSlug: peer.slug || undefined,
			linkedProfileId: peer.id,
			linkedProfileSlug: peer.slug || peer.id,
			linkedProfileName: peer.name,
			metadata: { kind: 'historic_event_region_peer', relationType: l.relationType, roleLabel: l.roleLabel },
			createdAt: created,
		};
	});
}

/** Overview summary-rail fold-in for Ownership / Group PERSON BRIDGE tenures. */
function ownershipBridgesToSummaryTimelineEntries(bridges: OwnershipBridgePerson[]): SummaryTimelineEntry[] {
	return ownershipBridgesToTimelineEntries(bridges, 'overview').map((e) => {
		const tenure = formatBridgeTenure(e.eventDate, e.endDate);
		return {
			date: e.eventDate || 'Undated',
			text: e.title,
			sourceTag: 'PERSON BRIDGE',
			linkedProfile:
				e.linkedProfileId ?
					{
						id: e.linkedProfileId,
						slug: e.linkedProfileSlug || e.linkedProfileId,
						name: e.linkedProfileName || e.title,
					}
				:	null,
			detailText: [tenure, e.summary].filter(Boolean).join(' · ') || null,
		};
	});
}

type SummaryBlock =
	| { kind: 'grid'; rows: Array<{ label: string; value: string }> }
	| { kind: 'table'; headers: string[]; rows: string[][] }
	| { kind: 'year'; year: string; text: string }
	| { kind: 'heading'; text: string; level?: number }
	| { kind: 'timeline'; entries: SummaryTimelineEntry[] }
	| { kind: 'bullets'; entries: SummaryBulletEntry[] }
	| { kind: 'prose'; text: string }
	| { kind: 'pre'; text: string }
	| { kind: 'disclaimer'; text: string }
	| { kind: 'citation'; text: string };


function isUnverifiedDisclaimerSectionTitle(text: string | null | undefined): boolean {
	const t = String(text || '')
		.replace(/\*\*/g, '')
		.trim();
	if (!t) return false;
	// "## Unverified / disclaimer", "Unverified", "Disclaimer", etc.
	if (/^unverified\b/i.test(t)) return true;
	if (/^disclaimer\b/i.test(t)) return true;
	if (/\bunverified\b/i.test(t) && /\bdisclaimer\b/i.test(t)) return true;
	// Lodge / research negative-findings → same muted bottom card.
	if (/negative\s+findings\b/i.test(t)) return true;
	if (/^lodge\s+membership\s+research\b/i.test(t)) return true;
	// Disambiguation / lexical / collision fence sections → muted gray disclaimer card at bottom.
	if (/^disambiguation\b/i.test(t)) return true;
	if (/\blexical\s+fences?\b/i.test(t)) return true;
	if (/\bcollision\s+fences?\b/i.test(t)) return true;
	if (/^lexical[_\s-]?collision\b/i.test(t)) return true;
	if (/^area[_\s-]?code\s+fence\b/i.test(t)) return true;
	if (/^fences?\b/i.test(t) && /\b(?:lexical|collision|disambigu)/i.test(t)) return true;
	if (/^homonym\b/i.test(t) || /^name\s+collision\b/i.test(t)) return true;
	if (/^identity\s+fences?\b/i.test(t)) return true;
	return false;
}

function isOverviewTimelineHeading(text: string | null | undefined): boolean {
	return /^(timeline|chronolog|milestones?|key dates|history)\b/i.test(String(text || '').trim());
}

/** True for `## Timeline` and for nested titles like `Updated Summary & Clean Timeline`. */
function headingImpliesOverviewTimeline(text: string | null | undefined): boolean {
	const t = String(text || '').trim();
	if (!t) return false;
	if (isOverviewTimelineHeading(t)) return true;
	return /\b(timeline|chronolog(?:y|ies)?|milestones?|key dates)\b/i.test(t);
}

/**
 * If a profile summary contains more than one narrative timeline rail (e.g. an
 * inline dated chronology plus a second `## Timeline` section appended below),
 * consolidate all narrative timeline rails into ONE deduplicated timeline rail
 * while leaving non-timeline sections (like `## Land Deeds` county rails) intact.
 */
function consolidateOverviewTimelines(items: SummaryBlock[]): SummaryBlock[] {
	const eligibleIndices: number[] = [];
	let currentSection: string | null = null;
	for (let i = 0; i < items.length; i++) {
		const b = items[i];
		// Track ANY heading level so nested `#### Timeline` / "… Clean Timeline"
		// sections participate in merge (level<=2-only previously left a second rail at the bottom).
		if (b.kind === 'heading') {
			currentSection = b.text;
			continue;
		}
		if (b.kind === 'timeline' && (!currentSection || headingImpliesOverviewTimeline(currentSection))) {
			eligibleIndices.push(i);
		}
	}
	if (eligibleIndices.length <= 1) return items;

	const primaryIdx = eligibleIndices[0]!;
	const absorbedSet = new Set(eligibleIndices.slice(1));
	const mergedEntries: SummaryTimelineEntry[] = [];
	const seen = new Set<string>();
	const pushEntry = (e: SummaryTimelineEntry) => {
		const yearKey = summaryTimelineYearBucket(e.date);
		const textKey = String(e.text || '')
			.replace(/\*\*|__|[*`]/g, '')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, ' ')
			.trim()
			.slice(0, 64);
		const dedupeKey = `${yearKey}|${textKey}`;
		if (!textKey || seen.has(dedupeKey)) return;
		seen.add(dedupeKey);
		mergedEntries.push(e);
	};

	for (const idx of eligibleIndices) {
		const b = items[idx];
		if (b && b.kind === 'timeline') {
			for (const entry of b.entries) pushEntry(entry);
		}
	}
	mergedEntries.sort((a, b) => summaryYearSortKey(b.date) - summaryYearSortKey(a.date));

	const afterMerge: SummaryBlock[] = [];
	for (let i = 0; i < items.length; i++) {
		if (absorbedSet.has(i)) continue;
		if (i === primaryIdx) {
			afterMerge.push({ kind: 'timeline', entries: mergedEntries });
		} else {
			afterMerge.push(items[i]!);
		}
	}

	// Drop empty / redundant timeline headings (e.g. trailing `## Timeline` or
	// "Updated Summary & Clean Timeline" whose rail was absorbed into the primary).
	const cleaned: SummaryBlock[] = [];
	let keptTimelineHeading = false;
	for (let i = 0; i < afterMerge.length; i++) {
		const b = afterMerge[i]!;
		if (b.kind === 'heading' && headingImpliesOverviewTimeline(b.text)) {
			const next = afterMerge[i + 1];
			const nextIsTimelineRail = next?.kind === 'timeline';
			const emptySection = !next || (next.kind === 'heading' && (next.level ?? 2) <= (b.level ?? 2));
			if (emptySection) continue;
			if (nextIsTimelineRail && keptTimelineHeading) continue;
			if (nextIsTimelineRail) keptTimelineHeading = true;
		}
		cleaned.push(b);
	}
	return cleaned;
}

/** Pull Timeline (+ following body until next ##) up under the lead prose so dense dossiers stay scannable. */
function promoteOverviewTimeline(items: SummaryBlock[]): SummaryBlock[] {
	let start = -1;
	let currentSection: string | null = null;
	for (let i = 0; i < items.length; i++) {
		const b = items[i];
		// Track ANY heading level so `### Timeline` / nested chronology titles are promotion anchors
		// (level<=2-only previously left the h3 label behind while the rail moved up).
		if (b.kind === 'heading') {
			currentSection = b.text;
			if (headingImpliesOverviewTimeline(b.text)) {
				start = i;
				break;
			}
			continue;
		}
		// Never rip dated deed/filing rails out from under a non-timeline section (e.g. ## Land Deeds → ### County (N)).
		if (b.kind === 'timeline' && (!currentSection || headingImpliesOverviewTimeline(currentSection))) {
			start = i;
			// If the rail is the first hit, pull a preceding Timeline heading with it.
			if (i > 0) {
				const prev = items[i - 1];
				if (prev?.kind === 'heading' && headingImpliesOverviewTimeline(prev.text)) {
					start = i - 1;
				}
			}
			break;
		}
	}
	if (start <= 0) return items;

	let end = start + 1;
	while (end < items.length) {
		const b = items[end];
		if (b.kind === 'heading' && (b.level ?? 2) <= 2) break;
		if (b.kind === 'timeline' || b.kind === 'prose' || b.kind === 'bullets' || b.kind === 'disclaimer' || b.kind === 'grid' || (b.kind === 'heading' && (b.level ?? 2) >= 3)) {
			end += 1;
			continue;
		}
		break;
	}

	// Lead may include an opening # title, prose, grids, year cards, etc. — skip all of
	// that so Timeline stays under the intro. An opening H1 is the document title, not a
	// burying chapter (without this, `# Name` + lead + `## Timeline` promoted Timeline above the lead).
	let insertAt = 0;
	if (items[0]?.kind === 'heading' && (items[0].level ?? 2) === 1) {
		insertAt = 1;
	}
	while (insertAt < start) {
		const b = items[insertAt];
		if (!b || b.kind === 'heading' || b.kind === 'timeline') break;
		if (
			b.kind === 'prose' ||
			b.kind === 'disclaimer' ||
			b.kind === 'grid' ||
			b.kind === 'year' ||
			b.kind === 'bullets' ||
			b.kind === 'citation' ||
			b.kind === 'table' ||
			b.kind === 'pre'
		) {
			insertAt += 1;
			continue;
		}
		break;
	}
	if (insertAt >= start) return items;

	// Only move Timeline when it is buried after another ## section; otherwise keep document order.
	let buried = false;
	for (let i = insertAt; i < start; i++) {
		const b = items[i];
		if (b?.kind === 'heading' && (b.level ?? 2) <= 2 && !headingImpliesOverviewTimeline(b.text)) {
			buried = true;
			break;
		}
	}
	if (!buried) return items;

	const chunk = items.slice(start, end);
	const without = [...items.slice(0, start), ...items.slice(end)];
	return [...without.slice(0, insertAt), ...chunk, ...without.slice(insertAt)];
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function yearSectionStart(src: string, yearIndex: number): number {
	const before = src.slice(Math.max(0, yearIndex - 16), yearIndex);
	const connector = before.match(SUMMARY_YEAR_CONNECTOR_RE);
	return connector ? yearIndex - connector[0].length : yearIndex;
}

/**
 * True when a year opens a real section (sentence start / labeled milestone),
 * false for mid-sentence citations like "PayPal (1998)" or "sale … in 2002".
 */
function isYearSectionAnchor(src: string, yearIndex: number): boolean {
	const beforeWindow = src.slice(Math.max(0, yearIndex - 20), yearIndex);
	const connector = beforeWindow.match(SUMMARY_YEAR_CONNECTOR_RE);
	const effectiveStart = connector ? yearIndex - connector[0].length : yearIndex;
	const before = src.slice(0, effectiveStart);
	const openParens = (before.match(/\(/g) || []).length;
	const closeParens = (before.match(/\)/g) || []).length;
	// Years inside parentheticals are citations, not section headers.
	if (openParens > closeParens) return false;
	if (effectiveStart === 0) return true;
	// Must begin a sentence (or line), optionally after In/From/During…
	if (/(?:^|[\n.!?])["'\u201c\u201d\s]*$/.test(before)) return true;
	return false;
}

/** Split prose into lead + year cards only at sentence-starting year anchors. */
function sectionProseByYears(text: string): SummaryBlock[] {
	const src = String(text || '').trim();
	if (!src) return [];

	const allYears: Array<{ index: number; year: string }> = [];
	SUMMARY_YEAR_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = SUMMARY_YEAR_RE.exec(src))) {
		if (allYears.some((y) => Math.abs(y.index - m!.index) < 2)) continue;
		allYears.push({ index: m.index, year: m[0] });
	}
	if (allYears.length === 0) return [{ kind: 'prose', text: src }];

	const years = allYears.filter((y) => isYearSectionAnchor(src, y.index));

	// Single trailing parenthetical *range/tenure* with no sentence anchors:
	// e.g. "Secretary of State (Reagan administration, 1982–1989)."
	// Bare citation years stay inline: "(Young Center 2024)." / "(Construction Dive, 2026-11-24)."
	// Only when the paren closes at/near end of the string.
	if (years.length === 0 && allYears.length === 1) {
		const y = allYears[0];
		const isRangeYear = /[–—-]/.test(y.year);
		const open = src.lastIndexOf('(', y.index);
		const close = src.indexOf(')', y.index);
		const afterClose = close >= 0 ? src.slice(close + 1).trim() : '';
		const trailingOk = afterClose === '' || /^[.;,!?]["'\u201c\u201d]?$/.test(afterClose);
		const parenInner = open >= 0 && close > open ? src.slice(open + 1, close) : '';
		const looksLikeTenure =
			isRangeYear || /\b(?:administration|tenure|term|served|office|era|period)\b/i.test(parenInner);
		if (
			looksLikeTenure &&
			open >= 0 &&
			close > y.index &&
			trailingOk &&
			!src.slice(open + 1, y.index).includes(')')
		) {
			const lead = src
				.slice(0, open)
				.trim()
				.replace(/[,;:\-\u2013\u2014\s]+$/g, '')
				.trim();
			let paren = parenInner.trim();
			paren = paren
				.replace(new RegExp(`(?:,\\s*)?${escapeRegExp(y.year)}`), '')
				.replace(/^[,;\s]+|[,;\s]+$/g, '')
				.trim();
			const body = [lead, paren].filter(Boolean).join(' — ') || lead || paren || '—';
			return [{ kind: 'year', year: y.year, text: body }];
		}
	}

	if (years.length === 0) return [{ kind: 'prose', text: src }];

	const sentenceEndAfter = (from: number): number => {
		const slice = src.slice(from);
		const sm = slice.match(/[.!?](?:["'\u201c\u201d])?(?:\s|$)/);
		if (!sm || sm.index == null) return src.length;
		return from + sm.index + 1;
	};

	const blocks: SummaryBlock[] = [];
	let cursor = 0;
	for (let i = 0; i < years.length; i++) {
		const cur = years[i];
		let start = yearSectionStart(src, cur.index);
		if (start < cursor) start = cur.index;
		const lead = src
			.slice(cursor, start)
			.trim()
			.replace(/[,;:\-\u2013\u2014\s]+$/g, '')
			.trim();
		if (lead) blocks.push({ kind: 'prose', text: lead });

		let end = sentenceEndAfter(Math.max(cur.index, start));
		if (i + 1 < years.length) {
			const nextStart = yearSectionStart(src, years[i + 1].index);
			if (nextStart < end) end = nextStart;
		}
		if (end <= start) end = Math.min(src.length, cur.index + cur.year.length);

		let body = src.slice(start, end).trim();
		body = body.replace(/^(?:In|From|During|By|Until|Since|After|Before)\s+/i, '');
		body = body.replace(new RegExp(`^${escapeRegExp(cur.year)}\\s*[–—:,.;\\-]*\\s*`), '');
		body = body.replace(/^[,:;.\-\u2013\u2014\s]+/, '').trim();
		body = body.replace(/^\)+[,.;]?$/, '').trim();
		if (body && !/^[—–\-\s.]+$/.test(body)) {
			blocks.push({ kind: 'year', year: cur.year, text: body });
		}
		cursor = Math.max(cursor, end);
	}
	const trailing = src
		.slice(cursor)
		.trim()
		.replace(/^[,;:\-\u2013\u2014\s]+/, '')
		.trim();
	if (trailing) blocks.push({ kind: 'prose', text: trailing });
	if (!blocks.some((b) => b.kind === 'year')) return [{ kind: 'prose', text: src }];
	return blocks;
}

function normalizeSummaryMarkup(text: string): string {
	const isoDay = '(?:1[6-9]|20)\\d{2}-\\d{2}-\\d{2}';
	const isoMonth = '(?:1[6-9]|20)\\d{2}-\\d{2}';
	return (
		String(text || '')
			// Turn `* **1945** adopted…` into `* 1945: adopted…` so bold-year bullets without punctuation stay dated timeline entries.
			.replace(new RegExp(`^([\\t ]*(?:[-*•]|\\d+[.)])\\s+)\\*\\*(${SUMMARY_YEAR_TOKEN})\\*\\*\\s+(?![—–:\\-])`, 'gm'), '$1$2: ')
			// Turn **1919**: / **1919–1920**: into plain year labels for sectioning.
			.replace(new RegExp(`\\*\\*(${SUMMARY_YEAR_TOKEN})\\*\\*\\s*:`, 'g'), '$1:')
			.replace(new RegExp(`\\*\\*(${SUMMARY_YEAR_TOKEN})\\*\\*`, 'g'), '$1')
			// `**1950-05-10:** body` (colon inside bold) → `1950-05-10: body` so dated-bullet
			// parsing does not leave a stray leading `**` in the timeline rail text.
			.replace(new RegExp(`\\*\\*(${isoDay}):\\*\\*`, 'g'), '$1:')
			.replace(new RegExp(`\\*\\*(${isoMonth}):\\*\\*`, 'g'), '$1:')
			.replace(new RegExp(`\\*\\*(${isoDay})\\*\\*\\s*:`, 'g'), '$1:')
			.replace(new RegExp(`\\*\\*(${isoMonth})\\*\\*\\s*:`, 'g'), '$1:')
			.replace(new RegExp(`\\*\\*(${isoDay})\\*\\*`, 'g'), '$1')
			.replace(new RegExp(`\\*\\*(${isoMonth})\\*\\*`, 'g'), '$1')
			// `**Career label:** body` → `**Career label**: body` so titled bullets bold cleanly.
			.replace(/\*\*([^*\n]{1,120}?):\*\*/g, '**$1**:')
			// Drop orphan ** left after year/date unwraps; keep **phrase** markers for bolding.
			.replace(/(^|[\s:])\*\*(?=\s|$)/gm, '$1')
			.replace(/(?<=\s)\*\*(\s|$)/gm, '$1')
			.trim()
	);
}

/** Strip leftover bold markers that are not paired **phrase** wrappers. */
function scrubTimelineEntryText(text: string): string {
	let s = String(text || '');
	// Drop every ** / __ so overview rail titles never show literal markers
	// (paired **Title:** bullets and unpaired trailing ** both collapse cleanly).
	s = s.replace(/\*\*|__/g, '');
	s = s.replace(/(^|[\s:])\*(?=\s|$)/g, '$1');
	// Strip leftover entryKind markers (tags render separately on the overview rail).
	// Forms: (entryKind: x) | `entryKind: x` | (`entryKind: x`)
	s = s.replace(/\s*[\(（]\s*`?entryKind\s*[:=]\s*[\w-]+`?\s*[\)）]\s*\.?\s*$/i, '');
	s = s.replace(/\s*`entryKind\s*[:=]\s*[\w-]+`\s*\.?\s*$/i, '');
	return s.replace(/\s+/g, ' ').trim();
}

/** Peel trailing `(entryKind: milestone)` / `` `entryKind: employment` `` / `` (`entryKind: milestone`) ``. */
function splitEntryKindMarker(text: string): { body: string; entryKind: string | null } {
	const s = String(text || '').trim();
	const m =
		s.match(/^(.*?)(?:\s*[\(（]\s*`?entryKind\s*[:=]\s*([\w-]+)`?\s*[\)）]\s*\.?)\s*$/i) ||
		s.match(/^(.*?)(?:\s*`entryKind\s*[:=]\s*([\w-]+)`\s*\.?)\s*$/i);
	if (!m) return { body: s, entryKind: null };
	const kind = String(m[2] || '')
		.trim()
		.toLowerCase();
	if (!kind) return { body: s, entryKind: null };
	return { body: String(m[1] || '').trim(), entryKind: kind };
}

function overviewEntryKindTag(kind: string | null | undefined): { label: string; className: string } | null {
	const k = String(kind || '')
		.trim()
		.toLowerCase();
	if (k === 'milestone') return { label: 'Milestone', className: 'p-tl-point__tag p-tl-point__tag--milestone' };
	if (k === 'employment') return { label: 'Employment', className: 'p-tl-point__tag p-tl-point__tag--emp' };
	if (k === 'filing') return { label: 'Disclosure', className: 'p-tl-point__tag p-tl-point__tag--filing' };
	if (k === 'observation') return { label: 'Observation', className: 'p-tl-point__tag p-tl-point__tag--observation' };
	if (k === 'event') return { label: 'Event', className: 'p-tl-point__tag p-tl-point__tag--event' };
	return null;
}

function splitSourceTag(text: string): { body: string; sourceTag: string | null; entryKind: string | null } {
	const kindSplit = splitEntryKindMarker(text);
	const m = String(kindSplit.body || '').match(/^(.*?)(?:\s*\[([^\]]{1,64})\])\s*$/);
	if (!m) return { body: kindSplit.body, sourceTag: null, entryKind: kindSplit.entryKind };
	return { body: m[1].trim(), sourceTag: m[2].trim() || null, entryKind: kindSplit.entryKind };
}

function extractTrailingUrl(text: string): { body: string; href: string | null } {
	const m = String(text || '').match(/^(.*?)(?:\((https?:\/\/[^)\s]+)\)|(https?:\/\/\S+))\s*$/i);
	if (!m) return { body: String(text || '').trim(), href: null };
	return {
		body: (m[1] || '')
			.trim()
			.replace(/[—–\-\s]+$/g, '')
			.trim(),
		href: m[2] || m[3] || null,
	};
}

/** Strip trailing "(title)" so `Post-1990 (FINRA Registration Cancelled)` can validate as a date. */
function stripTrailingDateParenLabel(raw: string): { date: string; parenTitle: string | null } {
	const s = String(raw || '')
		.replace(/\*\*/g, '')
		.trim();
	const m = s.match(/^(.*?)(?:\s*\(([^)]*)\))\s*$/);
	if (!m) return { date: s, parenTitle: null };
	const date = m[1]!.trim();
	const parenTitle = m[2]!.trim() || null;
	// Only peel when the left side still looks date-like enough to bother (year / Post- / range).
	if (!/(?:1[6-9]|20)\d{2}|^\d{3,4}\b/i.test(date)) return { date: s, parenTitle: null };
	return { date, parenTitle };
}

/** True when a timeline bold label is a real date (not a claim title like "SSA announces COLA"). */
function looksLikeSummaryDateLabel(raw: string | null | undefined): boolean {
	const s = stripTrailingDateParenLabel(String(raw || '')).date;
	if (!s || /^undated$/i.test(s)) return false;
	if (parseSummaryDateBounds(s)?.isRange) return true;
	if (/^(?:1[6-9]|20)\d{2}(?:-\d{2}(?:-\d{2})?)?$/.test(s)) return true;
	if (/^(?:Early|Mid|Late)(?:-|\s+)(?:1[6-9]|20)\d{2}$/i.test(s)) return true;
	// Open-ended / directional year labels (Post-1990, After 2001, Pre-1980s, 2011+).
	if (/^(?:Post|Pre|After|Before)(?:-|\s+)(?:1[6-9]|20)\d{2}s?$/i.test(s)) return true;
	// Decade / open-ended labels used on region synthesis rails (2020s, 2011+, 1980s–2000s).
	if (/^(?:(?:Late|Early|Mid)(?:-|\s+))?(?:1[6-9]|20)\d{2}s$/i.test(s)) return true;
	if (/^(?:1[6-9]|20)\d{2}\+$/.test(s)) return true;
	if (/^(?:(?:Late|Early|Mid)(?:-|\s+))?(?:1[6-9]|20)\d{2}s?\s*[–—-]\s*(?:(?:(?:Late|Early|Mid)(?:-|\s+))?(?:1[6-9]|20)\d{2}s?|present|Present)$/i.test(s)) {
		return true;
	}
	if (/^\d{2}-\d{2}-(?:1[6-9]|20)\d{2}$/.test(s)) return true;
	if (/^(?:1[6-9]|20)\d{2}\s*[–—-]\s*(?:(?:1[6-9]|20)\d{2}|present)$/i.test(s)) return true;
	// Historical / BCE years used on region corridors (122 BCE, 1669, 1693).
	if (/^\d{3,4}(?:\s*(?:BCE|BC|CE|AD))?$/i.test(s)) return true;
	if (/^\d{3,4}\s*[–—-]\s*(?:\d{3,4}|present|Present)$/i.test(s)) return true;
	if (
		/^(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+(?:1[6-9]|20)\d{2}$/i.test(
			s,
		)
	) {
		return true;
	}
	// Month + year without day (October 2023) — common on sparse project timelines.
	if (
		/^(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(?:1[6-9]|20)\d{2}$/i.test(
			s,
		)
	) {
		return true;
	}
	// Season + year (Spring 2025 / Fall 2026).
	if (/^(?:Spring|Summer|Fall|Autumn|Winter)\s+(?:1[6-9]|20)\d{2}$/i.test(s)) return true;
	// Geological epoch labels on region timelines (Miocene–Recent, Neogene–Present).
	if (
		/^(?:Early|Middle|Late|Lower|Upper)?\s*(?:Cambrian|Ordovician|Silurian|Devonian|Carboniferous|Permian|Triassic|Jurassic|Cretaceous|Paleogene|Neogene|Quaternary|Miocene|Pliocene|Pleistocene|Holocene|Precambrian|Mesoproterozoic|Paleoproterozoic)(?:\s*[–—-]\s*(?:Recent|Present|[A-Za-z]+))?$/i.test(
			s,
		)
	) {
		return true;
	}
	return false;
}

/** Prefer a date found in copy; otherwise use the source/publication date on the profile. */
function resolveSummaryTimelineDate(raw: string | null | undefined, sourceDate: string | null | undefined): string {
	if (looksLikeSummaryDateLabel(raw)) {
		const cleaned = stripTrailingDateParenLabel(String(raw).replace(/\*\*/g, '').trim()).date;
		return cleaned || String(raw).replace(/\*\*/g, '').trim();
	}
	if (sourceDate && String(sourceDate).trim()) return String(sourceDate).trim();
	return 'Undated';
}

function parseSummaryBlocks(text: string, opts?: { sourceDate?: string | null }): SummaryBlock[] {
	const sourceDate = opts?.sourceDate ?? null;
	const cleaned = normalizeSummaryMarkup(stripPronunciationGuides(text));
	// Keep blank lines only as separators; preserve markdown headings / bullets.
	// Raw lines (not pre-trimmed) so fenced ASCII trees keep indentation.
	const rawLines = cleaned.split(/\n/);
	const blocks: SummaryBlock[] = [];
	let gridRows: Array<{ label: string; value: string }> = [];
	let timelineEntries: SummaryTimelineEntry[] = [];
	let bulletEntries: SummaryBulletEntry[] = [];
	let sectionKind: 'general' | 'timeline' | 'bullets' = 'general';

	const flushGrid = () => {
		if (gridRows.length === 0) return;
		blocks.push({ kind: 'grid', rows: gridRows });
		gridRows = [];
	};
	const flushTimeline = () => {
		if (timelineEntries.length === 0) return;
		blocks.push({ kind: 'timeline', entries: timelineEntries });
		timelineEntries = [];
	};
	const flushBullets = () => {
		if (bulletEntries.length === 0) return;
		blocks.push({ kind: 'bullets', entries: bulletEntries });
		bulletEntries = [];
	};
	const flushCollections = () => {
		flushGrid();
		flushTimeline();
		flushBullets();
	};

	for (let li = 0; li < rawLines.length; li++) {
		const trimmedOpen = rawLines[li].trim();
		if (/^```/.test(trimmedOpen)) {
			flushCollections();
			const fenceBody: string[] = [];
			li += 1;
			while (li < rawLines.length && !/^```/.test(rawLines[li].trim())) {
				fenceBody.push(rawLines[li]);
				li += 1;
			}
			blocks.push({ kind: 'pre', text: fenceBody.join('\n').replace(/^\n+|\n+$/g, '') });
			continue;
		}

		// Markdown pipe table (e.g. ### Institutional & Operational Profile → | Attribute | Value |)
		if (/^\|.+\|$/.test(trimmedOpen) && li + 1 < rawLines.length && /^\|(?:\s*:?-{2,}:?\s*\|)+\s*$/.test(rawLines[li + 1].trim())) {
			flushCollections();
			const splitRow = (rowLine: string): string[] =>
				rowLine
					.trim()
					.replace(/^\|/, '')
					.replace(/\|$/, '')
					.split('|')
					.map((c) => c.trim());
			const headers = splitRow(trimmedOpen);
			const tableRows: string[][] = [];
			li += 2;
			while (li < rawLines.length && /^\|.+\|$/.test(rawLines[li].trim())) {
				const cells = splitRow(rawLines[li]);
				if (cells.some(Boolean)) tableRows.push(cells);
				li += 1;
			}
			li -= 1;
			if (tableRows.length > 0) {
				blocks.push({ kind: 'table', headers, rows: tableRows });
			}
			continue;
		}

		let line = trimmedOpen;
		if (!line || /^[-*_]{3,}$/.test(line)) continue;

		// Collision / fence paragraphs → disclaimer blocks (hoisted to bottom of Overview).
		if (SUMMARY_COLLISION_DISCLAIMER_RE.test(line)) {
			flushCollections();
			blocks.push({ kind: 'disclaimer', text: line.trim() });
			continue;
		}

		let trailingDisclaimer: string | null = null;
		// Headings like `## Unverified / disclaimer` must stay intact — do not
		// peel the word "disclaimer" off into a trailing fence block.
		const isHeadingLine = /^#{1,6}\s/.test(line);
		const discIdx = isHeadingLine ? -1 : line.search(SUMMARY_DISCLAIMER_RE);
		if (discIdx === 0) {
			flushCollections();
			blocks.push({ kind: 'disclaimer', text: line.replace(/^\*\*|\*\*$/g, '').trim() });
			continue;
		}
		if (discIdx > 0) {
			trailingDisclaimer = line.slice(discIdx).trim();
			line = line
				.slice(0, discIdx)
				.trim()
				.replace(/[,;.\-\u2013\u2014\s]+$/g, '')
				.trim();
		}
		if (!line) {
			if (trailingDisclaimer) {
				flushCollections();
				blocks.push({ kind: 'disclaimer', text: trailingDisclaimer });
			}
			continue;
		}

		const heading = line.match(SUMMARY_HEADING_RE);
		if (heading) {
			flushCollections();
			const hashes = (line.match(/^#+/) || ['#'])[0];
			const level = Math.min(3, Math.max(1, hashes.length));
			const title = heading[1].replace(/^\*\*|\*\*$/g, '').trim();
			blocks.push({ kind: 'heading', text: title, level });
			const lower = title.toLowerCase();
			if (/timeline|chronolog|milestones?|key dates|history/.test(lower)) sectionKind = 'timeline';
			else if (/wikipedia|sources?|references?|further reading|cross-?check/.test(lower)) sectionKind = 'bullets';
			else sectionKind = 'general';
			continue;
		}

		const bullet = line.match(SUMMARY_BULLET_RE);
		if (bullet) {
			flushGrid();
			const body = bullet[1].trim();
			const datedRange = matchSummaryDateRangeBullet(body);
			const dated = body.match(SUMMARY_DATED_BULLET_RE);
			if (datedRange || dated || sectionKind === 'timeline') {
				flushBullets();
				if (datedRange) {
					const split = splitSourceTag(datedRange.text);
					timelineEntries.push({
						date: resolveSummaryTimelineDate(datedRange.dateLabel, sourceDate),
						text: scrubTimelineEntryText(split.body),
						sourceTag: split.sourceTag,
						entryKind: split.entryKind,
					});
				} else if (dated) {
					const split = splitSourceTag(dated[2]);
					// Date capture omits trailing "(title)"; recover it from the bold label when present.
					const boldLabel = body.match(/^\*\*([^*]+)\*\*/)?.[1] ?? dated[1];
					const peeled = stripTrailingDateParenLabel(boldLabel);
					const text =
						peeled.parenTitle && split.body
							? `${peeled.parenTitle} — ${split.body}`
							: peeled.parenTitle || split.body;
					timelineEntries.push({
						date: resolveSummaryTimelineDate(dated[1], sourceDate),
						text: scrubTimelineEntryText(text),
						sourceTag: split.sourceTag,
						entryKind: split.entryKind,
					});
				} else {
					const titled = body.match(SUMMARY_TITLED_BULLET_RE);
					const split = splitSourceTag(titled ? titled[2] : body);
					const bold = titled ? titled[1].trim() : '';
					const peeled = stripTrailingDateParenLabel(bold);
					if (looksLikeSummaryDateLabel(bold)) {
						const text =
							peeled.parenTitle && split.body
								? `${peeled.parenTitle} — ${split.body}`
							: peeled.parenTitle || split.body;
						timelineEntries.push({
							date: resolveSummaryTimelineDate(bold, sourceDate),
							text: scrubTimelineEntryText(text),
							sourceTag: split.sourceTag,
							entryKind: split.entryKind,
						});
					} else {
						// Claim title without a date in copy → use source/publication date; keep title in text.
						const claim = bold ? `${bold}${split.body ? ` — ${split.body}` : ''}` : split.body;
						timelineEntries.push({
							date: resolveSummaryTimelineDate(null, sourceDate),
							text: scrubTimelineEntryText(claim),
							sourceTag: split.sourceTag,
							entryKind: split.entryKind,
						});
					}
				}
			} else if (SUMMARY_URL_RE.test(body)) {
				flushTimeline();
				bulletEntries.push({ text: body, href: body });
			} else {
				flushTimeline();
				const titled = body.match(SUMMARY_TITLED_BULLET_RE);
				if (titled) {
					const extracted = extractTrailingUrl(titled[2]);
					bulletEntries.push({
						title: scrubTimelineEntryText(titled[1].trim()),
						text: scrubTimelineEntryText(extracted.body || extracted.href || ''),
						href: extracted.href,
					});
				} else {
					const extracted = extractTrailingUrl(body);
					// "- Website: https://…" left "Website:" as text and hid the URL — keep label + URL.
					const labelOnly = Boolean(extracted.href && /^[^:]{1,40}:\s*$/.test(extracted.body));
					if (labelOnly && extracted.href) {
						bulletEntries.push({
							title: extracted.body.replace(/:\s*$/, '').trim(),
							text: extracted.href,
							href: extracted.href,
						});
					} else {
						bulletEntries.push({ text: extracted.body, href: extracted.href });
					}
				}
			}
			if (trailingDisclaimer) {
				flushCollections();
				blocks.push({ kind: 'disclaimer', text: trailingDisclaimer });
			}
			continue;
		}

		const labeled = line.match(SUMMARY_LABEL_RE);
		if (labeled) {
			const label = labeled[1].replace(/^\*\*|\*\*$/g, '').trim();
			const value = labeled[2].trim().replace(/\.\s*$/, '');
			// Keep "Born 3:15 PM…" intact — colon is a clock time, not Key: Value.
			// Keep "Corp (NYSE: GD) is…" intact — colon is inside a parenthetical, not Key: Value.
			if (isClockTimeColonSplit(label, value) || isParentheticalColonSplit(label, value)) {
				if (timelineEntries.length > 0) {
					const last = timelineEntries[timelineEntries.length - 1]!;
					const extra = line.trim();
					if (extra) last.text = last.text ? `${last.text}\n\n${extra}` : extra;
				} else {
					flushCollections();
					for (const part of sectionProseByYears(line)) blocks.push(part);
				}
			} else if (/^sources?$/i.test(label) && /^research-drive\//i.test(value)) {
				// Footer / aggregate research-drive citations — one italic teal line, not a Sources card.
				flushCollections();
				const prefix = /^sources$/i.test(label) ? 'Sources' : 'Source';
				blocks.push({ kind: 'citation', text: `${prefix}: ${value}` });
			} else {
				flushTimeline();
				flushBullets();
				// Year-as-label lines become year sections for scanning.
				if (new RegExp(`^(?:${SUMMARY_YEAR_TOKEN})$`).test(label.replace(/\*\*/g, ''))) {
					flushGrid();
					blocks.push({ kind: 'year', year: label.replace(/\*\*/g, ''), text: value });
				} else {
					gridRows.push({ label, value });
				}
			}
		} else if (timelineEntries.length > 0) {
			// Body paragraph under `* YYYY: Title` stays on that entry so adjacent
			// milestones share one rail (one year header, not N single-entry rails).
			const last = timelineEntries[timelineEntries.length - 1]!;
			const extra = line.trim();
			if (extra) {
				last.text = last.text ? `${last.text}\n\n${extra}` : extra;
				const refinedRange = matchSummaryDateRangeBullet(`${last.date} — ${extra}`);
				if (refinedRange) {
					last.date = resolveSummaryTimelineDate(refinedRange.dateLabel, opts?.sourceDate);
				}
			}
		} else {
			flushCollections();
			// Wikipedia prose: only sentence-starting years become date cards
			// (mid-sentence "(1998)" / "in 2002" stay inline). Explicit "YEAR: …" labels
			// are handled above.
			for (const part of sectionProseByYears(line)) blocks.push(part);
		}
		if (trailingDisclaimer) {
			flushCollections();
			blocks.push({ kind: 'disclaimer', text: trailingDisclaimer });
		}
	}
	flushCollections();
	return blocks;
}

function SummarySectionCard({ label, children, accent = false }: { label: string; children: ReactNode; accent?: boolean }) {
	return (
		<div className='p-summary-card'>
			<div className={`p-summary-card__label ${accent ? 'p-summary-card__label--accent' : ''}`.trim()}>{label}</div>
			<div className='p-summary-card__body'>{children}</div>
		</div>
	);
}

const SUMMARY_MONTH_INDEX: Record<string, number> = {
	jan: 1,
	january: 1,
	feb: 2,
	february: 2,
	mar: 3,
	march: 3,
	apr: 4,
	april: 4,
	may: 5,
	jun: 6,
	june: 6,
	jul: 7,
	july: 7,
	aug: 8,
	august: 8,
	sep: 9,
	sept: 9,
	september: 9,
	oct: 10,
	october: 10,
	nov: 11,
	november: 11,
	dec: 12,
	december: 12,
};

/** Newest date wins. Prefers day/month precision; closed ranges use the later end; open “–present” uses the start so recent dated events stay above long-running roles. */
function summaryYearSortKey(yearLabel: string): number {
	const raw = String(yearLabel || '').trim();
	if (/\bpresent\b/i.test(raw)) {
		const startOnly = raw.replace(/\s*[–—-]\s*present\b/i, '').trim();
		if (startOnly && startOnly !== raw) return summaryYearSortKey(startOnly);
		return 9999_12_31;
	}
	const iso = raw.match(/\b((?:1[6-9]|20)\d{2})-(\d{2})-(\d{2})\b/);
	if (iso) return Number(iso[1]) * 10_000 + Number(iso[2]) * 100 + Number(iso[3]);
	const us = raw.match(/\b(\d{2})-(\d{2})-((?:1[6-9]|20)\d{2})\b/);
	if (us) return Number(us[3]) * 10_000 + Number(us[1]) * 100 + Number(us[2]);
	const monDayYear = raw.match(
		/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2}),?\s+((?:1[6-9]|20)\d{2})\b/i,
	);
	if (monDayYear) {
		const m = SUMMARY_MONTH_INDEX[monDayYear[1].toLowerCase().replace(/\.$/, '')] || 0;
		return Number(monDayYear[3]) * 10_000 + m * 100 + Number(monDayYear[2]);
	}
	const monYear = raw.match(
		/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+((?:1[6-9]|20)\d{2})\b/i,
	);
	if (monYear) {
		const m = SUMMARY_MONTH_INDEX[monYear[1].toLowerCase().replace(/\.$/, '')] || 0;
		return Number(monYear[2]) * 10_000 + m * 100;
	}
	const seasonYear = raw.match(/\b(Spring|Summer|Fall|Autumn|Winter)\s+((?:1[6-9]|20)\d{2})\b/i);
	if (seasonYear) {
		const m =
			/spring/i.test(seasonYear[1]) ? 3
			: /summer/i.test(seasonYear[1]) ? 6
			: /winter/i.test(seasonYear[1]) ? 12
			: 9;
		return Number(seasonYear[2]) * 10_000 + m * 100;
	}
	const yyyyMm = raw.match(/\b((?:1[6-9]|20)\d{2})-(\d{2})\b/);
	if (yyyyMm) return Number(yyyyMm[1]) * 10_000 + Number(yyyyMm[2]) * 100;
	const mmYyyy = raw.match(/\b(\d{2})-((?:1[6-9]|20)\d{2})\b/);
	if (mmYyyy) return Number(mmYyyy[2]) * 10_000 + Number(mmYyyy[1]) * 100;
	// BCE / BC → negative sort key so modern years stay above ancient ones.
	const bce = raw.match(/^(\d{3,4})\s*(?:BCE|BC)\b/i);
	if (bce) return -Number(bce[1]) * 10_000;
	// Mid-1840s / Late 1990s — trailing "s" breaks \b after YYYY; optional Late/Early/Mid prefix.
	const decadeLabel = raw.match(/^(?:(?:Late|Early|Mid)(?:-|\s+))?((?:1[6-9]|20)\d{2})s\b/i);
	if (decadeLabel) return Number(decadeLabel[1]) * 10_000;
	const anyYear = raw.match(/^(\d{3,4})\b/);
	if (anyYear) return Number(anyYear[1]) * 10_000;
	const nums = [...raw.matchAll(/\b((?:1[6-9]|20)\d{2})s?\b/g)].map((m) => Number(m[1]));
	if (nums.length) return Math.max(...nums) * 10_000;
	// Geological epoch headers: older than historical BCE so they sort below calendar years.
	if (/Holocene/i.test(raw)) return -10_000;
	if (/Pleistocene|Quaternary/i.test(raw)) return -2_000_000;
	if (/Pliocene|Neogene/i.test(raw)) return -5_000_000;
	if (/Miocene/i.test(raw)) return -23_000_000;
	if (/Oligocene|Eocene|Paleocene|Paleogene|Cretaceous|Jurassic|Triassic/i.test(raw)) return -50_000_000;
	if (/Permian|Carboniferous|Devonian|Silurian|Ordovician|Cambrian|Precambrian|Proterozoic/i.test(raw)) {
		return -100_000_000;
	}
	return 0;
}

/** Normalize overview timeline dates so "November 24, 2026" and "2026-11-24" share one group. */
function summaryTimelineDateKey(date: string | null | undefined): string {
	const raw = String(date || '').trim();
	if (!raw || raw === 'Undated') return 'Undated';
	const iso = raw.match(/\b((?:1[6-9]|20)\d{2}-\d{2}-\d{2})\b/);
	if (iso) return iso[1];
	const us = raw.match(/\b(\d{2})-(\d{2})-((?:1[6-9]|20)\d{2})\b/);
	if (us) return `${us[3]}-${us[1]}-${us[2]}`;
	const labeled = formatSummaryDateLabel(raw);
	return labeled || raw;
}

function summaryTimelineDateLabel(date: string | null | undefined): string {
	const raw = String(date || '').trim();
	if (!raw || raw === 'Undated') return 'Undated';
	return formatSummaryDateLabel(raw) || formatDisplayDate(raw) || raw;
}

/**
 * Date chip under a year section header: omit year-only labels (redundant with the
 * sticky year). Keep month/day and range labels with their years so span headers
 * (e.g. "APRIL 2025 – PRESENT", "JULY 2020 – JANUARY 2024") and wrapping day chips
 * (e.g. "FEBRUARY 5, 1975") stay unambiguous.
 */
function summaryTimelineDateLabelInYear(date: string | null | undefined, yearBucket: string): string | null {
	const raw = String(date || '').trim();
	const full = summaryTimelineDateLabel(date);
	// Never surface the literal "Undated" chip — undated claims keep timeline-rail layout without a date label.
	if (!full || full === 'Undated') return null;
	const year = String(yearBucket || '').trim();
	if (!year || year === 'Undated') return full;

	const fullNorm = full.replace(/\s+/g, ' ').trim();
	const yearUpper = year.toUpperCase();
	if (fullNorm === year || fullNorm === yearUpper) return null;
	if (/^\d{3,4}(?:\s*BCE)?$/i.test(fullNorm) && fullNorm.toUpperCase() === yearUpper) return null;

	return fullNorm;
}

function summaryTimelineYearBucket(date: string | null | undefined): string {
	const raw = String(date || '').trim();
	if (!raw || raw === 'Undated') return 'Undated';
	const bce = raw.match(/^(\d{3,4})\s*(?:BCE|BC)\b/i);
	if (bce) return `${bce[1]} BCE`;
	// Post-1990 / After 2001 / Pre-1980s / Before 1990 → bucket on the year endpoint.
	const directional = raw.match(/^(?:Post|Pre|After|Before)(?:-|\s+)((?:1[6-9]|20)\d{2})s?$/i);
	if (directional) return directional[1];
	// Mid-1840s / Late 1990s / 2020s / 2011+ — Late/Early/Mid prefix + trailing "s"/"+".
	const decadeOrPlus = raw.match(/^(?:(?:Late|Early|Mid)(?:-|\s+))?((?:1[6-9]|20)\d{2})(?:s|\+)?/i);
	if (decadeOrPlus) return decadeOrPlus[1];
	const leading = raw.match(/^(\d{3,4})\b/);
	if (leading) return leading[1];
	const modern = raw.match(/\b((?:1[6-9]|20)\d{2})s?\b/);
	if (modern) return modern[1];
	// Geological epoch labels stay as their own year headers.
	if (
		/^(?:Early|Middle|Late|Lower|Upper)?\s*(?:Cambrian|Ordovician|Silurian|Devonian|Carboniferous|Permian|Triassic|Jurassic|Cretaceous|Paleogene|Neogene|Quaternary|Miocene|Pliocene|Pleistocene|Holocene|Precambrian|Mesoproterozoic|Paleoproterozoic)/i.test(
			raw,
		)
	) {
		return raw;
	}
	return 'Undated';
}

function resolveOverviewEventLink(text: string, links: Record<string, OverviewEventLink> | null | undefined): OverviewEventLink | null {
	if (!links || !text) return null;
	const direct = links[text];
	if (direct) return direct;
	const trimmed = text.replace(/\s+/g, ' ').trim();
	if (links[trimmed]) return links[trimmed];
	// Fall back: any stored query that loosely shares a long prefix / EO id with this claim.
	const claim = trimmed
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
	for (const [query, hit] of Object.entries(links)) {
		const q = query
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, ' ')
			.trim();
		if (!q || q.length < 8) continue;
		if (claim === q || claim.startsWith(q) || q.startsWith(claim)) return hit;
		let i = 0;
		const lim = Math.min(claim.length, q.length);
		while (i < lim && claim[i] === q[i]) i += 1;
		if (i >= 36) return hit;
		const eoA = claim.match(/\beo\s*(\d{4,5})\b/);
		const eoB = q.match(/\beo\s*(\d{4,5})\b/);
		if (eoA && eoB && eoA[1] === eoB[1]) return hit;
	}
	return null;
}

/**
 * Only wrap an entire overview timeline bullet in a single clickable link when the
 * bullet text IS essentially the linked event's own headline (e.g. an EO title or
 * concise sub-event name). Multi-clause prose sentences mentioning multiple entities
 * must render through TimelineEntryMarkdown so ONLY the individual entity names link.
 */
function shouldWrapWholeTimelineBulletAsLink(entryText: string, link: OverviewEventLink): boolean {
	const { body } = splitTrailingResearchDriveCitation(entryText);
	const normText = String(body || entryText || '')
		.replace(/\*\*|__|[*`]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
	const normLinkName = String(link.name || '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
	if (!normText || !normLinkName) return false;
	if (normText === normLinkName) return true;
	if (normText.length <= normLinkName.length + 24 && normText.includes(normLinkName)) return true;
	const eoA = normText.match(/\beo\s*(\d{4,5})\b/);
	const eoB = normLinkName.match(/\beo\s*(\d{4,5})\b/);
	if (eoA && eoB && eoA[1] === eoB[1] && normText.length <= 130) return true;
	return false;
}

function SummaryTimelineRail({
	entries,
	eventLinks = null,
	onOpenProfile = null,
}: {
	entries: SummaryTimelineEntry[];
	eventLinks?: Record<string, OverviewEventLink> | null;
	onOpenProfile?: ((idOrSlug: string) => void) | null;
}) {
	const renderEntryBody = (entry: SummaryTimelineEntry, key: string) => {
		const explicitLink = entry.linkedProfile || null;
		if (explicitLink && onOpenProfile) {
			const { body, citation } = splitTrailingResearchDriveCitation(entry.text);
			const detail = String(entry.detailText || '').trim();
			return (
				<div key={key} className='p-summary-entry-wrap'>
					<button
						type='button'
						onClick={() => onOpenProfile(explicitLink.slug || explicitLink.id)}
						title={`Open profile: ${explicitLink.name}`}
						className='p-summary-entry-link'>
						<SummaryMarkdown text={body || entry.text || explicitLink.name} inline className='p-summary-entry-link__inline' />
					</button>
					{detail ?
						<div className='p-summary-entry-detail'>
							{isStructuredRecordText(detail) ?
								<HighlightProfileText text={detail} />
							:	<SummaryMarkdown text={detail} inline className='p-summary-entry-detail__text' />}
						</div>
					:	null}
					{citation ?
						<div className='p-tl-entry__cite'>{citation}</div>
					:	null}
				</div>
			);
		}
		const link = onOpenProfile ? resolveOverviewEventLink(entry.text, eventLinks) : null;
		if (link && onOpenProfile && shouldWrapWholeTimelineBulletAsLink(entry.text, link)) {
			const { body, citation } = splitTrailingResearchDriveCitation(entry.text);
			return (
				<div key={key} className='p-summary-entry-wrap'>
					<button
						type='button'
						onClick={() => onOpenProfile(link.slug || link.id)}
						title={`Open profile: ${link.name}`}
						className='p-summary-entry-link'>
						<SummaryMarkdown text={body || entry.text} inline className='p-summary-entry-link__inline' />
					</button>
					{citation ?
						<div className='p-tl-entry__cite'>{citation}</div>
					:	null}
				</div>
			);
		}
		return <TimelineEntryMarkdown key={key} text={entry.text} className='p-summary-entry-block' />;
	};

	const renderYearBucketList = (listEntries: SummaryTimelineEntry[], prefix = '') => {
		const byYear = new Map<string, SummaryTimelineEntry[]>();
		for (const entry of listEntries) {
			const y = summaryTimelineYearBucket(entry.date);
			const list = byYear.get(y) || [];
			list.push(entry);
			byYear.set(y, list);
		}
		const years = [...byYear.keys()].sort((a, b) => {
			if (a === 'Undated') return 1;
			if (b === 'Undated') return -1;
			return summaryYearSortKey(b) - summaryYearSortKey(a);
		});
		for (const y of years) {
			const list = byYear.get(y) || [];
			list.sort((a, b) => summaryYearSortKey(b.date) - summaryYearSortKey(a.date));
		}

		return (
			<div className='p-summary-rail-stack'>
				{years.map((year) => {
					const yearEntries = byYear.get(year) || [];
					// Collapse same-date bullets: one date header, then stacked claims.
					const dateGroups: Array<{ key: string; label: string | null; entries: SummaryTimelineEntry[] }> = [];
					const dateIndex = new Map<string, number>();
					for (const entry of yearEntries) {
						const key = summaryTimelineDateKey(entry.date);
						const existing = dateIndex.get(key);
						if (existing != null) {
							dateGroups[existing].entries.push(entry);
							continue;
						}
						dateIndex.set(key, dateGroups.length);
						dateGroups.push({
							key,
							label: summaryTimelineDateLabelInYear(entry.date, year),
							entries: [entry],
						});
					}

					return (
						<section key={`${prefix}${year}`} className='p-summary-year-sec'>
							<div className='p-summary-year-head'>
								{year !== 'Undated' ?
									<h4 className='p-summary-year-title'>{year}</h4>
								:	null}
								<span className='p-summary-year-count'>
									{yearEntries.length} {yearEntries.length === 1 ? 'entry' : 'entries'}
									{year !== 'Undated' && dateGroups.length !== yearEntries.length ?
										` · ${dateGroups.length} dates`
									:	''}
								</span>
							</div>
							<div className='p-summary-rail'>
								{dateGroups.map((group) => {
									const sourceTags = [
										...new Set(
											group.entries
												.map((e) => e.sourceTag)
												.filter(Boolean)
												.map(String),
										),
									];
									const kindTags = [
										...new Map(
											group.entries
												.map((e) => overviewEntryKindTag(e.entryKind))
												.filter(Boolean)
												.map((t) => [t!.label, t!] as const),
										).values(),
									];
									const dateLabel = group.label && group.label !== 'Undated' ? group.label : null;
									return (
										<article key={`${prefix}${year}-${group.key}`} className='p-summary-rail__item'>
											<span aria-hidden className='p-summary-rail__dot' />
											{dateLabel || sourceTags.length > 0 || kindTags.length > 0 ?
												<div className='p-summary-rail__meta'>
													{dateLabel ?
														<span className='p-summary-rail__date'>{dateLabel}</span>
													:	null}
													{kindTags.map((tag) => (
														<span key={tag.label} className={tag.className}>
															{tag.label}
														</span>
													))}
													{sourceTags.map((tag) => (
														<span key={tag} className='p-summary-rail__tag'>
															{tag}
														</span>
													))}
												</div>
											:	null}
											<div className={group.entries.length > 1 ? 'p-summary-rail__entries--multi' : 'p-summary-rail__entries'}>
												{group.entries.map((entry, ei) => renderEntryBody(entry, `${group.key}-${ei}`))}
											</div>
										</article>
									);
								})}
							</div>
						</section>
					);
				})}
			</div>
		);
	};

	const renderSpanChapterCard = (chapter: RangeSpanChapter<SummaryTimelineEntry>, key: string, depth = 0): ReactNode => {
		const spanLabel = summaryTimelineDateLabelInYear(chapter.span.date, summaryTimelineYearBucket(chapter.span.date)) || summaryTimelineDateLabel(chapter.span.date);
		const duration = formatRangeSpanDuration(chapter.bounds);
		const innerItems: Array<{ kind: 'child'; sortKey: number; chapter: RangeSpanChapter<SummaryTimelineEntry> } | { kind: 'point'; sortKey: number; entry: SummaryTimelineEntry }> =
			[
				...chapter.children.map((child) => ({
					kind: 'child' as const,
					sortKey: child.sortKey,
					chapter: child,
				})),
				...chapter.nested.map((n) => ({
					kind: 'point' as const,
					sortKey: n.sortKey,
					entry: n.item,
				})),
			].sort((a, b) => {
				if (a.sortKey !== b.sortKey) return b.sortKey - a.sortKey;
				if (a.kind !== b.kind) return a.kind === 'child' ? -1 : 1;
				return 0;
			});

		type InnerNode = { kind: 'child'; chapter: RangeSpanChapter<SummaryTimelineEntry> } | { kind: 'dateGroup'; dateKey: string; label: string; entries: SummaryTimelineEntry[] };
		const groupedInner: InnerNode[] = [];
		for (const item of innerItems) {
			if (item.kind === 'child') {
				groupedInner.push({ kind: 'child', chapter: item.chapter });
				continue;
			}
			const dateKey = summaryTimelineDateKey(item.entry.date);
			const prev = groupedInner[groupedInner.length - 1];
			if (prev && prev.kind === 'dateGroup' && prev.dateKey === dateKey) {
				prev.entries.push(item.entry);
			} else {
				groupedInner.push({
					kind: 'dateGroup',
					dateKey,
					label: summaryTimelineDateLabel(item.entry.date),
					entries: [item.entry],
				});
			}
		}

		return (
			<section key={key} className={`p-summary-span ${depth > 0 ? 'p-summary-span--nested' : ''}`.trim()}>
				<header className='p-summary-span__head'>
					<div className='p-summary-span__head-row'>
						<div className='p-summary-span__head-left'>
							<h4 className='p-summary-span__title'>{spanLabel}</h4>
							{duration ?
								<span className='p-summary-span__dur'>{duration}</span>
							:	null}
							{chapter.span.sourceTag ?
								<span className='p-summary-rail__tag'>{chapter.span.sourceTag}</span>
							:	null}
						</div>
						<span className='p-summary-span__count'>
							{chapter.totalNestedCount} {chapter.totalNestedCount === 1 ? 'milestone' : 'milestones'}
						</span>
					</div>
					<div className='p-summary-span__body'>{renderEntryBody(chapter.span, `${key}-hdr`)}</div>
				</header>
				<div className='p-summary-span__rail'>
					{groupedInner.map((node, ni) => {
						if (node.kind === 'child') {
							return (
								<div key={`${key}-child-${ni}`} className='p-summary-span__child'>
									{renderSpanChapterCard(node.chapter, `${key}-c-${ni}`, depth + 1)}
								</div>
							);
						}
						const sourceTags = [
							...new Set(
								node.entries
									.map((e) => e.sourceTag)
									.filter(Boolean)
									.map(String),
							),
						];
						const kindTags = [
							...new Map(
								node.entries
									.map((e) => overviewEntryKindTag(e.entryKind))
									.filter(Boolean)
									.map((t) => [t!.label, t!] as const),
							).values(),
						];
						return (
							<article key={`${key}-pt-${node.dateKey}-${ni}`} className='p-summary-rail__item p-summary-rail__item--compact'>
								<span aria-hidden className='p-summary-rail__dot' />
								<div className='p-summary-rail__meta'>
									<span className='p-summary-rail__date'>{node.label}</span>
									{kindTags.map((tag) => (
										<span key={tag.label} className={tag.className}>
											{tag.label}
										</span>
									))}
									{sourceTags.map((tag) => (
										<span key={tag} className='p-summary-rail__tag'>
											{tag}
										</span>
									))}
								</div>
								<div className={node.entries.length > 1 ? 'p-summary-rail__entries--multi' : 'p-summary-rail__entries'}>
									{node.entries.map((entry, ei) => renderEntryBody(entry, `${key}-pt-${ni}-${ei}`))}
								</div>
							</article>
						);
					})}
				</div>
			</section>
		);
	};

	const { stream, hasActiveSpans } = nestTimelineItemsIntoRangeSpans(
		entries,
		(e) => parseSummaryDateBounds(e.date),
		(e) => summaryYearSortKey(e.date),
	);

	if (!hasActiveSpans) {
		return renderYearBucketList(entries);
	}

	const blocks: ReactNode[] = [];
	let pending: SummaryTimelineEntry[] = [];
	const flushPending = (key: string) => {
		if (!pending.length) return;
		blocks.push(<div key={key}>{renderYearBucketList(pending, `${key}-`)}</div>);
		pending = [];
	};

	stream.forEach((item, idx) => {
		if (item.kind === 'point') {
			pending.push(item.item);
			return;
		}
		flushPending(`pts-before-${idx}`);
		blocks.push(renderSpanChapterCard(item.chapter, `span-${idx}`));
	});
	flushPending('pts-tail');

	return <div className='p-summary-rail-stack'>{blocks}</div>;
}

function lookupOutlineProfileLink(raw: string | null | undefined, links: Record<string, OverviewEventLink> | null | undefined): OverviewEventLink | null {
	if (!links || !raw) return null;
	const trimmed = String(raw).replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
	if (!trimmed || trimmed.length > 90) return null;
	// Full prose sentences (colons / periods with narrative text) should use inline SummaryMarkdown peer links,
	// never wrap the entire sentence in a single outer <button>.
	if (/:\s+\S/.test(trimmed) || trimmed.split(/\s+/).length > 10) return null;
	if (links[trimmed]) return links[trimmed];
	const noParen = trimmed.replace(/\s*\([^)]*\)\s*$/, '').trim();
	if (noParen && links[noParen]) return links[noParen];
	const norm = (s: string) =>
		s
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, ' ')
			.trim();
	const qNorm = norm(trimmed);
	const qNoParen = norm(noParen);
	for (const [key, hit] of Object.entries(links)) {
		const kNorm = norm(key);
		if (!kNorm || kNorm.length < 4) continue;
		if (kNorm === qNorm || (qNoParen && kNorm === qNoParen)) return hit;
		if (qNorm.length >= 10 && Math.abs(qNorm.length - kNorm.length) <= 14 && (kNorm.startsWith(qNorm) || qNorm.startsWith(kNorm))) {
			return hit;
		}
	}
	return null;
}

/** House-number street lines for CAD street-hub address catalogs. */
function looksLikeAddressCatalogLine(raw: string | null | undefined): boolean {
	const t = String(raw || '')
		.replace(/\*\*|__/g, '')
		.replace(/^[-*•]\s+/, '')
		.trim();
	if (!t) return false;
	if (!/^\d{1,6}\s+\S+/.test(t)) return false;
	return /\b(?:lane|ln|drive|dr|street|st|road|rd|court|ct|avenue|ave|boulevard|blvd|way|place|pl|circle|cir|parkway|pkwy|terrace|ter|trail|trl|highway|hwy|freeway|fwy|boulevard)\b/i.test(
		t,
	);
}

/** Prefer plain list over timeline-rail when ≥60% of bullets look like street addresses. */
function bulletsAreAddressCatalog(entries: SummaryBulletEntry[]): boolean {
	if (!entries.length) return false;
	let hits = 0;
	for (const e of entries) {
		const line = String(e.title || e.text || '').trim();
		if (looksLikeAddressCatalogLine(line)) hits += 1;
	}
	return hits >= Math.max(1, Math.ceil(entries.length * 0.6));
}

function timelineEntriesAllUndated(entries: SummaryTimelineEntry[]): boolean {
	if (!entries.length) return false;
	return entries.every((e) => {
		const d = String(e.date || '').trim();
		return !d || /^undated$/i.test(d) || !looksLikeSummaryDateLabel(d);
	});
}

function SummaryPlainBulletList({
	entries,
	profileLinks = null,
	onOpenProfile = null,
}: {
	entries: SummaryBulletEntry[];
	profileLinks?: Record<string, OverviewEventLink> | null;
	onOpenProfile?: ((idOrSlug: string) => void) | null;
}) {
	return (
		<ul className='p-section-card__list p-section-card__list--tight overview-summary-panel__address-list'>
			{entries.map((entry, ei) => {
				const titleRaw = String(entry.title || '').replace(/\*\*/g, '').trim();
				const textRaw = String(entry.text || '').replace(/\*\*/g, '').trim();
				const hasDesc = Boolean(titleRaw && textRaw);
				const label = hasDesc ? titleRaw : titleRaw || textRaw;
				const desc = hasDesc ? textRaw : '';
				const hit =
					label && onOpenProfile && profileLinks ? lookupOutlineProfileLink(label, profileLinks) : null;
				const descHit =
					desc && onOpenProfile && profileLinks ? lookupOutlineProfileLink(desc, profileLinks) : null;
				return (
					<li key={`addr-${ei}`} className='overview-summary-panel__address-item'>
						<div className='overview-summary-panel__address-line'>
							{hit && onOpenProfile ?
								<button
									type='button'
									onClick={() => onOpenProfile(hit.slug || hit.id)}
									title={`Open profile: ${hit.name}`}
									className='p-outline-dots__btn overview-summary-panel__address-btn'>
									{label}
								</button>
							:	(
									<SummaryMarkdown
										text={hasDesc ? entry.title || '' : entry.title || entry.text || ''}
										inline
									/>
								)}
						</div>
						{desc ?
							<div className='overview-summary-panel__address-desc'>
								{descHit && onOpenProfile ?
									<button
										type='button'
										onClick={() => onOpenProfile(descHit.slug || descHit.id)}
										title={`Open profile: ${descHit.name}`}
										className='p-outline-dots__btn overview-summary-panel__address-desc-btn'>
										{desc}
									</button>
								:	<SummaryMarkdown text={entry.text || ''} inline />}
							</div>
						:	null}
					</li>
				);
			})}
		</ul>
	);
}

/** Timeline-style left rail for undated outline / index / catalog bullets. */
function SummaryOutlineRail({
	entries,
	profileLinks = null,
	onOpenProfile = null,
}: {
	entries: SummaryBulletEntry[];
	profileLinks?: Record<string, OverviewEventLink> | null;
	onOpenProfile?: ((idOrSlug: string) => void) | null;
}) {
	return (
		<div className='p-summary-rail'>
			{entries.map((entry, ei) => {
				const href = entry.href || null;
				const textIsUrl = Boolean(href && entry.text && /^https?:\/\//i.test(entry.text.trim()));
				const showUrlLink = Boolean(href && (!entry.title || textIsUrl || !entry.text.trim()));
				const label = entry.title || (textIsUrl ? null : null);
				const labelLink = label && onOpenProfile && profileLinks ? lookupOutlineProfileLink(label, profileLinks) : null;
				const fullTextLink = !showUrlLink && entry.text && onOpenProfile && profileLinks ? lookupOutlineProfileLink(entry.text, profileLinks) : null;
				const dotSegments =
					!showUrlLink && !fullTextLink && entry.text && entry.text.includes('·') && onOpenProfile && profileLinks ?
						entry.text.split(/\s*·\s*/).map((seg) => ({
							seg,
							hit: lookupOutlineProfileLink(seg, profileLinks),
						}))
					:	null;
				const hasDotLink = Boolean(dotSegments?.some((s) => s.hit));

				return (
					<article key={`outline-${ei}`} className='p-summary-rail__item p-summary-rail__item--compact'>
						<span aria-hidden className='p-summary-rail__dot' />
						{label ?
							labelLink && onOpenProfile ?
								<button
									type='button'
									onClick={() => onOpenProfile(labelLink.slug || labelLink.id)}
									title={`Open profile: ${labelLink.name}`}
									className='p-outline-label-btn'>
									{label}
								</button>
							:	<div className='p-outline-label'>
									<SummaryMarkdown text={label} inline />
								</div>
						:	null}
						{showUrlLink && href ?
							<a href={href} target='_blank' rel='noreferrer' title={href} className='p-outline-url'>
								{truncateDisplayUrl(textIsUrl ? entry.text : href)}
							</a>
						: fullTextLink && onOpenProfile ?
							<button
								type='button'
								onClick={() => onOpenProfile(fullTextLink.slug || fullTextLink.id)}
								title={`Open profile: ${fullTextLink.name}`}
								className={`p-outline-link ${label ? 'p-outline-link--mt' : ''}`.trim()}>
								{entry.text.replace(/\*\*/g, '')}
							</button>
						: hasDotLink && dotSegments && onOpenProfile ?
							<div className={`p-outline-dots ${label ? 'p-outline-dots--mt' : ''}`.trim()}>
								{dotSegments.map((item, si) => (
									<span key={`seg-${si}`} className='p-outline-dots__seg'>
										{si > 0 ?
											<span className='p-outline-dots__sep'>·</span>
										:	null}
										{item.hit ?
											<button
												type='button'
												onClick={() => onOpenProfile(item.hit!.slug || item.hit!.id)}
												title={`Open profile: ${item.hit.name}`}
												className='p-outline-dots__btn'>
												{item.seg}
											</button>
										:	<span>{item.seg}</span>}
									</span>
								))}
							</div>
						: entry.text ?
							<div className={label ? 'p-outline-text--mt' : undefined}>
								<SummaryMarkdown text={entry.text} inline className='p-tl-entry__body' />
							</div>
						:	null}
					</article>
				);
			})}
		</div>
	);
}

/** Empty Local Wikipedia cross-check placeholder from news-rss-format-card / topic consolidate. */
function isEmptyLocalWikiPlaceholder(text: string | null | undefined): boolean {
	const t = String(text || '')
		.replace(/^[-*•]\s+/, '')
		.trim();
	if (!t) return true;
	return /no strong local[- ]wiki hits\b/i.test(t);
}

/** Internal formatter footer from news-rss-format-card / topic consolidate. */
function isNewsFormatBoilerplateFooter(text: string | null | undefined): boolean {
	const t = String(text || '').trim();
	if (!t) return false;
	return (
		/^(?:Single-card rewrite (?:via|from)|Pieced from \d+ news_rss|Consolidated from \d+ news_rss)\b/i.test(t) ||
		/overview mixes a short paragraph with Timeline-style dated entries\.?$/i.test(t)
	);
}

function isLocalWikipediaCrossCheckHeading(text: string | null | undefined): boolean {
	return /^local\s+wikipedia\s+cross-?check\b/i.test(String(text || '').trim());
}

/** Drop the Local Wikipedia heading + body when there are no real wiki hits to show. */
function stripEmptyLocalWikiCrossCheck(blocks: SummaryBlock[]): SummaryBlock[] {
	const out: SummaryBlock[] = [];
	for (let i = 0; i < blocks.length; i++) {
		const b = blocks[i];
		if (b.kind === 'heading' && isLocalWikipediaCrossCheckHeading(b.text)) {
			const next = blocks[i + 1];
			if (!next) continue;
			if (next.kind === 'bullets') {
				const kept = next.entries.filter((e) => {
					if (isEmptyLocalWikiPlaceholder(e.text)) return false;
					if (e.title != null && e.title !== '' && isEmptyLocalWikiPlaceholder(e.title)) return false;
					return true;
				});
				if (kept.length === 0) {
					i += 1; // skip heading + empty bullets
					continue;
				}
				out.push(b);
				out.push({ kind: 'bullets', entries: kept });
				i += 1;
				continue;
			}
			if (next.kind === 'prose' && isEmptyLocalWikiPlaceholder(next.text)) {
				i += 1; // skip heading + placeholder prose
				continue;
			}
			if (next.kind === 'heading') {
				// Empty section (heading with nothing under it before the next heading).
				continue;
			}
		}
		if (b.kind === 'bullets') {
			const kept = b.entries.filter((e) => {
				if (isEmptyLocalWikiPlaceholder(e.text)) return false;
				if (e.title != null && e.title !== '' && isEmptyLocalWikiPlaceholder(e.title)) return false;
				return true;
			});
			if (kept.length === 0) continue;
			if (kept.length !== b.entries.length) {
				out.push({ kind: 'bullets', entries: kept });
				continue;
			}
		}
		if (b.kind === 'prose' && (isEmptyLocalWikiPlaceholder(b.text) || isNewsFormatBoilerplateFooter(b.text))) continue;
		out.push(b);
	}
	return out;
}

/**
 * When a historic_event summary has no ## Timeline yet, inject a basic rail from
 * startDate + title/first sentence so Overview always shows timeline formatting.
 */
function ensureHistoricEventTimelineBlocks(blocks: SummaryBlock[], opts: { sourceDate?: string | null; eventTitle?: string | null }): SummaryBlock[] {
	if (blocks.some((b) => b.kind === 'timeline')) return blocks;
	const date = resolveSummaryTimelineDate(opts.sourceDate, opts.sourceDate);
	let claim = String(opts.eventTitle || '').trim();
	if (!claim) {
		const prose = blocks.find((b) => b.kind === 'prose');
		if (prose && prose.kind === 'prose') {
			claim = prose.text
				.replace(/\s+/g, ' ')
				.trim()
				.split(/(?<=[.!?])\s+/)[0]
				.slice(0, 320);
		}
	}
	if (!claim) claim = 'Event';
	const timelineBlock: SummaryBlock = {
		kind: 'timeline',
		entries: [{ date, text: claim, sourceTag: null }],
	};
	const heading: SummaryBlock = { kind: 'heading', text: 'Timeline' };
	const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
	const claimN = norm(claim);
	// Keep lead prose above the rail when it adds context beyond the Timeline claim.
	let cut = 0;
	while (cut < blocks.length && (blocks[cut].kind === 'prose' || blocks[cut].kind === 'disclaimer')) {
		cut += 1;
		if (cut >= 2) break;
	}
	if (cut === 0) {
		return [heading, timelineBlock, ...blocks];
	}
	const above = blocks.slice(0, cut).filter((b) => {
		if (b.kind !== 'prose') return true;
		const t = norm(b.text || '');
		return t.length > 0 && t !== claimN;
	});
	const below = blocks.slice(cut);
	if (above.length === 0) {
		return [heading, timelineBlock, ...below];
	}
	return [...above, heading, timelineBlock, ...below];
}

/** All profile summaries: prose paragraphs mixed with Timeline-tab rail styling for dated sections. */
/** Build Wikipedia/Commons larger-image URL for the full-window popup. */
function wikiLargerImageUrl(opts: {
	largeImageUrl?: string | null;
	sourceUrl?: string | null;
	commonsFile?: string | null;
}): string | null {
	const direct = String(opts.largeImageUrl || '').trim();
	if (direct) return direct;
	const fileFromMeta = String(opts.commonsFile || '').trim();
	if (fileFromMeta) {
		// Special:FilePath without width → original / Wikipedia "larger image"
		return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(fileFromMeta)}`;
	}
	const src = String(opts.sourceUrl || '').trim();
	const m = src.match(/\/wiki\/File:([^?#]+)/i);
	if (m?.[1]) {
		const file = decodeURIComponent(m[1].replace(/_/g, ' '));
		return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}`;
	}
	return null;
}

/** Open Wikipedia larger image in the same named-window popup chrome as address Maps. */
function openIdentityImagePopup(opts: {
	imageUrl: string;
	largeImageUrl?: string | null;
	sourceUrl?: string | null;
	commonsFile?: string | null;
	title?: string | null;
}): void {
	const large =
		wikiLargerImageUrl({
			largeImageUrl: opts.largeImageUrl,
			sourceUrl: opts.sourceUrl,
			commonsFile: opts.commonsFile,
		}) || String(opts.imageUrl || '').trim();
	if (!large) return;
	const params = new URLSearchParams();
	params.set('src', large);
	const title = String(opts.title || '').trim();
	if (title) params.set('title', title);
	openAppPopup(`/image-popup?${params.toString()}`, 'identity-image-popup', {
		// Same chrome size as Google Maps popup — large images scale inside (contain).
		width: 1100,
		height: 800,
		scrollbars: false,
	});
}

/** Lazy Wikidata/Wikipedia face/logo — absolute in `.p-detail-head__summary-view`. */
function OverviewIdentityThumb({
	profileId,
	profileType,
	onResolved,
}: {
	profileId: string;
	profileType?: string | null;
	onResolved?: (ready: boolean) => void;
}) {
	const [thumb, setThumb] = useState<{
		imageUrl: string;
		largeImageUrl: string | null;
		sourceUrl: string | null;
		source: string | null;
		commonsFile: string | null;
	} | null>(null);

	useEffect(() => {
		const key = String(profileId || '').trim();
		if (!key) {
			setThumb(null);
			onResolved?.(false);
			return;
		}
		let cancelled = false;
		setThumb(null);
		onResolved?.(false);
		void (async () => {
			try {
				const res = await fetch(`/api/profiles/${encodeURIComponent(key)}/identity-thumbnail`, {
					cache: 'no-store',
				});
				const data = await res.json().catch(() => null);
				if (cancelled) return;
				if (!res.ok || !data?.ok || data.status !== 'ok' || !data.imageUrl) {
					onResolved?.(false);
					return;
				}
				setThumb({
					imageUrl: String(data.imageUrl),
					largeImageUrl: data.largeImageUrl ? String(data.largeImageUrl) : null,
					sourceUrl: data.sourceUrl ? String(data.sourceUrl) : null,
					source: data.source ? String(data.source) : null,
					commonsFile: data.commonsFile ? String(data.commonsFile) : null,
				});
				onResolved?.(true);
			} catch {
				if (!cancelled) onResolved?.(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [profileId, onResolved]);

	if (!thumb?.imageUrl) return null;
	const isLogo = profileType != null && profileType !== 'person';
	const label = thumb.source ? `Identity image (${thumb.source})` : 'Identity image';
	const img = (
		// eslint-disable-next-line @next/next/no-img-element
		<img
			src={thumb.imageUrl}
			alt=''
			loading='lazy'
			className={[
				'overview-summary-panel__identity-thumb',
				isLogo ? 'overview-summary-panel__identity-thumb--logo' : '',
			]
				.filter(Boolean)
				.join(' ')}
			title={`${label} — click for larger image`}
		/>
	);
	return (
		<a
			href={thumb.sourceUrl || thumb.imageUrl}
			target='_blank'
			rel='noreferrer'
			className='overview-summary-panel__identity-thumb-link'
			title={`${label} — opens larger Wikipedia image (⌘/Ctrl-click for source)`}
			onClick={(event) => {
				if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
				event.preventDefault();
				openIdentityImagePopup({
					imageUrl: thumb.imageUrl,
					largeImageUrl: thumb.largeImageUrl,
					sourceUrl: thumb.sourceUrl,
					commonsFile: thumb.commonsFile,
					title: label,
				});
			}}>
			{img}
		</a>
	);
}

/** Summary view shell: hosts absolute identity thumb; flags wrap-sizer when ready. */
function DetailSummaryView({
	profileId,
	profileType,
	metadata,
	children,
}: {
	profileId: string;
	profileType?: string | null;
	metadata?: Record<string, unknown> | null;
	children: ReactNode;
}) {
	const galleryVisualCount = readVisualsFromMetadata(metadata || {}).length;
	// When the visuals carousel has multiple images, skip the corner identity thumb —
	// those pages are already shown in the main viewer.
	const showCornerThumb = galleryVisualCount <= 1;
	const [thumbReady, setThumbReady] = useState(false);
	const onResolved = useCallback((ready: boolean) => {
		setThumbReady(ready);
	}, []);
	useEffect(() => {
		setThumbReady(false);
	}, [profileId]);
	return (
		<div
			className={[
				'p-detail-head__summary-view',
				showCornerThumb && thumbReady ? 'p-detail-head__summary-view--with-identity-thumb' : '',
			]
				.filter(Boolean)
				.join(' ')}>
			{showCornerThumb ?
				<OverviewIdentityThumb profileId={profileId} profileType={profileType} onResolved={onResolved} />
			:	null}
			{children}
		</div>
	);
}

function ProfileSummaryText({
	text,
	sourceDate = null,
	eventTitle = null,
	ensureEventTimeline = false,
	eventLinks = null,
	relatedProfileLinks = null,
	extraTimelineEntries = null,
	onOpenProfile = null,
}: {
	text: string;
	sourceDate?: string | null;
	eventTitle?: string | null;
	ensureEventTimeline?: boolean;
	eventLinks?: Record<string, OverviewEventLink> | null;
	relatedProfileLinks?: Record<string, OverviewEventLink> | null;
	/** Historic Events & Regions peers folded into the overview Timeline rail. */
	extraTimelineEntries?: SummaryTimelineEntry[] | null;
	onOpenProfile?: ((idOrSlug: string) => void) | null;
}) {
	const raw = String(text || '').trim();
	if (!raw && !(extraTimelineEntries && extraTimelineEntries.length > 0)) return null;
	let blocks: SummaryBlock[] =
		raw ?
			stripEmptyLocalWikiCrossCheck(
				parseSummaryBlocks(raw, { sourceDate }).filter((b) => {
					if (b.kind !== 'year') return true;
					const t = String(b.text || '')
						.replace(/^[—–\-\s.]+$/, '')
						.trim();
					return t.length > 0;
				}),
			)
		:	[];
	if (ensureEventTimeline) {
		blocks = ensureHistoricEventTimelineBlocks(blocks, { sourceDate, eventTitle });
	}

	// Keep document order for prose/grid/timeline; sort only contiguous year-card runs (newest first).
	const renderItems: SummaryBlock[] = [];
	for (let i = 0; i < blocks.length; ) {
		const b = blocks[i];
		if (b.kind === 'year') {
			const run: Array<{ kind: 'year'; year: string; text: string }> = [];
			while (i < blocks.length && blocks[i].kind === 'year') {
				run.push(blocks[i] as { kind: 'year'; year: string; text: string });
				i += 1;
			}
			run.sort((a, b2) => summaryYearSortKey(b2.year) - summaryYearSortKey(a.year));
			renderItems.push(...run);
			continue;
		}
		// Merge adjacent timeline rails so shared year buckets (1840–1841 + Mid-1840s) collapse.
		if (b.kind === 'timeline') {
			const prev = renderItems[renderItems.length - 1];
			if (prev && prev.kind === 'timeline') {
				prev.entries.push(...b.entries);
				prev.entries.sort((a, b2) => summaryYearSortKey(b2.date) - summaryYearSortKey(a.date));
				i += 1;
				continue;
			}
			renderItems.push({
				kind: 'timeline',
				entries: [...b.entries].sort((a, b2) => summaryYearSortKey(b2.date) - summaryYearSortKey(a.date)),
			});
			i += 1;
			continue;
		}
		renderItems.push(b);
		i += 1;
	}
	const consolidated = consolidateOverviewTimelines(renderItems);
	let promoted = promoteOverviewTimeline(consolidated);

	// Fold Historic Events & Regions peers into the primary overview Timeline rail.
	if (extraTimelineEntries && extraTimelineEntries.length > 0) {
		const extras = extraTimelineEntries;
		let merged = false;
		const withExtras: SummaryBlock[] = [];
		for (const block of promoted) {
			if (!merged && block.kind === 'timeline') {
				const seen = new Set(
					block.entries.map((e) => {
						const yearKey = summaryTimelineYearBucket(e.date);
						const textKey = String(e.text || '')
							.replace(/\*\*|__|[*`]/g, '')
							.toLowerCase()
							.replace(/[^a-z0-9]+/g, ' ')
							.trim()
							.slice(0, 64);
						return `${yearKey}|${textKey}`;
					}),
				);
				const appended: SummaryTimelineEntry[] = [];
				for (const e of extras) {
					const yearKey = summaryTimelineYearBucket(e.date);
					const textKey = String(e.text || '')
						.replace(/\*\*|__|[*`]/g, '')
						.toLowerCase()
						.replace(/[^a-z0-9]+/g, ' ')
						.trim()
						.slice(0, 64);
					const dedupeKey = `${yearKey}|${textKey}`;
					if (!textKey || seen.has(dedupeKey)) continue;
					seen.add(dedupeKey);
					appended.push(e);
				}
				const combined = [...block.entries, ...appended].sort(
					(a, b2) => summaryYearSortKey(b2.date) - summaryYearSortKey(a.date),
				);
				withExtras.push({ kind: 'timeline', entries: combined });
				merged = true;
				continue;
			}
			withExtras.push(block);
		}
		if (!merged) {
			withExtras.push({ kind: 'heading', text: 'Timeline', level: 2 });
			withExtras.push({
				kind: 'timeline',
				entries: [...extras].sort((a, b2) => summaryYearSortKey(b2.date) - summaryYearSortKey(a.date)),
			});
		}
		promoted = promoteOverviewTimeline(withExtras);
	}

	// Split into lead + ## sections for structured overview rendering.
	type OverviewSection = { heading: SummaryBlock & { kind: 'heading' }; body: SummaryBlock[] };
	const leadBlocks: SummaryBlock[] = [];
	const sections: OverviewSection[] = [];
	let current: OverviewSection | null = null;
	for (const block of promoted) {
		if (block.kind === 'heading' && (block.level ?? 2) <= 2) {
			current = { heading: block, body: [] };
			sections.push(current);
			continue;
		}
		if (current) current.body.push(block);
		else leadBlocks.push(block);
	}

	const renderBlock = (block: SummaryBlock, idx: string, opts?: { geometricsSection?: boolean; landDeedsSection?: boolean; addressListSection?: boolean }): ReactNode => {
		if (block.kind === 'heading') {
			const isSub = (block.level ?? 2) >= 3;
			const geoClass = geometricsHeadingClass(block.text);
			const base = isSub ? 'overview-summary-panel__h3' : 'overview-summary-panel__h2';
			return (
				<h3 key={`h-${idx}`} className={[base, geoClass].filter(Boolean).join(' ')}>
					{block.text}
				</h3>
			);
		}
		if (block.kind === 'timeline') {
			if (timelineEntriesAllUndated(block.entries)) {
				const asBullets: SummaryBulletEntry[] = block.entries.map((e) => ({
					text: String(e.text || e.date || '').trim(),
					title: null,
					href: null,
				}));
				return (
					<div key={`t-${idx}`}>
						<SummaryPlainBulletList
							entries={asBullets}
							profileLinks={relatedProfileLinks}
							onOpenProfile={onOpenProfile}
						/>
					</div>
				);
			}
			return (
				<SummaryTimelineRail
					key={`t-${idx}`}
					entries={block.entries}
					eventLinks={eventLinks}
					onOpenProfile={onOpenProfile}
				/>
			);
		}
		if (block.kind === 'bullets') {
			const useAddressList = Boolean(opts?.addressListSection) || bulletsAreAddressCatalog(block.entries);
			return (
				<div key={`b-${idx}`}>
					{useAddressList ?
						<SummaryPlainBulletList
							entries={block.entries}
							profileLinks={relatedProfileLinks}
							onOpenProfile={onOpenProfile}
						/>
					:	<SummaryOutlineRail
							entries={block.entries}
							profileLinks={relatedProfileLinks}
							onOpenProfile={onOpenProfile}
						/>}
				</div>
			);
		}
		if (block.kind === 'year') {
			return (
				<SummarySectionCard key={`y-${idx}`} label={formatSummaryDateLabel(block.year)} accent>
					<SummaryMarkdown text={block.text} inline />
				</SummarySectionCard>
			);
		}
		if (block.kind === 'citation') {
			return (
				<div key={`c-${idx}`} className='overview-summary-panel__cite'>
					{block.text.replace(/\.\s*$/, '')}
				</div>
			);
		}
		if (block.kind === 'table') {
			const h0 = String(block.headers[0] || '')
				.replace(/\*\*|__|\*|`/g, '')
				.trim();
			const h1 = String(block.headers[1] || '')
				.replace(/\*\*|__|\*|`/g, '')
				.trim();
			const isKeyValueTable =
				/^(?:attribute|field|property|parameter|metric|specification|spec|key|label|item|category|detail|metadata|legend|column|indicator|variable)s?$/i.test(h0) ||
				(block.headers.length === 2 && /^(?:value|values|details?|description|data|info|information|reading|measurement)$/i.test(h1));
			const isGeometricsTable =
				Boolean(opts?.geometricsSection) ||
				/^(?:metric|theme|geology|magnetic|aquifer|minerals?|lidar|wmm)$/i.test(h0) ||
				/^(?:well(?:\s*\/\s*site\s*name)?|site(?:\s*name)?)$/i.test(h0) ||
				/well\s*\/\s*site\s*name/i.test(h0);
			const headerBlob = block.headers.map((h) => String(h || '').replace(/\*\*|__|\*|`/g, '')).join(' ');
			const isLandDeedBatchTable =
				Boolean(opts?.landDeedsSection) ||
				(/instrument/i.test(h0) && /grantor|grantee/i.test(headerBlob) && block.rows.length >= 2);
			return (
				<div
					key={`tbl-${idx}`}
					className={[
						'overview-summary-panel__table-wrap',
						isLandDeedBatchTable ? 'overview-summary-panel__table-wrap--land-deeds' : '',
					]
						.filter(Boolean)
						.join(' ')}>
					<table
						className={[
							'overview-summary-panel__table',
							isGeometricsTable ? 'overview-summary-panel__table--geometrics' : '',
							isLandDeedBatchTable ? 'overview-summary-panel__table--land-deeds' : '',
						]
							.filter(Boolean)
							.join(' ')}>
						{block.headers.some(Boolean) ?
							<thead>
								<tr className='overview-summary-panel__thead-row'>
									{block.headers.map((h, hi) => (
										<th key={hi} className='overview-summary-panel__th'>
											<SummaryMarkdown text={h} inline disableAutoLinks />
										</th>
									))}
								</tr>
							</thead>
						:	null}
						<tbody className='overview-summary-panel__tbody'>
							{block.rows.map((cells, ri) => (
								<tr key={ri}>
									{cells.map((cell, ci) => {
										const isValueCell = ci >= 1;
										const labelCell = String(cells[0] || '');
										const headerForCol = String(block.headers[ci] || '')
											.replace(/\*\*|__|\*|`/g, '')
											.trim();
										const headerIsCoords =
											/^(?:coordinates?|coords?|lat(?:itude)?\s*[,/&]\s*lon(?:gitude)?|lat(?:itude)?)$/i.test(
												headerForCol,
											);
										const headerIsCountyState =
											/^(?:county(?:\s*,?\s*state)?|county\s*\/\s*state|state|location)$/i.test(headerForCol);
										// County/notes cells often stack "place<br>lat, lon" — open coords in maps popup.
										const brParts = String(cell || '')
											.split(/<br\s*\/?>/i)
											.map((p) => p.trim())
											.filter(Boolean);
										const trailingCoords =
											brParts.length >= 2 ? parseCoordinatePairText(brParts[brParts.length - 1]!) : null;
										if (isValueCell && trailingCoords && !textAlreadyHasInlineMapLink(cell)) {
											const above = brParts.slice(0, -1).join('<br>');
											const coordText = brParts[brParts.length - 1]!;
											return (
												<td key={ci} className='overview-summary-panel__td-val'>
													<span className='overview-summary-panel__loc-stack'>
														{above ?
															<span className='overview-summary-panel__loc-text'>
																<SummaryMarkdown text={above} inline />
															</span>
														:	null}
														<span className='overview-summary-panel__loc-with-map'>
															{renderOneMapsAddressLink({
																addressText: coordText,
																className:
																	'overview-summary-panel__maps-link overview-summary-panel__maps-link--address',
															})}
														</span>
													</span>
												</td>
											);
										}
										const labelIsParcelLegal =
												/^(?:legal|plss|parcel|land\s*legal|section(?:\s*\/\s*township\s*\/\s*range)?)$/i.test(
													stripMarkdownInline(labelCell),
												);
											const parcelLegalText = normalizeDeedLegalDescription(String(cell || ''));
											const parcelLooksPlss =
												Boolean(parcelLegalText) &&
												/\b(?:Sec(?:tion)?\s*\d{1,2}|S\d{1,2})\b/i.test(parcelLegalText) &&
												/\bT\d{1,3}[NS]\b/i.test(parcelLegalText) &&
												/\bR\d{1,3}[EW]\b/i.test(parcelLegalText);
											if (isValueCell && labelIsParcelLegal && parcelLooksPlss && !textAlreadyHasInlineMapLink(cell)) {
												const mapQuery =
													landLegalMapsQueryClient(parcelLegalText, null, 'Oklahoma') ||
													`${parcelLegalText}, Oklahoma`;
												const href = `https://www.google.com/maps?q=${encodeURIComponent(mapQuery)}&z=${GOOGLE_MAPS_DEFAULT_ZOOM}`;
												return (
													<td key={ci} className='overview-summary-panel__td-val'>
														<a
															href={href}
															target='_blank'
															rel='noopener noreferrer'
															title={`Google Maps parcel: ${mapQuery}`}
															className='p-summary-tl-deed__parcel'
															onClick={(event) => {
																if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
																event.preventDefault();
																event.stopPropagation();
																openDeedParcelGoogleMapsPopup(mapQuery);
															}}>
															{parcelLegalText}
														</a>
													</td>
												);
											}
											const showMap =
											isValueCell &&
											!textAlreadyHasInlineMapLink(cell) &&
											Boolean(mapsTargetFromRichLocationText(cell)) &&
											(isLocationMapLabel(labelCell) || headerIsCoords || headerIsCountyState);
										return (
											<td key={ci} className={ci === 0 ? 'overview-summary-panel__td-key' : 'overview-summary-panel__td-val'}>
												{showMap ?
													renderLocationMapsLinkedText({ text: cell, inlineMarkdown: true })
												:	<SummaryMarkdown text={cell} inline disableAutoLinks={isKeyValueTable && ci === 0} />}
											</td>
										);
									})}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			);
		}
		if (block.kind === 'grid') {
			const rows = block.rows.filter((row) => {
				const lab = String(row.label || '').trim();
				const val = String(row.value || '').trim();
				if (/^labels$/i.test(lab)) return false;
				if (/^sources?$/i.test(lab) && /^research-drive\//i.test(val)) return false;
				return true;
			});
			if (rows.length === 0) return null;
			return (
				<div key={`g-${idx}`} className='overview-summary-panel__grid'>
					{rows.map((row, ri) => {
						const isCrossRefLabel = /^(?:see(?:\s+also)?|related(?:\s+profiles?)?|linked(?:\s+profiles?)?)$/i.test(String(row.label || '').trim());
						const segments =
							isCrossRefLabel && onOpenProfile && relatedProfileLinks ?
								String(row.value || '')
									.split(/\s*·\s*/)
									.map((seg) => seg.replace(/\.\s*$/, '').trim())
									.filter(Boolean)
									.map((seg) => ({
										seg,
										hit: lookupOutlineProfileLink(seg, relatedProfileLinks),
									}))
							:	null;
						const hasSegmentLink = Boolean(segments?.some((s) => s.hit));
						const showMap =
							isLocationMapLabel(row.label) &&
							!textAlreadyHasInlineMapLink(String(row.value || '')) &&
							Boolean(mapsTargetFromRichLocationText(String(row.value || '')));
						return (
							<SummarySectionCard key={`r-${idx}-${ri}`} label={row.label}>
								{hasSegmentLink && segments && onOpenProfile ?
									<div className='p-outline-dots'>
										{segments.map((item, si) => (
											<span key={`gseg-${si}`} className='p-outline-dots__seg'>
												{si > 0 ?
													<span className='p-outline-dots__sep'>·</span>
												:	null}
												{item.hit ?
													<button
														type='button'
														onClick={() => onOpenProfile(item.hit!.slug || item.hit!.id)}
														title={`Open profile: ${item.hit.name}`}
														className='p-outline-dots__btn'>
														{item.seg}
													</button>
												:	<span>{item.seg}</span>}
											</span>
										))}
									</div>
								: showMap ?
									renderLocationMapsLinkedText({ text: String(row.value || ''), inlineMarkdown: true })
								:	<SummaryMarkdown text={row.value} inline />}
							</SummarySectionCard>
						);
					})}
				</div>
			);
		}
		if (block.kind === 'pre') {
			return (
				<pre key={`pre-${idx}`} className='overview-summary-panel__pre'>
					{block.text}
				</pre>
			);
		}
		if (block.kind === 'disclaimer') {
			return (
				<aside key={`d-${idx}`} className='overview-summary-panel__disclaimer' role='note'>
					<SummaryMarkdown text={block.text} className='summary-md-prose' />
				</aside>
			);
		}
		return <SummaryMarkdown key={`p-${idx}`} text={block.text} className='summary-md-prose' />;
	};

	// Hoist LEXICAL_COLLISION / fence disclaimers to a bottom legal-style container.
	const disclaimerBlocks: SummaryBlock[] = [];
	const hoistDisclaimers = (blocks: SummaryBlock[]): SummaryBlock[] => {
		const kept: SummaryBlock[] = [];
		for (const b of blocks) {
			if (b.kind === 'disclaimer') {
				disclaimerBlocks.push(b);
				continue;
			}
			if (b.kind === 'prose' && SUMMARY_COLLISION_DISCLAIMER_RE.test(String(b.text || '').trim())) {
				disclaimerBlocks.push({ kind: 'disclaimer', text: b.text });
				continue;
			}
			kept.push(b);
		}
		return kept;
	};
	const leadVisible = hoistDisclaimers(leadBlocks);
	const sectionsVisible = sections
		.map((section) => ({
			...section,
			body: hoistDisclaimers(section.body),
		}))
		.sort((a, b) => {
			const au = isUnverifiedDisclaimerSectionTitle(a.heading.text) ? 1 : 0;
			const bu = isUnverifiedDisclaimerSectionTitle(b.heading.text) ? 1 : 0;
			return au - bu;
		});

	return (
		<div className='overview-summary-panel'>
			<div className='overview-summary-panel__stack'>
				{leadVisible.length > 0 ?
					<div className='overview-summary-panel__flow'>
						{leadVisible.map((block, idx) => renderBlock(block, `lead-${idx}`))}
					</div>
				:	null}
				{sectionsVisible.map((section, sIdx) => {
					const title = section.heading.text;
					const geometricsSection = isGeophysicalSectionTitle(title);
					const landDeedsSection = /^land\s*deeds?\b/i.test(String(title || '').trim());
					const addressListSection =
						/^(?:addresses?|parcels?|sites?|properties|street\s+addresses?|owner\s+parcels?|current\s+parcels?|situs\s+list|residential|commercial)\b/i.test(
							String(title || '').trim(),
						);
					const unverifiedSection = isUnverifiedDisclaimerSectionTitle(title);
					// Undated Timeline with no real dates is catalog/address noise — omit the section.
					const undatedTimelineSection =
						headingImpliesOverviewTimeline(title) &&
						section.body.length > 0 &&
						section.body.every(
							(b) => b.kind === 'timeline' && timelineEntriesAllUndated(b.entries),
						);
					if (undatedTimelineSection) return null;
					const bodyNodes = section.body.map((block, bIdx) =>
						renderBlock(block, `s${sIdx}-${bIdx}`, { geometricsSection, landDeedsSection, addressListSection }),
					);
					const sectionClassName = [
							'overview-summary-panel__section',
							geometricsSection ? 'overview-summary-panel__section--geophysical' : '',
							landDeedsSection ? 'overview-summary-panel__section--land-deeds' : '',
							addressListSection ? 'overview-summary-panel__section--address-list' : '',
							unverifiedSection ? 'overview-summary-panel__section--unverified' : '',
						]
							.filter(Boolean)
							.join(' ');
					if (unverifiedSection) {
						const headingText = String(section.heading.text || '')
							.replace(/\*\*/g, '')
							.trim();
						return (
							<details
								key={`sec-${sIdx}`}
								className={sectionClassName}
								role='note'>
								<summary className='overview-summary-panel__unverified-summary'>
									<span className='overview-summary-panel__unverified-summary-inner'>
										<span className='overview-summary-panel__unverified-caret' aria-hidden='true'>
											▸
										</span>
										<span className='overview-summary-panel__unverified-summary-label'>
											{headingText || 'Unverified'}
										</span>
									</span>
								</summary>
								<div className='overview-summary-panel__unverified-body'>{bodyNodes}</div>
							</details>
						);
					}
					return (
						<div key={`sec-${sIdx}`} className={sectionClassName}>
							{renderBlock(section.heading, `sh-${sIdx}`, { geometricsSection, landDeedsSection, addressListSection })}
							{bodyNodes}
						</div>
					);
				})}
				{disclaimerBlocks.length > 0 ?
					<div className='overview-summary-panel__disclaimers'>
						{disclaimerBlocks.map((block, idx) => renderBlock(block, `disc-${idx}`))}
					</div>
				:	null}
			</div>
		</div>
	);
}

function CountryFlags({ codes, size = 'sm' }: { codes?: string[]; size?: 'sm' | 'md' }) {
	if (!codes || codes.length === 0) return null;
	return (
		<span className='p-flags' title={codes.map(getFlagLabel).join(' · ')}>
			{codes.map((code) => {
				const label = getFlagLabel(code);
				return (
					// eslint-disable-next-line @next/next/no-img-element
					<img
						key={code}
						src={`/flags/4x3/${encodeURIComponent(code.toLowerCase())}.svg`}
						alt={label}
						title={label}
						loading='lazy'
						className={`p-flags__img p-flags__img--${size}`}
					/>
				);
			})}
		</span>
	);
}


type ProfileVisualMeta = {
	id: string;
	fileName: string;
	title: string;
	caption?: string;
	kind?: string;
	sourceUrl?: string | null;
	ocrText?: string;
	analysisSummary?: string | null;
};

function readVisualsFromMetadata(metadata: Record<string, unknown>): ProfileVisualMeta[] {
	const raw = metadata?.visuals;
	if (!Array.isArray(raw)) return [];
	const out: ProfileVisualMeta[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object') continue;
		const v = item as Record<string, unknown>;
		const fileName = String(v.fileName || '').trim();
		const id = String(v.id || '').trim();
		if (!fileName || !id) continue;
		out.push({
			id,
			fileName,
			title: String(v.title || fileName),
			caption: v.caption != null ? String(v.caption) : undefined,
			kind: v.kind != null ? String(v.kind) : undefined,
			sourceUrl: v.sourceUrl != null ? String(v.sourceUrl) : null,
			ocrText: v.ocrText != null ? String(v.ocrText) : undefined,
			analysisSummary: v.analysisSummary != null ? String(v.analysisSummary) : null,
		});
	}
	return out;
}

/** Maps / figures / PDF extracts attached to a profile (metadata.visuals). */
function ProfileVisualsGallery({
	profileId,
	profileSlug,
	metadata,
}: {
	profileId: string;
	profileSlug?: string | null;
	metadata: Record<string, unknown>;
}) {
	const visuals = readVisualsFromMetadata(metadata);
	const [activeId, setActiveId] = useState<string | null>(null);
	useEffect(() => {
		setActiveId(visuals[0]?.id || null);
		// Reset when profile or visual set changes.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [profileId, metadata?.visualsUpdatedAt, visuals.length, visuals[0]?.id]);
	// Single image: use Overview corner thumb only — do not show the gallery viewer.
	if (visuals.length <= 1) return null;
	const key = profileSlug || profileId;
	const active = visuals.find((v) => v.id === activeId) || visuals[0];
	const src = `/api/profiles/${encodeURIComponent(key)}/visuals/${encodeURIComponent(active.fileName)}`;
	return (
		<div className='p-visuals'>
			<div className='p-visuals__head'>
				<div className='p-visuals__title'>
					{active.kind === 'map' ?
						'Map / visual'
					: active.kind === 'pdf_extract' ?
						'PDF figure'
					:	'Visual'}
					<span className='p-visuals__sub'>· {active.title}</span>
				</div>
				{active.sourceUrl ?
					<a href={active.sourceUrl} target='_blank' rel='noreferrer' className='p-visuals__src'>
						Source ↗
					</a>
				:	null}
			</div>
			<a href={src} target='_blank' rel='noreferrer' className='p-visuals__stage' title='Open full size'>
				{/* eslint-disable-next-line @next/next/no-img-element */}
				<img src={src} alt={active.title} loading='lazy' className='p-visuals__img' />
			</a>
			{active.caption || active.analysisSummary ?
				<p className='p-visuals__caption'>{active.caption || active.analysisSummary}</p>
			:	null}
			{visuals.length > 1 ?
				<div className='p-visuals__thumbs'>
					{visuals.map((v) => {
						const thumb = `/api/profiles/${encodeURIComponent(key)}/visuals/${encodeURIComponent(v.fileName)}`;
						const on = v.id === active.id;
						return (
							<button
								key={v.id}
								type='button'
								title={v.title}
								onClick={() => setActiveId(v.id)}
								className={`p-visuals__thumb ${on ? 'p-visuals__thumb--active' : ''}`.trim()}>
								{/* eslint-disable-next-line @next/next/no-img-element */}
								<img src={thumb} alt='' className='p-visuals__thumb-img' />
							</button>
						);
					})}
				</div>
			:	null}
		</div>
	);
}


const ALIGNMENT_KINDS: Array<{ value: AlignmentKind | ''; label: string }> = [
	{ value: '', label: 'All kinds' },
	{ value: 'possible_match_name_only', label: 'Name-only match (needs validation)' },
	{ value: 'cross_source_mention', label: 'Cross-source mention' },
	{ value: 'county_filing_match', label: 'County filing match' },
	{ value: 'knowledge_store_match', label: 'Knowledge store match' },
	{ value: 'angle_comparison', label: 'Multi-angle overlap' },
	{ value: 'same_entity_alias', label: 'Alias / name overlap' },
	{ value: 'co_occurrence_time_geo', label: 'Geo-temporal overlap' },
	{ value: 'building_colocation', label: 'Same-building co-location' },
	{ value: 'block_colocation', label: 'Same-block co-location' },
	{ value: 'city_colocation', label: 'Same-city co-location' },
	{ value: 'shared_affiliation', label: 'Shared affiliation' },
	{ value: 'shared_identifier', label: 'Shared ID (CRD/CIK)' },
];

function slugToProfilePath(slug?: string | null): string {
	const raw = String(slug || '').trim();
	if (!raw) return '/profiles';
	const colonIdx = raw.indexOf(':');
	if (colonIdx > 0) {
		const typePart = raw.slice(0, colonIdx);
		const namePart = raw.slice(colonIdx + 1);
		return `/profiles/${encodeURIComponent(typePart)}/${encodeURIComponent(namePart)}`;
	}
	return `/profiles/${encodeURIComponent(raw)}`;
}

function noteToProfilesPath(noteId?: string | null): string {
	const id = String(noteId || '').trim();
	if (!id) return '/profiles';
	return `/profiles/notes/${encodeURIComponent(id)}`;
}

function parseProfilesPathname(pathname: string): {
	view: 'profile' | 'alignments' | 'tree';
	profileSlug: string | null;
	noteId: string | null;
} {
	const clean = String(pathname || '').replace(/^\/+|\/+$/g, '');
	const segments = clean.split('/').filter(Boolean);
	if (segments[0] !== 'profiles' || segments.length <= 1) {
		return { view: 'profile', profileSlug: null, noteId: null };
	}
	const rest = segments.slice(1).map((s) => decodeURIComponent(s));
	if (rest[0] === 'alignments') {
		return { view: 'alignments', profileSlug: null, noteId: null };
	}
	if (rest[0] === 'tree') {
		return { view: 'tree', profileSlug: null, noteId: null };
	}
	if (rest[0] === 'notes') {
		const noteId = rest[1] ? rest.slice(1).join('/') : null;
		return { view: 'profile', profileSlug: null, noteId };
	}
	if (rest.length >= 2) {
		return { view: 'profile', profileSlug: `${rest[0]}:${rest.slice(1).join('-')}`, noteId: null };
	}
	return { view: 'profile', profileSlug: rest[0] || null, noteId: null };
}

export default function ProfilesClient({
	initialProfileSlug,
	initialNoteId,
	initialView,
}: {
	initialProfileSlug?: string;
	initialNoteId?: string;
	initialView?: 'profile' | 'alignments' | 'tree';
} = {}) {
	const [stats, setStats] = useState<ProfileStats | null>(null);
	const [profiles, setProfiles] = useState<Profile[]>([]);
	const [totalProfiles, setTotalProfiles] = useState(0);
	/** Server-list cursor: how many rows already loaded for the current filter scope (infinite scroll). */
	const offsetRef = useRef(0);
	/** Server keyset cursor for the next sidebar page; null falls back to offset paging. */
	const listCursorRef = useRef<string | null>(null);
	/** True while a scroll-triggered append owns the in-flight list fetch — suppresses debounced reload. */
	const pagerFetchRef = useRef(false);
	const SIDEBAR_PAGE = 60;
	const [loadingList, setLoadingList] = useState(false);
	const [loadingMore, setLoadingMore] = useState(false);
	const loadingMoreRef = useRef(false);
	const listExhaustedRef = useRef(false);
	/** Keep already-visible rows when quiet polls refresh the head. */
	const profilesRef = useRef<Profile[]>([]);
	const totalProfilesRef = useRef(0);
	/** Per-filter cache of the scrolled window so tab switches restore without a blank flash. */
	const sidebarCacheRef = useRef<
		Map<string, { profiles: Profile[]; offset: number; total: number; exhausted: boolean }>
	>(new Map());
	const listScopeKeyRef = useRef('');
	/** Start empty on server + first client paint; restore from localStorage after mount (avoids hydration mismatch). */
	const [viewHistory, setViewHistory] = useState<ViewHistoryEntry[]>([]);
	const viewHistoryRef = useRef<ViewHistoryEntry[]>([]);
	const [bookmarkCount, setBookmarkCount] = useState(0);
	const [noteCount, setNoteCount] = useState(0);
	const [notesList, setNotesList] = useState<ResearchNoteRow[]>([]);
	const [selectedNoteId, setSelectedNoteId] = useState<string | null>(initialNoteId || null);
	const [noteBodyCopied, setNoteBodyCopied] = useState(false);
	const [noteEditing, setNoteEditing] = useState(false);
	const [noteTitleDraft, setNoteTitleDraft] = useState('');
	const [noteBodyDraft, setNoteBodyDraft] = useState('');
	const [noteSaving, setNoteSaving] = useState(false);
	const [noteSaveError, setNoteSaveError] = useState<string | null>(null);
	/** Left-rail multi-select (Shift+click range). Ids only — does not change the open profile. */
	const [sidebarMultiIds, setSidebarMultiIds] = useState<string[]>([]);
	const sidebarMultiIdsRef = useRef<string[]>([]);
	sidebarMultiIdsRef.current = sidebarMultiIds;
	const [sidebarRangeAnchorId, setSidebarRangeAnchorId] = useState<string | null>(null);
	const visibleSidebarProfilesRef = useRef<Profile[]>([]);
	const [sidebarListMenu, setSidebarListMenu] = useState<{ x: number; y: number; count: number } | null>(
		null,
	);
	const sidebarListMenuRef = useRef<HTMLDivElement | null>(null);
	const [sidebarListMenuBusy, setSidebarListMenuBusy] = useState(false);

	// Filters
	/** Committed list search term (applied only via Search button / Enter). */
	const [query, setQuery] = useState('');
	/** Draft text in the header search box — does not hit the API until submitted. */
	const [queryDraft, setQueryDraft] = useState('');
	/** False until localStorage search text is restored — avoids wiping stored q on first paint. */
	const [searchQueryReady, setSearchQueryReady] = useState(false);
	const [typeFilter, setTypeFilter] = useState<string>('all');
	/** False until localStorage type tab is restored — avoids SSR/client empty-state text mismatch. */
	const [typeFilterReady, setTypeFilterReady] = useState(false);

	useEffect(() => {
		// Wait until type tab hydrate finishes — otherwise mount (typeFilter=all) wipes initialNoteId.
		if (!typeFilterReady) return;
		if (typeFilter !== NOTES_FILTER) setSelectedNoteId(null);
		setNoteBodyCopied(false);
		setNoteEditing(false);
		setNoteSaveError(null);
	}, [typeFilter, typeFilterReady]);
	useEffect(() => {
		setNoteBodyCopied(false);
		setNoteEditing(false);
		setNoteSaveError(null);
	}, [selectedNoteId]);
	// If URL/selection points at a note not yet in the left list, fetch it so the detail pane + highlight work.
	useEffect(() => {
		if (!selectedNoteId || typeFilter !== NOTES_FILTER) return;
		if (notesList.some((n) => n.id === selectedNoteId)) return;
		let cancelled = false;
		void (async () => {
			try {
				const res = await fetch(`/api/profiles/notes?id=${encodeURIComponent(selectedNoteId)}`, {
					cache: 'no-store',
				});
				const data = await res.json().catch(() => ({}));
				if (cancelled || !res.ok || !data?.ok || !data.note) return;
				const note = data.note as ResearchNoteRow;
				setNotesList((prev) => {
					if (prev.some((n) => n.id === note.id)) return prev;
					return [note, ...prev];
				});
			} catch {
				/* non-fatal */
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [selectedNoteId, typeFilter, notesList]);
	/** Events / narratives list: newest dated first by default. */
	const [historicSort, setHistoricSort] = useState<'default' | 'newest'>('newest');
	const [countryCode, setCountryCode] = useState<string>('');
	const [countryQuery, setCountryQuery] = useState('');
	const [countryMenuOpen, setCountryMenuOpen] = useState(false);
	const [countryOptions, setCountryOptions] = useState<Array<{ code: string; name: string }>>([]);
	const countryBoxRef = useRef<HTMLDivElement | null>(null);
	const [deedsOnly, setDeedsOnly] = useState(false);
	const chromeMenuRef = useRef<HTMLDivElement | null>(null);
	const [offset, setOffset] = useState(0);
	offsetRef.current = offset;
	profilesRef.current = profiles;
	totalProfilesRef.current = totalProfiles;

	// Workspace mode & URL/scroll sync
	const [mainView, setMainView] = useState<'profile' | 'alignments' | 'tree'>(initialView || 'profile');
	const [selectedId, setSelectedId] = useState<string | null>(initialProfileSlug || null);
	const selectedIdRef = useRef<string | null>(initialProfileSlug || null);
	selectedIdRef.current = selectedId;
	const detailSlugRef = useRef<string | null>(null);
	const detailIdRef = useRef<string | null>(null);
	const statsLoadedRef = useRef(false);
	statsLoadedRef.current = Boolean(stats);
	const listAbortRef = useRef<AbortController | null>(null);
	/** Background left-list polls — aborted when a user-facing loadList starts. */
	const quietListAbortRef = useRef<AbortController | null>(null);
	const detailAbortRef = useRef<AbortController | null>(null);
	const timelineAbortRef = useRef<AbortController | null>(null);
	/** CRDs already offered to /api/profiles/finra-sync this session (avoid loops on Redis stubs). */
	const finraHydrateAttemptedRef = useRef<Set<string>>(new Set());
	const [detail, setDetail] = useState<ProfileDetail | null>(null);
	const [loadingDetail, setLoadingDetail] = useState(false);
	const [profileTab, setProfileTab] = useState<'overview' | 'timeline' | 'alignments'>('overview');
	const profileTabRef = useRef(profileTab);
	profileTabRef.current = profileTab;
	// Do not force the profile-type tab on cold load / refresh — keep the stored filter (e.g. All Profiles).
	// In-app jumpToProfile still sets pendingCategorySync when navigating between cards.
	const [pendingCategorySync, setPendingCategorySync] = useState(false);
	const skipNextPushRef = useRef(Boolean(initialProfileSlug));
	/** Home control: after next list load, select the top (most recently updated) row. */
	const preferSelectTopRef = useRef(false);
	/** Bumped on every Home click so loadList re-runs even when filters are already "all". */
	const [homeNonce, setHomeNonce] = useState(0);
	/** Session history index for back/forward enablement (fallback when Navigation API is absent). */
	const histIdxRef = useRef(0);
	const histMaxRef = useRef(0);
	const [histNav, setHistNav] = useState({ back: false, forward: false });
	const urlInitializedRef = useRef(false);
	const selectedRowRef = useRef<HTMLButtonElement | null>(null);
	/** Set when ArrowUp/ArrowDown changes selection so we focus+scroll the new row after paint. */
	const sidebarArrowNavPendingRef = useRef(false);
	const sidebarListRef = useRef<HTMLDivElement | null>(null);
	/**
	 * Keep the selected row's viewport Y stable when the sidebar list mutates above it
	 * (quiet merges, purple hydration pins, pinned detail). Manual scroll re-records the anchor.
	 */
	const sidebarSelectedAnchorRef = useRef<{ id: string; offsetWithinList: number } | null>(null);
	const detailTopRef = useRef<HTMLDivElement | null>(null);
	const detailScrollRef = useRef<HTMLElement | null>(null);
	const tabsStickySentinelRef = useRef<HTMLDivElement | null>(null);
	const [tabsStuck, setTabsStuck] = useState(false);
	const [timelineFocusTitle, setTimelineFocusTitle] = useState<string | null>(null);

	// Timeline state
	const [timeline, setTimeline] = useState<ProfileTimelineResult | null>(null);
	const [loadingTimeline, setLoadingTimeline] = useState(false);
	const [overviewEventLinks, setOverviewEventLinks] = useState<Record<string, OverviewEventLink> | null>(null);
	const [overviewRelatedProfileLinks, setOverviewRelatedProfileLinks] = useState<Record<string, OverviewEventLink> | null>(null);
	const [finraDisclosures, setFinraDisclosures] = useState<ProfileFinraDisclosures | null>(null);
	const [loadingFinraDisclosures, setLoadingFinraDisclosures] = useState(false);
	const [finraDisclosuresError, setFinraDisclosuresError] = useState<string | null>(null);

	// Global alignments triage state
	const [globalAlignments, setGlobalAlignments] = useState<AlignmentCandidate[]>([]);
	const [globalAlignTotal, setGlobalAlignTotal] = useState(0);
	const [alignKindFilter, setAlignKindFilter] = useState<string>('');
	const [alignStatusFilter, setAlignStatusFilter] = useState<string>('proposed');
	/** Optional scope to alignments touching one profile (id or slug). */
	const [alignProfileFilter, setAlignProfileFilter] = useState<string>('');
	/** Match-% board sort: highest first (default) or lowest first. */
	const [alignScoreSort, setAlignScoreSort] = useState<'score_desc' | 'score_asc'>('score_desc');
	const [alignOffset, setAlignOffset] = useState(0);
	const [loadingGlobalAlign, setLoadingGlobalAlign] = useState(false);
	const [bulkAlignBusy, setBulkAlignBusy] = useState(false);
	const [alignJsonCopied, setAlignJsonCopied] = useState(false);
	const [alignJsonBusy, setAlignJsonBusy] = useState(false);
	/** Expand every source-evidence toggle on the current alignments page. */
	const [alignEvidenceOpenAll, setAlignEvidenceOpenAll] = useState(false);
	const ALIGN_PAGE_SIZE = 80;

	// Sync, Enrich & Create states
	const [syncing, setSyncing] = useState(false);
	/**
	 * Durable background Sync Names receipt (sky-blue strip) — shown when
	 * auto/nightly sync flags matches or mistakes. Survives refresh until dismissed.
	 */
	type SyncNamesReceipt = { jobId: string; slug: string; summary: string };
	const SYNC_NAMES_RECEIPT_DISMISS_LS = 'profiles.syncNamesReceiptDismissed.v1';
	const [syncNamesReceipt, setSyncNamesReceipt] = useState<SyncNamesReceipt | null>(null);
	const [researchFillAllStarting, setResearchFillAllStarting] = useState(false);
	const [researchFillAllRunning, setResearchFillAllRunning] = useState(false);
	const [researchFillAllCurrentSlug, setResearchFillAllCurrentSlug] = useState<string | null>(null);
	const [enriching, setEnriching] = useState(false);
	/** Live Hydrate terminal step dedupe / sequencing (shared with web_search + densify). */
	const liveTermSeenRef = useRef<Set<string>>(new Set());
	const liveTermStepRef = useRef(0);
	const liveStartedAtRef = useRef(0);
	/**
	 * Profile id/slug the in-flight single Hydrate POST targets.
	 * Must NOT follow selectedId — navigating away mid-hydrate used to paint the newly
	 * opened card blue / lock it as if it were hydrating.
	 */
	const [enrichingKey, setEnrichingKey] = useState<string | null>(null);
	const enrichingKeyRef = useRef<string | null>(null);
	enrichingKeyRef.current = enrichingKey;
	/** Profile id/slug whose background Hydrate / Timeline job we keep polling after navigate. */
	const [autoResearchWatchKey, setAutoResearchWatchKey] = useState<string | null>(null);
	/** Slugs from OllamaStatusBar "{n} active" (running + Waiting for slot). Blues left-rail for the full set. */
	const [ollamaActiveSlugs, setOllamaActiveSlugs] = useState<string[]>([]);
	/**
	 * Left-card purple highlight + hydration-flow queue:
	 * completed hydrated cards stay purple until clicked. Persisted in localStorage so a
	 * browser refresh keeps them; Hydrate All excludes these slugs on the next start.
	 */
	const HYDRATED_UNREAD_LS = 'profiles.hydratedUnread.v1';
	type HydratedUnreadStore = { keys: string[]; cards: Profile[] };
	const readHydratedUnreadStore = (): HydratedUnreadStore => {
		if (typeof window === 'undefined') return { keys: [], cards: [] };
		try {
			const raw = window.localStorage.getItem(HYDRATED_UNREAD_LS);
			if (!raw) return { keys: [], cards: [] };
			const parsed = JSON.parse(raw) as HydratedUnreadStore;
			const keys = Array.isArray(parsed?.keys)
				? [...new Set(parsed.keys.map((k) => String(k || '').trim()).filter(Boolean))]
				: [];
			const cards = Array.isArray(parsed?.cards)
				? parsed.cards.filter((c) => c && typeof c === 'object' && c.id && c.slug)
				: [];
			return { keys, cards };
		} catch {
			return { keys: [], cards: [] };
		}
	};
	const writeHydratedUnreadStore = (keys: Set<string> | string[], cards: Profile[]) => {
		if (typeof window === 'undefined') return;
		try {
			const keyList = [...(keys instanceof Set ? keys : new Set(keys))];
			const keySet = new Set(keyList);
			const keptCards = cards.filter((c) => keySet.has(c.id) || keySet.has(c.slug)).slice(0, 80);
			window.localStorage.setItem(
				HYDRATED_UNREAD_LS,
				JSON.stringify({ keys: keyList, cards: keptCards } satisfies HydratedUnreadStore),
			);
		} catch {
			/* quota / private mode — non-fatal */
		}
	};
	/** Empty until mount restore — reading localStorage in useState caused SSR empty sidebar vs client purple rows. */
	const [hydratedUnreadKeys, setHydratedUnreadKeys] = useState<Set<string>>(() => new Set());
	const [hydrationFinishedProfiles, setHydrationFinishedProfiles] = useState<Profile[]>([]);
	const hydratedUnreadKeysRef = useRef(hydratedUnreadKeys);
	const hydrationFinishedProfilesRef = useRef(hydrationFinishedProfiles);
	hydratedUnreadKeysRef.current = hydratedUnreadKeys;
	hydrationFinishedProfilesRef.current = hydrationFinishedProfiles;
	const inHydrationFlowRef = useRef(false);
	const fetchHydrationFinishedCard = useCallback(
		async (key: string, opts?: { bumpToTop?: boolean }) => {
			const idOrSlug = String(key || '').trim();
			if (!idOrSlug) return;
			try {
				const res = await fetch(`/api/profiles/${encodeURIComponent(idOrSlug)}`, { cache: 'no-store' });
				const data = await res.json().catch(() => null);
				if (!res.ok || !data?.ok || !data.profile) return;
				const p = data.profile as ProfileDetail['profile'];
				const idents = Array.isArray(data.identifiers) ? data.identifiers : [];
				const locs = Array.isArray(data.locations) ? data.locations : [];
				const finraCrd = resolveProfileFinraCrd(p.profileType, p.metadata, idents);
				const bestLoc =
					locs.find((l: { role?: string }) => l.role === 'hq' || l.role === 'residence') || locs[0] || null;
				const primaryLocation =
					formatSidebarLocationLabel(bestLoc) || formatSidebarLocationLabel(p.primaryLocation);
				const card: Profile = {
					id: p.id,
					slug: p.slug,
					profileType: p.profileType,
					name: p.name,
					normalizedName: p.normalizedName,
					status: p.status,
					summary: String(p.summary || ''),
					startDate: p.startDate,
					endDate: p.endDate,
					metadata: (p.metadata || {}) as Record<string, unknown>,
					createdAt: p.createdAt,
					updatedAt: p.updatedAt,
					primaryLocation: primaryLocation ? String(primaryLocation) : null,
					countryCodes: p.countryCodes,
					alternateNames: p.alternateNames,
					finraCrd: finraCrd || null,
				};
				const bumpToTop = opts?.bumpToTop === true;
				setHydrationFinishedProfiles((prev) => {
					const filtered = prev.filter((x) => x.id !== card.id && x.slug !== card.slug);
					// Milestone / hydrate completion: always top. Prefetch for blue working: keep order if already pinned.
					const next =
						bumpToTop || filtered.length === prev.length
							? [card, ...filtered]
							: prev.map((x) => (x.id === card.id || x.slug === card.slug ? card : x));
					writeHydratedUnreadStore(hydratedUnreadKeysRef.current, next);
					return next;
				});
			} catch {
				/* non-fatal */
			}
		},
		[],
	);
	const markHydratedUnread = useCallback(
		(keys: Array<string | null | undefined>) => {
			const add = [...new Set(keys.map((k) => String(k || '').trim()).filter(Boolean))];
			if (!add.length) return;
			// Only fetch/bump keys that are newly unread — reload must not re-animate the stack.
			const prev = hydratedUnreadKeysRef.current;
			const fresh = add.filter((k) => !prev.has(k));
			if (!fresh.length) return;
			setHydratedUnreadKeys(() => {
				const next = new Set(prev);
				for (const k of fresh) next.add(k);
				writeHydratedUnreadStore(next, hydrationFinishedProfilesRef.current);
				hydratedUnreadKeysRef.current = next;
				return next;
			});
			for (const k of fresh) void fetchHydrationFinishedCard(k, { bumpToTop: true });
		},
		[fetchHydrationFinishedCard],
	);
	const clearHydratedUnread = useCallback((keys: Array<string | null | undefined>) => {
		const drop = keys.map((k) => String(k || '').trim()).filter(Boolean);
		if (!drop.length) return;
		const dropSet = new Set(drop);
		const prevKeys = hydratedUnreadKeysRef.current;
		const prevCards = hydrationFinishedProfilesRef.current;
		const nextKeys = new Set(prevKeys);
		let keysChanged = false;
		for (const k of drop) {
			if (nextKeys.delete(k)) keysChanged = true;
		}
		const nextCards = prevCards.filter((p) => !dropSet.has(p.id) && !dropSet.has(p.slug));
		const cardsChanged = nextCards.length !== prevCards.length;
		if (!keysChanged && !cardsChanged) return;
		if (keysChanged) setHydratedUnreadKeys(nextKeys);
		if (cardsChanged) setHydrationFinishedProfiles(nextCards);
		writeHydratedUnreadStore(nextKeys, nextCards);
	}, []);

	/** Clear purple unread styling only — never reorder / remove hydration-finished pin cards on select. */
	const clearPurpleUnreadStyleOnly = useCallback((profile: Profile) => {
		const drop = [profile.id, profile.slug].map((k) => String(k || '').trim()).filter(Boolean);
		if (!drop.length) return;
		const prevKeys = hydratedUnreadKeysRef.current;
		const nextKeys = new Set(prevKeys);
		let keysChanged = false;
		for (const k of drop) {
			if (nextKeys.delete(k)) keysChanged = true;
		}
		if (keysChanged) {
			hydratedUnreadKeysRef.current = nextKeys;
			setHydratedUnreadKeys(nextKeys);
			// Keep hydrationFinishedProfiles order untouched; LS still stores current pin cards.
			writeHydratedUnreadStore(nextKeys, hydrationFinishedProfilesRef.current);
		}
		// Always clear server-side leftRailUnreadAt/Source so refresh/CRD poll cannot re-purple.
		void fetch('/api/profiles/left-rail-unread', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ clear: true, keys: drop }),
		}).catch(() => undefined);
	}, []);
	const prevFillAllSlugRef = useRef<string | null>(null);
	const wasInHydrationFlowRef = useRef(false);
	/**
	 * Dashboard knob PROFILES_FOCUS_ON_ENRICH_COMPLETE (default on).
	 * When Hydrate / auto-research finishes, jump to that profile if you navigated away.
	 */
	const [focusOnEnrichComplete, setFocusOnEnrichComplete] = useState(true);
	const focusOnEnrichCompleteRef = useRef(true);
	/** After strip Stop, hold focus-jumps until explicit Hydrate / enrich. */
	const researchStopHoldRef = useRef(false);
	const [lastEnrichReport, setLastEnrichReport] = useState<EnrichProfileReport | null>(null);
	const [banner, setBanner] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [duplicateConflict, setDuplicateConflict] = useState<{
		mode: 'create' | 'edit' | 'category';
		message: string;
		existingProfile: {
			id: string;
			slug: string;
			name: string;
			profileType: ProfileType;
			primaryLocation?: string | null;
		};
		pendingCategoryType?: ProfileType;
	} | null>(null);
	const [showCreate, setShowCreate] = useState(false);
	const [showChromeMenu, setShowChromeMenu] = useState(false);
	const [newType, setNewType] = useState<ProfileType>('historic_event');
	const [newName, setNewName] = useState('');
	const [newSummary, setNewSummary] = useState('');
	const [newAliases, setNewAliases] = useState('');
	const [newLocation, setNewLocation] = useState('');
	const [newStartDate, setNewStartDate] = useState('');
	const [newEndDate, setNewEndDate] = useState('');
	const [newEmployer, setNewEmployer] = useState('');
	const [newEmployerCategory, setNewEmployerCategory] = useState<ProfileType>('firm');
	const [newEmployerRole, setNewEmployerRole] = useState('');
	const [creating, setCreating] = useState(false);
	const [profileEditing, setProfileEditing] = useState(false);
	const profileEditingRef = useRef(false);
	profileEditingRef.current = profileEditing;
	/** Background worker updated the open profile while Edit was open / hydration locked. */
	const [remoteUpdateAvailable, setRemoteUpdateAvailable] = useState(false);
	const [profileEventsSseConnected, setProfileEventsSseConnected] = useState(false);
	const [detailBookmarked, setDetailBookmarked] = useState(false);
	const [bookmarkBusy, setBookmarkBusy] = useState(false);
	const [bookmarkFlashed, setBookmarkFlashed] = useState(false);
	/** Profile ids currently bookmarked — drives left-rail gold corner. */
	const [bookmarkedIds, setBookmarkedIds] = useState<Set<string>>(() => new Set());
	const refreshBookmarkedIds = useCallback(async () => {
		try {
			const res = await fetch('/api/profiles/bookmarks?idsOnly=1', { cache: 'no-store' });
			const data = await res.json().catch(() => ({}));
			if (!res.ok || !data?.ok || !Array.isArray(data.ids)) return;
			setBookmarkedIds(new Set(data.ids.map((id: unknown) => String(id || '').trim()).filter(Boolean)));
		} catch {
			/* non-fatal */
		}
	}, []);
	const [profileDossierCopied, setProfileDossierCopied] = useState(false);
	const [profilePrintBusy, setProfilePrintBusy] = useState(false);
	const [typeDraft, setTypeDraft] = useState<ProfileType>('firm');
	const [savingCategory, setSavingCategory] = useState(false);
	const [lifeStartDraft, setLifeStartDraft] = useState('');
	const [lifeEndDraft, setLifeEndDraft] = useState('');
	const [nameDraft, setNameDraft] = useState('');
	const [countryFlagCodesDraft, setCountryFlagCodesDraft] = useState<string[]>([]);
	const [altNamesDraft, setAltNamesDraft] = useState('');
	const [summaryDraft, setSummaryDraft] = useState('');
	const [savingCore, setSavingCore] = useState(false);
	const savingCoreRef = useRef(false);
	savingCoreRef.current = savingCore;
	const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
	const [deleteConfirmName, setDeleteConfirmName] = useState('');
	const [deletingProfile, setDeletingProfile] = useState(false);
	const [aliasRowsDraft, setAliasRowsDraft] = useState<
		Array<{
			key: string;
			id: string | null;
			alias: string;
			aliasKind: AliasKind;
			deleted: boolean;
		}>
	>([]);
	const [locationRowsDraft, setLocationRowsDraft] = useState<
		Array<{
			key: string;
			id: string | null;
			raw: string;
			role: LocationRole;
			confirmed: boolean;
			deleted: boolean;
		}>
	>([]);
	const [pendingDeleteIdentIds, setPendingDeleteIdentIds] = useState<string[]>([]);
	const [pendingNewIdents, setPendingNewIdents] = useState<Array<{ key: string; scheme: string; value: string }>>([]);

	// Manual timeline observation form
	const [obsDate, setObsDate] = useState('');
	const [obsTitle, setObsTitle] = useState('');
	const [obsSummary, setObsSummary] = useState('');
	const [obsAngle, setObsAngle] = useState('general');
	const [obsGeo, setObsGeo] = useState('');
	const [obsUrl, setObsUrl] = useState('');
	const [savingObs, setSavingObs] = useState(false);

	// Manual alias, location, and employment forms
	const [aliasDraft, setAliasDraft] = useState('');
	const [aliasKindDraft, setAliasKindDraft] = useState<AliasKind>('other_name');
	const [editingAliasId, setEditingAliasId] = useState<string | null>(null);
	const [editAliasText, setEditAliasText] = useState('');
	const [editAliasKind, setEditAliasKind] = useState<AliasKind>('name');
	const [savingAlias, setSavingAlias] = useState(false);
	const [identSchemeDraft, setIdentSchemeDraft] = useState('ticker');
	const [identValueDraft, setIdentValueDraft] = useState('');
	const [savingIdent, setSavingIdent] = useState(false);
	const [locationDraft, setLocationDraft] = useState('');
	const [locationRoleDraft, setLocationRoleDraft] = useState<LocationRole>('residence');
	const [locationConfirmDraft, setLocationConfirmDraft] = useState(false);
	const [editingLocationId, setEditingLocationId] = useState<string | null>(null);
	const [editLocationRaw, setEditLocationRaw] = useState('');
	const [editLocationRole, setEditLocationRole] = useState<LocationRole>('associated');
	const [editLocationConfirmed, setEditLocationConfirmed] = useState(false);
	const [savingLocation, setSavingLocation] = useState(false);
	const [savingAlignmentId, setSavingAlignmentId] = useState<string | null>(null);
	const [empOrgName, setEmpOrgName] = useState('');
	const [empOrgCategory, setEmpOrgCategory] = useState<ProfileType>('firm');
	const [empRole, setEmpRole] = useState('');
	const [empStart, setEmpStart] = useState('');
	const [empEnd, setEmpEnd] = useState('');
	const [empLocation, setEmpLocation] = useState('');
	const [savingEmp, setSavingEmp] = useState(false);
	const [connStatusFilter, setConnStatusFilter] = useState<'all' | 'current' | 'old'>('all');
	/** Direct/litigation/governance vs directory mentions — default Direct to keep noise below the fold. */
	const [connKindFilter, setConnKindFilter] = useState<'direct' | 'all' | 'mentions'>('all');
	/** Nearby list: hide already-linked peers by default so + Link stays useful. */
	const [nearbyShowFilter, setNearbyShowFilter] = useState<'unlinked' | 'all'>('unlinked');
	const [disabledFinraOpen, setDisabledFinraOpen] = useState(false);
	/** Former / ended C-Suite fold — closed by default. */
	const [formerCSuiteOpen, setFormerCSuiteOpen] = useState(false);
	/** All other Connected previous/old rows — closed by default at bottom. */
	const [previousConnectedOpen, setPreviousConnectedOpen] = useState(false);
	const [hydratingDates, setHydratingDates] = useState(false);
	const [hydratingDirectOwners, setHydratingDirectOwners] = useState(false);
	const [hydratingValuations, setHydratingValuations] = useState(false);
	/** Connected-profile drafts while Edit is open (relation/role/dates/note + pending remove). */
	const [connLinkDrafts, setConnLinkDrafts] = useState<
		Array<{
			id: string;
			relationType: ProfileRelationType;
			roleLabel: string;
			startDate: string;
			endDate: string;
			evidenceNote: string;
			deleted: boolean;
			origRelationType: ProfileRelationType;
			origRoleLabel: string;
			origStartDate: string;
			origEndDate: string;
			origEvidenceNote: string;
		}>
	>([]);
	const [connSearch, setConnSearch] = useState('');
	const [connHits, setConnHits] = useState<ConnSearchHit[]>([]);
	const [connPeer, setConnPeer] = useState<ConnSearchHit | null>(null);
	const [connRelation, setConnRelation] = useState<ProfileRelationType>('affiliated_with');
	const [connRole, setConnRole] = useState('');
	const [connStart, setConnStart] = useState('');
	const [connEnd, setConnEnd] = useState('');
	const [connNote, setConnNote] = useState('');
	const [savingConn, setSavingConn] = useState(false);
	const [connSearchOpen, setConnSearchOpen] = useState(false);
	const [mergePanelOpen, setMergePanelOpen] = useState(false);
	const [mergeSearch, setMergeSearch] = useState('');
	const [mergeHits, setMergeHits] = useState<Array<ConnSearchHit & { primaryLocation?: string | null }>>([]);
	const [mergeTarget, setMergeTarget] = useState<(ConnSearchHit & { primaryLocation?: string | null }) | null>(null);
	const [mergeSearchOpen, setMergeSearchOpen] = useState(false);
	const [mergeDirection, setMergeDirection] = useState<'absorb_into_current' | 'merge_current_into_target'>('absorb_into_current');
	const [mergeForce, setMergeForce] = useState(false);
	const [mergeConflictWarning, setMergeConflictWarning] = useState<string | null>(null);
	const [mergingProfiles, setMergingProfiles] = useState(false);
	const [nearbyData, setNearbyData] = useState<{
		sourceLocations: string[];
		counts: { sameBuilding: number; nearby: number };
		sameBuildingItems: Array<{
			profileId: string;
			slug: string;
			name: string;
			profileType: ProfileType;
			startDate?: string | null;
			endDate?: string | null;
			status?: string | null;
			countryCodes: string[];
			address: string;
			matchedSourceAddress: string;
			proximity: 'same_building' | 'linked_nearby' | 'same_street' | 'same_zip' | 'nearby_coords' | 'same_city';
			proximityLabel: string;
			suiteToken: string | null;
			distanceMiles: number | null;
			alreadyConnected: boolean;
			linkId?: string | null;
			linkRoleLabel?: string | null;
		}>;
		nearbyItems: Array<{
			profileId: string;
			slug: string;
			name: string;
			profileType: ProfileType;
			startDate?: string | null;
			endDate?: string | null;
			status?: string | null;
			countryCodes: string[];
			address: string;
			matchedSourceAddress: string;
			proximity: 'same_building' | 'linked_nearby' | 'same_street' | 'same_zip' | 'nearby_coords' | 'same_city';
			proximityLabel: string;
			suiteToken: string | null;
			distanceMiles: number | null;
			alreadyConnected: boolean;
			linkId?: string | null;
			linkRoleLabel?: string | null;
		}>;
	} | null>(null);
	const [linkingNearbyId, setLinkingNearbyId] = useState<string | null>(null);
	const [legalDocsReport, setLegalDocsReport] = useState<{
		sources: Record<string, { status: string; recordsFound: number; docsDownloaded: number; docsOcrd: number; note?: string }>;
		cfpbSummary: {
			totalMatching: number;
			byState: Record<string, number>;
			topIssues: Array<{ issue: string; count: number }>;
			narrativesFound: number;
		} | null;
		documents: Array<{
			id: string;
			source: 'cfpb' | 'govinfo' | 'oscn' | 'courtlistener';
			title: string;
			courtOrSource: string;
			caseOrRecordId: string;
			dateIssued: string | null;
			jurisdiction: string;
			sourceUrl: string;
			pdfPath: string | null;
			extractionMethod: string;
			ocrModel: string | null;
			textChars: number;
			textExcerpt: string;
			edges: Array<{ targetEntity: string; edgeType: string }>;
			matchedVia?: string | null;
		}>;
		edges: Array<{
			sourceFirm: string;
			targetEntity: string;
			targetType: string;
			edgeType: string;
			jurisdiction: string;
			courtOrSource: string;
			caseOrRecordId?: string;
			evidenceSummary: string;
		}>;
	} | null>(null);
	const [fetchingLegalDocs, setFetchingLegalDocs] = useState(false);
	const [expandedOcrDocId, setExpandedOcrDocId] = useState<string | null>(null);
	const [ocrDocTextById, setOcrDocTextById] = useState<Record<string, string>>({});
	const [loadingOcrDocId, setLoadingOcrDocId] = useState<string | null>(null);
	const [ocrTextCopiedId, setOcrTextCopiedId] = useState<string | null>(null);

	const refreshHistNav = useCallback(() => {
		if (typeof window === 'undefined') return;
		const nav = (window as Window & { navigation?: { canGoBack?: boolean; canGoForward?: boolean } }).navigation;
		const next =
			nav && typeof nav.canGoBack === 'boolean' && typeof nav.canGoForward === 'boolean'
				? { back: Boolean(nav.canGoBack), forward: Boolean(nav.canGoForward) }
				: { back: histIdxRef.current > 0, forward: histIdxRef.current < histMaxRef.current };
		setHistNav((prev) => (prev.back === next.back && prev.forward === next.forward ? prev : next));
	}, []);

	const syncUrl = useCallback((next: { profile?: string | null; note?: string | null; view?: 'profile' | 'alignments' | 'tree' }, mode: 'push' | 'replace' = 'push') => {
		if (typeof window === 'undefined') return;
		const nextHref =
			next.view === 'alignments' ? '/profiles/alignments'
			: next.view === 'tree' ? '/profiles/tree'
			: next.note ? noteToProfilesPath(next.note)
			: next.profile ? slugToProfilePath(next.profile)
			: '/profiles';
		const curHref = `${window.location.pathname}${window.location.search}`;
		if (nextHref === curHref) return;
		const prevState =
			window.history.state && typeof window.history.state === 'object' ?
				(window.history.state as Record<string, unknown>)
			:	{};
		const curIdx =
			typeof prevState.artHist === 'number' ? prevState.artHist : histIdxRef.current;
		if (mode === 'replace') {
			window.history.replaceState({ ...prevState, artHist: curIdx }, '', nextHref);
		} else {
			const nextIdx = curIdx + 1;
			window.history.pushState({ ...prevState, artHist: nextIdx }, '', nextHref);
			histIdxRef.current = nextIdx;
			histMaxRef.current = nextIdx;
		}
		refreshHistNav();
	}, [refreshHistNav]);

	// Leaving Notes tab: drop /profiles/notes/<id> from the URL (after type tab hydrate).
	useEffect(() => {
		if (!typeFilterReady) return;
		if (typeFilter === NOTES_FILTER) return;
		if (typeof window === 'undefined') return;
		if (parseProfilesPathname(window.location.pathname).noteId) {
			syncUrl({ note: null, profile: selectedId, view: 'profile' }, 'replace');
		}
	}, [typeFilter, typeFilterReady, syncUrl, selectedId]);

	// Initialize from path (/profiles/<type>/<slug>, /profiles/alignments, /profiles/tree) & support browser Back/Forward
	useEffect(() => {
		if (typeof window === 'undefined') return;
		const applyFromLocation = () => {
			const parsed = parseProfilesPathname(window.location.pathname);
			skipNextPushRef.current = true;
			const st =
				window.history.state && typeof window.history.state === 'object' ?
					(window.history.state as Record<string, unknown>)
				:	{};
			if (typeof st.artHist === 'number') {
				histIdxRef.current = st.artHist;
			}
			refreshHistNav();
			if (parsed.view === 'alignments') {
				setMainView('alignments');
				setSelectedNoteId(null);
			} else if (parsed.view === 'tree') {
				setMainView('tree');
				setSelectedNoteId(null);
			} else {
				setMainView('profile');
				if (parsed.noteId) {
					setTypeFilter(NOTES_FILTER);
					setSelectedNoteId(parsed.noteId);
					setSelectedId(null);
					setDetail(null);
				} else if (parsed.profileSlug) {
					// Keep the current type tab (All Profiles, People, …) across refresh / back-forward.
					setSelectedNoteId(null);
					setSelectedId(parsed.profileSlug);
				} else {
					setSelectedId(null);
					// Keep selectedNoteId when staying on /profiles with Notes tab (localStorage).
				}
			}
		};
		if (!urlInitializedRef.current) {
			urlInitializedRef.current = true;
			const st0 =
				window.history.state && typeof window.history.state === 'object' ?
					(window.history.state as Record<string, unknown>)
				:	{};
			if (typeof st0.artHist !== 'number') {
				window.history.replaceState({ ...st0, artHist: 0 }, '', window.location.href);
				histIdxRef.current = 0;
				histMaxRef.current = 0;
			} else {
				histIdxRef.current = st0.artHist;
				histMaxRef.current = Math.max(histMaxRef.current, st0.artHist);
			}
			applyFromLocation();
			refreshHistNav();
		}
		const onPop = () => applyFromLocation();
		window.addEventListener('popstate', onPop);
		let active = true;
		const nav = (window as Window & { navigation?: EventTarget }).navigation;
		const onNavChange = () => {
			queueMicrotask(() => {
				if (active) refreshHistNav();
			});
		};
		nav?.addEventListener?.('currententrychange', onNavChange);
		return () => {
			active = false;
			window.removeEventListener('popstate', onPop);
			nav?.removeEventListener?.('currententrychange', onNavChange);
		};
	}, [refreshHistNav]);


	const sidebarScopeKey = useCallback(
		() => `${typeFilter}\0${query}\0${countryCode}\0${deedsOnly ? '1' : '0'}\0${historicSort}`,
		[typeFilter, query, countryCode, deedsOnly, historicSort],
	);

	const mergeSidebarHead = useCallback((head: Profile[], prev: Profile[]) => {
		if (!prev.length) return head;
		const headIds = new Set(head.map((p) => p.id));
		const rest = prev.filter((p) => !headIds.has(p.id));
		return [...head, ...rest];
	}, []);

	const appendSidebarUnique = useCallback((prev: Profile[], more: Profile[]) => {
		if (!more.length) return prev;
		const seen = new Set(prev.map((p) => p.id));
		const out = prev.slice();
		for (const p of more) {
			if (seen.has(p.id)) continue;
			seen.add(p.id);
			out.push(p);
		}
		return out;
	}, []);

	const loadList = useCallback(
		async (opts?: { resetOffset?: boolean; quiet?: boolean; offsetOverride?: number; append?: boolean }) => {
			const quiet = Boolean(opts?.quiet);
			const append = Boolean(opts?.append) && !quiet;
			const controller = new AbortController();
			if (quiet) {
				// Skip while a user-facing list load is in flight.
				if (listAbortRef.current) return;
				quietListAbortRef.current?.abort();
				quietListAbortRef.current = controller;
			} else if (append) {
				if (loadingMoreRef.current || listExhaustedRef.current) return;
				loadingMoreRef.current = true;
				setLoadingMore(true);
				pagerFetchRef.current = true;
				listAbortRef.current?.abort();
				quietListAbortRef.current?.abort();
				listAbortRef.current = controller;
			} else {
				listAbortRef.current?.abort();
				quietListAbortRef.current?.abort();
				listAbortRef.current = controller;
				setLoadingList(true);
				setError(null);
			}
			/** True only while this call still owns the list — blocks aborted fetches from overwriting a newer page. */
			const listStillCurrent = () =>
				!controller.signal.aborted &&
				(quiet ? quietListAbortRef.current === controller : listAbortRef.current === controller);
			try {
				const scopeKey = sidebarScopeKey();
				const scopeChanged = !append && !quiet && listScopeKeyRef.current !== scopeKey;
				const shouldResetOffset = Boolean(opts?.resetOffset) || scopeChanged;
				// Persist the scrolled window for the previous scope before replacing.
				if (!quiet && !append && listScopeKeyRef.current && listScopeKeyRef.current !== scopeKey) {
					sidebarCacheRef.current.set(listScopeKeyRef.current, {
						profiles: profilesRef.current,
						offset: offsetRef.current,
						total: totalProfilesRef.current,
						exhausted: listExhaustedRef.current,
					});
				}
				const effectiveOffset = append
					? offsetRef.current
					: shouldResetOffset
						? 0
						: typeof opts?.offsetOverride === 'number'
							? Math.max(0, opts.offsetOverride)
							: offsetRef.current;
				let preferCacheMerge = false;
				if (!quiet && !append) {
					const cached = sidebarCacheRef.current.get(scopeKey);
					if (
						typeFilter !== NOTES_FILTER &&
						cached &&
						cached.profiles.length &&
						listScopeKeyRef.current !== scopeKey
					) {
						setProfiles(cached.profiles);
						setTotalProfiles(cached.total);
						offsetRef.current = cached.offset;
						setOffset(cached.offset);
						listExhaustedRef.current = cached.exhausted;
						preferCacheMerge = true; // keep scrolled rows; only refresh the head from API
					}
					listScopeKeyRef.current = scopeKey;
				}
				if (shouldResetOffset && offsetRef.current !== 0 && !append) {
					offsetRef.current = 0;
					setOffset(0);
					listExhaustedRef.current = false;
				}
				if (typeFilter === NOTES_FILTER) {
					const params = new URLSearchParams();
					if (query.trim()) params.set('q', query.trim());
					params.set('limit', String(SIDEBAR_PAGE));
					params.set('offset', String(quiet ? 0 : effectiveOffset));
					const res = await fetch(`/api/profiles/notes?${params.toString()}`, {
						cache: 'no-store',
						signal: controller.signal,
					});
					const data = await res.json().catch(() => ({}));
					if (!res.ok || !data?.ok) throw new Error(data?.error || `Notes failed (${res.status})`);
					if (!listStillCurrent()) return;
					const apiNotes: ResearchNoteRow[] = Array.isArray(data.notes)
						? data.notes.map((n: Record<string, unknown>) => ({
								id: String(n.id || ''),
								title: String(n.title || ''),
								body: String(n.body || ''),
								createdAt: n.createdAt != null ? String(n.createdAt) : undefined,
								updatedAt: n.updatedAt != null ? String(n.updatedAt) : undefined,
								source: n.source != null ? String(n.source) : undefined,
						  }))
						: [];
					const total = Number(data.total || 0);
					setNoteCount(total);
					setTotalProfiles(total);
					setProfiles([]);
					if (quiet) {
						setNotesList(apiNotes);
					} else if (append) {
						setNotesList((prev) => {
							const seen = new Set(prev.map((n) => n.id));
							const out = prev.slice();
							for (const n of apiNotes) {
								if (seen.has(n.id)) continue;
								seen.add(n.id);
								out.push(n);
							}
							return out;
						});
						offsetRef.current = effectiveOffset + apiNotes.length;
						setOffset(offsetRef.current);
						listExhaustedRef.current = apiNotes.length < SIDEBAR_PAGE || offsetRef.current >= total;
					} else {
						setNotesList(apiNotes);
						offsetRef.current = apiNotes.length;
						setOffset(apiNotes.length);
						listExhaustedRef.current = apiNotes.length < SIDEBAR_PAGE || apiNotes.length >= total;
					}
					if (!statsLoadedRef.current) {
						try {
							const statsRes = await fetch('/api/profiles?statsOnly=1', {
								cache: 'no-store',
								signal: controller.signal,
							});
							const statsData = await statsRes.json();
							if (listStillCurrent() && statsRes.ok && statsData?.ok && statsData.stats) {
								setStats(statsData.stats as ProfileStats);
							}
						} catch {
							/* non-fatal */
						}
					}
					return;
				}
				if (typeFilter === BOOKMARKS_FILTER) {
					const params = new URLSearchParams();
					if (query.trim()) params.set('q', query.trim());
					params.set('limit', String(SIDEBAR_PAGE));
					params.set('offset', String(quiet ? 0 : effectiveOffset));
					const res = await fetch(`/api/profiles/bookmarks?${params.toString()}`, {
						cache: 'no-store',
						signal: controller.signal,
					});
					const data = await res.json().catch(() => ({}));
					if (!res.ok || !data?.ok) throw new Error(data?.error || `Bookmarks failed (${res.status})`);
					if (!listStillCurrent()) return;
					const apiList: Profile[] = Array.isArray(data.profiles) ? data.profiles : [];
					const total = Number(data.total || 0);
					setTotalProfiles(total);
					setBookmarkCount(total);
					if (quiet) {
						setProfiles((prev) => mergeSidebarHead(apiList, prev));
					} else if (append) {
						setProfiles((prev) => appendSidebarUnique(prev, apiList));
						offsetRef.current = effectiveOffset + apiList.length;
						setOffset(offsetRef.current);
						listExhaustedRef.current = apiList.length < SIDEBAR_PAGE || offsetRef.current >= total;
					} else if (preferCacheMerge && !deedsOnly && !countryCode && !query.trim()) {
						setProfiles((prev) => mergeSidebarHead(apiList, prev));
					} else {
						setProfiles(apiList);
						offsetRef.current = apiList.length;
						setOffset(apiList.length);
						listExhaustedRef.current = apiList.length < SIDEBAR_PAGE || apiList.length >= total;
					}
					if (!statsLoadedRef.current) {
						try {
							const statsRes = await fetch('/api/profiles?statsOnly=1', {
								cache: 'no-store',
								signal: controller.signal,
							});
							const statsData = await statsRes.json();
							if (listStillCurrent() && statsRes.ok && statsData?.ok && statsData.stats) {
								setStats(statsData.stats as ProfileStats);
							}
						} catch {
							/* non-fatal */
						}
					}
					return;
				}
				// History tab: page the browser viewing-history list (not the full corpus).
				if (typeFilter === HISTORY_FILTER) {
					const PAGE = SIDEBAR_PAGE;
					const entries = filterViewHistoryEntries(viewHistoryRef.current, query, countryCode);
					const page = entries
						.slice(0, quiet ? Math.max(profilesRef.current.length || PAGE, PAGE) : PAGE)
						.map((e) => historyEntryToProfile(e));
					if (!listStillCurrent()) return;
					if (append) {
						const more = entries.slice(effectiveOffset, effectiveOffset + PAGE).map((e) => historyEntryToProfile(e));
						setProfiles((prev) => appendSidebarUnique(prev, more));
						offsetRef.current = Math.min(entries.length, effectiveOffset + more.length);
						setOffset(offsetRef.current);
						listExhaustedRef.current = offsetRef.current >= entries.length;
					} else if (quiet) {
						setProfiles(page);
					} else {
						setProfiles(page);
						offsetRef.current = page.length;
						setOffset(page.length);
						listExhaustedRef.current = page.length >= entries.length;
					}
					setTotalProfiles(entries.length);
					if (quiet) return;
					const pathProfile =
						typeof window !== 'undefined' ? parseProfilesPathname(window.location.pathname).profileSlug : null;
					if (preferSelectTopRef.current && page.length > 0) {
						preferSelectTopRef.current = false;
						const top = page[0];
						if (top && !pathProfile) {
							const topId = String(top.slug || top.id);
							if (selectedIdRef.current === topId) {
								skipNextPushRef.current = true;
								setSelectedId(null);
								queueMicrotask(() => {
									skipNextPushRef.current = false;
									setSelectedId(topId);
								});
							} else {
								skipNextPushRef.current = false;
								setSelectedId(topId);
							}
						}
					}
					return;
				}
				// All Profiles: server-page by offset; scroll appends (lazy) instead of Prev/Next.
				// Viewing history stays on the dedicated History tab — do not remix into this rail.
				if (typeFilter === 'all') {
					const PAGE = SIDEBAR_PAGE;
					const fetchOffset = quiet ? 0 : effectiveOffset;

					const params = new URLSearchParams();
					if (query.trim()) params.set('q', query.trim());
					if (countryCode) params.set('country', countryCode);
					if (deedsOnly) params.set('deeds', '1');
					params.set('limit', String(PAGE));
					params.set('offset', String(fetchOffset));
					if (append && listCursorRef.current) params.set('cursor', listCursorRef.current);
					params.set('stats', statsLoadedRef.current ? '0' : '1');

					const res = await fetch(`/api/profiles?${params.toString()}`, {
						cache: 'no-store',
						signal: controller.signal,
					});
					const data = await res.json();
					if (!res.ok || !data?.ok) throw new Error(data?.error || `Failed (${res.status})`);
					if (!listStillCurrent()) return;
					const apiList: Profile[] = Array.isArray(data.profiles) ? data.profiles : [];
					const apiTotal = Number(data.total || 0);
					if (data.stats) setStats(data.stats as ProfileStats);

					const page = apiList;
					if (quiet) {
						if (deedsOnly || countryCode || query.trim()) {
							setProfiles(page);
						} else {
							setProfiles((prev) => mergeSidebarHead(page, prev));
						}
					} else if (append) {
						setProfiles((prev) => appendSidebarUnique(prev, apiList));
						offsetRef.current = fetchOffset + apiList.length;
						listCursorRef.current = typeof data.nextCursor === 'string' ? data.nextCursor : null;
						setOffset(offsetRef.current);
						listExhaustedRef.current = apiList.length < PAGE || offsetRef.current >= apiTotal;
					} else if (preferCacheMerge && !deedsOnly && !countryCode && !query.trim()) {
						listCursorRef.current = null;
						setProfiles((prev) => mergeSidebarHead(page, prev));
					} else {
						// Restrictive scopes (deeds / country / search) must replace — head-merge
						// would keep prior non-matching rows and make Deeds look broken.
						setProfiles(page);
						listCursorRef.current = typeof data.nextCursor === 'string' ? data.nextCursor : null;
						offsetRef.current = apiList.length;
						setOffset(offsetRef.current);
						listExhaustedRef.current = apiList.length < PAGE || offsetRef.current >= apiTotal;
					}
					setTotalProfiles(apiTotal);

					// Quiet polls never steal selection / Home focus.
					if (quiet || append) return;

					const pathProfile =
						typeof window !== 'undefined' ? parseProfilesPathname(window.location.pathname).profileSlug : null;
					if (preferSelectTopRef.current && page.length > 0) {
						preferSelectTopRef.current = false;
						const top = page[0];
						if (top && !pathProfile) {
							const topId = String(top.slug || top.id);
							if (selectedIdRef.current === topId) {
								skipNextPushRef.current = true;
								setSelectedId(null);
								queueMicrotask(() => {
									skipNextPushRef.current = false;
									setSelectedId(topId);
								});
							} else {
								skipNextPushRef.current = false;
								setSelectedId(topId);
							}
						}
					}
					return;
				}


				const params = new URLSearchParams();
				if (query.trim()) params.set('q', query.trim());
				if (typeFilter && typeFilter !== 'all') params.set('type', typeFilter);
				if ((typeFilter === 'historic_event' || typeFilter === 'narratives') && historicSort === 'newest') {
					params.set('sort', 'newest');
				}
				if (countryCode) params.set('country', countryCode);
				if (deedsOnly) params.set('deeds', '1');
				params.set('limit', String(SIDEBAR_PAGE));
				params.set('offset', String(quiet ? 0 : effectiveOffset));
				if (append && listCursorRef.current) params.set('cursor', listCursorRef.current);
				params.set('stats', statsLoadedRef.current ? '0' : '1');

				const res = await fetch(`/api/profiles?${params.toString()}`, {
					cache: 'no-store',
					signal: controller.signal,
				});
				const data = await res.json();
				if (!res.ok || !data?.ok) throw new Error(data?.error || `Failed (${res.status})`);
				if (!listStillCurrent()) return;
				const list: Profile[] = Array.isArray(data.profiles) ? data.profiles : [];
				const typedTotal = Number(data.total || 0);
				setTotalProfiles(typedTotal);
				if (data.stats) setStats(data.stats as ProfileStats);
				if (quiet) {
					if (deedsOnly || countryCode || query.trim()) {
						setProfiles(list);
					} else {
						setProfiles((prev) => mergeSidebarHead(list, prev));
					}
					return;
				}
				if (append) {
					setProfiles((prev) => appendSidebarUnique(prev, list));
					offsetRef.current = effectiveOffset + list.length;
					listCursorRef.current = typeof data.nextCursor === 'string' ? data.nextCursor : null;
					setOffset(offsetRef.current);
					listExhaustedRef.current = list.length < SIDEBAR_PAGE || offsetRef.current >= typedTotal;
					return;
				}
				if (preferCacheMerge && !deedsOnly && !countryCode && !query.trim()) {
					listCursorRef.current = null;
					setProfiles((prev) => mergeSidebarHead(list, prev));
				} else {
					listCursorRef.current = typeof data.nextCursor === 'string' ? data.nextCursor : null;
					setProfiles(list);
					offsetRef.current = list.length;
					setOffset(list.length);
					listExhaustedRef.current = list.length < SIDEBAR_PAGE || list.length >= typedTotal;
				}
				const pathProfile = typeof window !== 'undefined' ? parseProfilesPathname(window.location.pathname).profileSlug : null;
				if (preferSelectTopRef.current && list.length > 0) {
					preferSelectTopRef.current = false;
					const topId = String(list[0].slug || list[0].id);
					// Home must land on the newest row even when already viewing another All Profiles card.
					if (selectedIdRef.current === topId) {
						skipNextPushRef.current = true;
						setSelectedId(null);
						queueMicrotask(() => {
							skipNextPushRef.current = false;
							setSelectedId(topId);
						});
					} else {
						skipNextPushRef.current = false;
						setSelectedId(topId);
					}
				} else if (!selectedIdRef.current && !pathProfile && list.length > 0) {
					skipNextPushRef.current = true;
					setSelectedId(String(list[0].slug || list[0].id));
				} else if (preferSelectTopRef.current) {
					preferSelectTopRef.current = false;
				}
			} catch (e: unknown) {
				if (e instanceof Error && e.name === 'AbortError') return;
				if (!quiet) setError(e instanceof Error ? e.message : String(e));
			} finally {
				if (quiet) {
					if (quietListAbortRef.current === controller) quietListAbortRef.current = null;
				} else if (listAbortRef.current === controller) {
					listAbortRef.current = null;
					if (append) {
						loadingMoreRef.current = false;
						setLoadingMore(false);
						pagerFetchRef.current = false;
					} else {
						setLoadingList(false);
					}
				}
			}
		},
		[
			query,
			typeFilter,
			historicSort,
			countryCode,
			deedsOnly,
			homeNonce,
			sidebarScopeKey,
			mergeSidebarHead,
			appendSidebarUnique,
		],
	);

	const goHome = useCallback(() => {
		preferSelectTopRef.current = true;
		setError(null);
		setQuery('');
		setQueryDraft('');
		setCountryCode('');
		setDeedsOnly(false);
		setTypeFilter('all');
		setOffset(0);
		setMainView('profile');
		// Always bump so loadList runs when already on All Profiles with a non-top selection.
		setHomeNonce((n) => n + 1);
	}, []);

	const loadDetail = useCallback(
		async (id: string, opts?: { quiet?: boolean }) => {
			const quiet = Boolean(opts?.quiet);
			detailAbortRef.current?.abort();
			const controller = new AbortController();
			detailAbortRef.current = controller;
			if (!quiet) setLoadingDetail(true);
			try {
				const res = await fetch(`/api/profiles/${encodeURIComponent(id)}`, {
					cache: 'no-store',
					signal: controller.signal,
				});
				const data = await res.json();
				if (!res.ok || !data?.ok) {
					// Soft-journalism / removed cards 404 — leave the dead URL.
					if (res.status === 404) {
						if (!quiet) {
							setDetail(null);
							setSelectedId(null);
							setError(null);
							skipNextPushRef.current = false;
							syncUrl({ profile: null, view: 'profile' }, 'replace');
						}
						return;
					}
					throw new Error(data?.error || `Failed (${res.status})`);
				}
				const loaded = data as ProfileDetail;
				// Quiet SSE refresh: never clobber an in-progress Edit/Apply.
				if (quiet && (profileEditingRef.current || savingCoreRef.current)) {
					return;
				}
				// Opening a profile (sidebar, URL, history) must clear purple unread + server flag.
				if (!quiet && loaded?.profile) clearPurpleUnreadStyleOnly(loaded.profile);
				startTransition(() => {
					setDetail(loaded);
					// Do not clobber an in-progress Edit/Apply — background reloads (disclosures,
					// auto-research) used to flip editing off mid-session and strand the UI.
					if (!profileEditingRef.current && !savingCoreRef.current) {
						setProfileEditing(false);
						setEditingLocationId(null);
						setEditingAliasId(null);
						setPendingDeleteIdentIds([]);
						setConnLinkDrafts([]);
						setPendingNewIdents([]);
					}
				});
				if (quiet) return;
				// Keep URL canonicalized to the readable slug (e.g. /profiles?profile=person:alex-karp)
				const mode = skipNextPushRef.current ? 'replace' : 'push';
				skipNextPushRef.current = false;
				syncUrl({ profile: loaded.profile.slug, view: 'profile' }, mode);
			} catch (e: unknown) {
				if (e instanceof Error && e.name === 'AbortError') return;
				if (!quiet) setError(e instanceof Error ? e.message : String(e));
			} finally {
				if (!quiet && detailAbortRef.current === controller) setLoadingDetail(false);
			}
		},
		[syncUrl, clearPurpleUnreadStyleOnly],
	);

	const loadTimeline = useCallback(async (id: string, opts?: { includeLinkedEvents?: boolean }) => {
		const requestKey = String(id || '').trim();
		if (!requestKey) return null;
		timelineAbortRef.current?.abort();
		const controller = new AbortController();
		timelineAbortRef.current = controller;
		setLoadingTimeline(true);
		try {
			const params = new URLSearchParams();
			params.set('detectGaps', '0');
			params.set('fillFromKnowledge', '0');
			// Cap payload — multi-hundred CRD employment rails / deed-heavy cards were freezing tab switches.
			// Deed-dominated cards (e.g. State of Oklahoma) still need room for recent filings + pins.
			params.set('limit', '800');
			if (opts?.includeLinkedEvents === false) params.set('includeLinkedEvents', '0');
			if (opts?.includeLinkedEvents === true) params.set('includeLinkedEvents', '1');
			// Default off for actor cards with huge Connected Profiles graphs (government hubs).
			if (opts?.includeLinkedEvents == null) params.set('includeLinkedEvents', '0');
			const res = await fetch(`/api/profiles/${encodeURIComponent(requestKey)}/timeline?${params.toString()}`, {
				cache: 'no-store',
				signal: controller.signal,
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || `Failed (${res.status})`);
			const result = data as ProfileTimelineResult;
			const resultId = String(result?.profile?.id || '');
			const resultSlug = String(result?.profile?.slug || '');
			const stillSelected =
				selectedIdRef.current === resultId ||
				selectedIdRef.current === resultSlug ||
				selectedIdRef.current === requestKey ||
				requestKey === resultId ||
				requestKey === resultSlug;
			// Drop late responses that belong to a profile we already navigated away from.
			if (!stillSelected) return null;
			setTimeline(result);
			return result;
		} catch (e: unknown) {
			if (e instanceof Error && e.name === 'AbortError') return null;
			setError(e instanceof Error ? e.message : String(e));
			return null;
		} finally {
			if (timelineAbortRef.current === controller) setLoadingTimeline(false);
		}
	}, []);

	// Reset Connected Profiles drafts + timeline cache when navigating to another card.
	// Without clearing `timeline`, a prior deed-heavy profile (e.g. UBS Bank USA, 800 loaded)
	// keeps rendering under the next card until its own fetch completes — or forever if the
	// tab is Overview and Timeline is never re-fetched.
	useEffect(() => {
		setConnSearch('');
		setConnHits([]);
		setConnPeer(null);
		setConnRelation('affiliated_with');
		setConnRole('');
		setConnStart('');
		setConnEnd('');
		setConnNote('');
		setConnSearchOpen(false);
		setConnLinkDrafts([]);
		setDisabledFinraOpen(false);
		setFormerCSuiteOpen(false);
		setPreviousConnectedOpen(false);
		setNearbyData(null);
		setLegalDocsReport(null);
		setExpandedOcrDocId(null);
		setOcrDocTextById({});
		setTimeline(null);
		setTimelineFocusTitle(null);
		setLoadingTimeline(false);
		timelineAbortRef.current?.abort();
	}, [selectedId]);

	// Load any cached legal documents & OCR manifest for the active profile.
	useEffect(() => {
		const key = detail?.profile?.slug || detail?.profile?.id;
		if (!key || detail?.profile?.profileType === 'historic_event') {
			setLegalDocsReport(null);
			return;
		}
		let cancelled = false;
		void (async () => {
			try {
				const res = await fetch(`/api/profiles/${encodeURIComponent(key)}/legal-docs`, { cache: 'no-store' });
				const data = await res.json();
				if (!cancelled && res.ok && data?.ok && data.report) {
					setLegalDocsReport(data.report);
				} else if (!cancelled) {
					setLegalDocsReport(null);
				}
			} catch {
				/* non-fatal */
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [detail?.profile?.id, detail?.profile?.slug, detail?.profile?.profileType]);

	async function handleFetchLegalDocs() {
		const key = detail?.profile?.slug || detail?.profile?.id;
		if (!key) return;
		setFetchingLegalDocs(true);
		setError(null);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(key)}/legal-docs`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					states: ['OK', 'TX'],
					maxDocsPerSource: 8,
					downloadPdfs: true,
					syncToProfile: true,
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to fetch court docs');
			setLegalDocsReport(data);
			if (selectedId) await loadDetail(selectedId);
			setBanner(`Fetched ${data.documents?.length || 0} legal document(s) & synced ${data.profileSync?.timelineEntriesUpserted || 0} filing milestones.`);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setFetchingLegalDocs(false);
		}
	}

	async function handleToggleOcrDoc(docId: string) {
		if (expandedOcrDocId === docId) {
			setExpandedOcrDocId(null);
			return;
		}
		setExpandedOcrDocId(docId);
		if (ocrDocTextById[docId]) return;
		const key = detail?.profile?.slug || detail?.profile?.id;
		if (!key) return;
		setLoadingOcrDocId(docId);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(key)}/legal-docs?docId=${encodeURIComponent(docId)}`, { cache: 'no-store' });
			const data = await res.json();
			if (res.ok && data?.ok && data.doc?.fullText) {
				setOcrDocTextById((prev) => ({ ...prev, [docId]: String(data.doc.fullText) }));
			}
		} catch {
			/* non-fatal */
		} finally {
			setLoadingOcrDocId(null);
		}
	}

	// Load Same Building Complex & Nearby profiles whenever the selected profile, locations, or links change.
	const activeDetailProfileId = detail?.profile?.id || null;
	const activeDetailProfileSlug = detail?.profile?.slug || null;
	const activeDetailLocSig = detail ? detail.locations.map((l) => `${l.id}:${l.raw}`).join('|') : '';
	const activeDetailLinkCount = detail?.links?.length ?? 0;
	const activeDetailHasProximityLinks = Boolean(detail?.links?.some((l) => classifyLinkProximityCue(l) !== null));
	useEffect(() => {
		if (!activeDetailProfileId || (!activeDetailLocSig && !activeDetailHasProximityLinks)) {
			setNearbyData(null);
			return;
		}
		let cancelled = false;
		const key = activeDetailProfileSlug || activeDetailProfileId;
		void (async () => {
			try {
				const res = await fetch(`/api/profiles/${encodeURIComponent(key)}/nearby?limit=120`, { cache: 'no-store' });
				const data = await res.json();
				if (!cancelled && res.ok && data?.ok) {
					setNearbyData({
						sourceLocations: Array.isArray(data.sourceLocations) ? data.sourceLocations : [],
						counts: {
							sameBuilding: Number(data.counts?.sameBuilding || 0),
							nearby: Number(data.counts?.nearby || 0),
						},
						sameBuildingItems: Array.isArray(data.sameBuildingItems) ? data.sameBuildingItems : [],
						nearbyItems: Array.isArray(data.nearbyItems) ? data.nearbyItems : [],
					});
				}
			} catch {
				/* non-fatal */
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [activeDetailProfileId, activeDetailProfileSlug, activeDetailLocSig, activeDetailHasProximityLinks, activeDetailLinkCount]);

	async function handleQuickLinkNearby(item: {
		profileId: string;
		name: string;
		address: string;
		proximity: 'same_building' | 'linked_nearby' | 'same_street' | 'same_zip' | 'nearby_coords' | 'same_city';
		proximityLabel: string;
	}) {
		if (!detail?.profile?.id || !selectedId) return;
		setLinkingNearbyId(item.profileId);
		setError(null);
		try {
			const res = await fetch('/api/profiles/links', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					fromProfileId: detail.profile.id,
					toProfileId: item.profileId,
					relationType: 'location_overlap',
					roleLabel: item.proximity === 'same_building' ? 'Same building' : item.proximityLabel,
					evidenceNote: `${item.proximityLabel} — ${item.address}`,
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to link profile');
			setNearbyData((prev) =>
				prev ?
					{
						...prev,
						sameBuildingItems: prev.sameBuildingItems.map((x) => (x.profileId === item.profileId ? { ...x, alreadyConnected: true } : x)),
						nearbyItems: prev.nearbyItems.map((x) => (x.profileId === item.profileId ? { ...x, alreadyConnected: true } : x)),
					}
				:	prev,
			);
			await loadDetail(selectedId);
			setBanner(`Linked “${item.name}” (${item.proximityLabel}).`);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setLinkingNearbyId(null);
		}
	}

	// Typeahead for Connected Profiles “+ Add connection”.
	useEffect(() => {
		const q = connSearch.trim();
		if (connPeer && q === connPeer.name) {
			setConnHits([]);
			return;
		}
		if (q.length < 2) {
			setConnHits([]);
			return;
		}
		const subjectId = detail?.profile?.id;
		const handle = window.setTimeout(() => {
			void (async () => {
				try {
					const params = new URLSearchParams();
					params.set('q', q);
					params.set('limit', '12');
					const res = await fetch(`/api/profiles?${params.toString()}`, { cache: 'no-store' });
					const data = await res.json();
					if (!res.ok || !data?.ok) return;
					const hits: ConnSearchHit[] = (Array.isArray(data.profiles) ? data.profiles : [])
						.map((p: { id?: string; slug?: string; name?: string; profileType?: string }) => ({
							id: String(p.id || ''),
							slug: String(p.slug || ''),
							name: String(p.name || ''),
							profileType: String(p.profileType || 'firm') in TYPE_META ? (p.profileType as ProfileType) : 'firm',
						}))
						.filter((h: ConnSearchHit) => h.id && h.name && h.id !== subjectId);
					setConnHits(hits);
					setConnSearchOpen(true);
				} catch {
					/* ignore search errors */
				}
			})();
		}, 220);
		return () => window.clearTimeout(handle);
	}, [connSearch, connPeer, detail?.profile?.id]);

	// Typeahead for manual “Merge…” panel (search any second profile to merge with the current one).
	useEffect(() => {
		setMergePanelOpen(false);
		setMergeSearch('');
		setMergeHits([]);
		setMergeTarget(null);
		setMergeSearchOpen(false);
		setMergeDirection('absorb_into_current');
		setMergeForce(false);
		setMergeConflictWarning(null);
		setProfileDossierCopied(false);
		setBookmarkFlashed(false);
	}, [detail?.profile?.id]);

	useEffect(() => {
		const key = detail?.profile?.id || detail?.profile?.slug;
		if (!key) {
			setDetailBookmarked(false);
			return;
		}
		let cancelled = false;
		void (async () => {
			try {
				const res = await fetch(`/api/profiles/${encodeURIComponent(key)}/bookmark`, { cache: 'no-store' });
				const data = await res.json().catch(() => ({}));
				if (!cancelled && res.ok && data?.ok) {
					setDetailBookmarked(Boolean(data.bookmarked));
				}
			} catch {
				if (!cancelled) setDetailBookmarked(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [detail?.profile?.id, detail?.profile?.slug]);

	async function handleToggleBookmark() {
		const key = detail?.profile?.id || detail?.profile?.slug;
		if (!key || bookmarkBusy) return;
		setBookmarkFlashed(false);
		window.requestAnimationFrame(() => {
			setBookmarkFlashed(true);
			window.setTimeout(() => {
				setBookmarkFlashed((cur) => (cur ? false : cur));
			}, 1200);
		});
		const previous = detailBookmarked;
		const optimistic = !previous;
		const profileId = String(detail?.profile?.id || '').trim();
		setDetailBookmarked(optimistic);
		setBookmarkCount((c) => Math.max(0, c + (optimistic ? 1 : -1)));
		if (profileId) {
			setBookmarkedIds((prev) => {
				const next = new Set(prev);
				if (optimistic) next.add(profileId);
				else next.delete(profileId);
				return next;
			});
		}
		setBookmarkBusy(true);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(key)}/bookmark`, { method: 'POST' });
			const data = await res.json().catch(() => ({}));
			if (!res.ok || !data?.ok) {
				throw new Error(data?.error || `Bookmark failed (${res.status})`);
			}
			const next = Boolean(data.bookmarked);
			const resolvedId = String(data.profileId || profileId || '').trim();
			setDetailBookmarked(next);
			if (resolvedId) {
				setBookmarkedIds((prev) => {
					const s = new Set(prev);
					if (next) s.add(resolvedId);
					else s.delete(resolvedId);
					return s;
				});
			} else {
				void refreshBookmarkedIds();
			}
			if (next !== optimistic) {
				setBookmarkCount((c) => Math.max(0, c + (next ? 1 : -1) - (optimistic ? 1 : -1)));
			}
			if (typeFilter === BOOKMARKS_FILTER) {
				void loadList();
			} else {
				void fetch('/api/profiles/bookmarks?countOnly=1', { cache: 'no-store' })
					.then((r) => r.json())
					.then((d) => {
						if (d?.ok && typeof d.total === 'number') setBookmarkCount(d.total);
					})
					.catch(() => undefined);
			}
		} catch (e: unknown) {
			setDetailBookmarked(previous);
			setBookmarkCount((c) => Math.max(0, c + (previous ? 1 : -1) - (optimistic ? 1 : -1)));
			if (profileId) {
				setBookmarkedIds((prev) => {
					const s = new Set(prev);
					if (previous) s.add(profileId);
					else s.delete(profileId);
					return s;
				});
			}
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBookmarkBusy(false);
		}
	}

	function clearSidebarMultiSelect() {
		setSidebarMultiIds([]);
		setSidebarRangeAnchorId(null);
		setSidebarListMenu(null);
	}

	function sidebarRangeIds(list: Profile[], fromId: string | null, toId: string): string[] {
		const ids = list.map((p) => p.id);
		const toIdx = ids.indexOf(toId);
		if (toIdx < 0) return toId ? [toId] : [];
		let fromIdx = fromId ? ids.indexOf(fromId) : -1;
		if (fromIdx < 0) {
			const open = list.find((p) => p.id === selectedId || p.slug === selectedId);
			fromIdx = open ? ids.indexOf(open.id) : toIdx;
		}
		const lo = Math.min(fromIdx, toIdx);
		const hi = Math.max(fromIdx, toIdx);
		return ids.slice(lo, hi + 1);
	}

	function selectSidebarProfile(p: Profile) {
		clearSidebarMultiSelect();
		// Anchor the clicked row so list mutations elsewhere (not select) keep its viewport Y.
		const list = sidebarListRef.current;
		const selKey = String(p.slug || p.id);
		if (list) {
			const row =
				list.querySelector(`[data-sidebar-profile-id="${CSS.escape(p.id)}"]`) ||
				list.querySelector(`[data-sidebar-profile-slug="${CSS.escape(p.slug)}"]`);
			if (row instanceof HTMLElement) {
				sidebarSelectedAnchorRef.current = {
					id: selKey,
					offsetWithinList: row.offsetTop - list.scrollTop,
				};
			}
		}
		// Selection must not reorder the left rail — only clear purple unread styling.
		clearPurpleUnreadStyleOnly(p);
		startTransition(() => {
			setSidebarRangeAnchorId(p.id);
			setSelectedId(selKey);
			setLastEnrichReport(null);
			setTimelineFocusTitle(null);
		});
	}

	function handleSidebarRowClick(e: React.MouseEvent, p: Profile) {
		if (e.shiftKey) {
			e.preventDefault();
			e.stopPropagation();
			const list = visibleSidebarProfilesRef.current;
			const anchor =
				sidebarRangeAnchorId ||
				list.find((x) => x.id === selectedId || x.slug === selectedId)?.id ||
				sidebarMultiIdsRef.current[0] ||
				null;
			const next = sidebarRangeIds(list, anchor, p.id);
			setSidebarMultiIds(next);
			if (!sidebarRangeAnchorId) {
				setSidebarRangeAnchorId(anchor || p.id);
			}
			setSidebarListMenu(null);
			return;
		}
		selectSidebarProfile(p);
	}

	/**
	 * ArrowUp/Down moves the left-rail selection to the previous/next visible profile. Bound on `window`
	 * (see effect below) so it works wherever focus is on the page, except form controls / dialogs / menus.
	 */
	function handleSidebarKeyDown(e: React.KeyboardEvent | KeyboardEvent) {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
		if ((e as KeyboardEvent).isComposing) return;
		const target = e.target as HTMLElement | null;
		if (
			target?.closest?.(
				'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], [role="slider"], [role="spinbutton"], [role="menu"], [role="dialog"], [aria-modal="true"]',
			)
		)
			return;
		const list = visibleSidebarProfilesRef.current;
		if (!list.length) return;
		e.preventDefault();
		e.stopPropagation();
		const cur = selectedIdRef.current;
		let idx = list.findIndex((p) => p.id === cur || p.slug === cur);
		if (idx < 0 && detail?.profile) {
			idx = list.findIndex((p) => p.id === detail.profile.id);
		}
		const delta = e.key === 'ArrowDown' ? 1 : -1;
		const nextIdx =
			idx < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, idx + delta));
		if (nextIdx === idx) return;
		const next = list[nextIdx];
		if (!next) return;
		sidebarArrowNavPendingRef.current = true;
		selectSidebarProfile(next);
	}

	function handleSidebarRowContextMenu(e: React.MouseEvent, p: Profile) {
		e.preventDefault();
		e.stopPropagation();
		let ids = sidebarMultiIdsRef.current;
		if (!ids.includes(p.id)) {
			ids = [p.id];
			setSidebarMultiIds(ids);
			setSidebarRangeAnchorId(p.id);
		}
		const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
		const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
		const x = Math.max(12, Math.min(e.clientX, vw - 280));
		const y = Math.max(12, Math.min(e.clientY, vh - 200));
		setSidebarListMenu({ x, y, count: ids.length });
	}

	async function handleSidebarBulkBookmarks(mode: 'add' | 'remove') {
		const ids = sidebarMultiIdsRef.current.slice();
		if (!ids.length || sidebarListMenuBusy) return;
		setSidebarListMenuBusy(true);
		setSidebarListMenu(null);
		try {
			for (const id of ids) {
				const method = mode === 'add' ? 'PUT' : 'DELETE';
				await fetch(`/api/profiles/${encodeURIComponent(id)}/bookmark`, { method });
			}
			setBookmarkedIds((prev) => {
				const s = new Set(prev);
				for (const id of ids) {
					if (mode === 'add') s.add(id);
					else s.delete(id);
				}
				return s;
			});
			void fetch('/api/profiles/bookmarks?countOnly=1', { cache: 'no-store' })
				.then((r) => r.json())
				.then((d) => {
					if (d?.ok && typeof d.total === 'number') setBookmarkCount(d.total);
				})
				.catch(() => undefined);
			void refreshBookmarkedIds();
			if (typeFilter === BOOKMARKS_FILTER) void loadList();
			const openId = detail?.profile?.id;
			if (openId && ids.includes(openId)) {
				setDetailBookmarked(mode === 'add');
			}
		} catch (err: unknown) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSidebarListMenuBusy(false);
		}
	}

	async function handleSidebarResearchFillSelected() {
		const list = visibleSidebarProfilesRef.current;
		const idSet = new Set(sidebarMultiIdsRef.current);
		const keys = list
			.filter((p) => idSet.has(p.id))
			.flatMap((p) => [p.slug, p.id].filter(Boolean) as string[]);
		const onlySlugs = [...new Set(keys)];
		if (!onlySlugs.length) return;
		setSidebarListMenu(null);
		await handleResearchFillAll({ onlySlugs });
	}

	async function handleCopyProfileDossier() {
		if (!detail) return;
		// Gemini / external paste: copy the same JSON payload the page loads from /api/profiles/{slug}
		// (not the tunnel URL — cloud fetchers often cannot reach trycloudflare).
		const markCopied = () => {
			setProfileDossierCopied(false);
			window.requestAnimationFrame(() => {
				setProfileDossierCopied(true);
				window.setTimeout(() => {
					setProfileDossierCopied((cur) => (cur ? false : cur));
				}, 1200);
			});
		};
		const writeClipboard = (text: string) => {
			const fallbackCopy = () => {
				const ta = document.createElement('textarea');
				ta.value = text;
				ta.setAttribute('readonly', '');
				ta.style.position = 'fixed';
				ta.style.left = '-9999px';
				document.body.appendChild(ta);
				ta.select();
				try {
					const ok = document.execCommand('copy');
					if (!ok) throw new Error('Clipboard copy failed');
				} catch (e: unknown) {
					setError(e instanceof Error ? e.message : 'JSON copy failed');
				} finally {
					document.body.removeChild(ta);
				}
			};
			if (navigator.clipboard?.writeText) {
				void navigator.clipboard.writeText(text).catch(() => fallbackCopy());
			} else {
				fallbackCopy();
			}
		};
		try {
			const key = detail.profile.slug || detail.profile.id;
			const res = await fetch(`/api/profiles/${encodeURIComponent(key)}`, { cache: 'no-store' });
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || `Failed (${res.status})`);
			// Prefer full timeline already loaded on the page when present.
			const payload =
				timeline?.entries?.length ?
					{ ...data, recentTimeline: data.recentTimeline, timeline: timeline }
				:	data;
			writeClipboard(JSON.stringify(payload, null, 2));
			markCopied();
		} catch (e: unknown) {
			// Fall back to in-memory page detail (same shape the Overview uses).
			try {
				const fallback =
					timeline?.entries?.length ?
						{ ok: true, ...detail, timeline }
					:	{ ok: true, ...detail };
				writeClipboard(JSON.stringify(fallback, null, 2));
				markCopied();
			} catch (e2: unknown) {
				setError(e2 instanceof Error ? e2.message : e instanceof Error ? e.message : 'JSON copy failed');
			}
		}
	}


	async function handlePrintProfilePng() {
		if (!detail || profilePrintBusy) return;
		const node = detailTopRef.current;
		if (!node) {
			setError('Profile view is not ready to capture');
			return;
		}
		setProfilePrintBusy(true);
		setError(null);

		const scrollParent = detailScrollRef.current;
		const prevScrollTop = scrollParent?.scrollTop ?? 0;
		const overflowRestores: Array<{ el: HTMLElement; overflow: string; overflowY: string; overflowX: string }> = [];
		const stickyRestores: Array<{ el: HTMLElement; position: string; top: string }> = [];

		try {
			// Zoom + overflow/sticky ancestors commonly clip the top of html-to-image captures.
			if (scrollParent) {
				scrollParent.scrollTop = 0;
			}
			window.scrollTo(0, 0);

			let ancestor: HTMLElement | null = node.parentElement;
			while (ancestor && ancestor !== document.documentElement) {
				const cs = getComputedStyle(ancestor);
				if (cs.overflow !== 'visible' || cs.overflowY !== 'visible' || cs.overflowX !== 'visible') {
					overflowRestores.push({
						el: ancestor,
						overflow: ancestor.style.overflow,
						overflowY: ancestor.style.overflowY,
						overflowX: ancestor.style.overflowX,
					});
					ancestor.style.overflow = 'visible';
					ancestor.style.overflowY = 'visible';
					ancestor.style.overflowX = 'visible';
				}
				ancestor = ancestor.parentElement;
			}

			node.querySelectorAll('.p-tabs, .p-detail-head').forEach((el) => {
				if (!(el instanceof HTMLElement)) return;
				const cs = getComputedStyle(el);
				if (cs.position === 'sticky' || cs.position === 'fixed') {
					stickyRestores.push({
						el,
						position: el.style.position,
						top: el.style.top,
					});
					el.style.position = 'static';
					el.style.top = 'auto';
				}
			});

			await new Promise<void>((r) => window.requestAnimationFrame(() => r()));

			const { toPng } = await import('html-to-image');
			const rootStyle = getComputedStyle(document.documentElement);
			const gutterBg =
				rootStyle.getPropertyValue('--app-bg').trim() ||
				getComputedStyle(document.body).backgroundColor ||
				'#060b1a';
			// Browser page zoom inflates devicePixelRatio; neutralize so the bitmap isn't cropped.
			const viewportScale = window.visualViewport?.scale || 1;
			const pixelRatio = Math.max(1, Math.min(2, (window.devicePixelRatio || 1) / viewportScale));
			const width = Math.ceil(node.scrollWidth);
			const height = Math.ceil(node.scrollHeight);
			const contentDataUrl = await toPng(node, {
				cacheBust: true,
				pixelRatio,
				backgroundColor: gutterBg,
				width,
				height,
				style: {
					transform: 'none',
					margin: '0',
					overflow: 'visible',
					height: `${height}px`,
					width: `${width}px`,
				},
				filter: (el) => {
					if (!(el instanceof HTMLElement)) return true;
					if (el.classList.contains('p-detail-head__actions')) return false;
					if (el.classList.contains('p-tabs__actions')) return false;
					if (el.closest?.('.p-detail-head__actions')) return false;
					if (el.closest?.('.p-tabs__actions')) return false;
					return true;
				},
			});
			// Small equal navy gutters (same on left and right) + 5px top.
			const sideGutterCss = 24;
			const topGutterCss = 5;
			const img = await new Promise<HTMLImageElement>((resolve, reject) => {
				const image = new Image();
				image.onload = () => resolve(image);
				image.onerror = () => reject(new Error('Failed to load profile capture'));
				image.src = contentDataUrl;
			});
			const sidePx = Math.round(sideGutterCss * pixelRatio);
			const topPx = Math.round(topGutterCss * pixelRatio);
			const canvas = document.createElement('canvas');
			canvas.width = img.naturalWidth + sidePx * 2;
			canvas.height = img.naturalHeight + topPx;
			const ctx = canvas.getContext('2d');
			if (!ctx) throw new Error('Canvas unavailable for profile PNG');
			ctx.fillStyle = gutterBg;
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.drawImage(img, sidePx, topPx);
			const dataUrl = canvas.toDataURL('image/png');
			const slug = (detail.profile.slug || detail.profile.id || 'profile').replace(/[/\\?%*:|"<>]/g, '-');
			const a = document.createElement('a');
			a.href = dataUrl;
			a.download = `${slug}.png`;
			a.rel = 'noopener';
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : 'Profile PNG export failed');
		} finally {
			for (const s of stickyRestores) {
				s.el.style.position = s.position;
				s.el.style.top = s.top;
			}
			for (const o of overflowRestores) {
				o.el.style.overflow = o.overflow;
				o.el.style.overflowY = o.overflowY;
				o.el.style.overflowX = o.overflowX;
			}
			if (scrollParent) {
				scrollParent.scrollTop = prevScrollTop;
			}
			setProfilePrintBusy(false);
		}
	}

	useEffect(() => {
		if (!mergePanelOpen) return;
		const q = mergeSearch.trim();
		if (mergeTarget && q === mergeTarget.name) {
			setMergeHits([]);
			return;
		}
		if (q.length < 2) {
			setMergeHits([]);
			return;
		}
		const subjectId = detail?.profile?.id;
		const handle = window.setTimeout(() => {
			void (async () => {
				try {
					const params = new URLSearchParams();
					params.set('q', q);
					params.set('limit', '12');
					const res = await fetch(`/api/profiles?${params.toString()}`, { cache: 'no-store' });
					const data = await res.json();
					if (!res.ok || !data?.ok) return;
					const hits = (Array.isArray(data.profiles) ? data.profiles : [])
						.map((p: { id?: string; slug?: string; name?: string; profileType?: string; primaryLocation?: string | null }) => ({
							id: String(p.id || ''),
							slug: String(p.slug || ''),
							name: String(p.name || ''),
							profileType: String(p.profileType || 'firm') in TYPE_META ? (p.profileType as ProfileType) : 'firm',
							primaryLocation: p.primaryLocation ? String(p.primaryLocation) : null,
						}))
						.filter((h: ConnSearchHit) => h.id && h.name && h.id !== subjectId);
					setMergeHits(hits);
					setMergeSearchOpen(true);
				} catch {
					/* ignore search errors */
				}
			})();
		}, 220);
		return () => window.clearTimeout(handle);
	}, [mergePanelOpen, mergeSearch, mergeTarget, detail?.profile?.id]);

	async function handleManualMergeSubmit() {
		if (!detail || !mergeTarget || mergingProfiles) return;
		const keep =
			mergeDirection === 'absorb_into_current' ?
				{ id: detail.profile.id, name: detail.profile.name, slug: detail.profile.slug }
			:	{ id: mergeTarget.id, name: mergeTarget.name, slug: mergeTarget.slug };
		const absorb =
			mergeDirection === 'absorb_into_current' ?
				{ id: mergeTarget.id, name: mergeTarget.name, slug: mergeTarget.slug }
			:	{ id: detail.profile.id, name: detail.profile.name, slug: detail.profile.slug };

		setMergingProfiles(true);
		setError(null);
		setMergeConflictWarning(null);
		try {
			const res = await fetch('/api/profiles/merge', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					keepId: keep.id,
					mergeId: absorb.id,
					preferKeep: true,
					force: mergeForce,
				}),
			});
			const data = await res.json();
			if (res.status === 409) {
				setMergeConflictWarning(
					data?.error || 'These two profiles have conflicting major IDs (CRD/CIK/ticker/EIN/CUSIP). Check "Force merge anyway" if you still want to combine them.',
				);
				return;
			}
			if (!res.ok || !data?.ok) {
				throw new Error(data?.error || 'Merge failed');
			}
			const kept = data.kept as { id?: string; slug?: string; profileType?: string; name?: string } | undefined;
			const keepKey = String(kept?.slug || kept?.id || keep.id);
			const keepType = String(kept?.profileType || '');
			const keepName = String(kept?.name || keep.name);
			setMergePanelOpen(false);
			setMergeTarget(null);
			setMergeSearch('');
			setMergeForce(false);
			setMergeConflictWarning(null);
			setBanner(`Merged "${absorb.name}" into "${keepName}".`);
			setLastEnrichReport(null);
			await refreshLeftListForProfile({ profileKey: keepKey, profileType: keepType || null });
			await loadGlobalAlignments();
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setMergingProfiles(false);
		}
	}

	const jumpToProfileRef = useRef<(id: string) => void>(() => {});
	focusOnEnrichCompleteRef.current = focusOnEnrichComplete;

	// Strip Stop → hold focus-jumps and drop hydrate watch so tab clicks stay quiet.
	useEffect(() => {
		const onStop = () => {
			researchStopHoldRef.current = true;
			setAutoResearchWatchKey(null);
		};
		window.addEventListener('ai-research-stop-all', onStop);
		return () => window.removeEventListener('ai-research-stop-all', onStop);
	}, []);
	const selectionMenuRef = useRef<HTMLDivElement | null>(null);
	const [selectionMenu, setSelectionMenu] = useState<{
		x: number;
		y: number;
		text: string;
		mode: 'menu' | 'create' | 'connect';
	} | null>(null);
	const [selCreateName, setSelCreateName] = useState('');
	const [selCreateType, setSelCreateType] = useState<ProfileType>('firm');
	const [selCreateLinkCurrent, setSelCreateLinkCurrent] = useState(true);
	const [selCreateAutoResearch, setSelCreateAutoResearch] = useState(false);
	const [selCreateDeedPlace, setSelCreateDeedPlace] = useState<SelCreateDeedPlace | null>(null);
	const [selCreateConflict, setSelCreateConflict] = useState<{
		id: string;
		slug?: string;
		name: string;
		profileType?: string;
	} | null>(null);
	const [selConnectQuery, setSelConnectQuery] = useState('');
	const [selConnectHits, setSelConnectHits] = useState<Profile[]>([]);
	const [selConnectLoading, setSelConnectLoading] = useState(false);
	const [selConnectLinkCurrent, setSelConnectLinkCurrent] = useState(true);
	const [selActionBusy, setSelActionBusy] = useState(false);
	const [selActionError, setSelActionError] = useState<string | null>(null);

	function guessProfileTypeFromSelection(raw: string): ProfileType {
		const s = String(raw || '').trim();
		if (/\b(?:act\b|law\b|laws\b|treaty\b|treaties\b|statute\b|compact\b|litigation\b|lawsuit\b|settlement\b|water plan\b|doctrine\b|war\b|crisis\b|v\.|vs\.?)\b/i.test(s)) {
			return 'historic_event';
		}
		if (
			/\b(?:bridge|culvert|viaduct|overpass|underpass|dam\b|lock and dam|spillway|powerhouse|courthouse|skyscraper|stadium|arena|tower|tunnel|warehouse|terminal|pier|wharf|jetty|causeway|aqueduct|substation|monument|memorial building|built work)\b/i.test(
				s,
			)
		) {
			return 'structure';
		}
		if (/\b(?:aquifer|lake|reservoir|creek|river|basin|watershed|valley|canyon|fault|shale|reservation|corridor|national park|state park|trail|island)\b/i.test(s)) {
			return 'region';
		}
		if (
			/\b(?:court|circuit|board|department|agency|commission|authority|district|bureau|ministry|administration|office of|congress|senate|county|city of|state of|nation of|tribe|program)\b/i.test(
				s,
			)
		) {
			return 'government';
		}
		if (/\b(?:university|college|school|institute of technology|academy|seminary)\b/i.test(s)) {
			return 'education';
		}
		if (/\b(?:hospital|medical center|clinic|health system|infirmary)\b/i.test(s)) {
			return 'medical_hospital';
		}
		if (/\b(?:foundation|association|society|charity|nonprofit|non-profit|church|union|council)\b/i.test(s)) {
			return 'nonprofit';
		}
		if (
			/\b(?:llc|l\.l\.c\.|inc\.?|corp\.?|corporation|company|co\.|ltd\.?|lp|llp|partners|capital|ventures|holdings|bank|group|technologies|energy|petroleum|construction|railroad|railway)\b/i.test(
				s,
			)
		) {
			return 'firm';
		}
		const words = s.split(/\s+/).filter(Boolean);
		if (words.length >= 2 && words.length <= 4 && words.every((w) => /^[A-Z][a-zA-Z'’.-]*$/.test(w))) {
			return 'person';
		}
		return 'firm';
	}

	function cleanSelectedPhrase(raw: string): string {
		let s = String(raw || '')
			.replace(/\s+/g, ' ')
			.trim();
		s = s.replace(/^[\s"'“”‘’()[\],;:!?—–-]+/, '');
		// Preserve trailing period on abbreviations like Inc., Corp., Co., Ltd., Jr., Sr.
		if (!/\b(?:Inc|Corp|Co|Ltd|LLC|LLP|Jr|Sr|Dr|St|Okla|Tex|U\.S|D\.C)\.$/i.test(s)) {
			s = s.replace(/[\s"'“”‘’()[\],;:!?—–.-]+$/, '');
		} else {
			s = s.replace(/[\s"'“”‘’()[\],;:!?—–-]+$/, '');
		}
		return s.trim();
	}

	/** County-recorder inverted person form: "SIMON, DAX" / "BOONE, JUDY R". */
	function looksLikeRecorderInvertedPersonName(raw: string): boolean {
		const s = String(raw || '').replace(/\s+/g, ' ').trim();
		if (!s.includes(',')) return false;
		if (/\b(?:Inc|LLC|L\.L\.C|Corp|Ltd|LP|L\.P|Trust|Bank|Company|Co)\.?\b/i.test(s)) return false;
		return /^[A-Za-z][A-Za-z0-9'’.\- ]+,\s*[A-Za-z][A-Za-z0-9'’.\- ]+$/.test(s);
	}

	/** Clerk ALL-CAPS firm/org index string: "OKLAHOMA GAS AND ELECTRIC COMPANY". */
	function looksLikeRecorderAllCapsOrgName(raw: string): boolean {
		const s = String(raw || '').replace(/\s+/g, ' ').trim();
		if (s.length < 8) return false;
		const letters = s.replace(/[^A-Za-z]/g, '');
		if (letters.length < 6) return false;
		const upper = (letters.match(/[A-Z]/g) || []).length;
		return upper / letters.length >= 0.85;
	}

	function aliasKindForSelectedPhrase(phrase: string, profileType?: string | null): 'other_name' | 'recorder_variant' {
		const type = String(profileType || 'person').toLowerCase();
		if (type === 'person' && looksLikeRecorderInvertedPersonName(phrase)) {
			return 'recorder_variant';
		}
		if (type !== 'person' && looksLikeRecorderAllCapsOrgName(phrase)) {
			return 'recorder_variant';
		}
		// Firm target but phrase still ALL-CAPS clerk style (selection from deed rails).
		if (looksLikeRecorderAllCapsOrgName(phrase) && /\b(?:COMPANY|CORP|INC|LLC|AUTHORITY|BANK|TRUST|ELECTRIC|GAS)\b/i.test(phrase)) {
			return 'recorder_variant';
		}
		return 'other_name';
	}

	function handleDetailContextMenu(e: React.MouseEvent<HTMLDivElement>) {
		const targetEl = e.target as HTMLElement | null;
		if (targetEl && targetEl.closest('input, textarea, select, [contenteditable="true"]')) {
			return;
		}
		const rawSel = typeof window !== 'undefined' ? window.getSelection()?.toString() || '' : '';
		let cleaned = cleanSelectedPhrase(rawSel);
		// Right-click on a peer-highlighted name often has no window selection — use the chip/link text.
		if (cleaned.length < 2) {
			const peerEl = targetEl?.closest(
				'a.p-hl-html-peer-link, mark.p-hl-html-peer-mark, [data-jump-profile]',
			) as HTMLElement | null;
			if (peerEl) {
				cleaned = cleanSelectedPhrase(peerEl.textContent || '');
			}
		}
		if (cleaned.length < 2 || cleaned.length > 160) {
			return;
		}
		e.preventDefault();
		const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
		const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
		const x = Math.max(12, Math.min(e.clientX, vw - 350));
		const y = Math.max(12, Math.min(e.clientY, vh - 320));
		setSelActionError(null);
		setSelCreateConflict(null);
		const deedPlace = extractDeedPlaceFromSelectionTarget(targetEl);
		setSelCreateDeedPlace(deedPlace);
		{
			const guessedType = guessProfileTypeFromSelection(cleaned);
			setSelCreateType(guessedType);
			// Page title should be First Last; keep inverted form as the selected phrase/alias.
			if (guessedType === 'person' && looksLikeRecorderInvertedPersonName(cleaned)) {
				const parts = cleaned.split(',').map((p) => p.trim()).filter(Boolean);
				setSelCreateName(parts.length >= 2 ? `${parts.slice(1).join(' ')} ${parts[0]}`.replace(/\s+/g, ' ').trim() : cleaned);
			} else {
				setSelCreateName(cleaned);
			}
		}
		setSelCreateLinkCurrent(true);
		// Deed creates may hydrate only when county+state are known — never bare-name SearX.
		const deedPlaceReady = Boolean(deedPlace?.county && deedPlace?.state);
		setSelCreateAutoResearch(false);
		if (deedPlace && !deedPlaceReady) {
			setSelActionError('Deed place incomplete — add county/state before Hydrate, or create without hydrate.');
		}
		setSelConnectQuery(cleaned);
		setSelConnectLinkCurrent(true);
		setSelectionMenu({ x, y, text: cleaned, mode: 'menu' });
	}

	// Dismiss floating right-click selection menu on Escape or outside click
	useEffect(() => {
		if (!selectionMenu) return;
		const onKey = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') setSelectionMenu(null);
		};
		const onPointerDown = (ev: MouseEvent) => {
			if (selectionMenuRef.current && !selectionMenuRef.current.contains(ev.target as Node)) {
				setSelectionMenu(null);
			}
		};
		window.addEventListener('keydown', onKey);
		window.addEventListener('mousedown', onPointerDown);
		return () => {
			window.removeEventListener('keydown', onKey);
			window.removeEventListener('mousedown', onPointerDown);
		};
	}, [selectionMenu]);

	// Clear left-rail multi-select when the list scope changes (not on lazy scroll offset).
	useEffect(() => {
		clearSidebarMultiSelect();
		// eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: reset on list identity change
	}, [typeFilter, query, countryCode, deedsOnly, historicSort]);

	// Dismiss left-rail multi-select context menu
	useEffect(() => {
		if (!sidebarListMenu) return;
		const onKey = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') setSidebarListMenu(null);
		};
		const onPointerDown = (ev: MouseEvent) => {
			if (sidebarListMenuRef.current && !sidebarListMenuRef.current.contains(ev.target as Node)) {
				setSidebarListMenu(null);
			}
		};
		window.addEventListener('keydown', onKey);
		window.addEventListener('mousedown', onPointerDown);
		return () => {
			window.removeEventListener('keydown', onKey);
			window.removeEventListener('mousedown', onPointerDown);
		};
	}, [sidebarListMenu]);

	// Live profile search when connecting selected text to an existing profile
	useEffect(() => {
		if (!selectionMenu || selectionMenu.mode !== 'connect') return;
		const q = selConnectQuery.trim();
		let cancelled = false;
		const timer = setTimeout(() => {
			void (async () => {
				setSelConnectLoading(true);
				try {
					const params = new URLSearchParams();
					if (q) params.set('q', q);
					params.set('limit', '14');
					const res = await fetch(`/api/profiles?${params.toString()}`, { cache: 'no-store' });
					const data = await res.json();
					if (!cancelled && res.ok && data?.ok) {
						setSelConnectHits(Array.isArray(data.profiles) ? (data.profiles as Profile[]) : []);
					}
				} catch {
					if (!cancelled) setSelConnectHits([]);
				} finally {
					if (!cancelled) setSelConnectLoading(false);
				}
			})();
		}, 150);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [selectionMenu, selConnectQuery]);

	async function handleSelectionConnectToProfile(target: { id: string; slug?: string; name: string; profileType?: string }) {
		if (!selectionMenu || selActionBusy) return;
		const phrase = selectionMenu.text.trim();
		if (!phrase) return;
		setSelActionBusy(true);
		setSelActionError(null);
		try {
			// 1. Add selected text as Other name, or recorder_variant for inverted index forms (SIMON, DAX)
			const aliasKind = aliasKindForSelectedPhrase(phrase, target.profileType);
			const patchRes = await fetch(`/api/profiles/${encodeURIComponent(target.id)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					addAlias: { alias: phrase, aliasKind },
					userTouch: true,
				}),
			});
			const patchData = await patchRes.json();
			if (!patchRes.ok || !patchData?.ok) {
				throw new Error(patchData?.error || `Failed to add "${phrase}" to Other names`);
			}
			if (patchData?.aliasAdded === false) {
				// Treat as soft success when the phrase is already covered by the canonical name
				// or an existing alias — do not block the optional link-to-current step.
				console.info(
					aliasKind === 'recorder_variant'
						? `Recorder form "${phrase}" already present or blocked; continuing.`
						: `Alias "${phrase}" already present or matches profile name; continuing.`,
				);
			}

			// 2. Optionally connect the target profile to the currently viewed profile so it links immediately
			let linkedCurrent = false;
			if (selConnectLinkCurrent && detail?.profile?.id && target.id !== detail.profile.id) {
				const linkRes = await fetch('/api/profiles/links', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						fromProfileId: detail.profile.id,
						toProfileId: target.id,
						relationType: 'mentioned_in',
						evidenceNote: `Connected via selected phrase "${phrase}"`,
						sourceCorpus: 'manual-ui',
						status: 'verified',
						confidence: 0.95,
					}),
				});
				if (linkRes.ok) linkedCurrent = true;
			}

			setSelectionMenu(null);
			if (detail?.profile?.id) {
				await loadDetail(selectedId || detail.profile.slug || detail.profile.id);
			}
			const aliasLabel = aliasKindForSelectedPhrase(phrase, target.profileType) === 'recorder_variant' ? 'recorder name' : 'Other names';
			setBanner(`Added "${phrase}" to "${target.name}" ${aliasLabel}${linkedCurrent ? ' and connected to this profile' : ''}.`);
		} catch (err: unknown) {
			setSelActionError(err instanceof Error ? err.message : String(err));
		} finally {
			setSelActionBusy(false);
		}
	}

	async function handleSelectionCreateProfile(openAfter: boolean, forceCreate = false) {
		if (!selectionMenu || selActionBusy) return;
		const nameToCreate = selCreateName.trim();
		const selectedPhrase = selectionMenu.text.trim();
		if (!nameToCreate) {
			setSelActionError('Profile name is required.');
			return;
		}
		const deedPlace = selCreateDeedPlace;
		const deedPlaceReady = Boolean(deedPlace?.county && deedPlace?.state);
		let hydrate = selCreateAutoResearch;
		if (deedPlace && hydrate && !deedPlaceReady) {
			setSelActionError('Hydrate from deed requires county + state on the filing. Create without hydrate, or pick a deed with State · County.');
			setSelCreateAutoResearch(false);
			return;
		}
		if (deedPlace && !deedPlaceReady) {
			hydrate = false;
		}
		setSelActionBusy(true);
		setSelActionError(null);
		setSelCreateConflict(null);
		try {
			const deedMeta =
				deedPlace && deedPlaceReady
					? {
							createContext: 'deed',
							requireGeoSearch: true,
							deedPlace: {
								city: deedPlace.city,
								county: deedPlace.county,
								state: deedPlace.state,
								stateCode: deedPlace.stateCode,
								raw: deedPlace.raw,
								instrument: deedPlace.instrument,
							},
							required_anchor: [deedPlace.county, deedPlace.stateCode || deedPlace.state].filter(Boolean),
							requiredAnchorAnyOf: [
								[deedPlace.county, deedPlace.stateCode || deedPlace.state].filter(Boolean).join(', '),
								deedPlace.raw,
							].filter(Boolean),
							...(selCreateType === 'person' ? { thinStub: true } : {}),
						}
					: undefined;
			const deedLocations =
				deedPlace && deedPlaceReady
					? [
							{
								raw: deedPlace.raw,
								city: deedPlace.city,
								county: deedPlace.county,
								state: deedPlace.stateCode || deedPlace.state,
								country: 'us',
								role: 'associated',
							},
						]
					: undefined;
			const createRes = await fetch('/api/profiles', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					name: nameToCreate,
					profileType: selCreateType,
					status: 'pinned',
					autoResearch: hydrate,
					skipAutoResearch: !hydrate,
					...(forceCreate ? { forceCreate: true } : {}),
					...(deedMeta ? { metadata: deedMeta } : {}),
					...(deedLocations ? { locations: deedLocations } : {}),
					...(deedPlace ? { sourceCorpus: 'manual-ui-deed' } : {}),
				}),
			});
			const createData = await createRes.json();
			if (createRes.status === 409 && createData?.duplicate && createData?.existingProfile) {
				setSelCreateConflict(createData.existingProfile);
				setSelActionError(String(createData.error || `A profile named "${createData.existingProfile.name}" already exists.`));
				return;
			}
			if (!createRes.ok || !createData?.ok || !createData?.profile?.id) {
				throw new Error(createData?.error || `Create failed (${createRes.status})`);
			}

			const created = createData.profile as { id: string; slug: string; name: string; profileType: ProfileType };

			// If user edited the formal page title, save the originally selected phrase as an alias
			if (selectedPhrase && selectedPhrase.toLowerCase() !== created.name.toLowerCase()) {
				await fetch(`/api/profiles/${encodeURIComponent(created.id)}`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						addAlias: {
							alias: selectedPhrase,
							aliasKind: aliasKindForSelectedPhrase(selectedPhrase, created.profileType),
						},
						userTouch: true,
					}),
				}).catch(() => {});
			}

			// Link newly created profile to current profile so the selected phrase links immediately
			let linkedCurrent = false;
			if (selCreateLinkCurrent && detail?.profile?.id && created.id !== detail.profile.id) {
				const linkRes = await fetch('/api/profiles/links', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						fromProfileId: detail.profile.id,
						toProfileId: created.id,
						relationType: 'mentioned_in',
						evidenceNote: `Created from selected phrase "${selectedPhrase}"`,
						sourceCorpus: 'manual-ui',
						status: 'verified',
						confidence: 0.95,
					}),
				});
				if (linkRes.ok) linkedCurrent = true;
			}

			setSelectionMenu(null);
			setSelCreateDeedPlace(null);
			await loadList();
			const createdKey = created.slug || created.id;
			const autoQueued = Boolean(createData?.autoResearch?.scheduled);
			if (autoQueued) {
				setAutoResearchWatchKey(createdKey);
			}
			if (openAfter) {
				// Open now only when create is already complete; otherwise wait for research finish.
				if (!autoQueued) {
					jumpToProfileRef.current(createdKey);
				}
			} else if (detail?.profile?.id) {
				await loadDetail(selectedId || detail.profile.slug || detail.profile.id);
			}
			setBanner(
				`Created "${created.name}" (${TYPE_META[created.profileType]?.label || created.profileType})${linkedCurrent ? ' and linked to this profile' : ''}.${
					autoQueued ?
						openAfter ?
							' Background research running — will open this profile when it finishes…'
						:	' Background research running…'
					:	''
				}`,
			);
		} catch (err: unknown) {
			setSelActionError(err instanceof Error ? err.message : String(err));
		} finally {
			setSelActionBusy(false);
		}
	}
	const profileHighlightMatcher = useMemo(
		() => buildProfileHighlightMatcher(detail, (idOrSlug) => jumpToProfileRef.current(idOrSlug), overviewRelatedProfileLinks),
		[detail, overviewRelatedProfileLinks],
	);

	const loadGlobalAlignments = useCallback(async () => {
		setLoadingGlobalAlign(true);
		try {
			const params = new URLSearchParams();
			if (alignKindFilter) params.set('kind', alignKindFilter);
			if (alignStatusFilter) params.set('status', alignStatusFilter);
			if (alignProfileFilter.trim()) params.set('profileId', alignProfileFilter.trim());
			params.set('sort', alignScoreSort);
			params.set('limit', String(ALIGN_PAGE_SIZE));
			params.set('offset', String(alignOffset));
			const res = await fetch(`/api/profiles/alignments?${params.toString()}`, { cache: 'no-store' });
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || `Failed (${res.status})`);
			setGlobalAlignments(Array.isArray(data.alignments) ? data.alignments : []);
			setGlobalAlignTotal(Number(data.total || 0));
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setLoadingGlobalAlign(false);
		}
	}, [alignKindFilter, alignStatusFilter, alignProfileFilter, alignScoreSort, alignOffset]);
	useEffect(() => {
		setAlignEvidenceOpenAll(false);
	}, [alignKindFilter, alignStatusFilter, alignProfileFilter, alignScoreSort, alignOffset]);


	// Client-only hydrate: do not clobber a persist merge that already ran in this tick.
	useEffect(() => {
		const initial = readViewHistory();
		setViewHistory((prev) => {
			if (prev.length > 0) {
				viewHistoryRef.current = prev;
				return prev;
			}
			viewHistoryRef.current = initial;
			return initial;
		});
	}, []);

	useEffect(() => {
		viewHistoryRef.current = viewHistory;
	}, [viewHistory]);

	// Restore type tab from localStorage after mount (SSR always starts at all).
	// URL note path wins so reload of /profiles/notes/<id> reopens Notes + that note.
	useEffect(() => {
		const pathNote =
			(typeof window !== 'undefined' ? parseProfilesPathname(window.location.pathname).noteId : null) ||
			initialNoteId ||
			null;
		if (pathNote) {
			setTypeFilter(NOTES_FILTER);
			setSelectedNoteId(pathNote);
			setSelectedId(null);
		} else {
			const stored = readStoredTypeFilter();
			if (stored !== typeFilter) setTypeFilter(stored);
		}
		setTypeFilterReady(true);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only hydrate
	}, []);

	// Restore header search text after mount (SSR always starts empty).
	useEffect(() => {
		const stored = readStoredSearchQuery();
		if (stored) {
			setQuery(stored);
			setQueryDraft(stored);
		}
		setSearchQueryReady(true);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only hydrate
	}, []);

	// Restore purple “hydration finished” sidebar pins after mount (SSR-stable empty first paint).
	useEffect(() => {
		const { keys, cards } = readHydratedUnreadStore();
		if (keys.length) {
			const next = new Set(keys);
			hydratedUnreadKeysRef.current = next;
			setHydratedUnreadKeys(next);
		}
		if (cards.length) {
			hydrationFinishedProfilesRef.current = cards;
			setHydrationFinishedProfiles(cards);
		}
	}, []);

	// Do NOT re-import unfiltered /api/profiles/left-rail-unread on reload
	// (hundreds of milestone pins). Exception: cron CRD discoveries (`source=crd-gap-scan`)
	// are intentionally imported → purple + top of left rail until opened.
	useEffect(() => {
		if (mainView !== 'profile' && mainView !== 'tree') return;
		let cancelled = false;
		const pullCrdDiscoveries = async () => {
			if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
			try {
				const res = await fetch('/api/profiles/left-rail-unread?source=crd-gap-scan&limit=80', {
					cache: 'no-store',
				});
				const data = (await res.json()) as {
					ok?: boolean;
					rows?: Array<{ id?: string; slug?: string }>;
				};
				if (cancelled || !res.ok || !data?.ok || !Array.isArray(data.rows)) return;
				const keys = data.rows.flatMap((r) => [r.id, r.slug].filter(Boolean) as string[]);
				if (keys.length) markHydratedUnread(keys);
			} catch {
				/* non-fatal */
			}
		};
		void pullCrdDiscoveries();
		const interval = window.setInterval(() => void pullCrdDiscoveries(), 60_000);
		const onVisible = () => {
			if (document.visibilityState === 'visible') void pullCrdDiscoveries();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			cancelled = true;
			window.clearInterval(interval);
			document.removeEventListener('visibilitychange', onVisible);
		};
	}, [mainView, markHydratedUnread]);

	// Remember the type tab (All Profiles, People, …) across browser refresh.
	useEffect(() => {
		if (!typeFilterReady) return;
		writeStoredTypeFilter(typeFilter);
	}, [typeFilter, typeFilterReady]);

	// Remember search box text across browser refresh (clear ✕ / Home removes it).
	useEffect(() => {
		if (!searchQueryReady) return;
		writeStoredSearchQuery(queryDraft || query);
	}, [queryDraft, query, searchQueryReady]);

	useEffect(() => {
		// Scroll-append owns in-flight fetches via pagerFetchRef; skip the debounced
		// reload so aborts cannot drop the winning page.
		if (pagerFetchRef.current) return;
		const timer = setTimeout(() => {
			if (pagerFetchRef.current) return;
			void loadList();
		}, 120);
		return () => clearTimeout(timer);
	}, [loadList]);

	/** Lazy-load more sidebar rows near the bottom — keep already-visible rows cached in state. */
	useEffect(() => {
		const el = sidebarListRef.current;
		if (!el) return;
		let ticking = false;
		const onScroll = () => {
			if (ticking) return;
			ticking = true;
			requestAnimationFrame(() => {
				ticking = false;
				if (loadingMoreRef.current || listExhaustedRef.current || pagerFetchRef.current) return;
				if (loadingList) return;
				const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
				if (remaining > 240) return;
				void loadList({ append: true });
			});
		};
		el.addEventListener('scroll', onScroll, { passive: true });
		return () => el.removeEventListener('scroll', onScroll);
	}, [loadList, loadingList, typeFilter]);

	/** Keep category-tab counts (People, Firms, …) live while backfills / imports run. */
	useEffect(() => {
		let cancelled = false;
		const refreshStats = async () => {
			if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
			try {
				const res = await fetch('/api/profiles?statsOnly=1', { cache: 'no-store' });
				const data = await res.json();
				if (!cancelled && res.ok && data?.ok && data.stats) {
					setStats(data.stats as ProfileStats);
				}
			} catch {
				/* non-fatal */
			}
		};
		const interval = window.setInterval(() => {
			void refreshStats();
		}, 15_000);
		const onVisible = () => {
			if (document.visibilityState === 'visible') void refreshStats();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			cancelled = true;
			window.clearInterval(interval);
			document.removeEventListener('visibilitychange', onVisible);
		};
	}, []);

	/**
	 * Fallback quiet left-panel refresh. Primary path is profile_events SSE;
	 * keep a slow poll when SSE is down or as a safety net.
	 */
	useEffect(() => {
		if (mainView !== 'profile' && mainView !== 'tree') return;
		let cancelled = false;
		const refreshLeft = () => {
			if (cancelled) return;
			if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
			void loadList({ quiet: true });
		};
		const ms = profileEventsSseConnected ? 60_000 : 12_000;
		const interval = window.setInterval(refreshLeft, ms);
		const onVisible = () => {
			if (document.visibilityState === 'visible') refreshLeft();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			cancelled = true;
			window.clearInterval(interval);
			document.removeEventListener('visibilitychange', onVisible);
		};
	}, [mainView, loadList, profileEventsSseConnected]);

	/**
	 * Event-driven invalidation: tail profile_events via SSE so Ollama / fill-all
	 * writes float into the left list (and open profile) without a hard reload.
	 */
	useEffect(() => {
		if (mainView !== 'profile' && mainView !== 'tree') {
			setProfileEventsSseConnected(false);
			return;
		}
		if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;

		let closed = false;
		let listDebounce: number | null = null;
		let detailDebounce: number | null = null;
		let es: EventSource | null = null;
		let lastEventId = 0;
		const pendingSlugs = new Set<string>();

		const flushList = () => {
			listDebounce = null;
			pendingSlugs.clear();
			void loadList({ quiet: true });
		};

		const open = () => {
			if (closed) return;
			const q = lastEventId > 0 ? `?after=${lastEventId}` : '';
			es = new EventSource(`/api/profiles/events/stream${q}`);
			es.addEventListener('ready', () => {
				if (!closed) setProfileEventsSseConnected(true);
			});
			es.addEventListener('profile', (ev) => {
				if (closed) return;
				try {
					const data = JSON.parse(String((ev as MessageEvent).data || '{}')) as {
						eventId?: number;
						slug?: string;
						eventType?: string;
					};
					const eventId = Number(data.eventId || 0);
					if (eventId > lastEventId) lastEventId = eventId;
					const slug = String(data.slug || '').trim();
					if (slug) pendingSlugs.add(slug);

					if (listDebounce != null) window.clearTimeout(listDebounce);
					listDebounce = window.setTimeout(flushList, 2500);

					const matchesOpen =
						Boolean(slug) &&
						(slug === selectedIdRef.current ||
							slug === detailSlugRef.current ||
							slug === detailIdRef.current);
					if (!matchesOpen) return;

					if (profileEditingRef.current || savingCoreRef.current) {
						setRemoteUpdateAvailable(true);
						return;
					}
					if (detailDebounce != null) window.clearTimeout(detailDebounce);
					detailDebounce = window.setTimeout(() => {
						detailDebounce = null;
						const key = selectedIdRef.current;
						if (!key) return;
						if (profileEditingRef.current || savingCoreRef.current) {
							setRemoteUpdateAvailable(true);
							return;
						}
						void loadDetail(key, { quiet: true });
						setRemoteUpdateAvailable(false);
					}, 800);
				} catch {
					/* ignore malformed */
				}
			});
			es.onerror = () => {
				setProfileEventsSseConnected(false);
				try {
					es?.close();
				} catch {
					/* ignore */
				}
				es = null;
				if (closed) return;
				window.setTimeout(open, 4000);
			};
		};

		open();
		return () => {
			closed = true;
			setProfileEventsSseConnected(false);
			if (listDebounce != null) window.clearTimeout(listDebounce);
			if (detailDebounce != null) window.clearTimeout(detailDebounce);
			try {
				es?.close();
			} catch {
				/* ignore */
			}
		};
	}, [mainView, loadList, loadDetail]);

	// Keep open-profile identity refs fresh for SSE route matching.
	useEffect(() => {
		detailSlugRef.current = detail?.profile?.slug || null;
		detailIdRef.current = detail?.profile?.id || null;
	}, [detail?.profile?.slug, detail?.profile?.id]);

	// Clear remote-update pill when navigating to another card.
	useEffect(() => {
		setRemoteUpdateAvailable(false);
	}, [selectedId]);

	// Do not reload History (or any tab) when viewHistory updates — selecting a card
	// must not reshuffle the left rail. History list refreshes on tab/filter/query load only.

	// Record selected-row viewport offset on user scroll / selection (manual scroll stays normal).
	useEffect(() => {
		const list = sidebarListRef.current;
		if (!list) return;
		const record = () => {
			const selected = selectedRowRef.current;
			const id = String(selectedIdRef.current || '').trim();
			if (!selected || !id) {
				sidebarSelectedAnchorRef.current = null;
				return;
			}
			sidebarSelectedAnchorRef.current = {
				id,
				offsetWithinList: selected.offsetTop - list.scrollTop,
			};
		};
		record();
		list.addEventListener('scroll', record, { passive: true });
		return () => list.removeEventListener('scroll', record);
	}, [selectedId]);

	// After list mutations, restore the selected row to the same viewport Y (do not chase off-screen rows).
	useLayoutEffect(() => {
		if (sidebarArrowNavPendingRef.current) return;
		const list = sidebarListRef.current;
		const selected = selectedRowRef.current;
		const anchor = sidebarSelectedAnchorRef.current;
		const id = String(selectedIdRef.current || '').trim();
		if (!list || !selected || !anchor || !id || anchor.id !== id) return;
		const listHeight = list.clientHeight;
		if (listHeight <= 0) return;
		// Only stabilize when the selected card is (or was meant to be) in the visible band.
		if (anchor.offsetWithinList < -8 || anchor.offsetWithinList > listHeight + 8) return;
		const nextScroll = selected.offsetTop - anchor.offsetWithinList;
		if (Math.abs(list.scrollTop - nextScroll) > 1) {
			list.scrollTop = nextScroll;
		}
	}, [profiles, hydrationFinishedProfiles, selectedId, loadingMore, typeFilter, query]);

	// research-fill-all status poll (gear label + hydration lock for open profile)
	// Idle: 20s. Running: 4s. Hidden tab: 30s. Fixed 4s forever was ~15% of :3333 request volume.
	useEffect(() => {
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const schedule = (ms: number) => {
			if (cancelled) return;
			if (timer) window.clearTimeout(timer);
			timer = window.setTimeout(() => void tick(), ms);
		};
		const tick = async () => {
			if (cancelled) return;
			if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
				schedule(30_000);
				return;
			}
			let running = false;
			try {
				const res = await fetch('/api/profiles/research-fill-all?t=' + Date.now(), { cache: 'no-store' });
				const data = await res.json().catch(() => null);
				if (cancelled || !data?.ok) {
					schedule(20_000);
					return;
				}
				running = Boolean(data.running);
				setResearchFillAllRunning(running);
				setResearchFillAllCurrentSlug(
					running && data.lastSlug ? String(data.lastSlug) : null,
				);
			} catch {
				/* ignore */
			}
			schedule(running ? 4_000 : 20_000);
		};
		void tick();
		const onVisible = () => {
			if (document.visibilityState === 'visible') schedule(0);
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			cancelled = true;
			if (timer) window.clearTimeout(timer);
			document.removeEventListener('visibilitychange', onVisible);
		};
	}, []);

	// Fill-all: when the worker leaves a slug, that profile finished hydrating — purple queue card.
	useEffect(() => {
		const prev = prevFillAllSlugRef.current;
		const cur = researchFillAllCurrentSlug;
		if (prev && prev !== cur) {
			markHydratedUnread([prev]);
		}
		if (prev && !researchFillAllRunning && !cur) {
			markHydratedUnread([prev]);
		}
		prevFillAllSlugRef.current = cur;
	}, [researchFillAllCurrentSlug, researchFillAllRunning, markHydratedUnread]);

	// Bookmark count + id set for left-rail gold corners.
	useEffect(() => {
		let cancelled = false;
		void (async () => {
			try {
				const res = await fetch('/api/profiles/bookmarks?countOnly=1', { cache: 'no-store' });
				const data = await res.json().catch(() => ({}));
				if (!cancelled && res.ok && data?.ok && typeof data.total === 'number') {
					setBookmarkCount(data.total);
				}
			} catch {
				/* non-fatal */
			}
			if (!cancelled) void refreshBookmarkedIds();
			void fetch('/api/profiles/notes?countOnly=1', { cache: 'no-store' })
				.then((r) => r.json())
				.then((d) => {
					if (!cancelled && d?.ok && typeof d.total === 'number') setNoteCount(d.total);
				})
				.catch(() => undefined);
		})();
		return () => {
			cancelled = true;
		};
	}, [refreshBookmarkedIds]);

	// Persist viewed profiles into History (newest first, max HISTORY_LIMIT).
	useEffect(() => {
		if (!detail?.profile?.id || mainView !== 'profile') return;
		const p = detail.profile;
		const bestHistLoc =
			detail.locations?.find((l) => l.role === 'hq' || l.role === 'residence') || detail.locations?.[0] || null;
		const locFromDetail =
			formatSidebarLocationLabel(bestHistLoc) || formatSidebarLocationLabel(p.primaryLocation);
		const historyCrd = resolveProfileFinraCrd(p.profileType, p.metadata, detail.identifiers);
		const entry: ViewHistoryEntry = {
			id: p.id,
			slug: p.slug,
			name: p.name,
			profileType: p.profileType,
			primaryLocation: locFromDetail,
			countryCodes: p.countryCodes || [],
			alternateNames: p.alternateNames || [],
			finraCrd: historyCrd,
			endDate: p.endDate ?? null,
			viewedAt: new Date().toISOString(),
		};
		setViewHistory((prev) => {
			// Prefer in-memory list; if persist races ahead of hydrate, fall back to ref / localStorage.
			const base =
				prev.length > 0 ? prev
				: viewHistoryRef.current.length > 0 ? viewHistoryRef.current
				: readViewHistory();
			const prior = base.find((e) => e.id === entry.id || e.slug === entry.slug);
			const merged: ViewHistoryEntry =
				prior ?
					{
						...prior,
						...entry,
						primaryLocation: entry.primaryLocation || prior.primaryLocation,
						finraCrd: entry.finraCrd || prior.finraCrd,
						alternateNames: entry.alternateNames && entry.alternateNames.length > 0 ? entry.alternateNames : prior.alternateNames,
					}
				:	entry;
			const alreadyTop = base[0]?.id === entry.id || base[0]?.slug === entry.slug;
			if (alreadyTop) {
				const next = [merged, ...base.slice(1)];
				writeViewHistory(next);
				viewHistoryRef.current = next;
				const sameDisplay =
					base[0].name === merged.name &&
					base[0].primaryLocation === merged.primaryLocation &&
					(base[0].countryCodes || []).join() === (merged.countryCodes || []).join() &&
					(base[0].finraCrd || '') === (merged.finraCrd || '') &&
					(base[0].alternateNames || []).join('\0') === (merged.alternateNames || []).join('\0');
				return sameDisplay && prev.length > 0 ? prev : next;
			}
			const next = [merged, ...base.filter((e) => e.id !== entry.id && e.slug !== entry.slug)].slice(0, HISTORY_LIMIT);
			writeViewHistory(next);
			viewHistoryRef.current = next;
			return next;
		});
	}, [detail, mainView]);

	useEffect(() => {
		let cancelled = false;
		void (async () => {
			try {
				const res = await fetch('/flags/country.json', { cache: 'force-cache' });
				if (!res.ok) return;
				const rows = (await res.json()) as Array<{ code?: string; name?: string }>;
				if (cancelled || !Array.isArray(rows)) return;
				const opts = rows
					.map((r) => ({
						code: String(r.code || '')
							.trim()
							.toLowerCase(),
						name: String(r.name || '').trim(),
					}))
					.filter((r) => r.code && r.name)
					.sort((a, b) => a.name.localeCompare(b.name));
				// Ensure specials exist even if JSON omits them
				for (const extra of [
					{ code: 'un', name: 'United Nations' },
					{ code: 'eu', name: 'European Union' },
				]) {
					if (!opts.some((o) => o.code === extra.code)) opts.push(extra);
				}
				opts.sort((a, b) => a.name.localeCompare(b.name));
				setCountryOptions(opts);
			} catch {
				/* ignore */
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(() => {
		const onDocMouseDown = (ev: MouseEvent) => {
			if (!countryBoxRef.current) return;
			if (!countryBoxRef.current.contains(ev.target as Node)) setCountryMenuOpen(false);
		};
		document.addEventListener('mousedown', onDocMouseDown);
		return () => document.removeEventListener('mousedown', onDocMouseDown);
	}, []);

	useEffect(() => {
		if (!showChromeMenu) return;
		const onDocMouseDown = (ev: MouseEvent) => {
			if (!chromeMenuRef.current) return;
			if (!chromeMenuRef.current.contains(ev.target as Node)) setShowChromeMenu(false);
		};
		const onKey = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') setShowChromeMenu(false);
		};
		document.addEventListener('mousedown', onDocMouseDown);
		document.addEventListener('keydown', onKey);
		return () => {
			document.removeEventListener('mousedown', onDocMouseDown);
			document.removeEventListener('keydown', onKey);
		};
	}, [showChromeMenu]);

	useEffect(() => {
		if (!selectedId || (mainView !== 'profile' && mainView !== 'tree')) return;
		const timer = setTimeout(() => {
			setConnStatusFilter('all');
			setConnKindFilter('all');
			setNearbyShowFilter('unlinked');
			void loadDetail(selectedId);
		}, 0);
		return () => clearTimeout(timer);
	}, [selectedId, mainView, loadDetail]);

	// Global ArrowUp/Down for the left rail (any focus except form controls); always calls the latest handler.
	const sidebarKeyDownRef = useRef(handleSidebarKeyDown);
	sidebarKeyDownRef.current = handleSidebarKeyDown;
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => sidebarKeyDownRef.current(e);
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	// After ArrowUp/Down selection, move DOM focus to the newly active row and keep it in view.
	useEffect(() => {
		if (!sidebarArrowNavPendingRef.current) return;
		sidebarArrowNavPendingRef.current = false;
		const el = selectedRowRef.current;
		const list = sidebarListRef.current;
		if (!el) return;
		el.focus({ preventScroll: true });
		el.scrollIntoView({ block: 'nearest' });
		// Re-anchor after keyboard nav so later list mutations keep this new viewport Y.
		if (list) {
			const id = String(selectedIdRef.current || '').trim();
			if (id) {
				sidebarSelectedAnchorRef.current = {
					id,
					offsetWithinList: el.offsetTop - list.scrollTop,
				};
			}
		}
	}, [selectedId]);

	const detailFinraCrd =
		detail && (detail.profile.profileType === 'person' || detail.profile.profileType === 'firm') ?
			resolveProfileFinraCrd(detail.profile.profileType, detail.profile.metadata, detail.identifiers)
		:	null;

	// FINRA / SEC disclosures below summary when person|firm has a CRD.
	useEffect(() => {
		if (!detail?.profile?.id || mainView !== 'profile' || !detailFinraCrd) {
			setFinraDisclosures(null);
			setFinraDisclosuresError(null);
			setLoadingFinraDisclosures(false);
			return;
		}
		let cancelled = false;
		setLoadingFinraDisclosures(true);
		setFinraDisclosuresError(null);
		const profileKey = detail.profile.slug || detail.profile.id;
		void (async () => {
			try {
				const res = await fetch(`/api/profiles/${encodeURIComponent(profileKey)}/disclosures`, {
					cache: 'no-store',
				});
				const data = (await res.json()) as (ProfileFinraDisclosures | { ok: false; error?: string }) & {
					skip?: boolean;
					error?: string;
					timeline?: { added?: number; updated?: number; written?: number } | null;
				};
				if (cancelled) return;
				if (!res.ok || (data as { ok?: boolean }).ok === false) {
					setFinraDisclosures(null);
					setFinraDisclosuresError(data.error || `HTTP ${res.status}`);
					return;
				}
				if (data.skip) {
					setFinraDisclosures(null);
					return;
				}
				setFinraDisclosures(data as ProfileFinraDisclosures);
				const added = Number(data.timeline?.added || 0);
				const cleared = Number((data.timeline as { clearedStubs?: number } | null | undefined)?.clearedStubs || 0);
				if (added > 0 || cleared > 0) {
					// New disclosure rows (or stub cleanup) — refresh Timeline tab counts/entries.
					// Skip detail reload while Edit/Apply is open so we do not reset drafts or hang the UI.
					if (!profileEditingRef.current && !savingCoreRef.current) {
						void loadDetail(profileKey);
					}
					if (profileTabRef.current === 'timeline') void loadTimeline(profileKey);
				}
			} catch (err) {
				if (cancelled) return;
				setFinraDisclosures(null);
				setFinraDisclosuresError(err instanceof Error ? err.message : String(err));
			} finally {
				if (!cancelled) setLoadingFinraDisclosures(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [detail?.profile?.id, detail?.profile?.slug, detailFinraCrd, mainView, loadDetail, loadTimeline]);

	// Initial CRD load: Redis/disk cache only (no live BrokerCheck/AdviserInfo on select).
	// Live freshness is explicit Hydrate / finra-sync with force, or cron gap-scan.
	useEffect(() => {
		if (!detail?.profile?.id || mainView !== 'profile' || !detailFinraCrd) return;
		const pType = detail.profile.profileType;
		if (pType !== 'firm' && pType !== 'person') return;
		const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
		const bc = formatFinraScopeLabel(meta.finraBcScope);
		const ia = formatFinraScopeLabel(meta.finraIaScope);
		const hasBc = Boolean(bc);
		const hasIa = Boolean(ia && ia !== 'NOT IN SCOPE');
		const scopesComplete =
			pType === 'person' ? hasBc || hasIa : hasBc && hasIa;
		const syncKey = `${pType}:${detailFinraCrd}:${hasBc ? 'bc' : 'nobc'}:${hasIa ? 'ia' : 'noia'}`;
		const needSync = !scopesComplete && !finraHydrateAttemptedRef.current.has(syncKey);
		if (!needSync) return;
		finraHydrateAttemptedRef.current.add(syncKey);
		let cancelled = false;
		const profileKey = detail.profile.slug || detail.profile.id;
		void (async () => {
			try {
				const body =
					pType === 'firm'
						? { firmCrd: detailFinraCrd, cacheOnly: true, force: false }
						: { individualCrd: detailFinraCrd, cacheOnly: true, force: false };
				const res = await fetch('/api/profiles/finra-sync', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(body),
				});
				const data = (await res.json()) as {
					ok?: boolean;
					firm?: { found?: boolean };
					individual?: { found?: boolean };
				};
				if (cancelled) return;
				const found = pType === 'firm' ? Boolean(data?.firm?.found) : Boolean(data?.individual?.found);
				if (data?.ok && found && !profileEditingRef.current && !savingCoreRef.current) {
					void loadDetail(profileKey);
				}
			} catch {
				/* best-effort — header still shows CRD + FINRA presence chips */
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [detail?.profile?.id, detail?.profile?.slug, detail?.profile?.profileType, detail?.profile?.metadata, detailFinraCrd, mainView, loadDetail]);

	// Browser tab: "Profile Name · Profiles" (or Alignments / Tree Studio / Profiles browse).
	useEffect(() => {
		const prev = document.title;
		let next = 'Profiles';
		if (mainView === 'alignments') {
			next = 'Alignment Triage · Profiles';
		} else if (mainView === 'tree') {
			next = detail?.profile?.name?.trim()
				? `Tree Studio · ${detail.profile.name.trim()}`
				: 'Tree Studio · Profiles';
		} else if (detail?.profile?.name?.trim()) {
			next = `${detail.profile.name.trim()} · Profiles`;
		}
		document.title = next;
		return () => {
			document.title = prev;
		};
	}, [mainView, detail?.profile?.name]);

	// Re-paint detail face when the dossier root remounts (Alignments↔profile, profile switch).
	useEffect(() => {
		if (mainView !== 'profile' && mainView !== 'tree') return;
		const timer = window.setTimeout(() => {
			applyProfileDetailFont(loadProfileDetailFontId(), detailScrollRef.current);
		}, 0);
		return () => window.clearTimeout(timer);
	}, [mainView, selectedId]);

	// Sticky tabs row: show name + flag only after the sentinel scrolls out of the detail pane.
	// Keep the identity node mounted (CSS opacity) so show/hide does not reflow and fight scroll anchoring.
	// On mobile (< lg) the page scrolls (detail pane overflow visible) — observe the viewport instead.
	useEffect(() => {
		if (mainView !== 'profile') {
			setTabsStuck(false);
			return;
		}
		const sentinel = tabsStickySentinelRef.current;
		const detailRoot = detailScrollRef.current;
		if (!sentinel || !detailRoot) {
			setTabsStuck(false);
			return;
		}
		let cancelled = false;
		let io: IntersectionObserver | null = null;
		const mq = window.matchMedia('(max-width: 1023px)');
		const bind = () => {
			io?.disconnect();
			if (cancelled) return;
			// Mobile: null root = viewport (full-page scroll). Desktop: detail pane scrollport.
			const root: Element | null = mq.matches ? null : detailRoot;
			io = new IntersectionObserver(
				([entry]) => {
					if (cancelled || !entry) return;
					// Hysteresis: require the sentinel to clear the root top before sticking;
					// only unstick once it is clearly back inside the scrollport.
					const rootTop = entry.rootBounds?.top ?? 0;
					const top = entry.boundingClientRect.top;
					setTabsStuck((prev) => {
						if (!entry.isIntersecting || top < rootTop - 1) return true;
						if (top > rootTop + 8) return false;
						return prev;
					});
				},
				{ root, threshold: 0, rootMargin: '0px' },
			);
			io.observe(sentinel);
		};
		bind();
		const onMq = () => {
			setTabsStuck(false);
			bind();
		};
		if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMq);
		else mq.addListener(onMq);
		return () => {
			cancelled = true;
			io?.disconnect();
			if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onMq);
			else mq.removeListener(onMq);
		};
	}, [mainView, selectedId, detail?.profile?.id]);

	useEffect(() => {
		setTabsStuck(false);
	}, [selectedId]);

	useEffect(() => {
		if (!selectedId || mainView !== 'profile' || profileTab !== 'timeline') return;
		const timer = setTimeout(() => {
			void loadTimeline(selectedId, {
				includeLinkedEvents: false,
			});
		}, 0);
		return () => clearTimeout(timer);
	}, [selectedId, mainView, profileTab, loadTimeline, detail?.profile?.profileType]);

	// Dashboard knob: focus finished Hydrate / auto-research profiles.
	useEffect(() => {
		let cancelled = false;
		const loadFocusKnob = async () => {
			try {
				const res = await fetch('/api/dashboard/knobs', { cache: 'no-store' });
				const data = (await res.json().catch(() => null)) as {
					ok?: boolean;
					overrides?: Record<string, string>;
				} | null;
				if (cancelled || !data?.ok) return;
				const raw = data.overrides?.PROFILES_FOCUS_ON_ENRICH_COMPLETE;
				// Default on when unset (matches CONFIG_KNOBS defaultValue).
				const on = raw == null || raw === '' || raw === '1' || String(raw).toLowerCase() === 'true';
				setFocusOnEnrichComplete(on);
			} catch {
				/* keep previous / default */
			}
		};
		void loadFocusKnob();
		const onVis = () => {
			if (document.visibilityState === 'visible') void loadFocusKnob();
		};
		document.addEventListener('visibilitychange', onVis);
		return () => {
			cancelled = true;
			document.removeEventListener('visibilitychange', onVis);
		};
	}, []);

	// Keep left-rail blue in sync with OllamaStatusBar "{n} active" (includes slot waiters
	// and peer milestone fan-out relatedSlugs). Prefetch pin cards so peers not on the
	// current directory page still show as blue working.
	useEffect(() => {
		const onActiveProfiles = (ev: Event) => {
			const detail = (ev as CustomEvent<{ slugs?: string[] }>).detail;
			const next = Array.isArray(detail?.slugs)
				? [...new Set(detail.slugs.map((s) => String(s || '').trim()).filter(Boolean))]
				: [];
			setOllamaActiveSlugs((prev) => {
				if (prev.length === next.length && prev.every((s, i) => s === next[i])) return prev;
				return next;
			});
			const known = new Set<string>();
			for (const p of hydrationFinishedProfilesRef.current) {
				if (p.id) known.add(p.id);
				if (p.slug) known.add(p.slug);
			}
			for (const p of profilesRef.current || []) {
				if (p.id) known.add(p.id);
				if (p.slug) known.add(p.slug);
			}
			for (const k of next) {
				if (!known.has(k)) void fetchHydrationFinishedCard(k, { bumpToTop: false });
			}
		};
		window.addEventListener('ai-research-active-profiles', onActiveProfiles);
		return () => window.removeEventListener('ai-research-active-profiles', onActiveProfiles);
	}, [fetchHydrationFinishedCard]);

	// Auto-refresh while background auto-research / Timeline build is queued or running.
	// `autoResearchWatchKey` keeps polling even after navigating to another profile.
	const autoResearchState = (detail?.profile?.metadata as { autoResearch?: { status?: string } } | undefined)?.autoResearch?.status;
	const openProfileSlug = detail?.profile?.slug || selectedId || null;
	const openAutoResearchBusy = ['queued', 'running'].includes(
		String(autoResearchState || '').toLowerCase(),
	);
	const fillAllOnOpenProfile =
		Boolean(researchFillAllRunning) &&
		Boolean(openProfileSlug) &&
		Boolean(researchFillAllCurrentSlug) &&
		(researchFillAllCurrentSlug === openProfileSlug ||
			researchFillAllCurrentSlug === detail?.profile?.id);
	const enrichTargetOpen =
		Boolean(enrichingKey) &&
		(enrichingKey === openProfileSlug ||
			enrichingKey === selectedId ||
			enrichingKey === detail?.profile?.id ||
			enrichingKey === detail?.profile?.slug);
	const profileHydrationLocked = Boolean(
		(enriching && enrichTargetOpen) || openAutoResearchBusy || fillAllOnOpenProfile,
	);
	/** Gear fill-all / enrich / watched auto-research — left column is completed purple cards only. */
	const inHydrationFlow = Boolean(
		researchFillAllRunning ||
			researchFillAllStarting ||
			enriching ||
			autoResearchWatchKey ||
			openAutoResearchBusy,
	);
	inHydrationFlowRef.current = inHydrationFlow;

	// Leave hydration flow → restore the normal left list.
	useEffect(() => {
		const was = wasInHydrationFlowRef.current;
		wasInHydrationFlowRef.current = inHydrationFlow;
		if (was && !inHydrationFlow && mainView === 'profile') {
			void loadList({ resetOffset: true });
		}
	}, [inHydrationFlow, mainView, loadList]);

	useEffect(() => {
		const openSt = String(autoResearchState || '').toLowerCase();
		const openKey =
			openSt === 'running' || openSt === 'queued' ?
				detail?.profile?.slug || detail?.profile?.id || null
			:	null;
		const key = autoResearchWatchKey || openKey;
		if (!key) return;
		let cancelled = false;
		let attempts = 0;
		const selectedIdRef = { current: selectedId };
		selectedIdRef.current = selectedId;
		const timer = setInterval(async () => {
			if (cancelled) return;
			attempts += 1;
			// ~6 minutes at 4s — matches enrich maxDuration / Ollama Timeline build
			if (attempts > 90) {
				clearInterval(timer);
				setAutoResearchWatchKey(null);
				return;
			}
			try {
				const res = await fetch(`/api/profiles/${encodeURIComponent(key)}`, { cache: 'no-store' });
				const data = await res.json();
				if (cancelled || !res.ok || !data?.ok) return;
				const nextStatus = String(
					(data.profile?.metadata as { autoResearch?: { status?: string } } | undefined)?.autoResearch?.status || '',
				).toLowerCase();
				const prof = data.profile as ProfileDetail['profile'] | undefined;
				const stillViewing =
					Boolean(prof) &&
					(selectedIdRef.current === prof?.id ||
						selectedIdRef.current === prof?.slug ||
						selectedIdRef.current === key);
				if (nextStatus === 'running' || nextStatus === 'queued') {
					if (stillViewing) setDetail(data as ProfileDetail);
					return;
				}
				clearInterval(timer);
				setAutoResearchWatchKey(null);
				const focusTarget = prof?.slug || prof?.id || key;
				// Purple left-card until the user clicks it (auto-focus does not clear).
				// Peer profiles that received Timeline milestone appends also count as updated → top purple.
				if (nextStatus === 'completed' || nextStatus === 'failed' || !nextStatus) {
					const peerMs = (
						data.profile?.metadata as {
							autoResearch?: {
								stages?: {
									internetCrawl?: {
										peerMilestones?: { profileIds?: string[]; slugs?: string[] };
									};
								};
							};
						} | undefined
					)?.autoResearch?.stages?.internetCrawl?.peerMilestones;
					const peerKeys = [
						...(Array.isArray(peerMs?.profileIds) ? peerMs.profileIds : []),
						...(Array.isArray(peerMs?.slugs) ? peerMs.slugs : []),
					];
					markHydratedUnread([focusTarget, prof?.slug, prof?.id, key, ...peerKeys]);
				}
				if (stillViewing && prof) {
					setDetail(data as ProfileDetail);
					await loadTimeline(prof.id || key, {
						includeLinkedEvents: false,
					});
				} else if (
					!researchStopHoldRef.current &&
					focusOnEnrichCompleteRef.current &&
					focusTarget
				) {
					const label = String(prof?.name || '').trim();
					jumpToProfileRef.current(focusTarget);
					setBanner(
						label ?
							`Hydrate finished — focused “${label}”.`
						:	'Hydrate finished — focused that profile.',
					);
				}
				await loadList({ resetOffset: true });
			} catch {
				/* ignore transient poll error */
			}
		}, 4000);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [
		autoResearchWatchKey,
		autoResearchState,
		detail?.profile?.id,
		detail?.profile?.slug,
		selectedId,
		loadTimeline,
		loadList,
		markHydratedUnread,
	]);

	// Resolve ## Related profiles / ## Linked ... / ## See also bullets into clickable in-app profile links.
	useEffect(() => {
		if (!detail?.profile?.id || mainView !== 'profile') {
			setOverviewRelatedProfileLinks(null);
			return;
		}
		const profileId = detail.profile.id;
		const summary = String(detail.profile.summary || '');
		const blocks = parseSummaryBlocks(summary, { sourceDate: detail.profile.startDate });

		// Pre-populate from already-loaded connected profiles (0ms instant hits).
		const initial: Record<string, OverviewEventLink> = {};
		for (const l of detail.links || []) {
			const isFrom = l.fromProfileId === profileId;
			const peerId = isFrom ? l.toProfileId : l.fromProfileId;
			const peerSlug = isFrom ? l.toSlug : l.fromSlug;
			const peerName = isFrom ? l.toName : l.fromName;
			if (!peerId || !peerName) continue;
			initial[peerName] = { id: peerId, slug: peerSlug || peerId, name: peerName };
		}

		// Collect entity candidates from Related/See also bullets, Markdown tables (e.g. Institutional & Operational Profile),
		// bolded proper nouns, subnames, and uppercase acronyms so any existing profile in the DB links inline.
		const queries: string[] = [];
		const pushQ = (s: string) => {
			const t = String(s || '')
				.replace(/\*\*|__|\*/g, '')
				.replace(/^`|`$/g, '')
				.replace(/\s+/g, ' ')
				.trim();
			if (t.length < 3 || t.length > 100 || /^https?:\/\//i.test(t) || /^\(?\d{3}\)?[-.\s]\d{3}/.test(t)) return;
			if (!queries.includes(t)) queries.push(t);
		};
		const extractInlineEntityCandidates = (rawText: string) => {
			const src = String(rawText || '');
			const TITLE_PREFIX_RE =
				/^(?:Chief\s+Justice|Associate\s+Justice|Justice|Judge|Principal\s+Chief|Chief|President|Vice\s+President|Governor|Senator|Secretary|Director|Executive\s+Director|Commissioner|Attorney\s+General)\s+/i;
			// 1. Bolded phrases (**Bobby Yandell**, **White House**, **U.S. Supreme Court opinion by Justice Sonia Sotomayor**, etc.)
			for (const m of src.matchAll(/\*\*([^*\n]{3,110})\*\*/g)) {
				const inner = m[1]!.replace(/:$/, '').trim();
				if (inner && /[A-Z]/.test(inner)) {
					const base = inner.replace(/\s*\([^)]+\)\s*$/, '').trim();
					// If bold span combines two entities via "opinion by", "ruling by", "by Justice", etc., split into separate entity candidates!
					const clauseParts = base.split(/\s+(?:opinion\s+by|ruling\s+by|decision\s+by|authored\s+by|led\s+by|by)\s+/i);
					if (clauseParts.length > 1) {
						for (const cp of clauseParts) {
							const cleanPart = cp.trim();
							if (cleanPart.length >= 3) {
								pushQ(cleanPart);
								const strippedTitle = cleanPart.replace(TITLE_PREFIX_RE, '').trim();
								if (strippedTitle.length >= 4 && strippedTitle !== cleanPart) pushQ(strippedTitle);
							}
						}
					} else {
						pushQ(inner);
						if (base && base !== inner) pushQ(base);
						const strippedTitle = base.replace(TITLE_PREFIX_RE, '').trim();
						if (strippedTitle.length >= 4 && strippedTitle !== base) pushQ(strippedTitle);
					}
				}
			}
			// 2. Parenthetical uppercase acronyms (HUD), (DOI), (NAHASDA), (CHAP), (LEAP), (HACNO), (TDHE)
			for (const m of src.matchAll(/\(([A-Z][A-Z0-9&-]{2,9})\)/g)) {
				pushQ(m[1]!);
			}
			// 3. Standalone uppercase acronyms (3–7 chars, e.g. HUD, DOI, USDA, NAHASDA)
			for (const m of src.matchAll(/\b([A-Z]{3,7})\b/g)) {
				const tok = m[1]!;
				if (
					!/^(?:THE|AND|FOR|NOT|ARE|BUT|ALL|HAS|WAS|HIS|HER|ITS|OUR|WHO|MAY|CAN|INC|LLC|LTD|USA|EST|SEQ|BOX|TOLL|NID|GIS|GPS|URL|PDF|CSV|SQL|API|MAX|MIN|AVG|REF|ZIP|FIPS|EIN|CRD|CIK|ELEV|LAT|LON)$/.test(
						tok,
					)
				) {
					pushQ(tok);
				}
			}
		};

		let inRelatedSection = false;
		for (const b of blocks) {
			if (b.kind === 'heading') {
				inRelatedSection = /^(?:related|linked|see also|connections?|peers?)\b/i.test(b.text.trim());
				continue;
			}
			if (b.kind === 'table') {
				for (const cells of b.rows) {
					// Check value cells (index >= 1) thoroughly: full text, bold names, parenthetical acronyms, semicolon/comma clauses
					for (let ci = 1; ci < cells.length; ci++) {
						const cell = cells[ci] || '';
						extractInlineEntityCandidates(cell);
						const plain = cell
							.replace(/\*\*|__|\*|`/g, '')
							.replace(/\s+/g, ' ')
							.trim();
						if (plain.length >= 4 && plain.length <= 90) pushQ(plain);
						const beforeParen = plain
							.replace(/\s*\([^)]*\)\s*/g, ' ')
							.replace(/\s+/g, ' ')
							.trim();
						if (beforeParen.length >= 4 && beforeParen.length <= 90) pushQ(beforeParen);
						for (const seg of plain.split(/\s*[;·]\s*/)) {
							if (seg.length >= 4 && seg.length <= 80) pushQ(seg);
						}
					}
				}
			}
			if (b.kind === 'grid') {
				for (const row of b.rows) {
					extractInlineEntityCandidates(row.value);
					if (!/^(?:see(?:\s+also)?|related(?:\s+profiles?)?|linked(?:\s+profiles?)?)$/i.test(String(row.label || '').trim())) {
						continue;
					}
					const cleanedVal = String(row.value || '')
						.replace(/\.\s*$/, '')
						.trim();
					if (cleanedVal.includes('·')) {
						for (const seg of cleanedVal.split(/\s*·\s*/)) pushQ(seg.replace(/\.\s*$/, ''));
					} else {
						pushQ(cleanedVal);
					}
				}
			}
			if (b.kind === 'bullets') {
				for (const e of b.entries) {
					if (e.href) continue;
					if (e.title) extractInlineEntityCandidates(`**${e.title}**`);
					if (e.text) extractInlineEntityCandidates(e.text);
					if (inRelatedSection) {
						if (e.title) pushQ(e.title);
						if (e.text) {
							pushQ(e.text);
							if (e.text.includes('·')) {
								for (const seg of e.text.split(/\s*·\s*/)) pushQ(seg);
							}
						}
					}
				}
			}
			if (b.kind === 'prose') {
				extractInlineEntityCandidates(b.text);
			}
			if (b.kind === 'timeline') {
				for (const e of b.entries) {
					extractInlineEntityCandidates(e.text);
					for (const party of extractDeedPartyNameCandidates(e.text)) pushQ(party);
				}
			}
		}

		// Timeline-tab land_records parties (same peer matcher drives Overview + Timeline highlights).
		for (const entry of detail.recentTimeline || []) {
			if (String(entry.angle || '').toLowerCase() !== 'land_records') continue;
			const blob = `${entry.title || ''}\n${entry.summary || ''}`;
			for (const party of extractDeedPartyNameCandidates(blob)) pushQ(party);
		}

		if (Object.keys(initial).length) {
			setOverviewRelatedProfileLinks(initial);
		}
		if (queries.length === 0) {
			if (!Object.keys(initial).length) setOverviewRelatedProfileLinks(null);
			return;
		}

		let cancelled = false;
		const timer = setTimeout(() => {
			void (async () => {
				try {
					const res = await fetch('/api/profiles/resolve-historic-events', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							titles: queries.slice(0, 80),
							excludeProfileId: profileId,
							allTypes: true,
						}),
					});
					const data = await res.json();
					if (!cancelled && data?.ok && data.links && typeof data.links === 'object') {
						const merged = { ...initial, ...(data.links as Record<string, OverviewEventLink>) };
						setOverviewRelatedProfileLinks(Object.keys(merged).length ? merged : null);
					}
				} catch {
					/* best effort */
				}
			})();
		}, 0);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [
		detail?.profile?.id,
		detail?.profile?.summary,
		detail?.profile?.startDate,
		detail?.links,
		detail?.recentTimeline,
		mainView,
	]);

	/** Historic Events & Regions peers → Overview summary Timeline + Timeline tab.
	 * Actor cards (firm/person/…) keep their own chronology scoped; ecosystem hubs
	 * (global-institutional-re, prized-corporate-re, krupp multifamily, …) stay under
	 * Connected Profiles instead of flooding the primary Timeline rail (BAM was showing
	 * peer Greystar/Prologis rows via this fold while SQLite only had 1–3 own entries). */
	const historicEventAndRegionLinks = useMemo(() => {
		if (!detail?.profile?.id) return [] as HistoricEventRegionLink[];
		const ptype = detail.profile.profileType;
		const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
		const skipEcosystemFold =
			meta.entityKind === 'vendor_ecosystem_hub' ||
			meta.entityKind === 'role_layer' ||
			meta.entityKind === 'street_corridor' ||
			meta.addressListUndated === true ||
			meta.formatMode === 'address_bullet_list' ||
			meta.overviewStyle === 'lead_plus_address_list' ||
			meta.noAccountRosterInvented === true;
		const foldPeersIntoTimeline =
			(ptype === 'historic_event' || ptype === 'region' || ptype === 'structure') && !skipEcosystemFold;
		if (!foldPeersIntoTimeline) return [] as HistoricEventRegionLink[];
		const empPeerIds = new Set(
			ptype === 'person' ?
				detail.employmentHistory.map((e) => e.orgProfileId).filter((x): x is string => Boolean(x))
			:	[],
		);
		return collectHistoricEventAndRegionLinks(detail.profile, detail.links, detail.aliases, empPeerIds);
	}, [detail]);

	const historicSummaryTimelineEntries = useMemo(() => {
		if (!detail?.profile?.id || historicEventAndRegionLinks.length === 0) return [] as SummaryTimelineEntry[];
		return historicLinksToSummaryTimelineEntries(historicEventAndRegionLinks, detail.profile.id);
	}, [detail?.profile?.id, historicEventAndRegionLinks]);

	const historicTimelineTabEntries = useMemo(() => {
		if (!detail?.profile?.id || historicEventAndRegionLinks.length === 0) return [] as TimelineEntry[];
		return historicLinksToTimelineEntries(historicEventAndRegionLinks, detail.profile.id);
	}, [detail?.profile?.id, historicEventAndRegionLinks]);

	/** Ownership / Group PERSON BRIDGE tenures folded into Timeline tab + overview rail. */
	const ownershipBridgeTimelineTabEntries = useMemo(() => {
		if (!detail?.profile?.id) return [] as TimelineEntry[];
		return ownershipBridgesToTimelineEntries(detail.ownershipBridgePeople || [], detail.profile.id);
	}, [detail?.profile?.id, detail?.ownershipBridgePeople]);

	const ownershipBridgeSummaryTimelineEntries = useMemo(() => {
		if (!detail?.profile?.id) return [] as SummaryTimelineEntry[];
		return ownershipBridgesToSummaryTimelineEntries(detail.ownershipBridgePeople || []);
	}, [detail?.profile?.id, detail?.ownershipBridgePeople]);

	const overviewExtraTimelineEntries = useMemo(
		() => [...historicSummaryTimelineEntries, ...ownershipBridgeSummaryTimelineEntries],
		[historicSummaryTimelineEntries, ownershipBridgeSummaryTimelineEntries],
	);

	const timelineTabExtraEntries = useMemo(
		() => [...historicTimelineTabEntries, ...ownershipBridgeTimelineTabEntries],
		[historicTimelineTabEntries, ownershipBridgeTimelineTabEntries],
	);

	const timelineDisplayCount = useMemo(() => {
		const db =
			timeline && detail?.profile?.id && timeline.profile?.id === detail.profile.id ?
				Number(timeline.totalEntries || 0)
			:	Number(detail?.counts?.timelineEntries || 0);
		return db + ownershipBridgeTimelineTabEntries.length;
	}, [timeline, detail?.profile?.id, detail?.counts?.timelineEntries, ownershipBridgeTimelineTabEntries.length]);

	// Historic events: resolve Overview Timeline claims → event profiles (same linking as Timeline tab).
	useEffect(() => {
		if (!detail?.profile?.id || mainView !== 'profile') return;
		if (detail.profile.profileType !== 'historic_event') {
			setOverviewEventLinks(null);
			return;
		}
		const profileId = detail.profile.id;
		const summary = String(detail.profile.summary || '');
		const claims: string[] = [];
		for (const m of summary.matchAll(/^-\s+\*\*[^*]+\*\*\s+[—–-]\s+(.+)$/gm)) {
			const claim = String(m[1] || '').trim();
			if (claim.length >= 8) claims.push(claim);
		}
		let cancelled = false;
		const timer = setTimeout(() => {
			void (async () => {
				const links: Record<string, OverviewEventLink> = {};
				try {
					// Prefetch own timeline so tab + overview share linkedProfile* resolution.
					const params = new URLSearchParams();
					params.set('detectGaps', '0');
					params.set('includeLinkedEvents', '0');
					params.set('limit', '200');
					const tlRes = await fetch(`/api/profiles/${encodeURIComponent(profileId)}/timeline?${params.toString()}`, { cache: 'no-store' });
					const tlData = await tlRes.json();
					if (tlData?.ok) {
						const tlProfileId = String(tlData?.profile?.id || '');
						if (!cancelled && tlProfileId === profileId && selectedIdRef.current === profileId) {
							setTimeline(tlData as ProfileTimelineResult);
						}
						for (const e of Array.isArray(tlData.entries) ? tlData.entries : []) {
							const slug = e.linkedProfileSlug || e.linkedProfileId;
							if (!slug) continue;
							const hit: OverviewEventLink = {
								id: String(e.linkedProfileId || slug),
								slug: String(e.linkedProfileSlug || slug),
								name: String(e.linkedProfileName || e.title || slug),
							};
							if (e.title && shouldWrapWholeTimelineBulletAsLink(String(e.title), hit)) {
								links[String(e.title)] = hit;
							}
							if (e.summary && shouldWrapWholeTimelineBulletAsLink(String(e.summary), hit)) {
								links[String(e.summary)] = hit;
							}
						}
					}
					if (claims.length) {
						const res = await fetch('/api/profiles/resolve-historic-events', {
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({ titles: claims.slice(0, 80), excludeProfileId: profileId }),
						});
						const data = await res.json();
						if (data?.ok && data.links && typeof data.links === 'object') {
							Object.assign(links, data.links as Record<string, OverviewEventLink>);
						}
					}
				} catch {
					/* keep whatever we have */
				}
				if (!cancelled) setOverviewEventLinks(Object.keys(links).length ? links : null);
			})();
		}, 0);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [detail?.profile?.id, detail?.profile?.profileType, detail?.profile?.summary, mainView]);

	useEffect(() => {
		if (mainView !== 'alignments') return;
		const timer = setTimeout(() => {
			void loadGlobalAlignments();
		}, 0);
		return () => clearTimeout(timer);
	}, [mainView, loadGlobalAlignments]);

	/** Banner / OS-notif body for Sync Names / Sync All Names from alignment counts. */
	function formatNamesSyncDetails(alignment: Record<string, unknown> | null | undefined): string {
		const ms = Number(alignment?.durationMs ?? 0);
		const alias = Number(alignment?.sameEntityAlias ?? 0);
		const nameText = Number(alignment?.possibleMatchNameOnly ?? 0);
		const upserted = Number(alignment?.totalUpserted ?? 0);
		const bits: string[] = [];
		if (alias > 0) bits.push(`${alias.toLocaleString()} same-entity alias`);
		if (nameText > 0) bits.push(`${nameText.toLocaleString()} name/text match${nameText === 1 ? '' : 'es'}`);
		const breakdown =
			bits.length > 0
				? `${bits.join(', ')} (${upserted.toLocaleString()} total)`
				: `${upserted.toLocaleString()} name/text match candidate${upserted === 1 ? '' : 's'}`;
		return `${(ms / 1000).toFixed(1)}s — ${breakdown}`;
	}

	function applySyncNamesReceipt(_raw: unknown, _fallbackSummary: string) {
		// Sync Names sky banner removed — keep Pipeline history only.
		return;
	}

	function dismissSyncNamesReceipt() {
		if (syncNamesReceipt?.jobId) {
			try {
				localStorage.setItem(SYNC_NAMES_RECEIPT_DISMISS_LS, syncNamesReceipt.jobId);
			} catch {
				/* ignore */
			}
		}
		setSyncNamesReceipt(null);
	}

	/** Rehydrate sky-blue Sync Names receipt from Pipeline after refresh. */
	useEffect(() => {
		return; // Sync Names banner disabled

		let cancelled = false;
		(async () => {
			try {
				const res = await fetch('/api/profiles/pipeline/runs?limit=40', { cache: 'no-store' });
				const data = await res.json();
				if (!res.ok || !data?.ok || cancelled) return;
				const runs = Array.isArray(data.runs) ? data.runs : [];
				const hit = runs.find(
					(r: { kind?: string; status?: string; step?: string; run_id?: string; slug?: string }) =>
						String(r?.kind || '') === 'sync_names' &&
						(String(r?.status || '') === 'completed' || String(r?.status || '') === 'ok') &&
						String(r?.step || '').trim(),
				) as
					| { kind?: string; status?: string; step?: string; run_id?: string; slug?: string }
					| undefined;
				if (!hit?.run_id || !hit.step) return;
				let dismissed = '';
				try {
					dismissed = localStorage.getItem(SYNC_NAMES_RECEIPT_DISMISS_LS) || '';
				} catch {
					dismissed = '';
				}
				if (dismissed && dismissed === hit.run_id) return;
				if (cancelled) return;
				setSyncNamesReceipt({
					jobId: String(hit.run_id),
					slug: String(hit.slug || 'system:sync-all-names'),
					summary: String(hit.step),
				});
			} catch {
				/* best-effort */
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	async function handleSync(
		mode: 'names_only' | 'full' | 'align_only',
		opts?: { activityTitle?: string },
	) {
		setSyncing(true);
		setError(null);
		setBanner(null);
		const activityTitle = String(opts?.activityTitle || '').trim();
		try {
			const res = await fetch('/api/profiles/sync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					mode,
					includeKnowledgeCrossMatch: mode !== 'names_only',
					activityTitle: activityTitle || undefined,
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || `Sync failed (${res.status})`);
			if (data.stats) setStats(data.stats as ProfileStats);
			const ms = data.report?.durationMs ?? data.alignment?.durationMs ?? 0;
			const upserted = Number(data.alignment?.totalUpserted ?? 0);
			if (mode === 'names_only') {
				// Sync Names status banner / completion toast removed (Pipeline still records the run).
			} else if (mode === 'full' && /sync all names/i.test(activityTitle)) {
				const msg = `Sync All Names finished in ${(ms / 1000).toFixed(1)}s — corpus ingest + full alignment (${data.stats?.totalProfiles ?? 0} profiles, ${data.stats?.totalAlignments ?? 0} alignments, ${upserted} new candidates).`;
				setBanner(msg);
				void notifyJobComplete({
					title: 'Sync All Names complete',
					body: msg,
					url: '/profiles/pipeline',
					tag: 'sync-all-names',
				});
			} else {
				setBanner(
					mode === 'full'
						? `Synced all corpora & recomputed alignments in ${(ms / 1000).toFixed(1)}s (${data.stats?.totalProfiles ?? 0} profiles, ${data.stats?.totalAlignments ?? 0} alignments).`
						: `Recomputed alignments in ${ms}ms (${upserted} candidates).`,
				);
			}
			await loadList();
			if (selectedId) await loadDetail(selectedId);
			if (mainView === 'alignments') await loadGlobalAlignments();
		} catch (e: unknown) {
			const message = e instanceof Error ? e.message : String(e);
			setError(message);
			if (mode === 'full' && /sync all names/i.test(activityTitle)) {
				void notifyJobComplete({
					title: 'Sync All Names failed',
					body: message,
					url: typeof window !== 'undefined' ? window.location.pathname : '/profiles',
					tag: 'sync-all-names',
				});
			}
		} finally {
			setSyncing(false);
		}
	}

	async function handleResearchFillAll(opts?: { onlySlugs?: string[] }) {
		if (researchFillAllStarting || researchFillAllRunning) return;
		researchStopHoldRef.current = false;
		setResearchFillAllStarting(true);
		setError(null);
		const tabScope = researchFillScopeFromTypeFilter(typeFilter);
		// Gear "Hydrate All" always runs the full all-profiles thin+concrete flow.
		// Only History tab (no selection) and explicit multi-select keep special scopes.
		const explicitOnly = [
			...new Set(
				(opts?.onlySlugs || [])
					.map((k) => String(k || '').trim())
					.filter((k) => Boolean(k) && k.length < 240),
			),
		].slice(0, 500);
		const isHistoryTab = !explicitOnly.length && tabScope.type === 'history';
		const historySeed = isHistoryTab
			? [
					...new Set(
						viewHistoryRef.current
							.flatMap((e) => [e.slug, e.id].filter(Boolean) as string[])
							.map((k) => String(k || '').trim())
							.filter((k) => Boolean(k) && k.length < 240),
					),
				].slice(0, 2000)
			: [];
		const onlySlugs = explicitOnly.length ? explicitOnly : historySeed;
		const isHistoryFill = isHistoryTab;
		const isSelectionFill = explicitOnly.length > 0;
		const isHydrateAll = !isHistoryFill && !isSelectionFill;
		const scope = isHydrateAll
			? { type: 'all', label: 'All Profiles' }
			: isHistoryFill
				? { type: 'history', label: 'History' }
				: { type: 'selection', label: 'Selected' };
		// One selected card = that profile only (no peer crawl-connect). Multi-select / History may grow soft family peers.
		const singleSelectionOnly = isSelectionFill && onlySlugs.length === 1;
		const wantsDeepPersonFamily = isHistoryFill || isSelectionFill || isHydrateAll;
		const wantsCrawlConnect = wantsDeepPersonFamily && !singleSelectionOnly && !isHydrateAll;
		// Purple completed cards (persisted until click) — skip on category/history fills.
		const excludeSlugs =
			explicitOnly.length > 0
				? []
				: [
						...new Set(
							[
								...hydratedUnreadKeysRef.current,
								...hydrationFinishedProfilesRef.current.flatMap((p) => [p.slug, p.id]),
							]
								.map((k) => String(k || '').trim())
								.filter(Boolean),
						),
					];
		try {
			if (isHistoryFill && !onlySlugs.length) {
				setError('History is empty — open profiles first, then Hydrate History.');
				return;
			}
			const res = await fetch('/api/profiles/research-fill-all', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					action: 'start',
					type: isSelectionFill ? 'selection' : isHistoryFill ? 'history' : 'all',
					thinConcreteFirst: isHydrateAll ? true : undefined,
					excludeSlugs,
					...(onlySlugs.length ? { onlySlugs, seedSlugs: onlySlugs } : {}),
					prioritizeObituaries: true,
					...(wantsCrawlConnect
						? {
								allowCrawlConnect: true,
								...(isSelectionFill && !isHistoryFill ? { crawlConnectMax: 80 } : {}),
							}
						: { allowCrawlConnect: false }),
				}),
			});
			const data = await res.json().catch(() => null);
			if (!res.ok || !data?.ok) {
				setError(data?.error || `Hydrate all failed (${res.status})`);
				return;
			}
			setResearchFillAllRunning(true);
			const excludedN = Number(data.excludedCount ?? excludeSlugs.length) || 0;
			const onlyN = Number(data.onlyCount ?? onlySlugs.length) || 0;
			setBanner(
				data.alreadyRunning
					? `Hydrate is already running (${data.scopeLabel || scope.label}). Stop from the Ollama strip.`
					: isHistoryFill
						? `Hydrate started for History (${onlyN} viewed)· crawl-connect peers · obituary family search first${excludedN > 0 ? `; skipping ${excludedN} purple completed` : ''}. Stop anytime from the Ollama strip.`
						: onlyN === 1
							? `Hydrate started for 1 selected profile only (no peer crawl-connect). Stop early from the Ollama strip.`
							: onlyN > 1
								? `Hydrate started for ${onlyN} selected profiles — obituaries/funerals/deeds/PDFs + slow family crawl-connect, then stops. Stop early from the Ollama strip.`
							: excludedN > 0
								? `Hydrate All started — thin+concrete across all profiles (address / firm / association / ID); skipping ${excludedN} purple completed card${excludedN === 1 ? '' : 's'}. Stop anytime from the Ollama strip.`
								: `Hydrate All started — thin profiles with a concrete hook (address, employer, org link, or strong ID); max hydrate APIs across all types. Name-only stubs skipped. Stop anytime from the Ollama strip.`,
			);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setResearchFillAllStarting(false);
		}
	}

	async function handleHydrateFirmDates() {
		if (!detail) return;
		setHydratingDates(true);
		setError(null);
		setBanner(null);
		const firmId = detail.profile.id;
		let totalPeopleWithDates = 0;
		let totalPeopleChecked = 0;
		let totalLinksUpdated = 0;
		let remaining = 0;
		let rateLimited = false;
		try {
			// Loop batches until undated FINRA links are gone or FINRA rate-limits us.
			for (let round = 0; round < 40; round += 1) {
				const res = await fetch(`/api/profiles/${encodeURIComponent(firmId)}/finra-dates`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ maxPeople: 200, concurrency: 4 }),
				});
				const data = await res.json();
				if (!res.ok || !data?.ok) throw new Error(data?.error || `Date lookup failed (${res.status})`);
				if (data.detail) setDetail(data.detail);
				const r = data.result;
				totalPeopleWithDates += Number(r?.peopleWithDates || 0);
				totalPeopleChecked += Number(r?.peopleChecked || 0);
				totalLinksUpdated += Number(r?.linksUpdated || 0);
				remaining = Number(r?.remainingUndated || 0);
				rateLimited = Boolean(r?.rateLimited);
				setBanner(
					`Fetched employment dates… ${totalPeopleWithDates}/${totalPeopleChecked} people (${totalLinksUpdated} links)${remaining > 0 ? `, ${remaining} remaining` : ''}${rateLimited ? ' — paused on FINRA rate limit' : ''}.`,
				);
				if (remaining <= 0 || Number(r?.peopleChecked || 0) === 0) break;
				if (rateLimited) break;
			}
			if (!detail || detail.profile.id !== firmId) await loadDetail(firmId);
			setBanner(
				`Fetched employment dates for ${totalPeopleWithDates}/${totalPeopleChecked} connected people (${totalLinksUpdated} links updated${remaining > 0 ? `, ${remaining} remaining` : ''}${rateLimited ? ' — paused on FINRA rate limit, retry in ~1 min' : ''}).`,
			);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setHydratingDates(false);
		}
	}

	async function handleHydrateDirectOwners() {
		if (!detail || detail.profile.profileType !== 'firm') return;
		setHydratingDirectOwners(true);
		setError(null);
		setBanner(null);
		const firmId = detail.profile.id;
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(firmId)}/hydrate-direct-owners`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ hydrateIndividuals: false, thinOnly: true, maxIndividuals: 40 }),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || `Direct Owners hydrate failed (${res.status})`);
			if (data.detail) setDetail(data.detail);
			else await loadDetail(firmId);
			const r = data.result || {};
			setBanner(
				`Direct Owners hydrate: ${Number(r.ownersLinked || 0)} linked, ${Number(r.individualsHydrated || 0)} individuals ingested, ${Number(r.individualsSeeded || 0)} thin summaries seeded (${Number(r.ownersFromCache || 0)} from BC cache).`,
			);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setHydratingDirectOwners(false);
		}
	}

	async function handleHydrateValuations() {
		if (!detail) return;
		setHydratingValuations(true);
		setError(null);
		setBanner(null);
		const profileId = detail.profile.id;
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(profileId)}/hydrate-valuations`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: '{}',
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || `Valuations hydrate failed (${res.status})`);
			if (data.detail) setDetail(data.detail);
			else await loadDetail(profileId);
			const r = data.result || {};
			const n = Array.isArray(r.updated) ? r.updated.length : Number(r.updated || 0);
			const skip = r.skippedReason ? ` (${r.skippedReason})` : '';
			setBanner(
				n > 0 ?
					`Valuation refresh: ${n} metric(s) updated.`
				:	`Valuation refresh: no metrics written${skip}.`,
			);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setHydratingValuations(false);
		}
	}

	async function handleCreateProfile(e?: React.FormEvent, opts?: { forceCreate?: boolean }) {
		e?.preventDefault();
		if (!newName.trim()) return;
		setCreating(true);
		setError(null);
		setDuplicateConflict(null);
		try {
			const aliases = newAliases
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
			const locations = newLocation.trim() ? [{ raw: newLocation.trim() }] : [];
			const employmentHistory =
				newType === 'person' && newEmployer.trim() ?
					[
						{
							orgName: newEmployer.trim(),
							orgCategory: newEmployerCategory,
							role: newEmployerRole.trim() || null,
							location: newLocation.trim() || null,
						},
					]
				:	undefined;
			const res = await fetch('/api/profiles', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					profileType: newType,
					name: newName.trim(),
					summary: newSummary.trim(),
					startDate: newStartDate.trim() ? normalizeIsoDate(newStartDate.trim()).date || newStartDate.trim() : null,
					endDate: newEndDate.trim() ? normalizeIsoDate(newEndDate.trim()).date || newEndDate.trim() : null,
					aliases,
					locations,
					employmentHistory,
					status: 'pinned',
					// Create drawer is save-only; Hydrate is explicit (gear / card / "Hydrate new page").
					skipAutoResearch: true,
					...(opts?.forceCreate ? { forceCreate: true } : {}),
				}),
			});
			const data = await res.json();
			if (res.status === 409 && data?.duplicate && data?.existingProfile) {
				setDuplicateConflict({
					mode: 'create',
					message: String(data.error || 'A matching profile already exists.'),
					existingProfile: data.existingProfile,
				});
				return;
			}
			if (!res.ok || !data?.ok || !data?.profile?.id) throw new Error(data?.error || `Create failed (${res.status})`);
			const created = data.profile as { id: string; slug?: string; name: string };
			const createdKey = String(created.slug || created.id);
			setShowCreate(false);
			setDuplicateConflict(null);
			setNewName('');
			setNewSummary('');
			setNewAliases('');
			setNewLocation('');
			setNewStartDate('');
			setNewEndDate('');
			setNewEmployer('');
			setNewEmployerRole('');
			await loadList();
			const syncedCount = Number(data?.timelineSync?.upsertedOwn || 0);
			const autoQueued = Boolean(data?.autoResearch?.scheduled);
			if (autoQueued) {
				// Stay on the current card; jump when auto-research finishes (focus-on-enrich-complete).
				setAutoResearchWatchKey(createdKey);
			} else {
				jumpToProfileRef.current(createdKey);
			}
			setBanner(
				`${
					syncedCount > 0 ? `Created profile "${created.name}" with ${syncedCount} timeline milestones.` : `Created profile "${created.name}".`
				}${
					autoQueued ?
						' Background research running — will open this profile when it finishes…'
					:	''
				}`,
			);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setCreating(false);
		}
	}

	function collectAltNamesForEdit(d: ProfileDetail): string[] {
		// Under-title draft owns alias_kind=other_name only. Do not seed name/former
		// aliases here — near-duplicates of the title (common on historic_event cards)
		// looked editable, then vanished on Apply when replaceOtherNames dropped them.
		const canonicalNorm = normalizeText(d.profile.name);
		const seen = new Set<string>(canonicalNorm ? [canonicalNorm] : []);
		const out: string[] = [];
		for (const a of d.aliases) {
			if (a.aliasKind !== 'other_name') continue;
			const cleaned = String(a.alias || '')
				.replace(/[\[\]]+/g, '')
				.replace(/\s+/g, ' ')
				.trim();
			const norm = normalizeText(cleaned);
			if (!cleaned || norm.length < 2 || seen.has(norm)) continue;
			seen.add(norm);
			out.push(cleaned);
		}
		return out;
	}

	function beginProfileEdit() {
		if (!detail) return;
		setTypeDraft(detail.profile.profileType);
		setNameDraft(detail.profile.name);
		setCountryFlagCodesDraft([...(detail.profile.countryCodes || [])]);
		setAltNamesDraft(collectAltNamesForEdit(detail).join(' · '));
		setSummaryDraft(detail.profile.summary || '');
		setLifeStartDraft(formatDateDraftOnBlur(detail.profile.startDate || ''));
		setLifeEndDraft(formatDateDraftOnBlur(detail.profile.endDate || ''));
		setAliasRowsDraft(
			detail.aliases
				// other_name is edited under the title (altNamesDraft → replaceOtherNames)
				.filter((a) => a.aliasKind !== 'slug' && a.aliasKind !== 'other_name')
				.map((a) => ({
					key: a.id,
					id: a.id,
					alias: a.alias,
					aliasKind: a.aliasKind === 'former_name' || a.aliasKind === 'acronym' ? a.aliasKind : ('name' as AliasKind),
					deleted: false,
				})),
		);
		setLocationRowsDraft(
			detail.locations.map((loc) => ({
				key: loc.id,
				id: loc.id,
				raw: loc.raw,
				role: loc.role,
				confirmed: Boolean(loc.confirmed),
				deleted: false,
			})),
		);
		setPendingDeleteIdentIds([]);
		setPendingNewIdents([]);
		setAliasDraft('');
		setIdentValueDraft('');
		setLocationDraft('');
		setLocationRoleDraft(
			detail.profile.profileType === 'person' ? 'residence'
			: detail.profile.profileType === 'historic_event' ? 'event_site'
			: 'hq',
		);
		setLocationConfirmDraft(true);
		setEditingAliasId(null);
		setEditingLocationId(null);
		setDeleteConfirmOpen(false);
		setDeleteConfirmName('');
		const empPeerIds = new Set(detail.profile.profileType === 'person' ? detail.employmentHistory.map((e) => e.orgProfileId).filter((x): x is string => Boolean(x)) : []);
		setConnLinkDrafts(
			detail.links
				.filter((l) => {
					if (l.relationType === 'family_or_associate') return false;
					const peerId = l.fromProfileId === detail.profile.id ? l.toProfileId : l.fromProfileId;
					const peerType = (l.fromProfileId === detail.profile.id ? l.toType : l.fromType) || 'firm';
					if (peerType === 'historic_event' || peerType === 'region' || peerType === 'structure') return false;
					if (empPeerIds.has(peerId)) return false;
					return true;
				})
				.map((l) => {
					const role = l.roleLabel || '';
					const start = formatDateDraftOnBlur(l.startDate || '');
					const end = formatDateDraftOnBlur(l.endDate || '');
					const note = scrubEvidenceNoteSourceTags(l.evidenceNote || '');
					return {
						id: l.id,
						relationType: l.relationType,
						roleLabel: role,
						startDate: start,
						endDate: end,
						evidenceNote: note,
						deleted: false,
						origRelationType: l.relationType,
						origRoleLabel: role,
						origStartDate: start,
						origEndDate: end,
						origEvidenceNote: note,
					};
				}),
		);
		setProfileEditing(true);
	}

	function cancelProfileEdit() {
		setProfileEditing(false);
		setEditingAliasId(null);
		setEditingLocationId(null);
		setPendingDeleteIdentIds([]);
		setConnLinkDrafts([]);
		setPendingNewIdents([]);
		setAliasDraft('');
		setIdentValueDraft('');
		setLocationDraft('');
		setDeleteConfirmOpen(false);
		setDeleteConfirmName('');
	}

	async function handleDeleteProfile() {
		if (!detail?.profile) return;
		const expected = detail.profile.name.trim();
		if (deleteConfirmName.trim().toLowerCase() !== expected.toLowerCase()) {
			setError(`Type the full profile name exactly to confirm delete: “${expected}”`);
			return;
		}
		const profileKey = detail.profile.slug || detail.profile.id;
		const deletedName = detail.profile.name;
		setDeletingProfile(true);
		setError(null);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(profileKey)}`, { method: 'DELETE' });
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to delete profile');
			setProfileEditing(false);
			setDeleteConfirmOpen(false);
			setDeleteConfirmName('');
			setConnLinkDrafts([]);
			setDetail(null);
			setSelectedId(null);
			setTimeline(null);
			skipNextPushRef.current = true;
			syncUrl({ profile: null, view: 'profile' }, 'replace');
			await loadList();
			setBanner(`Deleted “${deletedName}”.`);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setDeletingProfile(false);
		}
	}

	async function patchProfile(profileKey: string, body: Record<string, unknown>): Promise<ProfileDetail> {
		const res = await fetch(`/api/profiles/${encodeURIComponent(profileKey)}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});
		const data = await res.json();
		if (res.status === 409 && data?.duplicate && data?.existingProfile) {
			const err = new Error(String(data.error || 'A matching profile already exists.')) as Error & {
				duplicate?: boolean;
				existingProfile?: {
					id: string;
					slug: string;
					name: string;
					profileType: ProfileType;
					primaryLocation?: string | null;
				};
			};
			err.duplicate = true;
			err.existingProfile = data.existingProfile;
			throw err;
		}
		if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to save profile');
		return data as ProfileDetail;
	}

	async function handleQuickChangeProfileType(nextType: ProfileType, opts?: { allowDuplicate?: boolean }) {
		if (!detail || !selectedId || nextType === detail.profile.profileType) return;
		const prevType = detail.profile.profileType;
		const prevSlug = detail.profile.slug || selectedId;
		const prevLabel = TYPE_META[prevType]?.label || prevType;
		const nextLabel = TYPE_META[nextType]?.label || nextType;
		setSavingCategory(true);
		setError(null);
		setDuplicateConflict(null);
		try {
			const latest = await patchProfile(prevSlug, {
				profileType: nextType,
				userTouch: true,
				skipAutoResearch: true,
				...(opts?.allowDuplicate ? { allowDuplicate: true } : {}),
			});
			const nextSlug = latest.profile.slug || latest.profile.id;
			setDetail(latest);
			setTypeDraft(latest.profile.profileType);
			setSelectedId(nextSlug);
			syncUrl({ profile: nextSlug, view: 'profile' }, 'replace');
			await refreshLeftListForProfile({
				profileKey: nextSlug,
				profileType: latest.profile.profileType,
				keepTab: true,
				preserveSearch: true,
				skipDetail: true,
			});
			setBanner(`Moved “${latest.profile.name}” from ${prevLabel} to ${nextLabel}${nextSlug !== prevSlug ? ` — URL is now /profiles/${nextSlug.replace(':', '/')}` : ''}.`);
		} catch (e: unknown) {
			const dupErr = e as Error & {
				duplicate?: boolean;
				existingProfile?: {
					id: string;
					slug: string;
					name: string;
					profileType: ProfileType;
					primaryLocation?: string | null;
				};
			};
			if (dupErr?.duplicate && dupErr.existingProfile) {
				setDuplicateConflict({
					mode: 'category',
					message: dupErr.message,
					existingProfile: dupErr.existingProfile,
					pendingCategoryType: nextType,
				});
			} else {
				setError(e instanceof Error ? e.message : String(e));
			}
		} finally {
			setSavingCategory(false);
		}
	}

	async function handleApplyProfileEdit(opts?: { allowDuplicate?: boolean }) {
		if (!selectedId || !detail) return;
		if (!nameDraft.trim()) {
			setError('Name cannot be empty.');
			return;
		}
		setSavingCore(true);
		setError(null);
		setDuplicateConflict(null);
		const prevSlug = detail.profile.slug || selectedId;
		let profileKey = selectedId;
		try {
			let latest = detail;
			let timelineSync: {
				parsed?: number;
				upsertedOwn?: number;
				mirroredRelated?: number;
				reorder?: { changed?: boolean; method?: string; datedCount?: number };
			} | null = null;

			const nameChanged = nameDraft.trim() !== detail.profile.name;
			const typeChanged = typeDraft !== detail.profile.profileType;
			const originalFlagCodes = [...new Set((detail.profile.countryCodes || []).map((code) => code.toLowerCase()))].sort();
			const nextFlagCodes = [...new Set(countryFlagCodesDraft.map((code) => code.toLowerCase()))].sort();
			const countryFlagsChanged = originalFlagCodes.length !== nextFlagCodes.length || originalFlagCodes.some((code, index) => code !== nextFlagCodes[index]);
			const summaryChanged = summaryDraft !== (detail.profile.summary || '');
			const startChanged = !sameProfileDate(lifeStartDraft, detail.profile.startDate);
			const endChanged = !sameProfileDate(lifeEndDraft, detail.profile.endDate);
			if (nameChanged || typeChanged || summaryChanged || startChanged || endChanged || countryFlagsChanged) {
				latest = await patchProfile(profileKey, {
					...(nameChanged ? { name: nameDraft.trim() } : {}),
					...(typeChanged ? { profileType: typeDraft } : {}),
					...(summaryChanged ? { summary: summaryDraft } : {}),
					...(countryFlagsChanged ? { metadata: { manualCountryCodes: nextFlagCodes } } : {}),
					...(startChanged || endChanged ?
						{
							startDate: lifeStartDraft.trim() ? normalizeIsoDate(lifeStartDraft.trim()).date || lifeStartDraft.trim() : null,
							endDate: lifeEndDraft.trim() ? normalizeIsoDate(lifeEndDraft.trim()).date || lifeEndDraft.trim() : null,
						}
					:	{}),
					...(opts?.allowDuplicate ? { allowDuplicate: true } : {}),
				});
				profileKey = latest.profile.slug || latest.profile.id;
				const syncFromPatch = (
					latest as ProfileDetail & {
						timelineSync?: {
							parsed?: number;
							upsertedOwn?: number;
							mirroredRelated?: number;
							reorder?: { changed?: boolean; method?: string; datedCount?: number };
						};
					}
				).timelineSync;
				if (syncFromPatch) timelineSync = syncFromPatch;
			}

			const sep = /[·•|]/.test(altNamesDraft) ? /[·•|]+/ : /[,;]+/;
			const canonicalNorm = normalizeText(nameDraft.trim() || detail.profile.name);
			const rawOtherNames = altNamesDraft
				.split(sep)
				.map((s) => s.replace(/\s+/g, ' ').trim())
				.filter(Boolean);
			const nextOtherNames: string[] = [];
			const seenOtherNorm = new Set<string>();
			const skippedTitleMatches: string[] = [];
			for (const raw of rawOtherNames) {
				const norm = normalizeText(raw);
				if (!norm || norm.length < 2) continue;
				if (canonicalNorm && norm === canonicalNorm) {
					skippedTitleMatches.push(raw);
					continue;
				}
				if (seenOtherNorm.has(norm)) continue;
				seenOtherNorm.add(norm);
				nextOtherNames.push(raw);
			}
			const prevOther = detail.aliases
				.filter((a) => a.aliasKind === 'other_name')
				.map((a) => a.alias.trim())
				.sort();
			const nextOtherSorted = [...nextOtherNames].sort();
			const otherChanged = prevOther.length !== nextOtherSorted.length || prevOther.some((v, i) => v !== nextOtherSorted[i]);
			if (otherChanged) {
				latest = await patchProfile(profileKey, { replaceOtherNames: nextOtherNames });
				profileKey = latest.profile.slug || latest.profile.id;
			}

			// Under-title altNamesDraft owns other_name via replaceOtherNames above.
			const originalAliases = new Map(detail.aliases.filter((a) => a.aliasKind !== 'slug' && a.aliasKind !== 'other_name').map((a) => [a.id, a]));
			for (const row of aliasRowsDraft) {
				if (row.aliasKind === 'other_name') continue;
				if (row.deleted && row.id) {
					latest = await patchProfile(profileKey, { deleteAlias: row.id });
					profileKey = latest.profile.slug || latest.profile.id;
					continue;
				}
				if (row.deleted || !row.alias.trim()) continue;
				if (!row.id) {
					latest = await patchProfile(profileKey, {
						addAlias: { alias: row.alias.trim(), aliasKind: row.aliasKind },
					});
					profileKey = latest.profile.slug || latest.profile.id;
					continue;
				}
				const orig = originalAliases.get(row.id);
				if (orig && (orig.alias !== row.alias.trim() || (orig.aliasKind || 'name') !== row.aliasKind)) {
					latest = await patchProfile(profileKey, {
						updateAlias: {
							id: row.id,
							alias: row.alias.trim(),
							aliasKind: row.aliasKind,
						},
					});
					profileKey = latest.profile.slug || latest.profile.id;
				}
			}

			if (aliasDraft.trim()) {
				const next = aliasDraft.trim();
				latest = await patchProfile(profileKey, {
					addAlias: { alias: next, aliasKind: aliasKindDraft },
				});
				profileKey = latest.profile.slug || latest.profile.id;
				setAliasDraft('');
			}

			const originalLocs = new Map(detail.locations.map((l) => [l.id, l]));
			for (const row of locationRowsDraft) {
				if ((row.deleted || !row.raw.trim()) && row.id) {
					latest = await patchProfile(profileKey, { deleteLocation: row.id });
					profileKey = latest.profile.slug || latest.profile.id;
					continue;
				}
				if (row.deleted || !row.raw.trim()) continue;
				if (!row.id) {
					latest = await patchProfile(profileKey, {
						addLocation: {
							raw: row.raw.trim(),
							role: row.role,
							confirmed: row.confirmed,
						},
					});
					profileKey = latest.profile.slug || latest.profile.id;
					continue;
				}
				const orig = originalLocs.get(row.id);
				if (orig && (orig.raw !== row.raw.trim() || orig.role !== row.role || Boolean(orig.confirmed) !== row.confirmed)) {
					latest = await patchProfile(profileKey, {
						updateLocation: {
							id: row.id,
							raw: row.raw.trim(),
							role: row.role,
							confirmed: row.confirmed,
						},
					});
					profileKey = latest.profile.slug || latest.profile.id;
				}
			}
			if (locationDraft.trim()) {
				latest = await patchProfile(profileKey, {
					addLocation: {
						raw: locationDraft.trim(),
						role: locationRoleDraft,
						confirmed: locationConfirmDraft,
					},
				});
				profileKey = latest.profile.slug || latest.profile.id;
				setLocationDraft('');
			}

			for (const identId of pendingDeleteIdentIds) {
				latest = await patchProfile(profileKey, { deleteIdentifier: identId });
				profileKey = latest.profile.slug || latest.profile.id;
			}
			for (const ident of pendingNewIdents) {
				if (!ident.value.trim()) continue;
				latest = await patchProfile(profileKey, {
					addIdentifier: { scheme: ident.scheme, value: ident.value.trim() },
				});
				profileKey = latest.profile.slug || latest.profile.id;
			}
			if (identValueDraft.trim()) {
				latest = await patchProfile(profileKey, {
					addIdentifier: { scheme: identSchemeDraft, value: identValueDraft.trim() },
				});
				profileKey = latest.profile.slug || latest.profile.id;
				setIdentValueDraft('');
			}

			const subjectId = latest.profile.id;
			let linksMutated = false;
			for (const row of connLinkDrafts) {
				if (row.deleted) {
					const delRes = await fetch('/api/profiles/links', {
						method: 'DELETE',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ linkId: row.id, profileId: subjectId }),
					});
					const delData = await delRes.json();
					if (!delRes.ok || !delData?.ok) {
						throw new Error(delData?.error || `Failed to remove connection ${row.id}`);
					}
					linksMutated = true;
					continue;
				}
				const nextStart = row.startDate.trim() ? normalizeIsoDate(row.startDate.trim()).date || row.startDate.trim() : '';
				const nextEnd = row.endDate.trim() ? normalizeIsoDate(row.endDate.trim()).date || row.endDate.trim() : '';
				const nextRole = row.roleLabel.trim();
				const nextNote = row.evidenceNote.trim();
				const changed =
					row.relationType !== row.origRelationType ||
					nextRole !== row.origRoleLabel.trim() ||
					nextStart !== (normalizeIsoDate(row.origStartDate.trim()).date || row.origStartDate.trim()) ||
					nextEnd !== (normalizeIsoDate(row.origEndDate.trim()).date || row.origEndDate.trim()) ||
					nextNote !== row.origEvidenceNote.trim();
				if (!changed) continue;
				const patchRes = await fetch('/api/profiles/links', {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						linkId: row.id,
						profileId: subjectId,
						relationType: row.relationType,
						roleLabel: nextRole || null,
						startDate: nextStart || null,
						endDate: nextEnd || null,
						evidenceNote: nextNote,
					}),
				});
				const patchData = await patchRes.json();
				if (!patchRes.ok || !patchData?.ok) {
					throw new Error(patchData?.error || `Failed to update connection ${row.id}`);
				}
				linksMutated = true;
			}
			if (linksMutated) {
				const reloadRes = await fetch(`/api/profiles/${encodeURIComponent(profileKey)}`, { cache: 'no-store' });
				const reloadData = await reloadRes.json();
				if (!reloadRes.ok || !reloadData?.ok) {
					throw new Error(reloadData?.error || 'Failed to reload after updating connections');
				}
				latest = reloadData as ProfileDetail;
				profileKey = latest.profile.slug || latest.profile.id;
			}

			// Ensure userTouchedAt is bumped even if only drafts matched with no field PATCH.
			latest = await patchProfile(profileKey, { userTouch: true });
			profileKey = latest.profile.slug || latest.profile.id;

			setDetail(latest);
			setProfileEditing(false);
			setRemoteUpdateAvailable(false);
			setPendingDeleteIdentIds([]);
			setConnLinkDrafts([]);
			setPendingNewIdents([]);
			// Unlock Edit immediately — list/timeline refresh can stall behind DB-heavy
			// disclosures and must not leave the UI stuck on "Applying…".
			setSavingCore(false);
			const skippedTitleNote =
				skippedTitleMatches.length > 0 ? ` Skipped ${skippedTitleMatches.length} other name${skippedTitleMatches.length === 1 ? '' : 's'} that match the profile title.` : '';
			const nextSlug = latest.profile.slug;
			if (nextSlug && nextSlug !== prevSlug) {
				setSelectedId(nextSlug);
				syncUrl({ profile: nextSlug, view: 'profile' }, 'replace');
				setBanner(`Applied changes — URL is now /profiles/${nextSlug.replace(':', '/')}.${skippedTitleNote}`);
			} else if (summaryChanged && timelineSync && Number(timelineSync.parsed || 0) > 0) {
				const mirrored = Number(timelineSync.mirroredRelated || 0);
				const reordered =
					timelineSync.reorder?.changed ?
						timelineSync.reorder.method === 'ollama' ?
							' · Overview Timeline reordered newest-first (Ollama)'
						:	' · Overview Timeline reordered newest-first'
					:	'';
				setBanner(
					`Applied profile edits. Timeline tab synced ${timelineSync.upsertedOwn || 0} overview milestones${
						mirrored > 0 ? ` · mirrored ${mirrored} onto linked events` : ''
					}${reordered}.${skippedTitleNote}`,
				);
			} else if (summaryChanged && timelineSync?.reorder?.changed) {
				setBanner(`Applied profile edits. Overview Timeline reordered newest-first${timelineSync.reorder.method === 'ollama' ? ' (Ollama)' : ''}.${skippedTitleNote}`);
			} else {
				setBanner(`Applied profile edits.${skippedTitleNote}`);
			}
			// Quiet background Sync Names (strict, this page) after Apply — flag mistakes.
			void (async () => {
				const syncKey = latest.profile.slug || latest.profile.id;
				try {
					const syncRes = await fetch(`/api/profiles/${encodeURIComponent(syncKey)}/sync-names`, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						keepalive: true,
						body: JSON.stringify({ namesStrict: true, quiet: true }),
					});
					const syncData = await syncRes.json().catch(() => null);
					if (!syncRes.ok || !syncData?.ok) return;
					const alignment = (syncData.alignment || {}) as Record<string, unknown>;
					const mistakes = Number(alignment.nameMistakeFlags || 0);
					const upserted = Number(alignment.totalUpserted || 0);
					// Only surface the sky strip when something matched or a mistake was flagged.
					if (mistakes > 0 || upserted > 0) {
						const details = formatNamesSyncDetails(alignment);
						const label = String(syncData.name || syncData.slug || syncKey);
						const mistakeNote =
							mistakes > 0
								? ` · ${mistakes} mistake flag${mistakes === 1 ? '' : 's'} (see Alignment Triage / Notifications)`
								: '';
						applySyncNamesReceipt(
							syncData.receipt,
							`Background Sync Names for ${label}: ${details}${mistakeNote}.`,
						);
					}
					if (
						mistakes > 0 &&
						(selectedId === syncKey ||
							selectedId === syncData.slug ||
							selectedId === syncData.profileId)
					) {
						await loadDetail(selectedId);
					}
				} catch {
					/* non-fatal — Apply already succeeded */
				}
			})();

			// Do not auto Hydrate on Apply — hydrate only via explicit Hydrate / gear fill-all.
			const refreshKey = latest.profile.slug || latest.profile.id;
			const refreshType = latest.profile.profileType;
			const shouldReloadTimeline = summaryChanged;
			const shouldRefreshTypeTab = typeChanged;
			void (async () => {
				try {
					if (shouldReloadTimeline) {
						await loadTimeline(refreshKey, {
							includeLinkedEvents: false,
						});
					}
					// Float edited profile to the top of the left cards (userTouchedAt sort).
					if (shouldRefreshTypeTab) {
						await refreshLeftListForProfile({
							profileKey: refreshKey,
							profileType: refreshType,
							keepTab: true,
				preserveSearch: true,
				skipDetail: true,
						});
						return;
					}
					setOffset(0);
					if (typeFilter === 'all' || typeFilter === HISTORY_FILTER) {
						await loadList({ resetOffset: true });
						return;
					}
					const listParams = new URLSearchParams();
					if (typeFilter && typeFilter !== 'all') listParams.set('type', typeFilter);
					if (query.trim()) listParams.set('q', query.trim());
					if (countryCode) listParams.set('country', countryCode);
					if (deedsOnly) listParams.set('deeds', '1');
					listParams.set('limit', '60');
					listParams.set('offset', '0');
					listParams.set('stats', '1');
					const listRes = await fetch(`/api/profiles?${listParams.toString()}`, {
						cache: 'no-store',
					});
					const listData = await listRes.json();
					if (listRes.ok && listData?.ok) {
						setProfiles(Array.isArray(listData.profiles) ? listData.profiles : []);
						setTotalProfiles(Number(listData.total || 0));
						if (listData.stats) setStats(listData.stats as ProfileStats);
					} else {
						await loadList();
					}
				} catch {
					/* non-fatal background refresh */
				}
			})();
		} catch (e: unknown) {
			const dupErr = e as Error & {
				duplicate?: boolean;
				existingProfile?: {
					id: string;
					slug: string;
					name: string;
					profileType: ProfileType;
					primaryLocation?: string | null;
				};
			};
			if (dupErr?.duplicate && dupErr.existingProfile) {
				setDuplicateConflict({
					mode: 'edit',
					message: dupErr.message,
					existingProfile: dupErr.existingProfile,
				});
			} else {
				setError(e instanceof Error ? e.message : String(e));
			}
		} finally {
			setSavingCore(false);
		}
	}

	async function handleAddObservation(e: React.FormEvent) {
		e.preventDefault();
		if (!selectedId || !obsTitle.trim()) return;
		setSavingObs(true);
		setError(null);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(selectedId)}/timeline`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					eventDate: obsDate.trim() ? normalizeIsoDate(obsDate.trim()).date || obsDate.trim() : null,
					title: obsTitle.trim(),
					summary: obsSummary.trim(),
					angle: obsAngle,
					geoLabel: obsGeo.trim() || null,
					sourceUrl: obsUrl.trim() || null,
					sourceCorpus: 'manual',
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || `Failed (${res.status})`);
			setObsDate('');
			setObsTitle('');
			setObsSummary('');
			setObsGeo('');
			setObsUrl('');
			await loadTimeline(selectedId);
			await loadDetail(selectedId);
			await loadList({ resetOffset: true });
			setBanner('Added timeline observation.');
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setSavingObs(false);
		}
	}

	async function handlePinTimelineToSummary(entryId: string, currentlyPinned: boolean) {
		if (!selectedId || !entryId) return;
		setError(null);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(selectedId)}/timeline/pin-to-summary`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					entryId,
					action: currentlyPinned ? 'unpin' : 'pin',
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || `Failed (${res.status})`);
			await loadTimeline(selectedId);
			await loadDetail(selectedId);
			setBanner(
				currentlyPinned ?
					'Removed from summary Timeline.'
				:	'Added to summary Timeline.',
			);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}

	async function handleAddAlias() {
		if (!selectedId || !aliasDraft.trim()) return;
		setSavingAlias(true);
		setError(null);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(selectedId)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					addAlias: { alias: aliasDraft.trim(), aliasKind: aliasKindDraft },
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed');
			setAliasDraft('');
			setDetail(data as ProfileDetail);
			setBanner(
				aliasKindDraft === 'other_name' ? 'Added other name.'
				: aliasKindDraft === 'former_name' ? 'Added former name.'
				: 'Added alias.',
			);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setSavingAlias(false);
		}
	}

	function beginEditAlias(a: ProfileDetail['aliases'][number]) {
		setEditingAliasId(a.id);
		setEditAliasText(a.alias);
		setEditAliasKind(a.aliasKind === 'other_name' || a.aliasKind === 'former_name' || a.aliasKind === 'acronym' ? a.aliasKind : 'name');
	}

	async function handleSaveAliasEdit() {
		if (!selectedId || !editingAliasId || !editAliasText.trim()) return;
		setSavingAlias(true);
		setError(null);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(selectedId)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					updateAlias: {
						id: editingAliasId,
						alias: editAliasText.trim(),
						aliasKind: editAliasKind,
					},
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to update name');
			setDetail(data as ProfileDetail);
			setEditingAliasId(null);
			setBanner('Updated other name / alias.');
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setSavingAlias(false);
		}
	}

	async function handleDeleteAlias(aliasId: string, aliasLabel: string) {
		if (!selectedId) return;
		if (typeof window !== 'undefined' && !window.confirm(`Remove alias "${aliasLabel}"?`)) {
			return;
		}
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(selectedId)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ deleteAlias: aliasId }),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to remove alias');
			if (editingAliasId === aliasId) setEditingAliasId(null);
			setDetail(data as ProfileDetail);
			setBanner(`Removed alias "${aliasLabel}".`);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}

	async function handleAddIdentifier() {
		if (!selectedId || !identValueDraft.trim()) return;
		setSavingIdent(true);
		setError(null);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(selectedId)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					addIdentifier: {
						scheme: identSchemeDraft,
						value: identValueDraft.trim(),
					},
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to add identifier');
			setIdentValueDraft('');
			setDetail(data as ProfileDetail);
			setBanner('Added identifier.');
			await loadList();
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setSavingIdent(false);
		}
	}

	async function handleDeleteIdentifier(identId: string, scheme: string, value: string) {
		if (!selectedId) return;
		const label = `${IDENTIFIER_SCHEME_LABELS[scheme] || scheme}: ${value}`;
		const warnCrd = scheme === 'finra_crd' ? '\n\nRemoving CRD will clear FINRA header chips until the profile is re-synced.' : '';
		if (typeof window !== 'undefined' && !window.confirm(`Remove identifier ${label}?${warnCrd}`)) {
			return;
		}
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(selectedId)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ deleteIdentifier: identId }),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to remove identifier');
			setDetail(data as ProfileDetail);
			setBanner(`Removed ${label}.`);
			await loadList();
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}

	async function handleAddLocation() {
		if (!selectedId || !locationDraft.trim()) return;
		setSavingLocation(true);
		setError(null);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(selectedId)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					addLocation: {
						raw: locationDraft.trim(),
						role: locationRoleDraft,
						confirmed: locationConfirmDraft,
					},
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed');
			setLocationDraft('');
			setLocationConfirmDraft(false);
			setDetail(data as ProfileDetail);
			await loadList();
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setSavingLocation(false);
		}
	}

	function beginEditLocation(loc: ProfileDetail['locations'][number]) {
		setEditingLocationId(loc.id);
		setEditLocationRaw(loc.raw);
		setEditLocationRole(loc.role);
		setEditLocationConfirmed(Boolean(loc.confirmed));
	}

	async function handleUpdateLocation(
		locId: string,
		patch: {
			raw?: string;
			role?: LocationRole;
			confirmed?: boolean;
		},
	) {
		if (!selectedId) return;
		setSavingLocation(true);
		setError(null);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(selectedId)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					updateLocation: { id: locId, ...patch },
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to update location');
			setEditingLocationId(null);
			setDetail(data as ProfileDetail);
			await loadList();
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setSavingLocation(false);
		}
	}

	async function handleSaveLocationEdit() {
		if (!editingLocationId || !editLocationRaw.trim()) return;
		await handleUpdateLocation(editingLocationId, {
			raw: editLocationRaw.trim(),
			role: editLocationRole,
			confirmed: editLocationConfirmed,
		});
	}

	async function handleDeleteLocation(locId: string) {
		if (!selectedId) return;
		if (typeof window !== 'undefined' && !window.confirm('Delete this location?')) return;
		setSavingLocation(true);
		setError(null);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(selectedId)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ deleteLocation: locId }),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to delete location');
			if (editingLocationId === locId) setEditingLocationId(null);
			setDetail(data as ProfileDetail);
			await loadList();
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setSavingLocation(false);
		}
	}

	async function handleAddEmployment(e: React.FormEvent) {
		e.preventDefault();
		if (!selectedId || !empOrgName.trim()) return;
		setSavingEmp(true);
		setError(null);
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(selectedId)}/employment`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					orgName: empOrgName.trim(),
					orgCategory: empOrgCategory,
					role: empRole.trim() || null,
					startDate: empStart.trim() ? normalizeIsoDate(empStart.trim()).date || empStart.trim() : null,
					endDate: empEnd.trim() ? normalizeIsoDate(empEnd.trim()).date || empEnd.trim() : null,
					location: empLocation.trim() || null,
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed');
			setEmpOrgName('');
			setEmpRole('');
			setEmpStart('');
			setEmpEnd('');
			setEmpLocation('');
			if (data.detail) setDetail(data.detail as ProfileDetail);
			await loadList({ resetOffset: true });
			setBanner('Added employment history record.');
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setSavingEmp(false);
		}
	}

	async function handleAddConnection(e: React.FormEvent) {
		e.preventDefault();
		if (!detail?.profile?.id || !connPeer) {
			setError('Pick an existing profile from search results before adding a connection.');
			return;
		}
		if (connPeer.id === detail.profile.id) {
			setError('Cannot link a profile to itself.');
			return;
		}
		setSavingConn(true);
		setError(null);
		const peerName = connPeer.name;
		const relLabel = connRelation.replace(/_/g, ' ');
		try {
			const { fromProfileId, toProfileId } = resolveConnectedLinkEndpoints(
				{ id: detail.profile.id, profileType: detail.profile.profileType },
				{ id: connPeer.id, profileType: connPeer.profileType },
				connRelation,
			);
			const res = await fetch('/api/profiles/links', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					fromProfileId,
					toProfileId,
					relationType: connRelation,
					roleLabel: connRole.trim() || null,
					startDate: connStart.trim() ? normalizeIsoDate(connStart.trim()).date || connStart.trim() : null,
					endDate: connEnd.trim() ? normalizeIsoDate(connEnd.trim()).date || connEnd.trim() : null,
					evidenceNote: connNote.trim() || '',
					sourceCorpus: 'manual-ui',
					status: 'verified',
					confidence: 0.95,
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to add connection');
			setConnSearch('');
			setConnHits([]);
			setConnPeer(null);
			setConnRole('');
			setConnStart('');
			setConnEnd('');
			setConnNote('');
			setConnSearchOpen(false);
			await loadDetail(selectedId || detail.profile.slug || detail.profile.id);
			await loadList({ resetOffset: true });
			setBanner(`Linked ${peerName} (${relLabel}).`);
		} catch (err: unknown) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSavingConn(false);
		}
	}

	async function refreshLeftListForProfile(opts: {
		profileKey: string;
		profileType?: string | null;
		keepTab?: boolean;
		/** Keep the sidebar search box / committed query (category changes). */
		preserveSearch?: boolean;
		/** Skip reload when caller already applied a fresh detail payload. */
		skipDetail?: boolean;
	}) {
		const keepType = String(opts.profileType || '');
		const nextTypeFilter = keepType && ALL_TYPES.includes(keepType as ProfileType) ? keepType : 'all';
		const preserveSearch = Boolean(opts.preserveSearch);
		const qKeep = preserveSearch ? String(query.trim() || queryDraft.trim() || '') : '';
		const countryKeep = preserveSearch ? String(countryCode || '').trim() : '';
		setPendingCategorySync(true);
		if (!preserveSearch) {
			setQuery('');
			setQueryDraft('');
			setCountryCode('');
			setCountryQuery('');
			setCountryMenuOpen(false);
		}
		setOffset(0);
		setTypeFilter(nextTypeFilter);
		setSelectedId(opts.profileKey);
		setMainView('profile');
		if (!opts.keepTab) setProfileTab('overview');
		// Category change with search kept: let the loadList effect refresh the rail (query still set).
		// Avoid a second full list fetch + detail round-trip — that was the lag + cleared search.
		if (preserveSearch && opts.skipDetail) {
			return;
		}
		// All Profiles + History use loadList (History pages local viewing history).
		if (nextTypeFilter === 'all' || nextTypeFilter === HISTORY_FILTER) {
			await loadList({ resetOffset: true });
			if (!opts.skipDetail) await loadDetail(opts.profileKey);
			return;
		}
		const listParams = new URLSearchParams();
		if (nextTypeFilter && nextTypeFilter !== 'all') listParams.set('type', nextTypeFilter);
		if (qKeep) listParams.set('q', qKeep);
		if (countryKeep) listParams.set('country', countryKeep);
		listParams.set('limit', '60');
		listParams.set('offset', '0');
		listParams.set('stats', '1');
		const listRes = await fetch('/api/profiles?' + listParams.toString(), { cache: 'no-store' });
		const listData = await listRes.json();
		if (listRes.ok && listData?.ok) {
			setProfiles(Array.isArray(listData.profiles) ? listData.profiles : []);
			setTotalProfiles(Number(listData.total || 0));
			if (listData.stats) setStats(listData.stats as ProfileStats);
		}
		if (!opts.skipDetail) await loadDetail(opts.profileKey);
	}
	async function handleTriageAlignment(id: string, status: AlignmentStatus, opts?: { skipAutoMerge?: boolean; quiet?: boolean }) {
		setSavingAlignmentId(id);
		setError(null);
		const target = globalAlignments.find((a) => a.id === id) || detail?.alignments?.find((a) => a.id === id) || null;
		// Optimistic local update so Accept/Dismiss feels immediate on the profile tab.
		if (detail?.alignments?.some((a) => a.id === id)) {
			setDetail({
				...detail,
				alignments: detail.alignments.map((a) => (a.id === id ? { ...a, status } : a)),
			});
		}
		if (globalAlignments.some((a) => a.id === id)) {
			setGlobalAlignments((prev) => prev.map((a) => (a.id === id ? { ...a, status } : a)));
		}
		try {
			const res = await fetch('/api/profiles/alignments', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id, status }),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Failed to update alignment');
			const al = (data.alignment || target) as AlignmentCandidate | null;
			// Accept auto-Merges only on shared major IDs (CRD/CIK/…).
			// same_entity_alias (name overlap) confirms only — Merge must be explicit so
			// similarly named banks/firms with different IDs stay separate.
			// Accept auto-Merges only on shared major IDs — never across incompatible types
			// (firm↔government, historic_event↔firm, region↔government) or geo/Wikipedia scope tags.
			const leftType = String((al as { leftProfileType?: string } | null)?.leftProfileType || (al as { leftType?: string } | null)?.leftType || '').trim();
			const rightType = String((al as { rightProfileType?: string } | null)?.rightProfileType || (al as { rightType?: string } | null)?.rightType || '').trim();
			const orgFamily = new Set(['firm', 'nonprofit', 'education', 'medical_hospital']);
			const typesMergeOk =
				!leftType ||
				!rightType ||
				leftType === rightType ||
				(orgFamily.has(leftType) && orgFamily.has(rightType));
			const rationaleBlob = String(al?.rationale || '');
			const scopeTagId =
				/\b(wikipedia\.org|geo[_\s-]?wikidata|parent_sec_cik|Hard block:|Hard merge gate:|Parent\/platform CIK|scope tag)\b/i.test(
					rationaleBlob,
				);
			const shouldAutoMerge =
				!opts?.skipAutoMerge &&
				status === 'confirmed' &&
				Boolean(al?.rightProfileId) &&
				al?.alignmentKind === 'shared_identifier' &&
				typesMergeOk &&
				!scopeTagId;
			if (shouldAutoMerge && al) {
				const mergeTarget = pickCanonicalMergeTarget(al);
				if (mergeTarget) {
					const mergeRes = await fetch('/api/profiles/merge', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							keepId: mergeTarget.keepId,
							mergeId: mergeTarget.mergeId,
						}),
					});
					const mergeData = await mergeRes.json();
					if (!mergeRes.ok || !mergeData?.ok) {
						throw new Error(mergeData?.error || 'Accepted, but auto-merge failed');
					}
					const kept = mergeData.kept as { id?: string; slug?: string; profileType?: string; name?: string } | undefined;
					const keepKey = String(kept?.slug || kept?.id || mergeTarget.keepId);
					if (!opts?.quiet) {
						setBanner(`Accepted & merged "${mergeTarget.mergeLabel}" into "${kept?.name || mergeTarget.keepLabel}".`);
						setLastEnrichReport(null);
						await refreshLeftListForProfile({
							profileKey: keepKey,
							profileType: kept?.profileType || al.leftType || null,
						});
						await loadGlobalAlignments();
					}
					return { ok: true as const, merged: true as const, keepKey };
				}
			}
			if (opts?.quiet) {
				return { ok: true as const, merged: false as const };
			}
			if (status === 'confirmed' && al?.leftProfileId) {
				const keepKey = String(al.leftSlug || al.leftProfileId);
				const keepType = al.leftType || null;
				setBanner(`Accepted alignment — ${al.leftName || keepKey} moved to top of list.`);
				await refreshLeftListForProfile({ profileKey: keepKey, profileType: keepType });
				await loadGlobalAlignments();
			} else {
				if (selectedId && mainView === 'profile') await loadDetail(selectedId);
				if (mainView === 'alignments') await loadGlobalAlignments();
			}
			return { ok: true as const, merged: false as const };
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
			if (!opts?.quiet) {
				if (selectedId && mainView === 'profile') await loadDetail(selectedId);
				if (mainView === 'alignments') await loadGlobalAlignments();
			}
			return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
		} finally {
			setSavingAlignmentId(null);
		}
	}

	/**
	 * Prefer firm: / person: canonical cards when merging shared-CRD or alias twins.
	 * Firm CRD merges must keep a firm profile (not education/gov mistypes).
	 * Person↔org finra_crd pairs are different CRD namespaces — block Merge.
	 */
	function pickCanonicalMergeTarget(al: AlignmentCandidate): {
		keepId: string;
		mergeId: string;
		keepLabel: string;
		mergeLabel: string;
	} | null {
		const picked = pickCanonicalMergeTargetShared(al);
		if (!picked.ok) {
			setError(picked.error);
			return null;
		}
		return picked.target;
	}

	async function handleMergeProfiles(keepId: string, mergeId: string, keepLabel: string, mergeLabel: string, opts?: { skipConfirm?: boolean; quiet?: boolean }) {
		if (
			!opts?.skipConfirm &&
			typeof window !== 'undefined' &&
			!window.confirm(`Merge "${mergeLabel}" into "${keepLabel}"? All aliases, identifiers, locations, links, and timeline entries will be consolidated onto "${keepLabel}".`)
		) {
			return { ok: false as const, cancelled: true as const };
		}
		setError(null);
		try {
			const res = await fetch('/api/profiles/merge', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ keepId, mergeId }),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Merge failed');
			const kept = data.kept as { id?: string; slug?: string; profileType?: string; name?: string } | undefined;
			const keepKey = String(kept?.slug || kept?.id || keepId);
			const keepType = String(kept?.profileType || '');
			const keepName = String(kept?.name || keepLabel);
			if (!opts?.quiet) {
				setBanner(`Merged "${mergeLabel}" into "${keepName}".`);
				setLastEnrichReport(null);
				await refreshLeftListForProfile({ profileKey: keepKey, profileType: keepType || null });
				await loadGlobalAlignments();
			}
			return { ok: true as const, keepKey, keepType, keepName };
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
			return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
		}
	}

	function isMergeableAlignment(al: AlignmentCandidate): boolean {
		return Boolean(al.rightProfileId && (al.alignmentKind === 'same_entity_alias' || al.alignmentKind === 'shared_identifier'));
	}

	async function handleBulkAlignments(action: 'accept' | 'merge' | 'dismiss') {
		const rows = globalAlignments;
		if (!rows.length) return;

		if (action === 'accept') {
			const targets = rows.filter((a) => a.status !== 'confirmed');
			if (!targets.length) {
				setBanner('Nothing to accept on this page — all rows are already accepted.');
				return;
			}
			if (
				typeof window !== 'undefined' &&
				!window.confirm(`Accept ${targets.length} alignment(s) on this page?\n\nConfirm only — does not merge profiles. Use Merge all for alias / shared-ID pairs.`)
			) {
				return;
			}
			setBulkAlignBusy(true);
			setError(null);
			let okCount = 0;
			let failCount = 0;
			try {
				for (const al of targets) {
					const res = await handleTriageAlignment(al.id, 'confirmed', {
						skipAutoMerge: true,
						quiet: true,
					});
					if (res?.ok) okCount += 1;
					else failCount += 1;
				}
				setBanner(`Accepted ${okCount} alignment(s) on this page (confirm only, no merge).${failCount ? ` ${failCount} failed.` : ''}`);
				await loadGlobalAlignments();
				await loadList();
			} finally {
				setBulkAlignBusy(false);
			}
			return;
		}

		if (action === 'dismiss') {
			const targets = rows.filter((a) => a.status !== 'dismissed');
			if (!targets.length) {
				setBanner('Nothing to dismiss on this page — all rows are already dismissed.');
				return;
			}
			if (typeof window !== 'undefined' && !window.confirm(`Dismiss ${targets.length} alignment(s) on this page?`)) {
				return;
			}
			setBulkAlignBusy(true);
			setError(null);
			let okCount = 0;
			let failCount = 0;
			try {
				for (const al of targets) {
					const res = await handleTriageAlignment(al.id, 'dismissed', { quiet: true });
					if (res?.ok) okCount += 1;
					else failCount += 1;
				}
				setBanner(`Dismissed ${okCount} alignment(s) on this page.${failCount ? ` ${failCount} failed.` : ''}`);
				await loadGlobalAlignments();
			} finally {
				setBulkAlignBusy(false);
			}
			return;
		}

		// merge
		const targets = rows.filter(isMergeableAlignment);
		if (!targets.length) {
			setBanner('No mergeable rows on this page — Merge all only applies to same-entity alias / shared-identifier pairs.');
			return;
		}
		if (
			typeof window !== 'undefined' &&
			!window.confirm(
				`Merge ${targets.length} same-entity pair(s) on this page?\n\nEach duplicate profile card will be deleted into its canonical twin. This cannot be undone from the UI.`,
			)
		) {
			return;
		}
		setBulkAlignBusy(true);
		setError(null);
		let okCount = 0;
		let failCount = 0;
		let lastKeep: { key: string; type: string | null } | null = null;
		try {
			for (const al of targets) {
				const mergeTarget = pickCanonicalMergeTarget(al);
				if (!mergeTarget) {
					failCount += 1;
					continue;
				}
				// Mark accepted first (no single-row auto-merge), then merge.
				await handleTriageAlignment(al.id, 'confirmed', { skipAutoMerge: true, quiet: true });
				const res = await handleMergeProfiles(mergeTarget.keepId, mergeTarget.mergeId, mergeTarget.keepLabel, mergeTarget.mergeLabel, { skipConfirm: true, quiet: true });
				if (res?.ok) {
					okCount += 1;
					lastKeep = { key: res.keepKey || mergeTarget.keepId, type: res.keepType || null };
				} else if (!res?.cancelled) {
					failCount += 1;
				}
			}
			setBanner(`Merged ${okCount} pair(s) on this page.${failCount ? ` ${failCount} failed.` : ''}`);
			setLastEnrichReport(null);
			if (lastKeep) {
				await refreshLeftListForProfile({
					profileKey: lastKeep.key,
					profileType: lastKeep.type,
				});
			} else {
				await loadGlobalAlignments();
				await loadList();
			}
		} finally {
			setBulkAlignBusy(false);
		}
	}


	// Live enrich terminal: poll /api/ollama/activity while Hydrate (+ web search + background densify) runs.
	useEffect(() => {
		const live = enriching || openAutoResearchBusy;
		if (!live) return;
		const targetSlug = detail?.profile?.slug || selectedId;
		const targetId = detail?.profile?.id || selectedId;
		if (!targetSlug && !targetId) return;
		let cancelled = false;
		const appendLive = (
			source: string,
			label: string,
			detailText?: string,
			status: 'run' | 'ok' | 'queued' = 'run',
		) => {
			const key = `${source}|${label}|${detailText || ''}`;
			if (liveTermSeenRef.current.has(key)) return;
			liveTermSeenRef.current.add(key);
			liveTermStepRef.current += 1;
			const step = liveTermStepRef.current;
			setLastEnrichReport((prev) => {
				if (!prev) return prev;
				const steps = [...(prev.steps || [])];
				for (let i = 0; i < steps.length; i++) {
					if (steps[i].status === 'run') steps[i] = { ...steps[i], status: 'ok' };
				}
				steps.push({
					step,
					source,
					label,
					status,
					detail: detailText,
				});
				return {
					...prev,
					steps,
					durationMs: Math.max(prev.durationMs || 0, Date.now() - liveStartedAtRef.current),
				};
			});
		};
		const tick = async () => {
			if (cancelled) return;
			try {
				const res = await fetch(`/api/ollama/activity?live=1&t=${Date.now()}`, { cache: 'no-store' });
				const data = (await res.json().catch(() => null)) as {
					inAppTasks?: Array<{
						id?: string;
						title?: string;
						step?: string;
						stepNumber?: number;
						totalSteps?: number;
						targetSlug?: string | null;
						kind?: string;
					}>;
				} | null;
				if (cancelled || !data) return;
				const tasks = (data.inAppTasks || []).filter((t) => {
					const id = String(t.id || '');
					const slug = String(t.targetSlug || '');
					const matchTarget =
						(targetSlug && slug === targetSlug) ||
						(targetId && id.includes(String(targetId))) ||
						(targetSlug && id.includes(String(targetSlug)));
					return (
						matchTarget &&
						(/web_search|auto_research/i.test(id) ||
							/web search|auto-research|hydrate/i.test(String(t.title || '')))
					);
				});
				for (const t of tasks) {
					const id = String(t.id || '');
					const source =
						/web_search/i.test(id) || /web search/i.test(String(t.title || ''))
							? 'web_search'
							: 'auto_research';
					const stepLabel =
						t.stepNumber != null && t.totalSteps != null
							? `Step ${t.stepNumber}/${t.totalSteps}`
							: 'Activity';
					const title = String(t.title || t.kind || source);
					const stepText = String(t.step || '').trim();
					// Prefer the live step body (domains / URLs / SearX queries) as the bright label.
					appendLive(
						source,
						stepText || `${stepLabel} · ${title}`,
						stepText ? `${stepLabel} · ${title}` : undefined,
						'run',
					);
				}
			} catch {
				/* ignore poll errors */
			}
		};
		const timer = window.setInterval(() => void tick(), 500);
		void tick();
		return () => {
			cancelled = true;
			window.clearInterval(timer);
		};
	}, [
		enriching,
		openAutoResearchBusy,
		selectedId,
		detail?.profile?.id,
		detail?.profile?.slug,
		detail?.profile?.metadata,
	]);

	// Keep live terminal scrolled to newest line.
	useEffect(() => {
		if (!lastEnrichReport?.steps?.length) return;
		const el = document.querySelector('.p-enrich-term__screen') as HTMLElement | null;
		if (el) el.scrollTop = el.scrollHeight;
	}, [
		enriching,
		openAutoResearchBusy,
		lastEnrichReport?.steps?.length,
		lastEnrichReport?.steps && lastEnrichReport.steps.length
			? lastEnrichReport.steps[lastEnrichReport.steps.length - 1]?.detail
			: null,
	]);

	async function handleEnrichProfile() {
		if (!selectedId) return;
		// Pin to the card Hydrate was clicked on — never retarget from a later selection.
		const enrichKey = selectedId;
		researchStopHoldRef.current = false;
		setEnriching(true);
		setEnrichingKey(enrichKey);
		enrichingKeyRef.current = enrichKey;
		setAutoResearchWatchKey(enrichKey);
		setError(null);
		setBanner(null);
		liveTermSeenRef.current = new Set();
		liveTermStepRef.current = 1;
		liveStartedAtRef.current = Date.now();
		const livePid = detail?.profile?.id || enrichKey;
		setLastEnrichReport({
			profileId: livePid,
			profileSlug: detail?.profile?.slug || enrichKey,
			profileName: detail?.profile?.name || 'Profile',
			profileType: detail?.profile?.profileType || 'person',
			validatedSources: 0,
			heldNameOnlyNotes: 0,
			fieldsUpdated: [],
			totalsAdded: {
				aliases: 0,
				identifiers: 0,
				locations: 0,
				employments: 0,
				links: 0,
				timelineEntries: 0,
				notes: 0,
			},
			outcomes: [],
			steps: [
				{
					step: 1,
					source: 'internet_crawl',
					label: 'Hydrate starting',
					status: 'run',
					detail: 'Local enrich → web search seed → Overview densify',
				},
			],
			durationMs: 0,
		});
		liveTermSeenRef.current.add('Hydrate starting|Local enrich → web search seed → Overview densify');
		// Kick the Ollama strip immediately — in-app activity may lag until the enrich route stamps it.
		try {
			window.dispatchEvent(new CustomEvent('ai-research-activity-refresh'));
		} catch {
			/* ignore */
		}
		try {
			const res = await fetch(`/api/profiles/${encodeURIComponent(enrichKey)}/enrich`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				// Keep the POST alive across soft navigations; Timeline/auto-research now
				// continues in Next `after()` even if this connection drops.
				keepalive: true,
				body: JSON.stringify({
					includeWikipedia: true,
					includeBrokercheck: true,
					includeKnowledge: true,
					includeFreeOrgEnrich: true,
					includeWebSearch: true,
					includeFullFlow: true,
					includeLegalDocs: true,
					fanOutMentionsFromSummary: true,
					createMissingMentions: true,
				}),
			});
			const data = await res.json();
			if (!res.ok || !data?.ok) throw new Error(data?.error || 'Research enrichment failed');
			const report = data.report as EnrichProfileReport;
			setLastEnrichReport(report);
			const detailOut = data.detail as ProfileDetail | undefined;
			const watchSlug = detailOut?.profile?.slug || enrichKey;
			const watchId = detailOut?.profile?.id || enrichKey;
			setAutoResearchWatchKey(watchSlug || watchId);
			const stillOnTarget =
				selectedId === enrichKey ||
				selectedId === watchSlug ||
				selectedId === watchId ||
				detail?.profile?.id === enrichKey ||
				detail?.profile?.slug === enrichKey;
			if (detailOut && stillOnTarget) setDetail(detailOut);
			await loadList({ resetOffset: true });
			const legalKey = detailOut?.profile?.slug || enrichKey;
			if (legalKey && detailOut?.profile?.profileType !== 'historic_event') {
				void fetch(`/api/profiles/${encodeURIComponent(legalKey)}/legal-docs`, { cache: 'no-store' })
					.then((r) => (r.ok ? r.json() : null))
					.then((legalData) => {
						if (legalData?.ok && legalData.report) setLegalDocsReport(legalData.report);
					})
					.catch(() => undefined);
			}
			if (stillOnTarget && profileTab === 'timeline') await loadTimeline(enrichKey);
			const autoQueued = Boolean(
				data?.autoResearch?.scheduled ||
					['queued', 'running'].includes(
						String(detailOut?.profile?.metadata?.autoResearch?.status || '').toLowerCase(),
					),
			);
			const summaryMsg =
				report.validatedSources > 0 ?
					`Validated enrichment from ${report.validatedSources} source(s) (${report.fieldsUpdated.join(', ') || 'refreshed'}).`
				:	'No validated new fields merged.';
			const bgMsg = autoQueued ? ' Timeline & deep research continue in the background — safe to navigate.' : '';
			const noteMsg = report.heldNameOnlyNotes > 0 ? ` ${report.heldNameOnlyNotes} name-only match(es) held as review notes (NOT merged).` : '';
			setBanner(`${summaryMsg}${bgMsg}${noteMsg}`);
			const profileName = detailOut?.profile?.name || detail?.profile?.name || 'Profile';
			const rawSlug = String(detailOut?.profile?.slug || enrichKey);
			const profilePath = `/profiles/${rawSlug.replace(/^([^:]+):/, '$1/')}`;
			// Immediate enrich finished (no background queue): purple until click.
			if (!autoQueued) {
				markHydratedUnread([watchSlug, watchId, enrichKey, detailOut?.profile?.slug, detailOut?.profile?.id]);
			}
			// Immediate enrich (no background auto-research): focus if you left the card.
			if (
				!autoQueued &&
				!stillOnTarget &&
				!researchStopHoldRef.current &&
				focusOnEnrichCompleteRef.current
			) {
				jumpToProfileRef.current(watchSlug || watchId || enrichKey);
				setBanner(`${summaryMsg}${noteMsg} Focused “${profileName}”.`);
			}
			void notifyJobComplete({
				title: autoQueued ? 'Enrichment started' : 'Enrichment complete',
				body: `${profileName}: ${summaryMsg}${bgMsg}`,
				url: profilePath,
				tag: `enrich-${enrichKey}`,
			});
		} catch (e: unknown) {
			const msg = e instanceof Error ? e.message : String(e);
			// Browser / proxy often aborts long enrich POSTs (~60s) as "Failed to fetch"
			// while Next `after()` keeps Hydrate running. Keep the watch chip alive.
			const likelyBackgroundContinues =
				/failed to fetch|networkerror|load failed|aborted|the operation was aborted/i.test(msg);
			if (likelyBackgroundContinues) {
				setAutoResearchWatchKey(enrichKey);
				setError(null);
				setBanner(
					'Hydrate request dropped (network) — deep research may still be running in the background. Watch the status chip.',
				);
				void notifyJobComplete({
					title: 'Enrichment continuing in background',
					body: 'Connection dropped; Timeline densify may still be running.',
					url: typeof window !== 'undefined' ? window.location.pathname : '/profiles',
					tag: `enrich-bg-${enrichKey}`,
				});
			} else {
				setAutoResearchWatchKey(null);
				setEnrichingKey(null);
				enrichingKeyRef.current = null;
				setError(msg);
				void notifyJobComplete({
					title: 'Enrichment failed',
					body: msg,
					url: typeof window !== 'undefined' ? window.location.pathname : '/profiles',
					tag: `enrich-fail-${enrichKey}`,
				});
			}
		} finally {
			setEnriching(false);
			setEnrichingKey(null);
			enrichingKeyRef.current = null;
		}
	}

	// While Hydrate is in flight, refresh the *enrich target* (not selectedId) so
	// autoResearch status reaches the chip if you stayed on that card. Navigating
	// to another profile must not poll/lock/blue-paint the newly opened card.
	useEffect(() => {
		if (!enriching || !enrichingKey) return;
		let cancelled = false;
		const enrichStartedMs = Date.now();
		const targetKey = enrichingKey;
		const SAFETY_MS = 5 * 60 * 1000;
		const tick = async () => {
			if (cancelled) return;
			try {
				const res = await fetch(`/api/profiles/${encodeURIComponent(targetKey)}`, {
					cache: 'no-store',
				});
				const data = (await res.json().catch(() => null)) as ProfileDetail | null;
				if (cancelled || !data?.profile) return;
				const prof = data.profile;
				const stillViewing =
					selectedIdRef.current === prof.id ||
					selectedIdRef.current === prof.slug ||
					selectedIdRef.current === targetKey;
				if (stillViewing) setDetail(data);
				const ar = (
					prof.metadata as
						| {
								autoResearch?: {
									status?: string | null;
									startedAt?: string | null;
									finishedAt?: string | null;
								};
						  }
						| undefined
				)?.autoResearch;
				const st = String(ar?.status || '').toLowerCase();
				const finishedMs = Date.parse(String(ar?.finishedAt || ar?.startedAt || ''));
				const finishedThisRun =
					(st === 'completed' || st === 'failed') &&
					Number.isFinite(finishedMs) &&
					finishedMs >= enrichStartedMs - 2_000;
				if (finishedThisRun || Date.now() - enrichStartedMs > SAFETY_MS) {
					// Soft-clear so the chip can show completed/failed even if the
					// enrich POST is still draining (legacy legal-docs await).
					setEnriching(false);
					setEnrichingKey(null);
					enrichingKeyRef.current = null;
				}
			} catch {
				/* ignore poll errors */
			}
		};
		void tick();
		const id = window.setInterval(() => void tick(), 2500);
		return () => {
			cancelled = true;
			window.clearInterval(id);
		};
	}, [enriching, enrichingKey]);

	useEffect(() => {
		if (!detail?.profile || !typeFilterReady) return;
		if (detail.profile.id !== selectedId && detail.profile.slug !== selectedId) return;
		const pt = detail.profile.profileType;
		if (!ALL_TYPES.includes(pt)) return;
		// In-app jumps always sync the type tab to the destination card.
		if (pendingCategorySync) {
			const timer = setTimeout(() => {
				setTypeFilter(pt);
				setOffset(0);
				setPendingCategorySync(false);
			}, 0);
			return () => clearTimeout(timer);
		}
		// Sticky localStorage / refresh / deep-link can leave Education (etc.) active while a
		// historic_event card is open — snap the tab to the open card's real type.
		if (!typeFilterAcceptsProfile(typeFilter, pt)) {
			const timer = setTimeout(() => {
				setTypeFilter(pt);
				setOffset(0);
			}, 0);
			return () => clearTimeout(timer);
		}
	}, [pendingCategorySync, detail, selectedId, typeFilterReady, typeFilter]);

	// Drop Timeline / Alignments tabs when their counts are zero
	// (PERSON BRIDGE dated tenures also keep Timeline visible).
	useEffect(() => {
		if (!detail) return;
		const hasTimeline =
			detail.counts.timelineEntries > 0 || ownershipBridgeTimelineTabEntries.length > 0;
		if (profileTab === 'timeline' && !hasTimeline) {
			setProfileTab('overview');
		} else if (profileTab === 'alignments' && detail.counts.alignments <= 0) {
			setProfileTab('overview');
		}
	}, [detail, profileTab, ownershipBridgeTimelineTabEntries.length]);

	// Brand → charter roll-up CTA uses a hard navigation + sessionStorage tab hint.
	useEffect(() => {
		if (typeof window === 'undefined' || !detail) return;
		let hint: string | null = null;
		try {
			hint = sessionStorage.getItem('art.profileTab');
			if (hint) sessionStorage.removeItem('art.profileTab');
		} catch {
			hint = null;
		}
		const hasTimeline =
			detail.counts.timelineEntries > 0 || (detail.ownershipBridgePeople || []).some((b) => b.startDateAtAnchor || b.endDateAtAnchor || b.startDateAtTarget || b.endDateAtTarget);
		if (hint === 'timeline' && hasTimeline) {
			setProfileTab('timeline');
		} else if (hint === 'overview') {
			setProfileTab('overview');
		} else if (hint === 'alignments' && detail.counts.alignments > 0) {
			setProfileTab('alignments');
		}
	}, [detail?.profile?.id]);

	const jumpToProfile = useCallback(
		(
			id: string,
			opts?: {
				tab?: 'overview' | 'timeline' | 'alignments';
				focusTimelineTitle?: string | null;
				label?: string | null;
			},
		) => {
			const dest = String(id || '').trim();
			if (!dest) return;
			setPendingCategorySync(true);
			setQuery('');
			setQueryDraft('');
			setCountryCode('');
			setCountryQuery('');
			setCountryMenuOpen(false);
			setOffset(0);
			setSelectedId(dest);
			setLastEnrichReport(null);
			setMainView('profile');
			setProfileTab(opts?.tab || 'overview');
			setTimelineFocusTitle(opts?.focusTimelineTitle?.trim() || null);
			// Push the destination URL immediately so Back/Forward and hard refresh match the jump
			// (loadDetail also syncs after fetch; skip duplicate push when that lands).
			skipNextPushRef.current = true;
			syncUrl({ profile: dest, view: 'profile' }, 'push');
			const destLabel = String(opts?.label || '').trim();
			const fromTitle = String(opts?.focusTimelineTitle || '').trim();
			if (destLabel || fromTitle) {
				setBanner(fromTitle ? `Opened ${destLabel || dest} · jumped from “${fromTitle}”.` : `Opened ${destLabel || dest}.`);
			}
		},
		[syncUrl],
	);

	useEffect(() => {
		jumpToProfileRef.current = jumpToProfile;
	}, [jumpToProfile]);

	// After a timeline-entry jump, scroll the matching destination entry into view.
	useEffect(() => {
		if (!timelineFocusTitle || profileTab !== 'timeline' || loadingTimeline || !timeline) return;
		const timer = window.setTimeout(() => {
			const el = document.querySelector('[data-timeline-focus="1"]');
			if (el instanceof HTMLElement) {
				el.scrollIntoView({ block: 'center', behavior: 'smooth' });
			}
		}, 120);
		return () => window.clearTimeout(timer);
	}, [timelineFocusTitle, profileTab, loadingTimeline, timeline]);

	return (
		<div className={`profiles-ui p-shell ${CURRENT_ACTOR_PANEL_BG}`}>
			<main className={`p-main ${CURRENT_ACTOR_PANEL_BG}`}>
				{/* Top Header — action row only */}
				<header className='p-header'>
					<div className='p-header__row'>
						<button
							type='button'
							title={histNav.back ? 'Back in history' : 'No previous page'}
							aria-label='Back'
							disabled={!histNav.back}
							onClick={() => {
								if (typeof window !== 'undefined' && histNav.back) window.history.back();
							}}
							className={`${TOP_CHROME_ICON_BTN} top-chrome-icon-btn--history`}>
							<svg
								className='icon-sm'
								viewBox='0 0 24 24'
								fill='none'
								stroke='currentColor'
								strokeWidth='2'
								strokeLinecap='round'
								strokeLinejoin='round'
								aria-hidden='true'>
								<path d='M15 18l-6-6 6-6' />
							</svg>
						</button>
						<button
							type='button'
							title={histNav.forward ? 'Forward in history' : 'No next page'}
							aria-label='Forward'
							disabled={!histNav.forward}
							onClick={() => {
								if (typeof window !== 'undefined' && histNav.forward) window.history.forward();
							}}
							className={`${TOP_CHROME_ICON_BTN} top-chrome-icon-btn--history`}>
							<svg
								className='icon-sm'
								viewBox='0 0 24 24'
								fill='none'
								stroke='currentColor'
								strokeWidth='2'
								strokeLinecap='round'
								strokeLinejoin='round'
								aria-hidden='true'>
								<path d='M9 18l6-6-6-6' />
							</svg>
						</button>
						<button
							type='button'
							title='Refresh list, stats, and open profile (Ctrl+click: hard reload browser)'
							aria-label='Refresh'
							aria-busy={loadingList || loadingDetail}
							onClick={(e) => {
								if (e.ctrlKey || e.metaKey) {
									window.location.reload();
									return;
								}
								if (loadingList || loadingDetail) return;
								void (async () => {
									try {
										const statsRes = await fetch('/api/profiles?statsOnly=1', { cache: 'no-store' });
										const statsData = await statsRes.json();
										if (statsRes.ok && statsData?.ok && statsData.stats) {
											setStats(statsData.stats as ProfileStats);
										}
									} catch {
										/* non-fatal */
									}
									await loadList();
									if (mainView === 'alignments') {
										await loadGlobalAlignments();
									} else if (selectedId) {
										await loadDetail(selectedId);
										if (profileTab === 'timeline') {
											await loadTimeline(selectedId, {
												includeLinkedEvents: false,
											});
										}
									}
								})();
							}}
							className={TOP_CHROME_ICON_BTN}>
							<svg
								className={`icon-sm ${loadingList || loadingDetail ? 'icon-spin' : ''}`.trim()}
								viewBox='0 0 24 24'
								fill='none'
								stroke='currentColor'
								strokeWidth='2'
								strokeLinecap='round'
								strokeLinejoin='round'
								aria-hidden='true'>
								<path d='M21 12a9 9 0 1 1-2.1-5.7' />
								<path d='M21 3v6h-6' />
							</svg>
						</button>
						<button
							type='button'
							title='All Profiles — most recently updated first'
							aria-label='Home'
							onClick={() => {
								goHome();
							}}
							className={TOP_CHROME_ICON_BTN}>
							<svg
								className='icon-sm'
								viewBox='0 0 24 24'
								fill='none'
								stroke='currentColor'
								strokeWidth='2'
								strokeLinecap='round'
								strokeLinejoin='round'
								aria-hidden='true'>
								<path d='M3 10.5 12 3l9 7.5' />
								<path d='M5 9.5V21h14V9.5' />
								<path d='M9 21v-7h6v7' />
							</svg>
						</button>
						<button
							type='button'
							title='Open AI Chat in a resizable popup window'
							onClick={() => {
								openAppPopup('/chat?popup=1', 'ai-research-chat', {
									width: AI_CHAT_POPUP_WIDTH,
									scrollbars: false,
								});
							}}
							className={TOP_CHROME_BTN}>
							AI Chat
						</button>
						<button
							type='button'
							title='Open Process Terminal — live feed of current research / fill work'
							aria-label='Process Terminal'
							onClick={() => {
								openAppPopup('/process-terminal?popup=1', 'ai-research-process-terminal', {
									width: AI_CHAT_POPUP_WIDTH,
									scrollbars: false,
								});
							}}
							className={TOP_CHROME_ICON_BTN}>
							<svg
								className='icon-sm'
								viewBox='0 0 24 24'
								fill='none'
								stroke='currentColor'
								strokeWidth='2'
								strokeLinecap='round'
								strokeLinejoin='round'
								aria-hidden='true'>
								<rect x='3' y='4' width='18' height='16' rx='2' />
								<path d='M7 9l3 3-3 3' />
								<path d='M12 15h5' />
							</svg>
						</button>
						<a
							href='/dashboard'
							title='Architecture, live health, and config knobs'
							className={TOP_CHROME_BTN}>
							Dashboard
						</a>
						<a
							href='/profiles/pipeline'
							title='Pipeline & model telemetry — per-run execution trunk'
							className={TOP_CHROME_BTN}>
							Pipeline
						</a>
						<a
							href='/notifications'
							title='Watch stacks and crossing alerts'
							className={TOP_CHROME_BTN}>
							Notifications
						</a>
						<a
							href='/data'
							title='API / RSS / Wikipedia / search plumbing and first-run config'
							className={TOP_CHROME_BTN}>
							Data
						</a>
						<form
							className='p-search-form'
							onSubmit={(e) => {
								e.preventDefault();
								const next = queryDraft.trim();
								setOffset(0);
								setQuery(next);
								setQueryDraft(next);
								if (mainView === 'alignments') {
									setMainView('profile');
									syncUrl({ view: 'profile', profile: detail?.profile.slug || selectedId });
								}
							}}>
							<input
								value={queryDraft}
								onChange={(e) => setQueryDraft(e.target.value)}
								placeholder='Search name, alias, CRD, ticker…'
								className='p-search-input'
								aria-label='Profile search'
							/>
							<button type='submit' className={TOP_CHROME_BTN}>
								Search
							</button>
							{query || queryDraft ?
								<button
									type='button'
									aria-label='Clear search'
									onClick={() => {
										setQueryDraft('');
										setQuery('');
										setOffset(0);
									}}
									className={`${TOP_CHROME_BTN} p-search-clear`}>
									✕
								</button>
							:	null}
						</form>
						<div ref={countryBoxRef} className='p-country-box'>
							{countryCode ?
								<div className='p-country-box__selected'>
									{/* eslint-disable-next-line @next/next/no-img-element */}
									<img
										src={`/flags/4x3/${encodeURIComponent(countryCode)}.svg`}
										alt={getFlagLabel(countryCode)}
										title={getFlagLabel(countryCode)}
										className='p-country-box__flag'
									/>
									<span className='p-country-box__name'>{countryOptions.find((o) => o.code === countryCode)?.name || getFlagLabel(countryCode)}</span>
									<button
										type='button'
										aria-label='Clear country filter'
										onClick={() => {
											setCountryCode('');
											setCountryQuery('');
											setOffset(0);
											setCountryMenuOpen(false);
										}}
										className='p-country-box__clear'>
										✕
									</button>
								</div>
							:	<input
									value={countryQuery}
									onChange={(e) => {
										setCountryQuery(e.target.value);
										setCountryMenuOpen(true);
									}}
									onFocus={() => setCountryMenuOpen(true)}
									placeholder='Flag / country…'
									aria-label='Filter by country'
									className='p-country-box__input'
									autoComplete='off'
								/>
							}
							{countryMenuOpen && !countryCode ?
								<ul className={`p-country-menu ${CURRENT_ACTOR_PANEL_BG}`}>
									{(countryQuery.trim() ?
										countryOptions.filter((o) => {
											const q = countryQuery.trim().toLowerCase();
											return o.name.toLowerCase().includes(q) || o.code.includes(q) || getFlagLabel(o.code).toLowerCase().includes(q);
										})
									:	countryOptions
									)
										.slice(0, 40)
										.map((o) => (
											<li key={o.code}>
												<button
													type='button'
													onClick={() => {
														setCountryCode(o.code);
														setCountryQuery(o.name);
														setCountryMenuOpen(false);
														setOffset(0);
														if (mainView === 'alignments') {
															setMainView('profile');
															syncUrl({
																view: 'profile',
																profile: detail?.profile.slug || selectedId,
															});
														}
													}}
													className='p-country-menu__btn'>
													{/* eslint-disable-next-line @next/next/no-img-element */}
													<img
														src={`/flags/4x3/${encodeURIComponent(o.code)}.svg`}
														alt=''
														className='p-country-box__flag'
													/>
													<span className='p-country-menu__label'>{o.name}</span>
													<span className='p-country-menu__code'>{o.code}</span>
												</button>
											</li>
										))}
									{(
										(countryQuery.trim() ?
											countryOptions.filter((o) => {
												const q = countryQuery.trim().toLowerCase();
												return o.name.toLowerCase().includes(q) || o.code.includes(q) || getFlagLabel(o.code).toLowerCase().includes(q);
											})
										:	countryOptions
										).length === 0
									) ?
										<li className='p-country-menu__empty'>No matches</li>
									:	null}
								</ul>
							:	null}
						</div>
						<label
							className={`p-deeds-filter${deedsOnly ? ' p-deeds-filter--on' : ''}`}
							title='Show only profiles with associated land deeds'>
							<input
								type='checkbox'
								checked={deedsOnly}
								onChange={(e) => {
									const on = e.target.checked;
									setDeedsOnly(on);
									setOffset(0);
									listCursorRef.current = null;
									// Notes / History / Bookmarks ignore the deeds API — jump to All Profiles.
									if (
										on &&
										(typeFilter === NOTES_FILTER ||
											typeFilter === HISTORY_FILTER ||
											typeFilter === BOOKMARKS_FILTER)
									) {
										setTypeFilter('all');
										setSelectedNoteId(null);
									}
									if (mainView === 'alignments') {
										setMainView('profile');
										syncUrl({
											view: 'profile',
											profile: detail?.profile.slug || selectedId,
										});
									}
								}}
								aria-label='Filter to profiles with deeds'
							/>
							<span>Deeds</span>
						</label>
						<div ref={chromeMenuRef} className='p-chrome-menu-wrap'>
							<button
								type='button'
								title='Profiles settings'
								aria-label='Profiles settings'
								aria-haspopup='menu'
								aria-expanded={showChromeMenu}
								onClick={() => setShowChromeMenu((v) => !v)}
								className={`${TOP_CHROME_ICON_BTN} ${showChromeMenu ? 'p-chrome-btn--active' : ''}`.trim()}>
								<svg
									className='icon-sm'
									viewBox='0 0 24 24'
									fill='none'
									stroke='currentColor'
									strokeWidth='2'
									strokeLinecap='round'
									strokeLinejoin='round'
									aria-hidden='true'>
									<path d='M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z' />
									<path d='M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V19a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H5a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V5a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H19a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z' />
								</svg>
							</button>
							{showChromeMenu ?
								<div role='menu' className='p-chrome-menu'>
									<div className='p-chrome-menu__stack'>
										<button
											type='button'
											role='menuitem'
											onClick={() => {
												const nextView = mainView === 'alignments' ? 'profile' : 'alignments';
												if (nextView === 'alignments') {
													// Full triage board (not a duplicate-check profile scope).
													setAlignProfileFilter('');
													setAlignOffset(0);
												}
												setMainView(nextView);
												syncUrl({
													view: nextView,
													profile: nextView === 'profile' ? detail?.profile.slug || selectedId : null,
												});
												setShowChromeMenu(false);
											}}
											className={`${TOP_CHROME_BTN} p-chrome-menu__item ${mainView === 'alignments' ? 'p-chrome-btn--active' : ''}`.trim()}>
											{mainView === 'alignments' ? 'Back to Profiles' : `Alignment Triage (${stats?.alignmentsByStatus?.proposed ?? 0})`}
										</button>
										<button
											type='button'
											role='menuitem'
											title='Family / business graph builder (left list stays)'
											onClick={() => {
												const nextView = mainView === 'tree' ? 'profile' : 'tree';
												setMainView(nextView);
												syncUrl({
													view: nextView,
													profile: nextView === 'profile' ? detail?.profile.slug || selectedId : null,
												});
												setShowChromeMenu(false);
											}}
											className={`${TOP_CHROME_BTN} p-chrome-menu__item ${mainView === 'tree' ? 'p-chrome-btn--active' : ''}`.trim()}>
											{mainView === 'tree' ? 'Back to Profiles' : 'Tree Studio'}
										</button>
										{(() => {
											const slug = String(detail?.profile?.slug || selectedId || '');
											const colon = slug.indexOf(':');
											const typePart = colon > 0 ? slug.slice(0, colon) : detail?.profile?.profileType || '';
											const namePart = colon > 0 ? slug.slice(colon + 1) : slug;
											const canOpenStudio = Boolean(typePart && namePart);
											const studioBase = canOpenStudio
												? '/profiles/' + encodeURIComponent(typePart) + '/' + encodeURIComponent(namePart)
												: '';
											return (
												<>
													<button
														type='button'
														role='menuitem'
														disabled={!canOpenStudio}
														title={canOpenStudio ? 'Chart & Flow Studio (ECharts)' : 'Open a profile first'}
														onClick={() => {
															if (!studioBase) return;
															setShowChromeMenu(false);
															window.location.assign(studioBase + '/graph');
														}}
														className={TOP_CHROME_BTN + ' p-chrome-menu__item'}>
														Chart Studio
													</button>
													<button
														type='button'
														role='menuitem'
														disabled={!canOpenStudio}
														title={canOpenStudio ? 'Logistics flow' : 'Open a profile first'}
														onClick={() => {
															if (!studioBase) return;
															setShowChromeMenu(false);
															window.location.assign(studioBase + '/logistics');
														}}
														className={TOP_CHROME_BTN + ' p-chrome-menu__item'}>
														Logistics
													</button>
												</>
											);
										})()}
										<button
											type='button'
											role='menuitem'
											onClick={() => {
												setShowCreate(true);
												setShowChromeMenu(false);
											}}
											className={`${TOP_CHROME_BTN} p-chrome-menu__item`}>
											+ New Profile
										</button>
									<button
										type='button'
										role='menuitem'
										disabled={researchFillAllStarting || researchFillAllRunning}
										title={
											typeFilter === HISTORY_FILTER
												? 'Hydrate the browser History list (newest views first), crawl-connect related profiles, prioritize obituary family searches. Non-blocking; stop from the Ollama strip.'
												: 'Hydrate All — thin profiles across every type that already have a concrete hook (full address, employer/firm, org association, or strong ID). Max enrich + auto-research + legal/deeds. Name-only stubs skipped. Independent of the current tab. Stop from the Ollama strip.'
										}
										onClick={() => {
											setShowChromeMenu(false);
											void handleResearchFillAll();
										}}
										className={`${TOP_CHROME_BTN} p-chrome-menu__item`}>
										{researchFillAllRunning
											? typeFilter === HISTORY_FILTER
												? 'Hydrate History (running…)'
												: 'Hydrate All (running…)'
											: researchFillAllStarting
												? 'Starting Hydrate…'
												: typeFilter === HISTORY_FILTER
													? 'Hydrate History'
													: 'Hydrate All'}
									</button>
										<div className='p-chrome-menu__font'>
											<AppFontPicker variant='panel' scope='profile-detail' className='p-chrome-menu__font-picker' />
										</div>
									</div>
								</div>
							:	null}
						</div>
					</div>
				</header>

				<div className='p-status-wrap'>
					<OllamaStatusBar />
				</div>

				<WikipediaFirstRunBanner />

				{banner ?
					<div className='p-banner'>
						<span>{banner}</span>
						<button type='button' onClick={() => setBanner(null)} className='p-banner__close'>
							✕
						</button>
					</div>
				:	null}

				{remoteUpdateAvailable && detail ?
					<div className='p-banner' role='status'>
						<span>Profile updated in the background — Refresh to load the new data.</span>
						<button
							type='button'
							className='p-btn p-btn--xs p-btn--accent'
							onClick={() => {
								const key = selectedId || detail.profile.slug || detail.profile.id;
								setRemoteUpdateAvailable(false);
								void loadDetail(key);
								if (profileTab === 'timeline') {
									void loadTimeline(key, {
										includeLinkedEvents: false,
									});
								}
							}}>
							Refresh
						</button>
						<button type='button' onClick={() => setRemoteUpdateAvailable(false)} className='p-banner__close'>
							✕
						</button>
					</div>
				:	null}

				{error ?
					<div className='p-error-banner'>{error}</div>
				:	null}

				{duplicateConflict ?
					<div className='p-dup-banner'>
						<div className='p-dup-banner__body'>
							<div>Duplicate profile check</div>
							<div className='p-dup-banner__msg'>
								{duplicateConflict.message}
								{duplicateConflict.existingProfile.primaryLocation ? ` · 📍 ${duplicateConflict.existingProfile.primaryLocation}` : ''}
							</div>
						</div>
						<div className='p-dup-banner__actions'>
							<button
								type='button'
								onClick={() => {
									const targetSlug = duplicateConflict.existingProfile.slug || duplicateConflict.existingProfile.id;
									setDuplicateConflict(null);
									setShowCreate(false);
									setProfileEditing(false);
									jumpToProfile(targetSlug);
								}}
								className='p-btn p-btn--xs p-btn--amber'>
								Open existing profile
							</button>
							<button
								type='button'
								onClick={() => {
									const existing = duplicateConflict.existingProfile;
									const scopeKey = existing.slug || existing.id;
									setDuplicateConflict(null);
									setShowCreate(false);
									setProfileEditing(false);
									// Do not force same_entity_alias — create/update duplicates are often
									// shared_identifier (URL/CRD/etc.) and that filter made the board look empty.
									setAlignKindFilter('');
									setAlignStatusFilter('proposed');
									setAlignProfileFilter(scopeKey);
									setAlignOffset(0);
									setAlignScoreSort('score_desc');
									setMainView('alignments');
									syncUrl({ view: 'alignments', profile: null }, 'push');
									setBanner(
										`Alignments scoped to “${existing.name}” (proposed). Clear the profile scope chip to see the full board.`,
									);
								}}
								className='p-btn p-btn--xs p-btn--surface'>
								View in Alignments
							</button>
							<button
								type='button'
								onClick={() => {
									const conflict = duplicateConflict;
									setDuplicateConflict(null);
									if (conflict.mode === 'create') {
										void handleCreateProfile(undefined, { forceCreate: true });
									} else if (conflict.mode === 'edit') {
										void handleApplyProfileEdit({ allowDuplicate: true });
									} else if (conflict.mode === 'category' && conflict.pendingCategoryType) {
										void handleQuickChangeProfileType(conflict.pendingCategoryType, { allowDuplicate: true });
									}
								}}
								className='p-btn p-btn--xs p-btn--surface'>
								{duplicateConflict.mode === 'create' ? 'Create separate anyway' : 'Save anyway'}
							</button>
							<button type='button' onClick={() => setDuplicateConflict(null)} className='p-btn p-btn--ghost'>
								✕
							</button>
						</div>
					</div>
				:	null}

				{/* Stats Bar / Quick Type Filters (All Profiles = corpus order; History tab is dedicated) */}
				{stats ?
					<section className='p-stats-grid'>
						<button
							type='button'
							title='All profiles (newest / recently updated). Viewing history is the History tab.'
							onClick={() => {
								setTypeFilter('all');
								setOffset(0);
								setMainView('profile');
							}}
							className={`p-stat-card ${
								typeFilter === 'all' && mainView === 'profile' ? 'p-stat-card--active' : ''
							}`.trim()}>
							<div className='p-stat-card__label'>All Profiles</div>
							<div className='p-stat-card__val'>{stats.totalProfiles.toLocaleString()}</div>
						</button>
						{ALL_TYPES.map((t) => {
							const isFiltered = typeFilter === t && mainView === 'profile';
							const isCurrentProfileType =
								(typeFilter === 'all' || typeFilter === HISTORY_FILTER) &&
								mainView === 'profile' &&
								detail?.profile.profileType === t;
							return (
								<button
									key={t}
									type='button'
									onClick={() => {
										const openType = detail?.profile?.profileType;
										// Switching away from the open card's type: land on that tab's newest row
										// so Education (etc.) never stays highlighted over a Historic Event dossier.
										if (openType && openType !== t) {
											preferSelectTopRef.current = true;
											// Drop the mismatched dossier before the soft-sync effect runs,
											// otherwise it would snap the tab back to the open card's type.
											skipNextPushRef.current = true;
											setSelectedId(null);
											setDetail(null);
										}
										setPendingCategorySync(false);
										setTypeFilter(t);
										setOffset(0);
										setMainView('profile');
									}}
									className={`p-stat-card ${
										isFiltered ? 'p-stat-card--active'
										: isCurrentProfileType ? 'p-stat-card--current-type'
										: ''
									}`.trim()}>
									<div className='p-stat-card__label'>{TYPE_META[t].plural}</div>
									<div className='p-stat-card__val'>{(stats.byType[t] || 0).toLocaleString()}</div>
								</button>
							);
						})}
						<div className='p-stat-card-stack' aria-label='History and Bookmarks'>
							<button
								type='button'
								title='Browsing history for this browser (recently viewed profiles)'
								onClick={() => {
									setPendingCategorySync(false);
									setTypeFilter(HISTORY_FILTER);
									setOffset(0);
									setMainView('profile');
								}}
								className={`p-stat-card p-stat-card--half ${
									typeFilter === HISTORY_FILTER && mainView === 'profile' ? 'p-stat-card--active' : ''
								}`.trim()}>
								<div className='p-stat-card__label'>History</div>
								<div className='p-stat-card__val'>{viewHistory.length.toLocaleString()}</div>
							</button>
							<button
								type='button'
								title='Profiles you bookmarked (stored on this server)'
								onClick={() => {
									setPendingCategorySync(false);
									setTypeFilter(BOOKMARKS_FILTER);
									setOffset(0);
									setMainView('profile');
								}}
								className={`p-stat-card p-stat-card--half ${
									typeFilter === BOOKMARKS_FILTER && mainView === 'profile' ? 'p-stat-card--active' : ''
								}`.trim()}>
								<div className='p-stat-card__label'>Bookmarks</div>
								<div className='p-stat-card__val'>{bookmarkCount.toLocaleString()}</div>
							</button>
						</div>
						<div className='p-stat-card-stack' aria-label='Notes and reserved'>
							<button
								type='button'
								title='Research notes saved from AI Chat (/notes)'
								onClick={() => {
									setPendingCategorySync(false);
									setTypeFilter(NOTES_FILTER);
									setOffset(0);
									setMainView('profile');
								}}
								className={`p-stat-card p-stat-card--half p-stat-card--notes ${
									typeFilter === NOTES_FILTER && mainView === 'profile' ? 'p-stat-card--active' : ''
								}`.trim()}>
								<div className='p-stat-card__label'>Notes</div>
								<div className='p-stat-card__val'>{noteCount.toLocaleString()}</div>
							</button>
							<button
								type='button'
								disabled
								title='Reserved — name later'
								aria-label='Reserved tab (disabled)'
								className='p-stat-card p-stat-card--half p-stat-card--disabled'>
								<div className='p-stat-card__label'>···</div>
								<div className='p-stat-card__val'>—</div>
							</button>
						</div>
					</section>
				:	null}

				{/* Create Profile Drawer */}
				{showCreate ?
					<form onSubmit={(e) => void handleCreateProfile(e)} className={`p-create-drawer ${CURRENT_ACTOR_PANEL_BG}`}>
						<div className='p-create-drawer__head'>
							<h2 className='p-create-drawer__title'>Create Canonical Profile</h2>
							<button type='button' onClick={() => setShowCreate(false)} className='p-btn p-btn--ghost'>
								Cancel
							</button>
						</div>
						<div className='p-create-drawer__grid'>
							<label className='p-field'>
								<span className='p-field__label'>Profile Type</span>
								<select value={newType} onChange={(e) => setNewType(e.target.value as ProfileType)} className='p-input'>
									<optgroup label='Main Actor Profiles'>
										<option value='person'>Person</option>
										<option value='firm'>Firm / Company</option>
										<option value='education'>Education (University / School / District)</option>
										<option value='nonprofit'>Non-Profit / Foundation / Institute</option>
										<option value='medical_hospital'>Facility (hospital / psych / prison / youth)</option>
										<option value='government'>Government (Domestic / Foreign / Intl)</option>
									</optgroup>
									<optgroup label='Events &amp; Timelines'>
										<option value='historic_event'>Historic Event / Topic</option>
										<option value='region'>Region (corridor / basin / tectonic zone)</option>
										<option value='structure'>Structure (bridge / dam / building / built work)</option>
									</optgroup>
								</select>
							</label>
							<label className='p-field p-field--span-2'>
								<span className='p-field__label'>Name *</span>
								<input
									required
									value={newName}
									onChange={(e) => setNewName(e.target.value)}
									placeholder='e.g. Rockefeller Foundation, University of Texas at Dallas, 2008 Financial Crisis'
									className='p-input'
								/>
							</label>
							<label className='p-field'>
								<span className='p-field__label'>Aliases (comma-separated)</span>
								<input value={newAliases} onChange={(e) => setNewAliases(e.target.value)} placeholder='e.g. UTD, UT Dallas' className='p-input' />
							</label>
							<label className='p-field'>
								<span className='p-field__label'>Location (optional)</span>
								<input value={newLocation} onChange={(e) => setNewLocation(e.target.value)} placeholder='e.g. Dallas, TX' className='p-input' />
							</label>
							<label className='p-field'>
								<span className='p-field__label'>
									{newType === 'person' ?
										'Birth date (optional)'
									: (
										newType === 'firm' ||
										newType === 'education' ||
										newType === 'nonprofit' ||
										newType === 'medical_hospital' ||
										newType === 'government' ||
										newType === 'region' ||
										newType === 'structure'
									) ?
										'Founded / start (optional)'
									:	'Event date (optional)'}
								</span>
								<input
									value={newStartDate}
									onChange={(e) => setNewStartDate(e.target.value)}
									onBlur={() => setNewStartDate((v) => formatDateDraftOnBlur(v))}
									placeholder={DATE_INPUT_PLACEHOLDER}
									title={DATE_INPUT_TITLE}
									className='p-input'
								/>
							</label>
							<label className='p-field'>
								<span className='p-field__label'>
									{newType === 'person' ?
										'Death date (optional)'
									: (
										newType === 'firm' ||
										newType === 'education' ||
										newType === 'nonprofit' ||
										newType === 'medical_hospital' ||
										newType === 'government' ||
										newType === 'region' ||
										newType === 'structure'
									) ?
										'Dissolved / end (optional)'
									:	'End date (optional)'}
								</span>
								<input
									value={newEndDate}
									onChange={(e) => setNewEndDate(e.target.value)}
									onBlur={() => setNewEndDate((v) => formatDateDraftOnBlur(v))}
									placeholder={DATE_INPUT_PLACEHOLDER}
									title={DATE_INPUT_TITLE}
									className='p-input'
								/>
							</label>
							<label className='p-field p-field--span-3'>
								<span className='p-field__label'>Summary / Research Angle</span>
								<textarea
									rows={2}
									value={newSummary}
									onChange={(e) => setNewSummary(e.target.value)}
									placeholder='Brief description or key questions this profile tracks…'
									className='p-input'
								/>
							</label>
							{newType === 'person' ?
								<>
									<label className='p-field'>
										<span className='p-field__label'>Initial Employer / Organization (optional)</span>
										<input
											value={newEmployer}
											onChange={(e) => setNewEmployer(e.target.value)}
											placeholder='e.g. Rockefeller Financial LLC'
											className='p-input'
										/>
									</label>
									<label className='p-field'>
										<span className='p-field__label'>Employer Category</span>
										<select
											value={newEmployerCategory}
											onChange={(e) => setNewEmployerCategory(e.target.value as ProfileType)}
											className='p-input'>
											{EMPLOYER_CATEGORY_TYPES.map((t) => (
												<option key={t} value={t}>
													{TYPE_META[t].label}
												</option>
											))}
										</select>
									</label>
									<label className='p-field'>
										<span className='p-field__label'>Role / Title (optional)</span>
										<input
											value={newEmployerRole}
											onChange={(e) => setNewEmployerRole(e.target.value)}
											placeholder='e.g. Managing Director, Professor'
											className='p-input'
										/>
									</label>
								</>
							:	null}
						</div>
						<div className='p-form-actions'>
							<button type='submit' disabled={creating} className='p-btn p-btn--primary'>
								{creating ? 'Creating…' : 'Create Profile'}
							</button>
						</div>
					</form>
				:	null}

				{/* Main Content Area — flex-1 fills remaining viewport under the header/stats */}
				{mainView === 'alignments' ?
					<section className='p-align-view'>
						<div className='p-align-view__head'>
							<div className='p-align-view__head-info'>
								<h2 className='p-align-view__title'>Cross-Source Alignment Leads ({globalAlignTotal})</h2>
								<p className='p-align-view__sub'>
									Possible links, alias collisions, geo-temporal overlaps, multi-angle windows, and knowledge.sqlite / Research Drive matches. Click a source chip for merge
									insight, identifiers, and OCR when available. Confirm verified links or dismiss false positives.
								</p>
							</div>
							<div className='p-align-view__filters'>
								{alignProfileFilter ?
									<button
										type='button'
										title='Clear profile scope and show the full alignments board'
										onClick={() => {
											setAlignProfileFilter('');
											setAlignOffset(0);
										}}
										className='p-btn p-btn--xs p-btn--amber'>
										Scoped: {alignProfileFilter} ✕
									</button>
								:	null}
								<select
									value={alignKindFilter}
									onChange={(e) => {
										setAlignKindFilter(e.target.value);
										setAlignOffset(0);
									}}
									className='p-input p-input--compact'>
									{ALIGNMENT_KINDS.map((k) => (
										<option key={k.value || 'all'} value={k.value}>
											{k.label}
										</option>
									))}
								</select>
								<select
									value={alignStatusFilter}
									onChange={(e) => {
										setAlignStatusFilter(e.target.value);
										setAlignOffset(0);
									}}
									className='p-input p-input--compact'>
									<option value=''>All statuses</option>
									<option value='proposed'>Proposed</option>
									<option value='confirmed'>Confirmed</option>
									<option value='dismissed'>Dismissed</option>
								</select>
								<select
									aria-label='Sort by match percent'
									title='Sort alignment leads by match strength'
									value={alignScoreSort}
									onChange={(e) => {
										const next = e.target.value === 'score_asc' ? 'score_asc' : 'score_desc';
										setAlignScoreSort(next);
										setAlignOffset(0);
									}}
									className='p-input p-input--compact'>
									<option value='score_desc'>Match %: High → Low</option>
									<option value='score_asc'>Match %: Low → High</option>
								</select>
								<button type='button' disabled={syncing} onClick={() => void handleSync('align_only')} className='p-btn'>
									Re-run Alignment Pass
								</button>
								<button
									type='button'
									disabled={alignJsonBusy || loadingGlobalAlign}
									title={
										alignJsonCopied ? 'Copied / downloaded full alignment JSON' : (
											'Export every alignment issue (all pages) as JSON with profile peeks, merge insights, and full OCR text'
										)
									}
									aria-label={alignJsonCopied ? 'Copied alignment JSON' : 'Copy all alignment JSON'}
									onClick={() => {
										void (async () => {
											setAlignJsonBusy(true);
											try {
												const params = new URLSearchParams();
												if (alignKindFilter) params.set('kind', alignKindFilter);
												if (alignStatusFilter) params.set('status', alignStatusFilter);
												if (alignProfileFilter.trim()) params.set('profileId', alignProfileFilter.trim());
												params.set('sort', alignScoreSort);
												setBanner('Building full alignment JSON (OCR + peeks)…');
												const res = await fetch(
													`/api/profiles/alignments/export?${params.toString()}`,
													{ cache: 'no-store' },
												);
												const data = await res.json();
												if (!res.ok || !data?.ok) {
													throw new Error(data?.error || `Export failed (${res.status})`);
												}
												const count = Number(data.returned || data.total || 0);
												const payload = JSON.stringify(data, null, 2);
												const filename = `alignments-export-${alignStatusFilter || 'all'}-${count}.json`;

												const copyTextRobust = async (text: string): Promise<boolean> => {
													if (
														typeof navigator !== 'undefined' &&
														window.isSecureContext &&
														navigator.clipboard?.writeText
													) {
														try {
															await navigator.clipboard.writeText(text);
															return true;
														} catch {
															/* fall through */
														}
													}
													try {
														const ta = document.createElement('textarea');
														ta.value = text;
														ta.setAttribute('readonly', '');
														ta.style.position = 'fixed';
														ta.style.left = '-9999px';
														document.body.appendChild(ta);
														ta.focus();
														ta.select();
														const ok = document.execCommand('copy');
														document.body.removeChild(ta);
														return ok;
													} catch {
														return false;
													}
												};

												const downloadText = (name: string, text: string) => {
													const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
													const url = URL.createObjectURL(blob);
													const a = document.createElement('a');
													a.href = url;
													a.download = name;
													a.rel = 'noopener';
													document.body.appendChild(a);
													a.click();
													document.body.removeChild(a);
													URL.revokeObjectURL(url);
												};

												// Large OCR dumps often exceed clipboard limits — prefer copy, always keep a file fallback.
												const copied = payload.length <= 1_500_000 ? await copyTextRobust(payload) : false;
												if (!copied) {
													downloadText(filename, payload);
													setAlignJsonCopied(true);
													setBanner(
														`Downloaded ${filename} with ${count.toLocaleString()} alignment issue${count === 1 ? '' : 's'} (full OCR). Clipboard skipped or failed.`,
													);
												} else {
													setAlignJsonCopied(true);
													setBanner(
														`Copied JSON for ${count.toLocaleString()} alignment issue${count === 1 ? '' : 's'} (profiles + full OCR).`,
													);
												}
												window.setTimeout(() => {
													setAlignJsonCopied((cur) => (cur ? false : cur));
												}, 2200);
											} catch (e: unknown) {
												setError(e instanceof Error ? e.message : 'Alignment JSON export failed');
											} finally {
												setAlignJsonBusy(false);
											}
										})();
									}}
									className={`p-btn ${alignJsonCopied ? 'p-btn--emerald' : ''}`.trim()}>
									<svg
										className='icon-sm'
										viewBox='0 0 24 24'
										fill='none'
										stroke='currentColor'
										strokeWidth='2'
										strokeLinecap='round'
										strokeLinejoin='round'
										aria-hidden='true'>
										<rect x='9' y='9' width='13' height='13' rx='2' />
										<path d='M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' />
									</svg>
									<span className='p-align-view__gemini-label'>
										{alignJsonBusy ? '…' : alignJsonCopied ? 'Copied' : 'JSON'}
									</span>
								</button>
							</div>
						</div>

						<div className='p-align-view__pager'>
							<span className='p-align-view__pager-count'>
								{globalAlignTotal > 0 ?
									`Showing ${Math.min(alignOffset + 1, globalAlignTotal)}–${Math.min(alignOffset + globalAlignments.length, globalAlignTotal)} of ${globalAlignTotal.toLocaleString()}${alignStatusFilter ? ` (${alignStatusFilter})` : ''}`
								:	`No rows for current filters${alignStatusFilter ? ` (${alignStatusFilter})` : ''}`}
							</span>
							<div className='p-align-view__pager-actions'>
								<span className='p-align-view__pager-tag'>This page:</span>
								<button
									type='button'
									disabled={loadingGlobalAlign || globalAlignments.every((a) => !a.evidence?.length)}
									onClick={() => setAlignEvidenceOpenAll((v) => !v)}
									title={
										alignEvidenceOpenAll
											? 'Collapse all source-evidence toggles on this page'
											: 'Expand all source-evidence toggles on this page'
									}
									className='p-btn p-btn--xs'>
									{alignEvidenceOpenAll ? 'Close all' : 'Open all'}
								</button>
								<button
									type='button'
									disabled={bulkAlignBusy || loadingGlobalAlign || globalAlignments.length === 0}
									onClick={() => void handleBulkAlignments('accept')}
									title='Confirm all visible rows without merging profiles'
									className='p-btn p-btn--xs p-btn--emerald'>
									{bulkAlignBusy ? 'Working…' : `Accept all (${globalAlignments.filter((a) => a.status !== 'confirmed').length})`}
								</button>
								<button
									type='button'
									disabled={bulkAlignBusy || loadingGlobalAlign || globalAlignments.filter(isMergeableAlignment).length === 0}
									onClick={() => void handleBulkAlignments('merge')}
									title='Merge same-entity alias / shared-identifier pairs on this page'
									className='p-btn p-btn--xs p-btn--accent'>
									{bulkAlignBusy ? 'Working…' : `Merge all (${globalAlignments.filter(isMergeableAlignment).length})`}
								</button>
								<button
									type='button'
									disabled={bulkAlignBusy || loadingGlobalAlign || globalAlignments.length === 0}
									onClick={() => void handleBulkAlignments('dismiss')}
									title='Dismiss all visible rows'
									className='p-btn p-btn--xs'>
									{bulkAlignBusy ? 'Working…' : `Dismiss all (${globalAlignments.filter((a) => a.status !== 'dismissed').length})`}
								</button>
								<span className='p-align-view__pager-sep'>|</span>
								<button
									type='button'
									disabled={alignOffset <= 0 || loadingGlobalAlign || bulkAlignBusy}
									onClick={() => setAlignOffset((o) => Math.max(0, o - ALIGN_PAGE_SIZE))}
									className='p-btn p-btn--xs'>
									Prev
								</button>
								<button
									type='button'
									disabled={alignOffset + ALIGN_PAGE_SIZE >= globalAlignTotal || loadingGlobalAlign || bulkAlignBusy || globalAlignTotal === 0}
									onClick={() => setAlignOffset((o) => o + ALIGN_PAGE_SIZE)}
									className='p-btn p-btn--xs'>
									Next
								</button>
							</div>
						</div>

						{loadingGlobalAlign ?
							<p className='p-muted-note'>Loading alignments…</p>
						: globalAlignments.length === 0 ?
							<p className='p-muted-note'>
								{alignProfileFilter ?
									`No proposed alignments found for ${alignProfileFilter} with the current filters. Clear the profile scope chip or change Kind/Status.`
								:	'No alignment candidates match the current filters.'}
							</p>
						:	<div className='p-align-list'>
								{globalAlignments.map((al) => (
									<div key={al.id} className='p-align-card'>
										<div className='p-align-card__top'>
											<div className='p-align-card__badges'>
												<span className={`p-badge p-badge--upper ${CAUTION_BADGE[al.cautionTier]}`}>
													{al.cautionTier.replace(/_/g, ' ')}
												</span>
												<span
													className={`p-badge ${
														al.alignmentKind === 'possible_match_name_only' ? 'p-badge--amber' : 'p-badge--neutral'
													}`}>
													{al.alignmentKind === 'possible_match_name_only' ? 'Name-only match (NOT merged — needs validation)' : al.alignmentKind.replace(/_/g, ' ')}
												</span>
												<span className='p-align-card__score' title={`Match score ${al.score.toFixed(3)}`}>
													{Math.round(Math.max(0, Math.min(1, al.score)) * 100)}% match
												</span>
												<span
													className={`p-badge p-badge--upper ${
														al.status === 'confirmed' ? 'p-badge--emerald'
														: al.status === 'dismissed' ? 'p-badge--rose'
														: 'p-badge--amber'
													}`}>
													{al.status === 'confirmed' ?
														'accepted'
													: al.status === 'dismissed' ?
														'dismissed'
													:	'needs review'}
												</span>
											</div>
											<div className='p-align-card__actions'>
												{(al.alignmentKind === 'same_entity_alias' || al.alignmentKind === 'shared_identifier') && al.rightProfileId ?
													<button
														type='button'
														onClick={() => {
															const target = pickCanonicalMergeTarget(al);
															if (!target) return;
															void handleMergeProfiles(target.keepId, target.mergeId, target.keepLabel, target.mergeLabel);
														}}
														className='p-btn p-btn--xs p-btn--accent'>
														Merge
													</button>
												:	null}
												{al.status !== 'confirmed' ?
													<button
														type='button'
														disabled={savingAlignmentId === al.id}
														onClick={() => void handleTriageAlignment(al.id, 'confirmed')}
														className='p-btn p-btn--xs p-btn--emerald'>
														{savingAlignmentId === al.id ? 'Saving…' : 'Accept'}
													</button>
												:	null}
												{al.status !== 'dismissed' ?
													<button
														type='button'
														disabled={savingAlignmentId === al.id}
														onClick={() => void handleTriageAlignment(al.id, 'dismissed')}
														className='p-btn p-btn--xs p-btn--dismiss'>
														Dismiss
													</button>
												:	null}
											</div>
										</div>

										<div className='p-align-card__pair'>
											<button type='button' onClick={() => jumpToProfile(al.leftProfileId)} className='p-align-card__link'>
												{al.leftName || al.leftSlug}
											</button>
											{al.leftType ?
												<span className='p-align-card__type'>[{al.leftType}]</span>
											:	null}
											{al.rightProfileId ?
												<>
													<span className='p-align-card__arrow'>↔</span>
													<button type='button' onClick={() => jumpToProfile(al.rightProfileId!)} className='p-align-card__link'>
														{al.rightName || al.rightSlug}
													</button>
													{al.rightType ?
														<span className='p-align-card__type'>[{al.rightType}]</span>
													:	null}
												</>
											:	null}
										</div>

										<p className='p-align-card__rationale'>{scrubEpsteinSourceLabels(al.rationale)}</p>

										{al.evidence.length > 0 ?
											<AlignmentEvidenceList
												evidence={al.evidence}
												initialLimit={6}
												compact
												expandAll={alignEvidenceOpenAll}
												alignmentKind={al.alignmentKind}
												rationale={al.rationale}
												leftProfileId={al.leftProfileId}
												rightProfileId={al.rightProfileId}
												leftName={al.leftName || al.leftSlug}
												rightName={al.rightName || al.rightSlug}
												onOpenProfile={jumpToProfile}
											/>
										:	null}
									</div>
								))}
							</div>
						}
					</section>
				:	<div className='p-split'>
						{/* Left menu: pinned in the viewport shell; list scrolls inside */}
						<aside className={`p-sidebar ${CURRENT_ACTOR_PANEL_BG}`}>
							<div className={`p-sidebar__bar ${LEFT_PANEL_TOP_CONTROLS}`}>
								{loadingList ?
									<span className='p-sidebar__loading'>Loading…</span>
								:	null}
								<div className='p-sidebar__controls'>
									{typeFilter === 'historic_event' || typeFilter === 'narratives' ?
										<select
											aria-label='Sort historic events'
											title='Sort historic events by default (recently updated/created) or latest dated event first'
											value={historicSort}
											onChange={(e) => {
												const next = e.target.value === 'newest' ? 'newest' : 'default';
												setHistoricSort(next);
												offsetRef.current = 0;
												setOffset(0);
												listExhaustedRef.current = false;
												sidebarCacheRef.current.delete(sidebarScopeKey());
												if (sidebarListRef.current) sidebarListRef.current.scrollTop = 0;
											}}
											className='p-sidebar__sort'>
											<option value='default'>Sort: Default</option>
											<option value='newest'>Sort: Newest first</option>
										</select>
									:	null}
								</div>
							</div>

							<div
								ref={sidebarListRef}
								className='p-sidebar__list'
								tabIndex={0}
								role='listbox'
								aria-label='Profiles list'>
								{(() => {
									// Ensure the currently selected entity is always visible & selectable in the left column
									const detailMatchesFilter =
										detail?.profile &&
										(detail.profile.id === selectedId || detail.profile.slug === selectedId) &&
										(typeFilter === 'all' ||
											typeFilter === HISTORY_FILTER ||
											typeFilter === BOOKMARKS_FILTER ||
											typeFilter === NOTES_FILTER ||
											typeFilter === detail.profile.profileType ||
											(typeFilter === 'actors' && detail.profile.profileType !== 'historic_event') ||
											(typeFilter === 'narratives' && detail.profile.profileType === 'historic_event'));
									const alreadyInList = detail?.profile && profiles.some((p) => p.id === detail.profile.id);
									const pinnedDetailItem: Profile | null =
										detailMatchesFilter && !alreadyInList && detail ?
											(() => {
												const pinnedCrd = resolveProfileFinraCrd(detail.profile.profileType, detail.profile.metadata, detail.identifiers);
												const altNames = detail.aliases
													.filter(
														(a) =>
															(a.aliasKind === 'other_name' ||
																a.aliasKind === 'former_name' ||
																a.aliasKind === 'name' ||
																a.aliasKind === 'dba') &&
															String(a.nameKind || '').toLowerCase() !== 'typo_quarantined' &&
															!isInternalProfileSlugAlias(a.alias),
													)
													.map((a) =>
														a.alias
															.replace(/[\[\]]+/g, '')
															.replace(/\s+/g, ' ')
															.trim(),
													)
													.filter(Boolean)
													.slice(0, 4);
												const seenAlt = new Set([
													detail.profile.name
														.toLowerCase()
														.replace(/[^a-z0-9]+/g, ' ')
														.trim(),
												]);
												const uniqueAlts = altNames.filter((a) => {
													const key = a
														.toLowerCase()
														.replace(/[^a-z0-9]+/g, ' ')
														.trim();
													if (!key || seenAlt.has(key)) return false;
													seenAlt.add(key);
													return true;
												});
												return {
													...detail.profile,
													aliasCount: detail.counts.aliases,
													linkCount: detail.counts.links,
													timelineCount: detail.counts.timelineEntries,
													alignmentCount: detail.counts.alignments,
													categoryTags: detail.categoryTags,
													corpora: Array.isArray(detail.profile.metadata?.corpora) ? (detail.profile.metadata.corpora as unknown[]).map(String) : [],
													finraCrd: pinnedCrd,
													alternateNames: uniqueAlts.length ? uniqueAlts : detail.profile.alternateNames || [],
													primaryLocation: (() => {
														const best =
															detail.locations?.find((l) => l.role === 'hq' || l.role === 'residence') ||
															detail.locations?.[0] ||
															null;
														return (
															formatSidebarLocationLabel(best) ||
															formatSidebarLocationLabel(detail.profile.primaryLocation)
														);
													})(),
												};
											})()
										:	null;
									// Purple completed-hydration cards pin at the very top; blue "working"
									// (Hydrate / enrich) pins directly under them. Search hides queue
									// pins that do not match. Selecting a card clears purple unread styling
									// only — it must not unpin, prune, prepend, or reshuffle the rail.
									const baseList = pinnedDetailItem ? [...profiles, pinnedDetailItem] : profiles;
									const qNorm = query.trim().toLowerCase();
									const purpleMatchesQuery = (p: Profile) => {
										if (!qNorm) return true;
										const hay = [
											p.name,
											p.slug,
											p.normalizedName,
											...(Array.isArray(p.alternateNames) ? p.alternateNames : []),
											p.finraCrd ? `crd ${p.finraCrd}` : "",
										]
											.filter(Boolean)
											.join(" ")
											.toLowerCase();
										return hay.includes(qNorm) || qNorm.split(/\s+/).every((tok) => tok && hay.includes(tok));
									};
									// Blue "working" keys (fill-all current / autoResearch watch / enrich-in-flight).
									const processingKeySet = new Set<string>();
									if (researchFillAllRunning && researchFillAllCurrentSlug) {
										processingKeySet.add(String(researchFillAllCurrentSlug));
									}
									if (autoResearchWatchKey) processingKeySet.add(String(autoResearchWatchKey));
									for (const slug of ollamaActiveSlugs) processingKeySet.add(slug);
									// Single Hydrate: only the pinned enrich target — not whatever card is open.
									if (enriching && enrichingKey) processingKeySet.add(String(enrichingKey));
									const isProcessingPin = (p: Profile) =>
										processingKeySet.has(p.id) || processingKeySet.has(p.slug);
									// History / Bookmarks: never inject purple/blue pins that are not on that list.
									const tabPinKeys: Set<string> | null =
										typeFilter === HISTORY_FILTER
											? new Set(
													viewHistory.flatMap((e) =>
														[e.id, e.slug].filter(Boolean) as string[],
													),
												)
										: typeFilter === BOOKMARKS_FILTER
											? new Set(
													baseList.flatMap((p) =>
														[p.id, p.slug].filter(Boolean) as string[],
													),
												)
										: typeFilter === NOTES_FILTER
											? new Set() // Notes: no hydration-pin injection until notes exist
										: deedsOnly
											? // Deeds filter: only keep pins that are already in the deed-filtered page.
												new Set(
													baseList.flatMap((p) =>
														[p.id, p.slug].filter(Boolean) as string[],
													),
												)
											: null;
									const inCurrentTabPins = (p: Profile) =>
										!tabPinKeys || tabPinKeys.has(p.id) || tabPinKeys.has(p.slug);
									// Purple completed pins sit under blue working — exclude anything currently blue/working.
									const purpleTop = (qNorm
										? hydrationFinishedProfiles.filter(purpleMatchesQuery)
										: hydrationFinishedProfiles
									)
										.filter((p) => !isProcessingPin(p))
										.filter(inCurrentTabPins)
										// Category tabs: only show purple completed pins that belong in this type.
										.filter((p) => typeFilterAcceptsProfile(typeFilter, p.profileType));
									const purpleKeys = new Set(
										purpleTop.flatMap((p) => [p.id, p.slug].filter(Boolean) as string[]),
									);
									// Blue working pins sit at the very top (above purple completed and the normal directory).
									const bluePool: Profile[] = [];
									const pushBlue = (p: Profile | null | undefined) => {
										if (!p || !isProcessingPin(p)) return;
										if (!inCurrentTabPins(p)) return;
										if (!typeFilterAcceptsProfile(typeFilter, p.profileType)) return;
										if (qNorm && !purpleMatchesQuery(p)) return;
										if (bluePool.some((x) => x.id === p.id || x.slug === p.slug)) return;
										bluePool.push(p);
									};
									for (const p of hydrationFinishedProfiles) pushBlue(p);
									for (const p of baseList) pushBlue(p);
									if (pinnedDetailItem) pushBlue(pinnedDetailItem);
									const blueTop = bluePool;
									const blueKeys = new Set(
										blueTop.flatMap((p) => [p.id, p.slug].filter(Boolean) as string[]),
									);
									const restList = baseList.filter(
										(p) =>
											!purpleKeys.has(p.id) &&
											!purpleKeys.has(p.slug) &&
											!blueKeys.has(p.id) &&
											!blueKeys.has(p.slug),
									);
									// Click/select must not reshape this order — blue working on top, then purple completed; only hydration finish prepends purple.
									const visibleProfiles = [...blueTop, ...purpleTop, ...restList];
									visibleSidebarProfilesRef.current = visibleProfiles;

									if (typeFilter === NOTES_FILTER) {
										return (
											<>
												{notesList.length === 0 && !loadingList ? (
													<div className='p-sidebar__empty'>
														No notes yet. In AI Chat use <code>/notes</code> then paste so the agent calls <code>save_note</code>.
													</div>
												) : (
													notesList.map((n) => (
														<button
															key={n.id}
															type='button'
															role='option'
															aria-selected={selectedNoteId === n.id}
															onClick={() => {
																setSelectedNoteId(n.id);
																setSelectedId(null);
																setDetail(null);
																syncUrl({ note: n.id, profile: null, view: 'profile' });
															}}
															className={`p-sidebar__row ${selectedNoteId === n.id ? CURRENT_ACTOR_ROW_ACTIVE : 'p-row--note'}`.trim()}
														>
															<div className='p-sidebar__badge-row'>
																<span className='p-badge p-type-badge--note'>Note</span>
															</div>
															<div className='p-sidebar__name p-sidebar__name--mt'>{n.title}</div>
															{n.body ? (
																<div className='p-sidebar__sub'>{n.body.replace(/\s+/g, ' ').trim().slice(0, 100)}</div>
															) : null}
														</button>
													))
												)}
											</>
										);
									}
									if (visibleProfiles.length === 0 && !loadingList) {
										return (
											<div className='p-sidebar__empty'>
												{/* Until typeFilterReady, always use the SSR-stable 'all' copy so localStorage restore cannot mismatch hydrate. */}
												{!typeFilterReady || typeFilter === 'all' ?
													<>
														No profiles yet. Click <strong>Sync &amp; Align All Data</strong> to populate from local corpora.
													</>
												: typeFilter === HISTORY_FILTER ?
													<>No viewing history yet. Open any profile — recent views are kept in this browser under History.</>
												: typeFilter === BOOKMARKS_FILTER ?
													<>No bookmarks yet. Use the bookmark icon on a profile header to save it here.</>
												: typeFilter === NOTES_FILTER ?
													<>No notes yet.</>
												:	<>
														No profiles yet. Click <strong>Sync &amp; Align All Data</strong> above to populate from all local corpora.
													</>
												}
											</div>
										);
									}

									return visibleProfiles.map((p) => {
										const active = p.id === selectedId || p.slug === selectedId || (detail?.profile?.id != null && p.id === detail.profile.id);
										const tm = TYPE_META[p.profileType];
										const current = isCurrentPersonOrFirm(p);
										const rowTone =
											current ?
												active ? CURRENT_ACTOR_ROW_ACTIVE
												:	CURRENT_ACTOR_ROW
											: active ? INACTIVE_ROW_ACTIVE
											: 'p-row--inactive';
										const hydratedUnread =
											hydratedUnreadKeys.has(p.id) || hydratedUnreadKeys.has(p.slug);
										const fillAllProcessing =
											Boolean(researchFillAllRunning) &&
											Boolean(researchFillAllCurrentSlug) &&
											(researchFillAllCurrentSlug === p.slug ||
												researchFillAllCurrentSlug === p.id);
										// Apply / Hydrate: same blue "updating" as fill-all — pinned to enrich target only.
										const enrichOrWatchProcessing =
											(Boolean(autoResearchWatchKey) &&
												(autoResearchWatchKey === p.slug || autoResearchWatchKey === p.id)) ||
											ollamaActiveSlugs.includes(p.slug) ||
											ollamaActiveSlugs.includes(p.id) ||
											(Boolean(enriching) &&
												Boolean(enrichingKey) &&
												(enrichingKey === p.slug || enrichingKey === p.id));
										const fillProcessing = fillAllProcessing || enrichOrWatchProcessing;
										const badgeTone =
											p.profileType === 'firm' ? firmTypeBadgeClass(p)
											: current ? CURRENT_ACTOR_BADGE
											: tm.badge;
										const typeLabel = p.profileType === 'firm' ? firmTypeBadgeLabel(p) : tm.label;
										const multiSelected = sidebarMultiIds.includes(p.id);
										const isBookmarkedRow = typeFilter !== BOOKMARKS_FILTER && bookmarkedIds.has(p.id);
										return (
											<button
												key={p.id}
												ref={active ? selectedRowRef : undefined}
												type='button'
												role='option'
												data-sidebar-profile-id={p.id}
												data-sidebar-profile-slug={p.slug}
												aria-selected={multiSelected || active}
												title={
													fillProcessing ? 'Hydrating…'
													: hydratedUnread ? 'Hydration finished — click to open'
													: multiSelected ? 'In multi-select (Shift+click range · right-click for actions)'
													: 'Click to open · ↑/↓ to move · Shift+click to range-select · right-click for bookmarks / Hydrate'
												}
												onClick={(e) => handleSidebarRowClick(e, p)}
												onContextMenu={(e) => handleSidebarRowContextMenu(e, p)}
												className={`p-sidebar__row ${rowTone}${fillProcessing ? ' p-row--processing' : ''}${hydratedUnread ? ' p-row--hydrated-unread' : ''}${multiSelected ? ' p-sidebar__row--multi-selected' : ''}${isBookmarkedRow ? ' p-sidebar__row--bookmarked' : ''}`.trim()}>
												{typeFilter === 'all' ||
												typeFilter === 'actors' ||
												typeFilter === HISTORY_FILTER ||
												typeFilter === BOOKMARKS_FILTER ||
												typeFilter === NOTES_FILTER ?
													<>
														<div className='p-sidebar__badge-row'>
															<span className={`p-badge ${badgeTone}`}>{typeLabel}</span>
														</div>
														{/* Inline title+flag so wrapping names keep the flag on the last title line (not a flex wrap orphan). */}
														<div className='p-sidebar__name p-sidebar__name--mt'>
															{p.name}
															{p.countryCodes && p.countryCodes.length > 0 ?
																<>
																	{' '}
																	<CountryFlags codes={p.countryCodes} size='sm' />
																</>
															:	null}
														</div>
													</>
												:	<div className='p-sidebar__name'>
														{p.name}
														{p.countryCodes && p.countryCodes.length > 0 ?
															<>
																{' '}
																<CountryFlags codes={p.countryCodes} size='sm' />
															</>
														:	null}
													</div>
												}
												{(() => {
													const hasAlts = Boolean(p.alternateNames && p.alternateNames.length > 0);
													const rowCrd =
														p.profileType === 'person' || p.profileType === 'firm' ?
															p.finraCrd ||
															(detail && (p.id === detail.profile.id || p.slug === detail.profile.slug) ?
																resolveProfileFinraCrd(
																	detail.profile.profileType,
																	detail.profile.metadata,
																	detail.identifiers,
																)
															:	null)
														:	null;
													const hasCrd = Boolean(rowCrd);
													const loc = formatSidebarLocationLabel(p.primaryLocation);
													const hasEventDate =
														p.profileType === 'historic_event' && Boolean(p.startDate || p.endDate);
													if (!hasCrd && !hasEventDate && !loc && !hasAlts) return null;
													const bits: Array<{ key: string; node: ReactNode }> = [];
													if (hasCrd) {
														bits.push({
															key: 'crd',
															node: <span className='p-sidebar__crd'>CRD {rowCrd}</span>,
														});
													}
													if (hasEventDate) {
														bits.push({
															key: 'date',
															node: (
																<span className='p-sidebar__date'>
																	<ProfileDateSpanText
																		startDate={p.startDate}
																		endDate={p.endDate}
																		isCurrent={false}
																	/>
																</span>
															),
														});
													}
													if (loc) {
														bits.push({
															key: 'loc',
															node: <span className='p-sidebar__loc'>{loc}</span>,
														});
													}
													if (hasAlts) {
														bits.push({
															key: 'alts',
															node: (
																<span className='p-sidebar__alts'>{p.alternateNames!.join(' · ')}</span>
															),
														});
													}
													return (
														<div className='p-sidebar__sub'>
															{bits.map((b, i) => (
																<span key={b.key}>
																	{i > 0 ?
																		<span className='p-sidebar__sep'> · </span>
																	:	null}
																	{b.node}
																</span>
															))}
														</div>
													);
												})()}
											</button>
										);
									});
								})()}
								{loadingMore ?
									<div className='p-sidebar__loading-more' aria-live='polite'>
										Loading more…
									</div>
								:	null}
							</div>
						</aside>

						{/* Right Workspace: only this column scrolls; left menu stays pinned.
						    profile-detail-font-root: Font select scopes face here only (not chrome / left list). */}
						<section
							ref={detailScrollRef}
							className={`profile-detail-font-root p-detail-pane ${
								detail && isCurrentPersonOrFirm(detail.profile, detail.identifiers) ? CURRENT_ACTOR_DETAIL_OUTLINE : DETAIL_PANEL_OUTLINE
							}`}>
							{mainView === 'tree' ?
								<TreeStudioPanel
									root={
										detail?.profile ?
											{
												id: detail.profile.id,
												slug: detail.profile.slug,
												name: detail.profile.name,
												profileType: detail.profile.profileType,
											}
										: selectedId ?
											{
												id: selectedId,
												slug: selectedId,
												name: selectedId,
												profileType: 'person',
											}
										:	null
									}
									listSelection={
										detail?.profile ?
											{
												id: detail.profile.id,
												slug: detail.profile.slug,
												name: detail.profile.name,
												profileType: detail.profile.profileType,
											}
										:	null
									}
									onOpenProfile={(slug) => {
										setMainView('profile');
										syncUrl({ view: 'profile', profile: slug });
										setSelectedId(slug);
									}}
									onExit={() => {
										setMainView('profile');
										syncUrl({
											view: 'profile',
											profile: detail?.profile.slug || selectedId,
										});
									}}
								/>
														: typeFilter === NOTES_FILTER && selectedNoteId ?
								(() => {
									const n = notesList.find((x) => x.id === selectedNoteId);
									if (!n) {
										return <p className='p-muted-note'>Select a note on the left.</p>;
									}
									return (
										<div className='p-note-detail'>
											<div className='p-note-detail__head'>
												<div className='p-note-detail__head-top'>
													<div className='p-note-detail__eyebrow'>Note</div>
													<div className='p-note-detail__actions'>
														{noteEditing ?
														noteSaving ?
															<span className='p-note-detail__saving' aria-live='polite'>
																Saving…
															</span>
														:	null
													:	<button
																type='button'
																title={noteBodyCopied ? 'Copied' : 'Copy note'}
																	aria-label={noteBodyCopied ? 'Copied note' : 'Copy note content'}
																	className={`p-btn p-detail-head__icon-btn p-note-detail__copy${noteBodyCopied ? ' p-detail-head__icon-btn--copied' : ''}`.trim()}
																	onClick={() => {
																		const text = String(n.body || '');
																		const mark = () => {
																			setNoteBodyCopied(true);
																			window.setTimeout(() => {
																				setNoteBodyCopied((cur) => (cur ? false : cur));
																			}, 1400);
																		};
																		const fallback = () => {
																			try {
																				const ta = document.createElement('textarea');
																				ta.value = text;
																				ta.setAttribute('readonly', '');
																				ta.style.position = 'fixed';
																				ta.style.left = '-9999px';
																				document.body.appendChild(ta);
																				ta.select();
																				document.execCommand('copy');
																				document.body.removeChild(ta);
																				mark();
																			} catch {
																				/* non-fatal */
																			}
																		};
																		if (navigator.clipboard?.writeText) {
																			void navigator.clipboard.writeText(text).then(mark).catch(fallback);
																		} else {
																			fallback();
																		}
																	}}>
																	<svg
																		className='icon-sm'
																		viewBox='0 0 24 24'
																		fill='none'
																		stroke='currentColor'
																		strokeWidth='2'
																		strokeLinecap='round'
																		strokeLinejoin='round'
																		aria-hidden='true'>
																		<rect x='9' y='9' width='13' height='13' rx='2' />
																		<path d='M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' />
																	</svg>
																</button>}
													</div>
												</div>
												{!noteEditing ?
													<button
														type='button'
														className='p-note-detail__title p-note-detail__tap'
														title='Tap to edit title'
														onClick={() => {
															setNoteTitleDraft(n.title || '');
															setNoteBodyDraft(n.body || '');
															setNoteSaveError(null);
															setNoteEditing(true);
														}}>
														{n.title || 'Untitled note'}
													</button>
												:	null}
											</div>
											{noteSaveError ?
												<p className='p-note-detail__error' role='alert'>
													{noteSaveError}
												</p>
											:	null}
											{noteEditing ?
												<div
													className='p-note-detail__edit-focus'
													onBlur={(e) => {
														const next = e.relatedTarget as Node | null;
														if (next && e.currentTarget.contains(next)) return;
														if (noteSaving) return;
														const title = noteTitleDraft;
														const body = noteBodyDraft;
														const unchanged =
															title === (n.title || '') && body === (n.body || '');
														if (unchanged) {
															setNoteEditing(false);
															setNoteSaveError(null);
															return;
														}
														if (!title.trim() && !body.trim()) {
															setNoteSaveError('Title or body required');
															return;
														}
														void (async () => {
															setNoteSaving(true);
															setNoteSaveError(null);
															try {
																const res = await fetch('/api/profiles/notes', {
																	method: 'POST',
																	headers: { 'Content-Type': 'application/json' },
																	body: JSON.stringify({
																		id: n.id,
																		title,
																		body,
																		source: 'profiles-ui-edit',
																	}),
																});
																const data = await res.json().catch(() => ({}));
																if (!res.ok || !data?.ok || !data.note) {
																	throw new Error(
																		typeof data?.error === 'string' ? data.error : 'Save failed',
																	);
																}
																const saved = data.note as ResearchNoteRow;
																setNotesList((prev) => {
																	const nextRows = prev.map((row) =>
																		row.id === saved.id ? { ...row, ...saved } : row,
																	);
																	if (!nextRows.some((row) => row.id === saved.id)) nextRows.unshift(saved);
																	return [...nextRows].sort((a, b) =>
																		String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')),
																	);
																});
																if (typeof data.total === 'number') setNoteCount(data.total);
																setNoteEditing(false);
															} catch (err) {
																setNoteSaveError(err instanceof Error ? err.message : 'Save failed');
															} finally {
																setNoteSaving(false);
															}
														})();
													}}>
													<input
														type='text'
														className='p-input p-note-detail__title-input'
														value={noteTitleDraft}
														onChange={(e) => setNoteTitleDraft(e.target.value)}
														placeholder='Note title'
														aria-label='Note title'
													/>
													<div className='p-note-detail__editor'>
														<label className='p-note-detail__editor-label' htmlFor='p-note-body-editor'>
															Markdown
														</label>
														<textarea
															id='p-note-body-editor'
															className='p-input p-note-detail__body-input'
															value={noteBodyDraft}
															onChange={(e) => setNoteBodyDraft(e.target.value)}
															rows={16}
															placeholder={'Write markdown…\n\n# Heading\n\n- list item\n\n```\ncode / ASCII\n```'}
															spellCheck
															autoFocus
														/>
														<p className='p-note-detail__editor-hint'>
															Saves automatically when you tap away.
														</p>
													</div>
												</div>
											:	<button
													type='button'
													className='p-note-detail__tap-surface'
													title='Tap to edit or add detail'
													aria-label='Tap to edit note or add detail'
													onClick={() => {
														setNoteTitleDraft(n.title || '');
														setNoteBodyDraft(n.body || '');
														setNoteSaveError(null);
														setNoteEditing(true);
													}}>
													{n.body?.trim() ? (
														noteBodyLooksLikeMarkdown(n.body) ? (
															<div className='p-note-detail__md summary-md-prose'>
																<SummaryMarkdown text={n.body} className='summary-md-prose' />
															</div>
														) : (
															<pre className='p-note-detail__body'>{n.body}</pre>
														)
													) : (
														<span className='p-note-detail__tap-empty'>Tap to add detail…</span>
													)}
													<span className='p-note-detail__tap-hint'>Tap to edit</span>
												</button>}
										</div>
									);
								})()
							: loadingDetail && !detail ?
								<p className='p-muted-note'>Loading profile…</p>
							: !detail ?
								<p className='p-muted-note'>
									{typeFilter === NOTES_FILTER
										? 'Select a note on the left.'
										: 'Select a profile on the left to inspect its dossier, timeline gaps, and alignments.'}
								</p>
							:	<ProfileHighlightContext.Provider value={profileHighlightMatcher}>
									<div ref={detailTopRef} onContextMenu={handleDetailContextMenu}>
										{/* Profile Header */}
										<div className='p-detail-head'>
											<div className='p-detail-head__actions'>
												<div className='p-detail-head__actions-left'>
													{(() => {
														const life = profileLifecycleStatusChip(detail.profile, detail.identifiers);
														return (
															<span
																className={`p-detail-head__lifecycle ${life.active ? 'p-detail-head__lifecycle--active' : 'p-detail-head__lifecycle--inactive'}`}
																title={life.title}>
																{life.label}
															</span>
														);
													})()}
													{!profileEditing ?
														<button
															type='button'
															onClick={() => {
																setMergePanelOpen((open) => !open);
																setMergeConflictWarning(null);
																setMergeForce(false);
																setError(null);
															}}
															className={`p-btn p-detail-head__btn ${mergePanelOpen ? 'p-btn--accent' : ''}`.trim()}
															title='Merge this profile with another profile (consolidates aliases, identifiers, locations, links, and timeline)'>
															Merge…
														</button>
													:	null}
													<button
														type='button'
														disabled={enriching || openAutoResearchBusy || profileEditing}
														onClick={() => void handleEnrichProfile()}
														title={
															enriching && !enrichTargetOpen
																? 'Another profile is still hydrating — wait for it to finish (or Stop from the Ollama strip) before starting Hydrate here'
																: 'Hydrate: local enrich (Wikipedia/Kiwix, knowledge, dates) → SearX web search seed (last sync stage) → background Overview/Timeline densify, legal OCR, entity discovery. Live terminal shows each step.'
														}
														className='p-btn p-detail-head__btn p-btn--accent'>
														{(enriching && enrichTargetOpen) || openAutoResearchBusy ? 'Hydrating…' : 'Hydrate'}
													</button>
												</div>
												<div className='p-detail-head__actions-right'>
													{profileEditing ?
														<>
															<button
																type='button'
																disabled={savingCore || deletingProfile || profileHydrationLocked || !nameDraft.trim()}
																onClick={() => void handleApplyProfileEdit()}
																title={
																	profileHydrationLocked
																		? 'Apply disabled while Hydrate / Ollama is running on this profile'
																		: undefined
																}
																className='p-btn p-detail-head__btn p-btn--emerald'>
																{savingCore ? 'Applying…' : 'Apply'}
															</button>
															<button
																type='button'
																disabled={savingCore || deletingProfile}
																onClick={cancelProfileEdit}
																className='p-btn p-detail-head__btn'>
																Cancel
															</button>
															<button
																type='button'
																disabled={savingCore || deletingProfile}
																onClick={() => {
																	setDeleteConfirmOpen((open) => !open);
																	setDeleteConfirmName('');
																	setError(null);
																}}
																className='p-btn p-detail-head__btn p-btn--rose'
																title='Permanently delete this profile and its linked rows'>
																Delete…
															</button>
														</>
													:	<button
															type='button'
															disabled={savingCore || deletingProfile || profileHydrationLocked}
															onClick={beginProfileEdit}
															className='p-btn p-detail-head__btn'
															title={
																profileHydrationLocked
																	? 'Edit disabled while Hydrate / Ollama is running on this profile'
																	: 'Edit name, other names, summary, dates, aliases, identifiers, locations, and connected profiles'
															}>
															{savingCore ? 'Applying…' : 'Edit'}
														</button>}
													<button
														type='button'
														disabled={profilePrintBusy || !detail}
														onClick={() => void handlePrintProfilePng()}
														title={profilePrintBusy ? 'Capturing profile PNG…' : 'Download PNG of this profile view'}
														aria-label={profilePrintBusy ? 'Capturing profile PNG' : 'Download profile view as PNG'}
														className='p-btn p-detail-head__icon-btn'>
														<svg
															className='icon-sm'
															viewBox='0 0 24 24'
															fill='none'
															stroke='currentColor'
															strokeWidth='2'
															strokeLinecap='round'
															strokeLinejoin='round'
															aria-hidden='true'>
															<path d='M6 9V2h12v7' />
															<path d='M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2' />
															<path d='M6 14h12v8H6z' />
														</svg>
													</button>
													<button
														type='button'
														onClick={() => void handleCopyProfileDossier()}
														title={
															profileDossierCopied ?
																'Copied profile JSON'
															:	'Copy full profile page JSON (same payload as /api/profiles/… — paste into Gemini)'
														}
														aria-label={profileDossierCopied ? 'Copied profile JSON' : 'Copy full profile page JSON for Gemini'}
														className={`p-btn p-detail-head__icon-btn ${profileDossierCopied ? 'p-detail-head__icon-btn--copied' : ''}`.trim()}>
														<svg
															className='icon-sm'
															viewBox='0 0 24 24'
															fill='none'
															stroke='currentColor'
															strokeWidth='2'
															strokeLinecap='round'
															strokeLinejoin='round'
															aria-hidden='true'>
															<rect x='9' y='9' width='13' height='13' rx='2' />
															<path d='M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' />
														</svg>
													</button>
													<button
														type='button'
														disabled={bookmarkBusy}
														onClick={() => void handleToggleBookmark()}
														title={detailBookmarked ? 'Remove bookmark' : 'Bookmark this profile'}
														aria-label={detailBookmarked ? 'Remove bookmark' : 'Bookmark profile'}
														aria-pressed={detailBookmarked}
														className={`p-btn p-detail-head__icon-btn ${detailBookmarked ? 'p-detail-head__icon-btn--bookmarked' : ''} ${bookmarkFlashed ? 'p-detail-head__icon-btn--flash' : ''}`.trim()}>
														<svg
															className='icon-sm'
															viewBox='0 0 24 24'
															fill={detailBookmarked ? 'currentColor' : 'none'}
															stroke='currentColor'
															strokeWidth='2'
															strokeLinecap='round'
															strokeLinejoin='round'
															aria-hidden='true'>
															<path d='M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z' />
														</svg>
													</button>
												</div>
											</div>
											{!profileEditing && mergePanelOpen ?
												<div className='p-merge-panel'>
													<div className='p-merge-panel__head'>
														<p className='p-merge-panel__title'>Merge two profiles</p>
														<button
															type='button'
															onClick={() => {
																setMergePanelOpen(false);
																setMergeTarget(null);
																setMergeSearch('');
																setMergeForce(false);
																setMergeConflictWarning(null);
															}}
															className='p-btn p-btn--xs p-btn--surface'>
															Close
														</button>
													</div>
													<div className='p-merge-panel__search'>
														<input
															value={mergeSearch}
															onChange={(e) => {
																setMergeSearch(e.target.value);
																if (mergeTarget && e.target.value !== mergeTarget.name) {
																	setMergeTarget(null);
																	setMergeConflictWarning(null);
																	setMergeForce(false);
																}
																setMergeSearchOpen(true);
															}}
															onFocus={() => {
																if (mergeHits.length > 0) setMergeSearchOpen(true);
															}}
															placeholder='Search for the second profile to merge (name or slug)…'
															autoComplete='off'
															disabled={mergingProfiles}
															className='p-input p-merge-panel__input'
														/>
														{mergeSearchOpen && !mergeTarget && mergeHits.length > 0 ?
															<ul className='p-merge-panel__hits'>
																{mergeHits.map((hit) => (
																	<li key={hit.id}>
																		<button
																			type='button'
																			onClick={() => {
																				setMergeTarget(hit);
																				setMergeSearch(hit.name);
																				setMergeHits([]);
																				setMergeSearchOpen(false);
																				setMergeConflictWarning(null);
																				setMergeForce(false);
																			}}
																			className='p-merge-panel__hit-btn'>
																			<span className='p-merge-panel__hit-main'>
																				<span>{hit.name}</span>
																				<span className='p-merge-panel__hit-slug'>{hit.slug}</span>
																				{hit.primaryLocation ?
																					<span className='p-merge-panel__hit-loc'>📍 {hit.primaryLocation}</span>
																				:	null}
																			</span>
																			<span className={`p-badge ${TYPE_META[hit.profileType].badge}`}>{TYPE_META[hit.profileType].label}</span>
																		</button>
																	</li>
																))}
															</ul>
														:	null}
													</div>
													{mergeTarget ?
														(() => {
															const keepCard =
																mergeDirection === 'absorb_into_current' ?
																	{ name: detail.profile.name, slug: detail.profile.slug, type: detail.profile.profileType }
																:	{ name: mergeTarget.name, slug: mergeTarget.slug, type: mergeTarget.profileType };
															const absorbCard =
																mergeDirection === 'absorb_into_current' ?
																	{ name: mergeTarget.name, slug: mergeTarget.slug, type: mergeTarget.profileType }
																:	{ name: detail.profile.name, slug: detail.profile.slug, type: detail.profile.profileType };
															return (
																<div className='p-merge-panel__compare'>
																	<div className='p-merge-panel__grid'>
																		<div className='p-merge-card p-merge-card--keep'>
																			<div className='p-merge-card__kicker p-merge-card__kicker--keep'>Keep (surviving profile)</div>
																			<div className='p-merge-card__row'>
																				<span>{keepCard.name}</span>
																				<span className={`p-badge ${TYPE_META[keepCard.type].badge}`}>{TYPE_META[keepCard.type].label}</span>
																			</div>
																			<div className='p-merge-card__slug'>{keepCard.slug}</div>
																		</div>
																		<button
																			type='button'
																			disabled={mergingProfiles}
																			onClick={() => setMergeDirection((d) => (d === 'absorb_into_current' ? 'merge_current_into_target' : 'absorb_into_current'))}
																			title='Swap which profile is kept and which is absorbed'
																			className='p-btn p-btn--surface p-detail-head__btn'>
																			Swap ⇄
																		</button>
																		<div className='p-merge-card p-merge-card--absorb'>
																			<div className='p-merge-card__kicker p-merge-card__kicker--absorb'>Absorb &amp; remove</div>
																			<div className='p-merge-card__row'>
																				<span>{absorbCard.name}</span>
																				<span className={`p-badge ${TYPE_META[absorbCard.type].badge}`}>{TYPE_META[absorbCard.type].label}</span>
																			</div>
																			<div className='p-merge-card__slug'>{absorbCard.slug}</div>
																		</div>
																	</div>
																	<p className='p-merge-panel__note'>
																		All aliases, identifiers, locations, connected profiles, timeline entries, and unique overview text from <strong>{absorbCard.name}</strong> will
																		be consolidated onto <strong>{keepCard.name}</strong>. This cannot be undone.
																	</p>
																	{mergeConflictWarning ?
																		<div className='p-merge-panel__conflict'>
																			<p className='p-merge-panel__conflict-msg'>{mergeConflictWarning}</p>
																			<label className='p-merge-panel__conflict-check'>
																				<input type='checkbox' checked={mergeForce} onChange={(e) => setMergeForce(e.target.checked)} />
																				Force merge anyway (keep both profiles&apos; identifiers on {keepCard.name})
																			</label>
																		</div>
																	:	null}
																	<div className='p-merge-panel__btns'>
																		<button
																			type='button'
																			disabled={mergingProfiles || (Boolean(mergeConflictWarning) && !mergeForce)}
																			onClick={() => void handleManualMergeSubmit()}
																			className='p-btn p-btn--primary'>
																			{mergingProfiles ? 'Merging…' : `Merge "${absorbCard.name}" into "${keepCard.name}"`}
																		</button>
																		<button
																			type='button'
																			disabled={mergingProfiles}
																			onClick={() => {
																				setMergeTarget(null);
																				setMergeSearch('');
																				setMergeForce(false);
																				setMergeConflictWarning(null);
																			}}
																			className='p-btn p-btn--surface p-detail-head__btn'>
																			Pick another
																		</button>
																	</div>
																</div>
															);
														})()
													:	<p className='p-merge-panel__hint'>
															Type at least 2 characters to find another profile to combine with <strong>{detail.profile.name}</strong>.
														</p>
													}
												</div>
											:	null}
											{profileEditing && deleteConfirmOpen ?
												<div className='p-delete-panel'>
													<p className='p-delete-panel__title'>Delete “{detail.profile.name}”? This cannot be undone.</p>
													<p className='p-delete-panel__desc'>
														Removes the card and cascaded aliases, identifiers, locations, links, timeline rows, and alignments. Type the full name to confirm.
													</p>
													<div className='p-delete-panel__row'>
														<input
															value={deleteConfirmName}
															onChange={(e) => setDeleteConfirmName(e.target.value)}
															placeholder={detail.profile.name}
															autoComplete='off'
															disabled={deletingProfile}
															className='p-input p-delete-panel__input'
														/>
														<button
															type='button'
															disabled={deletingProfile || deleteConfirmName.trim().toLowerCase() !== detail.profile.name.trim().toLowerCase()}
															onClick={() => void handleDeleteProfile()}
															className='p-btn p-btn--danger-solid'>
															{deletingProfile ? 'Deleting…' : 'Delete permanently'}
														</button>
														<button
															type='button'
															disabled={deletingProfile}
															onClick={() => {
																setDeleteConfirmOpen(false);
																setDeleteConfirmName('');
															}}
															className='p-btn p-detail-head__btn'>
															Keep
														</button>
													</div>
												</div>
											:	null}
											<div>
												<div className='p-detail-head__meta-row'>
													{(() => {
														const activeType = profileEditing ? typeDraft : detail.profile.profileType;
														const detailCurrent = isCurrentPersonOrFirm({ ...detail.profile, profileType: activeType }, detail.identifiers);
														const typeBadgeClass =
															activeType === 'firm' ? firmTypeBadgeClass(detail.profile, detail.identifiers)
															: detailCurrent ? CURRENT_ACTOR_BADGE
															: TYPE_META[activeType].badge;
														return (
															<select
																aria-label='Profile category'
																title='Change profile category'
																value={activeType}
																disabled={savingCategory || savingCore}
																onChange={(e) => {
																	const nextType = e.target.value as ProfileType;
																	if (profileEditing) {
																		setTypeDraft(nextType);
																	} else {
																		void handleQuickChangeProfileType(nextType);
																	}
																}}
																className={`p-detail-head__type-select ${typeBadgeClass}`}>
																{ALL_TYPES.map((t) => (
																	<option key={t} value={t} className='p-detail-head__type-option'>
																		{TYPE_META[t].label}
																	</option>
																))}
															</select>
														);
													})()}
													<code className='p-detail-head__slug'>{detail.profile.slug}</code>
																										{profileEditing ?
														<span className='p-detail-head__dates-edit'>
															<input
																value={lifeStartDraft}
																onChange={(e) => setLifeStartDraft(e.target.value)}
																onBlur={() => setLifeStartDraft((v) => formatDateDraftOnBlur(v))}
																placeholder={DATE_INPUT_PLACEHOLDER}
																title={DATE_INPUT_TITLE}
																className='p-detail-head__date-input'
															/>
															<span className='p-align-card__arrow'>→</span>
															<input
																value={lifeEndDraft}
																onChange={(e) => setLifeEndDraft(e.target.value)}
																onBlur={() => setLifeEndDraft((v) => formatDateDraftOnBlur(v))}
																placeholder={DATE_INPUT_PLACEHOLDER}
																title={DATE_INPUT_TITLE}
																className='p-detail-head__date-input'
															/>
														</span>
													:	<span className='p-detail-head__dates-view'>
															{detail.profile.startDate || detail.profile.endDate ?
																<span className='p-detail-head__date-span'>
																	{detail.profile.startDate ?
																		<ProfileDate
																			iso={detail.profile.startDate}
																			precision={detail.profile.profileType === 'historic_event' ? String(detail.profile.metadata?.datePrecision || '') || null : null}
																		/>
																	:	'—'}
																	{detail.profile.endDate ?
																		<>
																			<span aria-hidden>→</span>
																			<ProfileDate iso={detail.profile.endDate} />
																		</>
																	: detail.profile.profileType === 'person' ?
																		''
																	:	''}
																</span>
															: detail.profile.profileType === 'firm' ?
																<span
																	className={`p-badge p-badge--upper ${firmTypeBadgeClass(detail.profile, detail.identifiers)}`}
																	title={
																		isCurrentPersonOrFirm(detail.profile, detail.identifiers) ?
																			firmHasActiveFinraScope(detail.profile) ?
																				'Active firm — FINRA BrokerCheck / SEC IA ACTIVE (visualizer API); no start/end dates set'
																			: firmHasActiveTicker(detail.profile, detail.identifiers) ?
																				'Active firm — stock ticker listing; no start/end dates set'
																			: firmHasRecentActivity(detail.profile) ?
																				'Active firm — recent contract / timeline activity; no start/end dates set'
																			:	'Active firm — listed on a live external source with no start/end dates set'
																		:	'Inactive / ended firm — no start/end dates set'
																	}>
																	Firm
																</span>
															:	<span className='p-detail-head__dates-empty'>{detail.profile.profileType === 'person' ? 'No birth/death dates' : 'No start/end dates'}</span>}
														</span>
													}
												</div>
												{(() => {
													const isPerson = detail.profile.profileType === 'person';
													const meta = detail.profile.metadata || {};

													const isFaculty = (r?: string | null) => /\b(?:professor|faculty|dean|chancellor|lecturer|instructor|researcher|provost|teacher)\b/i.test(r || '');
													const isHeaderNoiseEmp = (e: { role?: string | null; orgName?: string | null; relationType?: string | null }) => {
														const role = String(e.role || '');
														const org = String(e.orgName || '');
														// Trustee-of-trust / Schedule A equity labels must not land in the person title line.
														if (/^(?:CO-)?TRUSTEE(?:_OF)?$/i.test(role.trim()) || /^TRUSTEE[-_]/i.test(role.trim())) return true;
														if (/SCHEDULE_A_|PERSONAL_STAKE/i.test(role)) return true;
														if (/\bGST\b|\bEXEMPT TRUST\b|\bTRUST U\/D\b|\bTRUST UW\b|\bTTEE\b|\bDYNASTY TRUST\b|\bREVOCABLE TRUST\b|\bIRREVOCABLE TRUST\b|\bLIVING TRUST\b|\bFAMILY TRUST\b/i.test(org)) return true;
														if (e.relationType === 'business_tie') return true;
														return false;
													};
													const cleanHeaderRole = (role?: string | null) => {
														const parts = String(role || '')
															.split(',')
															.map((s) => s.trim())
															.filter(Boolean)
															.map((s) =>
																s
																	.replace(/\bSCHEDULE_A_[A-Z0-9_]+/gi, '')
																	.replace(/\bPERSONAL_STAKE[_A-Z0-9]*/gi, '')
																	.replace(/\b(?:CO-)?TRUSTEE(?:_OF)?(?:\s+OF)?(?:\s+THE)?\s+[^,;/]*\b(?:TRUST|TTEE)\b(?:\s+DATED\s+\d{1,2}\/\d{1,2}\/\d{2,4})?[^,;*/]*/gi, '')
																	.replace(/\bTRUSTEE-[^,;/]+/gi, '')
																	.replace(/\b(?:GRANTOR AND\s+)?TRUSTEE\b/gi, '')
																	.replace(/\bDATED\s+\d{1,2}\/\d{1,2}\/\d{2,4}/gi, '')
																	.replace(/^\d{1,2}\/\d{2,4}\b[, ]*/g, '')
																	.replace(/\s*[\/|]\s*$/g, '')
																	.replace(/^\s*[\/|]\s*/g, '')
																	.replace(/\s{2,}/g, ' ')
																	.trim(),
															)
															.filter((s) => s && !/^(?:current|previous)\s+registration$/i.test(s))
															.filter((s) => !/^(?:CO-)?TRUSTEE(?:_OF)?$/i.test(s))
															.filter(Boolean);
														return parts.length ? parts.join(', ') : null;
													};
													const nonAlumniWork = isPerson
														? detail.employmentHistory.filter((e) => !(e.orgCategory === 'education' && !isFaculty(e.role)) && !isHeaderNoiseEmp(e))
														: [];
													const explicitCurrent = nonAlumniWork.filter((e) => e.isCurrent === true);
													const activeOrgs = (
														explicitCurrent.length > 0 ? explicitCurrent.slice(0, 2) : nonAlumniWork.filter((e) => e.isCurrent !== false && !e.endDate).slice(0, 2)
													).map((e) => ({ ...e, role: cleanHeaderRole(e.role) }));

													const fallbackTitle =
														typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim()
														: isPerson && activeOrgs.length === 0 && Array.isArray(meta.officesHeld) && meta.officesHeld[0] ?
															String(meta.officesHeld[0]).trim()
														:	null;

													const normAltKey = (s: string) =>
														s
															.toLowerCase()
															.replace(/[^a-z0-9]+/g, ' ')
															.trim();
													const titleBase = detail.profile.name.replace(/\s*\([^)]*\)\s*$/g, '').trim();
													const seenAlt = new Set<string>(
														[normAltKey(detail.profile.name), normAltKey(titleBase)].filter(Boolean),
													);
													const pushUnique = (raw: string, into: string[]) => {
														const base = raw
															.replace(/[\[\]]+/g, '')
															.replace(/\s+/g, ' ')
															.trim();
														const cleaned = isPerson ? formatPersonNameFirstLast(base) : base;
														const key = normAltKey(cleaned);
														const keyBase = normAltKey(cleaned.replace(/\s*\([^)]*\)\s*$/g, '').trim());
														// Skip "National Science Foundation" when title is already
														// "National Science Foundation (NSF)".
														if (!key || seenAlt.has(key) || (keyBase && seenAlt.has(keyBase))) return;
														seenAlt.add(key);
														if (keyBase) seenAlt.add(keyBase);
														into.push(cleaned);
													};
													const altNames: string[] = [];
													// Prefer other_name / dba, then former_name / name — list ALL (CRD firms can have 100+).
													// Hide typo_quarantined (OCR forensics) from under-title display.
													for (const a of detail.aliases) {
														if (isInternalProfileSlugAlias(a.alias) || a.aliasKind === 'slug') continue;
														if (String(a.nameKind || '').toLowerCase() === 'typo_quarantined') continue;
														if (a.aliasKind === 'other_name' || a.aliasKind === 'dba') pushUnique(a.alias, altNames);
													}
													for (const a of detail.aliases) {
														if (isInternalProfileSlugAlias(a.alias) || a.aliasKind === 'slug') continue;
														if (String(a.nameKind || '').toLowerCase() === 'typo_quarantined') continue;
														if (a.aliasKind !== 'former_name' && a.aliasKind !== 'name') continue;
														pushUnique(a.alias, altNames);
													}

													const headerCrd = resolveProfileFinraCrd(detail.profile.profileType, meta, detail.identifiers);
													const structureNameCrd = (() => {
														if (detail.profile.profileType !== 'structure') return null;
														const m = String(detail.profile.name || '').match(/\bCRD\s*#\s*(\d{1,10})\b/i);
														return m ? m[1] : null;
													})();
													// Schedule A trusts / related HoldCos often have no own finra_crd; show issuer CRD only
													// (do not invent FINRA/SEC scope chips from the issuer BD).
													const issuerCrd = (() => {
														if (headerCrd) return null;
														const raw = String(meta.scheduleAIssuerCrd || meta.ownershipDisplayCrd || '').trim();
														return /^\d{1,10}$/.test(raw) ? raw : null;
													})();
													const issuerCrdTitle = (() => {
														if (!issuerCrd) return undefined;
														const issuerName = String(meta.scheduleAIssuerName || '').trim();
														return issuerName
															? `Schedule A issuer CRD — ${issuerName} (CRD #${issuerCrd})`
															: `Schedule A / ownership display CRD #${issuerCrd} (not this profile's own CRD)`;
													})();
													const crdHeaderTags =
														headerCrd && (detail.profile.profileType === 'person' || detail.profile.profileType === 'firm') ?
															buildFinraCrdHeaderTags({
																profileType: detail.profile.profileType,
																crd: headerCrd,
																metadata: meta,
															})
														: structureNameCrd ?
															[
																{
																	kind: 'crd' as const,
																	label: `CRD ${structureNameCrd}`,
																	className: 'p-crd-tag p-crd-tag--sky',
																},
															]
														: issuerCrd ?
															[
																{
																	kind: 'crd' as const,
																	label: `CRD ${issuerCrd}`,
																	title: issuerCrdTitle,
																	className: 'p-crd-tag p-crd-tag--sky',
																},
															]
														:	[];
													const historicSourceTags =
														detail.profile.profileType === 'historic_event' ?
															collectHistoricEventSourceTags({
																metadata: meta,
																identifiers: detail.identifiers,
																sourceCorpus: typeof meta.sourceCorpus === 'string' ? meta.sourceCorpus : null,
															})
														:	[];

													return (
														<>
															{crdHeaderTags.length > 0 ?
																<div className='p-detail-head__crd-row'>
																	{crdHeaderTags.map((tag, idx) =>
																		tag.kind === 'fact' ?
																			<span key={`${tag.label}-${idx}`} className={tag.className}>
																				<span className='p-detail-head__crd-label'>{tag.label}</span>
																				<span className='p-detail-head__crd-sep' aria-hidden>
																					{' · '}
																				</span>
																				<span className='p-detail-head__crd-value'>{tag.value}</span>
																			</span>
																		:	<span key={`${tag.kind}-${tag.label}-${idx}`} className={tag.className} title={'title' in tag ? tag.title : undefined}>
																				{tag.label}
																			</span>,
																	)}
																</div>
															:	null}
															<h2 className='p-detail-head__title'>
																{profileEditing ?
																	<span className='p-detail-head__title-edit'>
																		<input
																			value={nameDraft}
																			onChange={(e) => setNameDraft(e.target.value)}
																			className='p-detail-head__name-input'
																			autoFocus
																		/>
																		<CountryFlags codes={countryFlagCodesDraft} size='md' />
																	</span>
																:	<span className='p-detail-head__title-view'>
																		<span className='p-detail-head__title-name'>
																			<span>{detail.profile.name}</span>
																			<CountryFlags codes={detail.profile.countryCodes} size='md' />
																		</span>
																		{activeOrgs.length > 0 ?
																			<span className='p-detail-head__org-sub'>
																				—{' '}
																				{activeOrgs.map((org, idx) => (
																					<span key={org.id}>
																						{idx > 0 ? ' · ' : ''}
																						{org.role ?
																							<span>{org.role}, </span>
																						:	null}
																						{org.orgProfileId ?
																							<button
																								type='button'
																								onClick={() => jumpToProfile(org.orgProfileId!)}
																								className='p-detail-head__org-btn'>
																								{org.orgName}
																							</button>
																						:	<span>{org.orgName}</span>}
																					</span>
																				))}
																			</span>
																		: fallbackTitle ?
																			<span className='p-detail-head__org-sub'>— {fallbackTitle}</span>
																		:	null}
																	</span>
																}
															</h2>
															{profileEditing ?
																<div className='p-detail-head__flags-row'>
																	<span className='p-field__label'>Flags</span>
																	{countryFlagCodesDraft.map((code) => (
																		<span key={code} className='p-detail-head__flag-chip'>
																			<CountryFlags codes={[code]} size='sm' />
																			<span>{countryOptions.find((option) => option.code === code)?.name || getFlagLabel(code)}</span>
																			<button
																				type='button'
																				aria-label={`Remove ${getFlagLabel(code)} flag`}
																				onClick={() => setCountryFlagCodesDraft((codes) => codes.filter((item) => item !== code))}
																				className='p-detail-head__flag-remove'>
																				×
																			</button>
																		</span>
																	))}
																	<select
																		aria-label='Add country flag'
																		value=''
																		onChange={(event) => {
																			const code = event.target.value;
																			if (code) {
																				setCountryFlagCodesDraft((codes) => (codes.length < 8 ? [...new Set([...codes, code])] : codes));
																			}
																		}}
																		disabled={countryFlagCodesDraft.length >= 8}
																		className='p-input p-input--xs'>
																		<option value=''>Add flag…</option>
																		{countryOptions
																			.filter((option) => !countryFlagCodesDraft.includes(option.code))
																			.map((option) => (
																				<option key={option.code} value={option.code}>
																					{option.name}
																				</option>
																			))}
																	</select>
																	<span className='p-detail-head__flags-hint'>Automatic flags use established addresses (geo / state / country) and strong country evidence; up to 8 flags.</span>
																</div>
															:	null}
															{historicSourceTags.length > 0 ?
																<div className='p-detail-head__sources' aria-label='Content sources'>
																	{historicSourceTags.map((tag) => (
																		<span
																			key={tag.label}
																			className={HISTORIC_SOURCE_TAG_EXTERNAL}
																			title={tag.origin === 'external' ? `External source: ${tag.label}` : `Local source: ${tag.label}`}>
																			{tag.label}
																		</span>
																	))}
																</div>
															:	null}
															{profileEditing ?
																<div className='p-detail-head__alts'>
																	<input
																		value={altNamesDraft}
																		onChange={(e) => setAltNamesDraft(e.target.value)}
																		placeholder='Other names (not the title) · separated by · or comma'
																		className='p-input p-input--compact p-detail-head__alts-input'
																	/>
																</div>
															:	<div className='p-detail-head__alts'>
																	{altNames.length > 0 ?
																		<span className='p-detail-head__alts-text'>{altNames.join(' · ')}</span>
																	:	<span className='p-detail-head__alts-empty'>No other names</span>}
																</div>
															}
														</>
													);
												})()}
												{profileEditing ?
													(() => {
														const activeRows = locationRowsDraft.filter((r) => !r.deleted);
														const primaryText = detail.profile.primaryLocation || '';
														const origPrimaryLoc =
															primaryText ?
																detail.locations.find((l) => l.raw === primaryText) || detail.locations.find((l) => primaryText.includes(l.raw) || l.raw.includes(primaryText))
															:	null;
														const primaryRow =
															(origPrimaryLoc ? activeRows.find((r) => r.id === origPrimaryLoc.id) : null) ||
															activeRows.find((r) => r.role === 'hq' || r.role === 'residence') ||
															activeRows[0] ||
															null;
														const defaultRole: LocationRole =
															typeDraft === 'person' ? 'residence'
															: typeDraft === 'historic_event' ? 'event_site'
															: 'hq';
														const ensureOrUpdatePrimary = (patch: Partial<{ raw: string; role: LocationRole; confirmed: boolean }>) => {
															if (primaryRow) {
																setLocationRowsDraft((rows) => rows.map((r) => (r.key === primaryRow.key ? { ...r, ...patch } : r)));
															} else {
																setLocationRowsDraft((rows) => [
																	{
																		key: `new-${crypto.randomUUID()}`,
																		id: null,
																		raw: patch.raw ?? '',
																		role: patch.role ?? defaultRole,
																		confirmed: patch.confirmed ?? true,
																		deleted: false,
																	},
																	...rows,
																]);
															}
														};
														return (
															<div className='p-detail-head__loc-row'>
																<span aria-hidden className='p-field__label'>
																	📍
																</span>
																<input
																	aria-label='Primary location'
																	value={primaryRow ? primaryRow.raw : ''}
																	onChange={(e) => ensureOrUpdatePrimary({ raw: e.target.value })}
																	placeholder='Location (e.g. City, ST or street address)…'
																	className='p-input p-input--compact p-detail-head__loc-input'
																/>
																<select
																	aria-label='Location role'
																	value={primaryRow ? primaryRow.role : defaultRole}
																	onChange={(e) => ensureOrUpdatePrimary({ role: e.target.value as LocationRole })}
																	className='p-input p-input--xs'>
																	{LOCATION_ROLES.map((r) => (
																		<option key={r} value={r}>
																			{r.replace(/_/g, ' ')}
																		</option>
																	))}
																</select>
																<label className='p-detail-head__loc-check'>
																	<input
																		type='checkbox'
																		checked={primaryRow ? primaryRow.confirmed : true}
																		onChange={(e) => ensureOrUpdatePrimary({ confirmed: e.target.checked })}
																	/>
																	Confirmed
																</label>
																{primaryRow ?
																	<button
																		type='button'
																		title='Remove this location'
																		onClick={() => setLocationRowsDraft((rows) => rows.map((r) => (r.key === primaryRow.key ? { ...r, deleted: true } : r)))}
																		className='p-btn p-btn--2xs p-btn--rose'>
																		Remove
																	</button>
																:	null}
																{activeRows.length > 1 ?
																	<span className='p-detail-head__loc-more'>(+{activeRows.length - 1} more below)</span>
																:	null}
																{(() => {
																	const landLayers = getProfileLandMapLayers(detail);
																	const landUrl = buildLandMapUrl({
																		title: detail.profile.name,
																		lat: getProfilePrimaryCoords(detail)?.lat,
																		lon: getProfilePrimaryCoords(detail)?.lon,
																		layers: landLayers,
																	});
																	if (!landUrl) return null;
																	return (
																		<button
																			type='button'
																			className='p-detail-head__gmaps-btn'
																			title='Open land outline / parcel sample map'
																			onClick={() => openAppPopup(landUrl, 'land-map-popup', { width: 1100, height: 800, scrollbars: true })}>
																			<span>🗺️ Land outline</span>
																			<span aria-hidden>↗</span>
																		</button>
																	);
																})()}
															</div>
														);
													})()
												:	(() => {
														const primaryCoords = getProfilePrimaryCoords(detail);
														const landLayers = getProfileLandMapLayers(detail);
														const landUrl = buildLandMapUrl({
															title: detail.profile.name,
															lat: primaryCoords?.lat,
															lon: primaryCoords?.lon,
															layers: landLayers,
														});
														const roleRank = (role: string) => {
															if (role === 'hq' || role === 'residence') return 0;
															if (role === 'branch' || role === 'office') return 1;
															if (role === 'event_site') return 2;
															return 3;
														};
														const primaryRaw = String(detail.profile.primaryLocation || '').trim();
														const seenLoc = new Set<string>();
														// Confirmed addresses, plus HQ/residence/primary so campus HQs stay visible.
														// Near-dedupe collapses street twins that differ only by trailing country/ISO
														// (e.g. Shelbourne…D04 A4E0 vs Shelbourne…D04 A4E0, Ireland).
														const confirmedLocs = [...detail.locations]
															.filter((l) => {
																const raw = String(l.raw || '').trim();
																if (!raw) return false;
																if (/\bp\.?\s*o\.?\s*box\b/i.test(raw)) return false;
																const role = String(l.role || '');
																// Mailing / registered-agent / agent sinks stay out of the primary HQ header
																// (e.g. Guild Coral Gables mailing must not render as a second HQ).
																if (
																	role === 'mailing' ||
																	role === 'registered_agent' ||
																	role === 'agent'
																) {
																	return false;
																}
																if (l.confirmed) return true;
																if (role === 'hq' || role === 'residence') return true;
																if (primaryRaw && (raw === primaryRaw || primaryRaw.includes(raw) || raw.includes(primaryRaw))) {
																	return true;
																}
																return false;
															})
															.sort(
																(a, b) =>
																	roleRank(String(a.role || '')) - roleRank(String(b.role || '')) ||
																	Number(Boolean(b.confirmed)) - Number(Boolean(a.confirmed)) ||
																	String(b.raw || '').length - String(a.raw || '').length ||
																	String(a.raw || '').localeCompare(String(b.raw || '')),
															)
															.filter((l) => {
																const raw = String(l.raw || '').trim();
																const near = nearAddressCollapseKey(raw);
																const key =
																	near ||
																	raw
																		.toLowerCase()
																		.replace(/\s+/g, ' ')
																		.trim();
																if (!key || seenLoc.has(key)) return false;
																seenLoc.add(key);
																return true;
															});
														if (confirmedLocs.length === 0 && !landUrl) return null;
														return (
															<div className='p-detail-head__locs'>
																{confirmedLocs.map((loc) => (
																	<span key={loc.id || loc.raw}>
																		{renderHeaderConfirmedLocationLink({ loc, profileName: detail.profile.name })}
																	</span>
																))}
																{landUrl ?
																	<div className='p-detail-head__loc-item'>
																		<button
																			type='button'
																			className='p-detail-head__gmaps-btn'
																			title='Open land outline / parcel sample map'
																			onClick={() => openAppPopup(landUrl, 'land-map-popup', { width: 1100, height: 800, scrollbars: true })}>
																			<span>🗺️ Land outline</span>
																			<span aria-hidden>↗</span>
																		</button>
																	</div>
																:	null}
															</div>
														);
													})()
												}
												{(detail.valuations || []).some(
													(v) =>
														(typeof v.amountDisplay === 'string' && v.amountDisplay.trim().length > 0) ||
														v.amountUsd != null,
												) ?
													<ProfileValuationBanner
														valuations={detail.valuations || []}
														hydrating={hydratingValuations}
														onRefresh={
															detail.profile.profileType === 'firm' || detail.profile.profileType === 'person' ?
																() => void handleHydrateValuations()
															:	undefined
														}
													/>
												:	null}
											</div>
										</div>
																<div className='p-detail-head__summary'>
													<ProfileResearchStatusChip
														profileSlug={detail.profile.slug}
														enriching={enriching}
														autoResearch={
															(
																detail.profile.metadata as
																	| {
																			autoResearch?: {
																				status?: string | null;
																				currentStep?: string | null;
																				stepNumber?: number | null;
																				totalSteps?: number | null;
																				model?: string | null;
																				error?: string | null;
																				startedAt?: string | null;
																				finishedAt?: string | null;
																				completedAt?: string | null;
																				stages?: {
																					identifiersFromModel?: {
																						extracted?: number;
																						persisted?: number;
																						heldBack?: number;
																						schemes?: string[];
																					};
																					apiLookup?: {
																						wikidataQid?: string | null;
																					};
																				};
																			};
																	  }
																	| undefined
															)?.autoResearch
														}
													/>
													{profileEditing ?
														<div className='p-detail-head__summary-edit'>
															<textarea
																value={summaryDraft}
																onChange={(e) => setSummaryDraft(e.target.value)}
																rows={10}
																placeholder='Profile summary / research notes…'
																className='p-input p-detail-head__summary-textarea'
															/>
														</div>
													:	<DetailSummaryView
															profileId={detail.profile.id}
															profileType={detail.profile.profileType}
															metadata={(detail.profile.metadata || {}) as Record<string, unknown>}>
															<ProfileVisualsGallery
																profileId={detail.profile.id}
																profileSlug={detail.profile.slug}
																metadata={(detail.profile.metadata || {}) as Record<string, unknown>}
															/>
															{detail.profile.summary || overviewExtraTimelineEntries.length > 0 ?
																<ProfileSummaryText
																	text={detail.profile.summary || ''}
																	sourceDate={detail.profile.startDate}
																	eventTitle={detail.profile.name}
																	ensureEventTimeline={detail.profile.profileType === 'historic_event'}
																	eventLinks={detail.profile.profileType === 'historic_event' ? overviewEventLinks : null}
																	relatedProfileLinks={overviewRelatedProfileLinks}
																	extraTimelineEntries={overviewExtraTimelineEntries}
																	onOpenProfile={jumpToProfile}
																/>
															:	<p className='p-detail-head__summary-empty'>No summary yet.</p>}
														</DetailSummaryView>
													}
										</div>
						{/* Tabs sit outside .p-detail-head so position:sticky is not clipped by the short header box. */}
										{/* Sentinel just above sticky tabs — when it leaves the detail scrollport, show name+flag. */}
										<div ref={tabsStickySentinelRef} className='p-tabs-sticky-sentinel' aria-hidden />
										{/* Tabs below summary — summary stays visible; Overview/Timeline/Alignments switch panels underneath */}
										<div className={`p-tabs${tabsStuck ? ' p-tabs--stuck' : ''}`}>
													<div className='p-tabs__list' role='tablist'>
														{(
															[
																{
																	id: 'overview' as const,
																	label: `Overview & Links (${detail.counts.links})`,
																	show: true,
																},
																{
																	id: 'timeline' as const,
																	label: `Timeline (${timelineDisplayCount.toLocaleString()})`,
																	show: timelineDisplayCount > 0,
																},
																{
																	id: 'alignments' as const,
																	label: `Possible Alignments (${detail.counts.alignments})`,
																	show: detail.counts.alignments > 0,
																},
															] as const
														)
															.filter((t) => t.show)
															.map((t) => (
																<button
																	key={t.id}
																	type='button'
																	role='tab'
																	aria-selected={profileTab === t.id}
																	onClick={() => setProfileTab(t.id)}
																	className={`p-tab ${profileTab === t.id ? 'p-tab--active' : ''}`.trim()}>
																	{t.label}
																</button>
															))}
													</div>
												</div>

										{(
											(detail.profile.profileType === 'person' || detail.profile.profileType === 'firm') &&
											resolveProfileFinraCrd(detail.profile.profileType, detail.profile.metadata, detail.identifiers)
										) ?
											<FinraDisclosuresPanel data={finraDisclosures} loading={loadingFinraDisclosures} error={finraDisclosuresError} />
										:	null}
																				{lastEnrichReport && lastEnrichReport.profileId === detail.profile.id ?
																					(() => {
																						const steps =
																							lastEnrichReport.steps && lastEnrichReport.steps.length > 0 ?
																								lastEnrichReport.steps
																							:	lastEnrichReport.outcomes.map((o, i) => {
																									const queued =
																										o.status === 'not_found' &&
																										/scheduled|queued|background/i.test(String(o.note || ''));
																									const status =
																										o.status === 'merged' ? 'ok'
																										: o.status === 'name_only_note' ? 'held'
																										: o.status === 'skipped' ? 'skip'
																										: o.status === 'error' ? 'error'
																										: queued ? 'queued'
																										:	'miss';
																									return {
																										step: i + 1,
																										source: o.source,
																										label: o.source.replace(/_/g, ' '),
																										status: status as 'ok' | 'held' | 'skip' | 'miss' | 'error' | 'queued' | 'run',
																										detail: [o.candidateTitle, o.note].filter(Boolean).join(' — ') || undefined,
																									};
																								});
																						return (
																							<div className='p-enrich-report p-enrich-term'>
																								<div className='p-enrich-report__head'>
																									<span>
																										{(enriching || openAutoResearchBusy)
																											? 'Hydrate · live'
																											: `Enrichment results (${formatEnrichDurationMs(lastEnrichReport.durationMs)})`}
																										: {lastEnrichReport.validatedSources} validated ·{' '}
																										{lastEnrichReport.heldNameOnlyNotes} name-only note(s) held back
																									</span>
																									<button
																										type='button'
																										onClick={() => setLastEnrichReport(null)}
																										className='p-btn p-btn--ghost p-btn--xs'
																										disabled={enriching || openAutoResearchBusy}>
																										Dismiss
																									</button>
																								</div>
																								<div
																									className={`p-enrich-term__screen${(enriching || openAutoResearchBusy) ? ' p-enrich-term__screen--live' : ''}`}
																									role='log'
																									aria-label='Enrichment process steps'>
																									<div className='p-enrich-term__prompt'>
																										$ enrich --profile {lastEnrichReport.profileSlug || lastEnrichReport.profileName}
																									</div>
																									{steps.map((s) => (
																										<div
																											key={`${s.step}-${s.source}-${s.label}-${s.detail || ''}`}
																											className={`p-enrich-term__line p-enrich-term__line--${s.status}`}>
																											<span className='p-enrich-term__n'>{String(s.step).padStart(2, '0')}</span>
																											<span className='p-enrich-term__status'>[{s.status}]</span>
																											<span className='p-enrich-term__src'>{s.source}</span>
																											<span className='p-enrich-term__label'>{s.label}</span>
																											{s.ms != null ? <span className='p-enrich-term__ms'>{s.ms}ms</span> : null}
																											{s.detail ? <span className='p-enrich-term__detail'>— {s.detail}</span> : null}
																										</div>
																									))}
																									{(enriching || openAutoResearchBusy) ? (
																										<div className='p-enrich-term__prompt p-enrich-term__prompt--live'>
																											running… <span className='p-enrich-term__cursor' aria-hidden='true' />
																										</div>
																									) : (
																										<div className='p-enrich-term__prompt p-enrich-term__prompt--done'>
																											done · {lastEnrichReport.outcomes.length} process(es) ·{' '}
																											{lastEnrichReport.validatedSources} validated
																										</div>
																									)}
																								</div>
																								<details className='p-enrich-term__raw'>
																									<summary>Raw outcomes</summary>
																									<div className='p-enrich-report__list'>
																										{lastEnrichReport.outcomes.map((o, oi) => (
																											<div key={oi} className='p-enrich-report__row'>
																												<span className='p-enrich-report__src'>{o.source}</span>
																												<span
																													className={`p-badge p-badge--upper ${
																														o.status === 'merged' ? 'p-badge--emerald'
																														: o.status === 'name_only_note' ? 'p-badge--amber'
																														: 'p-badge--inactive-firm'
																													}`}>
																													{o.status === 'name_only_note' ? 'held: name-only note' : o.status}
																												</span>
																												{o.candidateTitle ? <span>{o.candidateTitle}</span> : null}
																												{o.note ? <span className='p-enrich-report__note'>— {o.note}</span> : null}
																											</div>
																										))}
																									</div>
																								</details>
																							</div>
																						);
																					})()
																				:	null}

										{(() => {
											// Brand / DBA cards: roll-up CTA to the legal charter's deeds & filings.
											const meId = detail.profile.id;
											const dbaCharter = (detail.links || []).find(
												(l) =>
													l.fromProfileId === meId &&
													l.relationType === 'affiliated_with' &&
													String(l.roleLabel || '').toUpperCase() === 'DBA_OF' &&
													l.toProfileId,
											);
											if (!dbaCharter) return null;
											const charterSlug = String(dbaCharter.toSlug || dbaCharter.toProfileId || '').trim();
											const charterName = dbaCharter.toName || 'legal charter';
											if (!charterSlug) return null;
											const openCharter = (tab: 'overview' | 'timeline') => {
												// Prefer a hard path navigation for this CTA — soft jumps can race with the
												// still-mounted brand detail while the heavy N.A. ownership payload loads.
												if (typeof window !== 'undefined') {
													const href = profileSlugToHref(charterSlug);
													try {
														sessionStorage.setItem(
															'art.profileTab',
															tab === 'timeline' ? 'timeline' : 'overview',
														);
													} catch {
														/* ignore */
													}
													window.location.assign(href);
													return;
												}
												jumpToProfile(charterSlug, { tab, label: charterName });
											};
											// Header strip = navigation only. Do not restated legal-status copy here when
											// Ownership / Group already labels the leaf "DBA / trade name" (distinct from
											// wholly-owned subsidiaries). Add a secondary Ownership note only if the tree
											// ever renders the brand identically to a subsidiary.
											return (
												<div className='p-dba-rollup' role='status'>
													<div className='p-dba-rollup__body'>
														<span className='p-dba-rollup__badge'>Part of</span>
														<p className='p-dba-rollup__msg'>
															Part of <strong>{charterName}</strong> — View legal entity
														</p>
													</div>
													<div className='p-dba-rollup__actions'>
														<button
															type='button'
															className='p-dba-rollup__btn'
															onClick={() => openCharter('overview')}>
															View legal entity
														</button>
														<button
															type='button'
															className='p-dba-rollup__btn p-dba-rollup__btn--ghost'
															onClick={() => openCharter('timeline')}>
															Charter Timeline
														</button>
													</div>
												</div>
											);
										})()}

										{/* TAB 1: Overview & Links */}
										{profileTab === 'overview' ?
											<div className='p-overview-stack'>
												{(() => {
													const meta = detail.profile.metadata || {};
													// Firm CRD header already shows District / Type / State / Size fact chips.
													const firmCrdHeaderFactKeys =
														detail.profile.profileType === 'firm' && resolveProfileFinraCrd(detail.profile.profileType, meta, detail.identifiers) ?
															new Set(['finraDistrict', 'finraFirmType', 'finraFormedState', 'finraFirmSize'])
														:	null;
													const detailRows = ENRICHED_DETAIL_FIELDS.map(({ key, label }) => {
														// Net worth / unstructured family / political party hidden from UI.
														if (key === 'netWorth' || key === 'familyAndRelatives' || key === 'politicalParty') return null;
														if (firmCrdHeaderFactKeys?.has(key)) return null;
														const raw = meta[key];
														if (raw == null || raw === '') return null;
														const text = Array.isArray(raw) ? raw.map(String).filter(Boolean).join(' · ') : String(raw).trim();
														if (!text) return null;
														const currencyNote = getFinancialCurrencyNote(key, text);
														return { key, label, text, currencyNote };
													}).filter((x): x is { key: string; label: string; text: string; currencyNote: string | null } => x !== null);
													const militaryRows = detailRows.filter((r) => MILITARY_DETAIL_KEYS.has(r.key));
													const knownForRow = detailRows.find((r) => r.key === 'knownFor') || null;
													const notableWorksRow = detailRows.find((r) => r.key === 'notableWorks') || null;
													const titleRow = detailRows.find((r) => r.key === 'title') || null;
													const occupationRow = detailRows.find((r) => r.key === 'occupation') || null;
													const titleOccupationRow =
														titleRow || occupationRow ?
															{
																key: 'titleOccupation',
																title: titleRow?.text || null,
																occupation: occupationRow?.text || null,
															}
														:	null;
													const highlightParts = [knownForRow?.text, notableWorksRow?.text].filter(Boolean) as string[];
													const highlightRow =
														highlightParts.length > 0 ?
															{
																key: 'knownForNotableWorks',
																label:
																	knownForRow && notableWorksRow ? 'Known For / Notable Works'
																	: knownForRow ? 'Known For'
																	: 'Notable Works',
																text: highlightParts.join(' · '),
															}
														:	null;
													// Family only when linked profiles exist (clickable names) — never bare Wikipedia prose.
													const familyPeers = detail.links
														.map((l) => {
															const outbound = l.fromProfileId === detail.profile.id;
															const peerId = outbound ? l.toProfileId : l.fromProfileId;
															const peerName = outbound ? l.toName : l.fromName;
															const peerType = outbound ? l.toType : l.fromType;
															if (l.relationType !== 'family_or_associate') return null;
															if (peerType && peerType !== 'person') return null;
															if (!peerId || !peerName) return null;
															const peerGender: PersonGender | null = l.peerGender === 'female' || l.peerGender === 'male' ? l.peerGender : null;
															if (String(l.status) === 'rejected' || String(l.status) === 'archived') return null;
															const rawRole = l.roleLabel || null;
															// Outbound links name the subject's kinship to the peer ("father of …");
															// invert so the peer is labeled from the open profile's point of view.
															const role =
																(rawRole && peerRoleFromCuratedKinLabel(rawRole, outbound, peerGender)) ||
																(outbound && rawRole ? invertFamilyRoleForOutbound(rawRole, peerGender) || rawRole : rawRole);
															const peer: FamilyRelativePeer = {
																id: peerId,
																name: peerName,
																role,
																startDate: l.peerStartDate ?? null,
																endDate: l.peerEndDate ?? null,
																gender: peerGender,
															};
															return peer;
														})
														.filter((x): x is FamilyRelativePeer => x !== null)
														.filter((peer, i, arr) => arr.findIndex((p) => p.id === peer.id) === i);
													// Ownership / Group: parent root + subsidiaries; also show solo shell when shared regulatory or bridge overlay exists.
													const sharedRegulatoryOfficers = detail.sharedRegulatoryOfficers || [];
													const ownershipBridgePeople = detail.ownershipBridgePeople || [];
													const ownershipGroup =
														hasOwnershipRelations(detail.ownershipGroup) ||
														sharedRegulatoryOfficers.length > 0 ||
														ownershipBridgePeople.length > 0 ?
															detail.ownershipGroup
														:	null;
													const soleFirmBridges = detail.soleFirmBridges || [];
													const includedTrusts = detail.includedTrusts || [];
													const occupationOrgPeers = detail.links
														.map((l) => {
															if (!OCCUPATION_LINK_RELATIONS.has(l.relationType)) return null;
															const outbound = l.fromProfileId === detail.profile.id;
															const peerId = outbound ? l.toProfileId : l.fromProfileId;
															const peerName = outbound ? l.toName : l.fromName;
															const peerType = outbound ? l.toType : l.fromType;
															if (!peerId || !peerName) return null;
															if (
																peerType &&
																peerType !== 'firm' &&
																peerType !== 'nonprofit' &&
																peerType !== 'education' &&
																peerType !== 'medical_hospital' &&
																peerType !== 'government'
															) {
																return null;
															}
															return { id: peerId, name: peerName };
														})
														.filter((x): x is OccupationOrgPeer => x !== null)
														.filter((peer, i, arr) => arr.findIndex((p) => p.id === peer.id) === i);
													const generalRows = detailRows.filter(
														(r) => !MILITARY_DETAIL_KEYS.has(r.key) && r.key !== 'knownFor' && r.key !== 'notableWorks' && r.key !== 'title' && r.key !== 'occupation',
													);
													// identifyingKeywords / citizenship / netWorth / familyAndRelatives stay in metadata
													// FINRA/SEC/Wikipedia deep links live in the Sources & Identifiers card below.
													if (
														!generalRows.length &&
														!militaryRows.length &&
														!highlightRow &&
														!titleOccupationRow &&
														!familyPeers.length &&
														!ownershipGroup &&
														!soleFirmBridges.length &&
														!includedTrusts.length
													) {
														return null;
													}
													return (
														<div className='p-enriched-stack'>
															{generalRows.length > 0 ||
															highlightRow ||
															titleOccupationRow ||
															familyPeers.length > 0 ||
															ownershipGroup ||
															soleFirmBridges.length ||
															includedTrusts.length ?
																(() => {
																	const compactRows = generalRows.filter((r) => !isFullWidthDetailCard(r.key, r.text));
																	const wideRows = generalRows.filter((r) => isFullWidthDetailCard(r.key, r.text));
																	const bridgeFocus =
																		detail.profile.profileType === 'firm' ? 'firm' : 'person';
																	return (
																		<div className='p-enriched-grid'>
																			{titleOccupationRow ?
																				<div className={`p-enriched-card p-enriched-card--full ${enrichedDetailCardClass('title')}`}>
																					{titleOccupationRow.title ?
																						<div>
																							<div className='p-enriched-card__label'>Title</div>
																							<div className='p-enriched-card__val'>{titleOccupationRow.title}</div>
																						</div>
																					:	null}
																					{titleOccupationRow.occupation ?
																						<div className={titleOccupationRow.title ? 'p-enriched-card__occ' : undefined}>
																							<div className='p-enriched-card__label'>Occupation</div>
																							<div className='p-enriched-card__val'>
																								{renderClickableOccupation(titleOccupationRow.occupation, occupationOrgPeers, jumpToProfile)}
																							</div>
																						</div>
																					:	null}
																				</div>
																			:	null}
																			{compactRows.map((row) => (
																				<div key={row.key} className={`p-enriched-card ${enrichedDetailCardClass(row.key)}`}>
																					<div className='p-enriched-card__label'>{row.label}</div>
																					<div className='p-enriched-card__val'>{row.text}</div>
																					{row.currencyNote ?
																						<div className='p-enriched-card__sub'>{row.currencyNote}</div>
																					:	null}
																				</div>
																			))}
																			{wideRows.map((row) => (
																				<div key={row.key} className={`p-enriched-card p-enriched-card--full ${enrichedDetailCardClass(row.key)}`}>
																					<div className='p-enriched-card__label'>{row.label}</div>
																					<div className='p-enriched-card__val'>{row.text}</div>
																					{row.currencyNote ?
																						<div className='p-enriched-card__sub'>{row.currencyNote}</div>
																					:	null}
																				</div>
																			))}
																			{familyPeers.length > 0 ?
																				<div className={`p-enriched-card p-enriched-card--full ${enrichedDetailCardClass('familyAndRelatives')}`}>
																					<div className='p-enriched-card__label' style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
																						<span>Family / Relatives</span>
																						<button
																							type='button'
																							className='p-btn p-btn--xs'
																							title='Open Tree Studio with this profile as root'
																							onClick={() => {
																								setMainView('tree');
																								syncUrl({ view: 'tree' });
																							}}>
																							Open in Tree Studio
																						</button>
																					</div>
																					<FamilyRelativesTree
																						peers={familyPeers}
																						onJump={jumpToProfile}
																						subject={{
																							id: detail.profile.id,
																							name: detail.profile.name,
																							startDate: detail.profile.startDate,
																							endDate: detail.profile.endDate,
																						}}
																					/>
																				</div>
																			:	null}
																			{ownershipGroup ?
																				<div className={`p-enriched-card p-enriched-card--full p-enriched-card--ownership ${enrichedDetailCardClass('ownershipHierarchy')}`}>
																					<div className='p-enriched-card__label'>Ownership / Group</div>
																					<FirmOwnershipTree
																						group={ownershipGroup}
																						onJump={jumpToProfile}
																						currentInactive={!isCurrentPersonOrFirm(detail.profile, detail.identifiers)}
																						sharedRegulatoryOfficers={sharedRegulatoryOfficers}
																						ownershipBridgePeople={ownershipBridgePeople}
																					/>
																				</div>
																			:	null}
																			{includedTrusts.length > 0 ?
																				<div className={`p-enriched-card p-enriched-card--full ${enrichedDetailCardClass('includedTrusts')}`}>
																					<div className='p-enriched-card__label'>
																						{`Included Trusts (Trustee) (${includedTrusts.length}) · Fiduciary control — not personal ownership`}
																					</div>
																					<ul className='p-section-card__list p-section-card__list--tight'>
																						{includedTrusts.map((tr) => {
																							const tenure = [tr.startDate, tr.endDate].filter(Boolean).join(' – ') || null;
																							const down = tr.downstreamOwnership || [];
																							return (
																								<li key={tr.trustId}>
																									<button
																										type='button'
																										className='p-linkish'
																										onClick={() => jumpToProfile(tr.trustId)}
																										title={tr.trustSlug}
																									>
																										{tr.trustName}
																									</button>
																									<span className='p-muted'>
																										{' · '}
																										{tr.roleLabel || 'TRUSTEE_OF'}
																										{tenure ? ` · ${tenure}` : ''}
																									</span>
																									{down.length > 0 ?
																										<ul className='p-section-card__list p-section-card__list--tight' style={{ marginTop: 4 }}>
																											{down.map((d) => (
																												<li key={`${tr.trustId}-${d.firmId}`}>
																													<span className='p-muted'>Schedule A → </span>
																													<button type='button' className='p-linkish' onClick={() => jumpToProfile(d.firmId)}>
																														{d.firmName}
																														{d.firmCrd ? ` (CRD #${d.firmCrd})` : ''}
																													</button>
																													{d.roleLabel ?
																														<span className='p-muted'>{` · ${d.roleLabel}`}</span>
																													:	null}
																												</li>
																											))}
																										</ul>
																									:	null}
																								</li>
																							);
																						})}
																					</ul>
																				</div>
																			:	null}
																			{soleFirmBridges.length > 0 ?
																				<div className={`p-enriched-card p-enriched-card--full p-enriched-card--bridge ${enrichedDetailCardClass('soleFirmBridges')}`}>
																					<div className='p-enriched-card__label'>
																						{`Rep & Officer Bridges (${soleFirmBridges.length}) · Career overlap only — not corporate ownership`}
																					</div>
																					<SoleFirmBridgesPanel
																						bridges={soleFirmBridges}
																						focus={bridgeFocus}
																						focusFirmId={bridgeFocus === 'firm' ? detail.profile.id : undefined}
																						onJump={jumpToProfile}
																					/>
																				</div>
																			:	null}
																			{highlightRow ?
																				<div key={highlightRow.key} className={`p-enriched-card p-enriched-card--full ${enrichedDetailCardClass('knownFor')}`}>
																					<div className='p-enriched-card__label'>{highlightRow.label}</div>
																					<div className='p-enriched-card__val'>{highlightRow.text}</div>
																				</div>
																			:	null}
																		</div>
																	);
																})()
															:	null}

															{militaryRows.length > 0 ?
																<div className='p-military'>
																	<div className='p-military__head'>
																		<span className='p-military__badge'>Military Service</span>
																		<span className='p-military__count'>
																			{militaryRows.length} field{militaryRows.length === 1 ? '' : 's'}
																		</span>
																	</div>
																	<div className='p-military__grid'>
																		{militaryRows.map((row) => (
																			<div
																				key={row.key}
																				className={`p-military__card ${
																					row.key === 'battlesWars' || row.key === 'militaryCommands' ? 'p-military__card--wide' : ''
																				}`.trim()}>
																				<div className='p-military__label'>{row.label}</div>
																				<div className='p-military__val'>{row.text}</div>
																			</div>
																		))}
																	</div>
																</div>
															:	null}
														</div>
													);
												})()}
												{(() => {
													const meta = detail.profile.metadata || {};
													const finraCrd = resolveProfileFinraCrd(detail.profile.profileType, meta, detail.identifiers);
													const wikiUrl = typeof meta.wikipediaUrl === 'string' ? meta.wikipediaUrl.trim().toLowerCase() : '';
													const normalizeHref = (raw: string) => {
														const t = String(raw || '').trim();
														if (!t) return '';
														const withProto = /^https?:\/\//i.test(t) ? t : `https://${t}`;
														try {
															const u = new URL(withProto);
															u.hash = '';
															return u.toString().replace(/\/$/, '').toLowerCase();
														} catch {
															return t.toLowerCase();
														}
													};
													const wikiNorm = wikiUrl ? normalizeHref(wikiUrl) : '';
													const exchangeHintForTickers =
														typeof meta.exchange === 'string' ? meta.exchange : null;
													const publicIds = (() => {
														const filtered = detail.identifiers.filter((idItem) => {
															const scheme = String(idItem.scheme || '').toLowerCase();
															if (!PUBLIC_IDENTIFIER_SCHEMES.has(scheme)) return false;
															if (isHiddenEpsteinSourceIdentifier(idItem.scheme, idItem.value)) {
																return false;
															}
															return true;
														});
														// One row per listing: prefer NYSE:ARE / US:NYSE:ARE over bare ARE.
														const seenTickerListings = new Set<string>();
														const out: typeof filtered = [];
														const tickers = filtered
															.filter((idItem) => String(idItem.scheme || '').toLowerCase() === 'ticker')
															.slice()
															.sort((a, b) => {
																const aq = tickerIdentifierIsQualified(a.value) ? 1 : 0;
																const bq = tickerIdentifierIsQualified(b.value) ? 1 : 0;
																return bq - aq;
															});
														const nonTickers = filtered.filter(
															(idItem) => String(idItem.scheme || '').toLowerCase() !== 'ticker',
														);
														for (const idItem of tickers) {
															const key =
																tickerListingKey(
																	resolveTickerListing(idItem.value, exchangeHintForTickers),
																) || `raw:${String(idItem.value || '').toLowerCase()}`;
															if (seenTickerListings.has(key)) continue;
															seenTickerListings.add(key);
															out.push(idItem);
														}
														out.push(...nonTickers);
														// Promote de-sos: / ny-dos: source_id rows into Identifiers (hydrate IDs otherwise invisible).
														const seenSos = new Set(
															out
																.filter((idItem) => /_sos_file$|_dos_file$/i.test(String(idItem.scheme || '')))
																.map((idItem) => `${String(idItem.scheme).toLowerCase()}:${String(idItem.value).trim()}`),
														);
														for (const idItem of detail.identifiers) {
															if (String(idItem.scheme || '').toLowerCase() !== 'source_id') continue;
															if (isHiddenEpsteinSourceIdentifier(idItem.scheme, idItem.value)) continue;
															const promoted = stateSosDisplayFromSourceId(idItem.value);
															if (!promoted) continue;
															const key = `${promoted.scheme}:${promoted.value}`;
															if (seenSos.has(key)) continue;
															seenSos.add(key);
															out.push({
																...idItem,
																scheme: promoted.scheme as typeof idItem.scheme,
																value: promoted.value,
															});
														}
														// Promote FDIC / RSSD / LEI / ABA source_id rows into Identifiers.
														const seenBankReg = new Set(
															out
																.filter((idItem) =>
																	/^(fdic_cert|fdic_uninum|us_rssd|lei|aba_routing|sec_file)$/i.test(
																		String(idItem.scheme || ''),
																	),
																)
																.map(
																	(idItem) =>
																		`${String(idItem.scheme).toLowerCase()}:${String(idItem.value).trim().toLowerCase()}`,
																),
														);
														for (const idItem of detail.identifiers) {
															if (String(idItem.scheme || '').toLowerCase() !== 'source_id') continue;
															if (isHiddenEpsteinSourceIdentifier(idItem.scheme, idItem.value)) continue;
															const promoted = bankRegulatoryDisplayFromSourceId(idItem.value);
															if (!promoted) continue;
															const key = `${promoted.scheme}:${promoted.value}`.toLowerCase();
															if (seenBankReg.has(key)) continue;
															seenBankReg.add(key);
															out.push({
																...idItem,
																scheme: promoted.scheme as typeof idItem.scheme,
																value: promoted.value,
															});
														}
														// Promote SAM UEI / CAGE / NAICS source_id rows into Identifiers.
														const seenFedProc = new Set(
															out
																.filter((idItem) =>
																	/^(us_sam_uei|cage|naics)$/i.test(String(idItem.scheme || '')),
																)
																.map(
																	(idItem) =>
																		`${String(idItem.scheme).toLowerCase()}:${String(idItem.value).trim().toLowerCase()}`,
																),
														);
														for (const idItem of detail.identifiers) {
															if (String(idItem.scheme || '').toLowerCase() !== 'source_id') continue;
															if (isHiddenEpsteinSourceIdentifier(idItem.scheme, idItem.value)) continue;
															const promoted = federalProcurementDisplayFromSourceId(idItem.value);
															if (!promoted) continue;
															const key = `${promoted.scheme}:${promoted.value}`.toLowerCase();
															if (seenFedProc.has(key) || seenBankReg.has(key)) continue;
															seenFedProc.add(key);
															out.push({
																...idItem,
																scheme: promoted.scheme as typeof idItem.scheme,
																value: promoted.value,
															});
														}
														// Promote HK/Cayman/CN/ISIN/… country registry source_id rows into Identifiers.
														const seenCountryReg = new Set(
															out
																.filter((idItem) =>
																	/^(hk_cr|hk_brn|ky_cr|vg_bvi|cn_uscc|tw_ubn|sg_acra|jp_houjin|uk_companies_house|ie_cro|de_hrb|fr_siren|fr_siret|ch_uid|nl_kvk|dk_cvr|au_acn|au_abn|nz_nzbn|ca_bn|ca_corp|in_cin|isin|lei|ny_cpa)$/i.test(
																		String(idItem.scheme || ''),
																	),
																)
																.map(
																	(idItem) =>
																		`${String(idItem.scheme).toLowerCase()}:${String(idItem.value).trim().toLowerCase()}`,
																),
														);
														for (const idItem of detail.identifiers) {
															if (String(idItem.scheme || '').toLowerCase() !== 'source_id') continue;
															if (isHiddenEpsteinSourceIdentifier(idItem.scheme, idItem.value)) continue;
															const promoted = countryRegistryDisplayFromSourceId(idItem.value);
															if (!promoted) continue;
															const key = `${promoted.scheme}:${promoted.value}`.toLowerCase();
															if (seenCountryReg.has(key) || seenBankReg.has(key)) continue;
															seenCountryReg.add(key);
															out.push({
																...idItem,
																scheme: promoted.scheme as typeof idItem.scheme,
																value: promoted.value,
															});
														}
														// Promote NRHP / NPS / HES / Canmore / OS Grid source_id rows into Identifiers.
														const seenHistoric = new Set(
															out
																.filter((idItem) =>
																	/^(nrhp|nps_unit|hes_lb|canmore|os_grid)$/i.test(String(idItem.scheme || '')),
																)
																.map(
																	(idItem) =>
																		`${String(idItem.scheme).toLowerCase()}:${String(idItem.value).trim().toLowerCase()}`,
																),
														);
														for (const idItem of detail.identifiers) {
															if (String(idItem.scheme || '').toLowerCase() !== 'source_id') continue;
															if (isHiddenEpsteinSourceIdentifier(idItem.scheme, idItem.value)) continue;
															const promoted = historicSiteDisplayFromSourceId(idItem.value);
															if (!promoted) continue;
															const key = `${promoted.scheme}:${promoted.value}`.toLowerCase();
															if (seenHistoric.has(key)) continue;
															seenHistoric.add(key);
															out.push({
																...idItem,
																scheme: promoted.scheme as typeof idItem.scheme,
																value: promoted.value,
															});
														}
														return out;
													})();
													const hasMetaOnlyCrd = Boolean(
														finraCrd && !publicIds.some((idItem) => String(idItem.scheme || '').toLowerCase() === 'finra_crd' && String(idItem.value || '').trim() === finraCrd),
													);
													const scheduleAIssuerCrdDisplay = (() => {
														if (finraCrd) return null;
														const raw = String(meta.scheduleAIssuerCrd || '').trim();
														return /^\d{1,10}$/.test(raw) ? raw : null;
													})();
													const scheduleAIssuerCrdLabel = (() => {
														if (!scheduleAIssuerCrdDisplay) return null;
														const issuerName = String(meta.scheduleAIssuerName || '').trim();
														return issuerName ? `CRD (issuer · ${issuerName})` : 'CRD (issuer)';
													})();
													const formatSecFileDisplay = (raw: string, kind: 'bd' | 'ia'): string => {
														const t = String(raw || '').trim();
														if (!t) return '';
														if (/^(?:8|80[12])-/i.test(t)) return t;
														if (kind === 'ia') return t;
														return /^\d{4,8}$/.test(t) ? `8-${t}` : t;
													};
													const metaBdSecRaw = meta.bdSecNumber != null && String(meta.bdSecNumber).trim() ? String(meta.bdSecNumber).trim() : '';
													const metaIaSecRaw = meta.iaSecNumber != null && String(meta.iaSecNumber).trim() ? String(meta.iaSecNumber).trim() : '';
													const secFileFromSourceId = detail.identifiers
														.filter((idItem) => String(idItem.scheme || '').toLowerCase() === 'source_id')
														.map((idItem) => String(idItem.value || '').trim())
														.filter((v) => /^sec:(?:8|80[12])-\d{3,8}$/i.test(v))
														.map((v) => v.replace(/^sec:/i, ''));
													const displayBdSec = metaBdSecRaw ? formatSecFileDisplay(metaBdSecRaw, 'bd') : secFileFromSourceId.find((v) => /^8-/i.test(v)) || '';
													const displayIaSec = metaIaSecRaw ? formatSecFileDisplay(metaIaSecRaw, 'ia') : secFileFromSourceId.find((v) => /^80[12]-/i.test(v)) || '';
													const hasMetaSecFile = Boolean(displayBdSec || displayIaSec);
													const totalPublicIdCount = publicIds.length + (hasMetaOnlyCrd ? 1 : 0) + (scheduleAIssuerCrdDisplay ? 1 : 0) + (displayBdSec ? 1 : 0) + (displayIaSec ? 1 : 0);
													const isNewsRssHistoric = detail.profile.profileType === 'historic_event' && isNewsRssHistoricMetadata(meta);
													const sourceLabels = collectProfileSourceLabels(detail.identifiers);
													const wikiHost = typeof meta.wikipediaUrl === 'string' ? hostnameFromUrl(meta.wikipediaUrl) : null;
													const preferredWebsiteRaw =
														(typeof meta.website === 'string' && /^https?:\/\//i.test(meta.website) ? meta.website : null) ||
														(typeof meta.companyUrl === 'string' && /^https?:\/\//i.test(meta.companyUrl) ? meta.companyUrl : null);
													// News RSS citations are not org websites; don't duplicate Wikipedia as a separate website entry.
													// BrokerCheck is not a website when CRD is already shown (header tag + CRD identifier).
													const preferredWebsiteHostRaw = preferredWebsiteRaw ? hostnameFromUrl(preferredWebsiteRaw) : null;
													const isDupWikiWebsite =
														Boolean(preferredWebsiteRaw) &&
														((wikiNorm && normalizeHref(preferredWebsiteRaw!) === wikiNorm) || (wikiHost && preferredWebsiteHostRaw && preferredWebsiteHostRaw === wikiHost));
													const isBrokerCheckWebsite = Boolean(preferredWebsiteRaw && finraCrd && isBrokerCheckHostUrl(preferredWebsiteRaw));
													const preferredWebsite =
														isNewsRssHistoric || isDupWikiWebsite || isBrokerCheckWebsite || isBlockedListingHostUrl(preferredWebsiteRaw || '') ? null : preferredWebsiteRaw;
													const preferredWebsiteHost = preferredWebsite ? hostnameFromUrl(preferredWebsite) : null;
													const preferredWebsiteNorm = preferredWebsite ? normalizeHref(preferredWebsite) : '';
													// Drop URL chips already covered by the Wikipedia meta entry or the profile's own website.
													// News RSS article URLs stay as plain domain Sources text.
													const seenUrlHosts = new Set<string>([...(preferredWebsiteHost ? [preferredWebsiteHost] : []), ...(wikiHost ? [wikiHost] : [])]);
													const urlIds = detail.identifiers.filter((idItem) => {
														if (String(idItem.scheme || '').toLowerCase() !== 'url') return false;
														if (isHiddenEpsteinSourceIdentifier(idItem.scheme, idItem.value)) {
															return false;
														}
														const href = String(idItem.value || '').trim();
														if (!href) return false;
														if (wikiNorm && normalizeHref(href) === wikiNorm) return false;
														if (isNewsRssHistoric) return false;
														if (preferredWebsiteNorm && normalizeHref(href) === preferredWebsiteNorm) return false;
														// CRD identifier + header CRD tag are enough; drop redundant BrokerCheck host chips.
														if (finraCrd && isBrokerCheckHostUrl(href)) return false;
														if (isBlockedListingHostUrl(href)) return false;
														const host = hostnameFromUrl(href);
														if (host && seenUrlHosts.has(host)) return false;
														if (host) seenUrlHosts.add(host);
														return true;
													});
													const newsDomainLabels: string[] = [];
													if (isNewsRssHistoric) {
														const seenDomains = new Set<string>();
														const pushDomain = (raw: string | null | undefined) => {
															const host = hostnameFromUrl(String(raw || ''));
															if (!host || seenDomains.has(host)) return;
															if (isBlockedListingHostUrl(String(raw || ''))) return;
															seenDomains.add(host);
															newsDomainLabels.push(host);
														};
														if (typeof meta.sourceUrl === 'string') pushDomain(meta.sourceUrl);
														if (typeof meta.website === 'string') pushDomain(meta.website);
														if (typeof meta.companyUrl === 'string') pushDomain(meta.companyUrl);
														for (const idItem of detail.identifiers) {
															if (String(idItem.scheme || '').toLowerCase() !== 'url') continue;
															if (isHiddenEpsteinSourceIdentifier(idItem.scheme, idItem.value)) continue;
															pushDomain(idItem.value);
														}
													}
													const hasRegistryLinks = typeof meta.wikipediaUrl === 'string' || Boolean(preferredWebsite);
													const showAliases = true;
													const hasSicMeta = (meta.sic != null && String(meta.sic).trim() !== '') || (typeof meta.sicDescription === 'string' && meta.sicDescription.trim() !== '');
													const showCombinedSources = true;
													const showLocations = true;
													const editableIdentSchemes = editableIdentifierSchemesForProfileType(
														detail.profile.profileType,
													).filter((s) => s !== 'source_id' && s !== 'dossier_slug' && s !== 'okcr_instrument');
													return (
														<div className='p-meta-cards-grid'>
															{showAliases ?
																<div className='p-section-card'>
																	<h3 className='p-section-card__title'>
																		Aliases / other names (
																		{profileEditing ?
																			aliasRowsDraft.filter((r) => !r.deleted).length
																		:	detail.aliases.filter(
																				(a) => a.aliasKind !== 'slug' && !isInternalProfileSlugAlias(a.alias),
																			).length}
																		)
																	</h3>
																	<ul className='p-section-card__list'>
																		{profileEditing ?
																			aliasRowsDraft.filter((r) => !r.deleted).length === 0 ?
																				<li className='p-section-card__empty'>No other names yet.</li>
																			:	aliasRowsDraft
																					.filter((r) => !r.deleted)
																					.slice(0, 32)
																					.map((row) => (
																						<li key={row.key} className='p-section-card__item'>
																							<div className='p-section-card__row'>
																								<input
																									value={row.alias}
																									onChange={(e) => setAliasRowsDraft((rows) => rows.map((r) => (r.key === row.key ? { ...r, alias: e.target.value } : r)))}
																									className='p-input p-input--xs p-section-card__flex-input--bg'
																								/>
																								<select
																									value={row.aliasKind}
																									onChange={(e) =>
																										setAliasRowsDraft((rows) =>
																											rows.map((r) =>
																												r.key === row.key ?
																													{
																														...r,
																														aliasKind: e.target.value as AliasKind,
																													}
																												:	r,
																											),
																										)
																									}
																									className='p-input p-input--xs'>
																									<option value='other_name'>Other name</option>
																									<option value='name'>Alias</option>
																									<option value='former_name'>Former name</option>
																									<option value='acronym'>Acronym</option>
																								</select>
																								<button
																									type='button'
																									onClick={() => setAliasRowsDraft((rows) => rows.map((r) => (r.key === row.key ? { ...r, deleted: true } : r)))}
																									className='p-btn p-btn--2xs'
																									title={`Remove ${row.alias}`}>
																									×
																								</button>
																							</div>
																						</li>
																					))

																		: detail.aliases.filter(
																				(a) => a.aliasKind !== 'slug' && !isInternalProfileSlugAlias(a.alias),
																			).length === 0 ?
																			<li className='p-section-card__empty'>No other names yet.</li>
																		:	detail.aliases
																				.filter((a) => a.aliasKind !== 'slug' && !isInternalProfileSlugAlias(a.alias))
																				.slice(0, 32)
																				.map((a) => {
																					const kindLabel =
																						a.aliasKind === 'other_name' ? 'other'
																						: a.aliasKind === 'former_name' ? 'former'
																						: a.aliasKind === 'acronym' ? 'acronym'
																						: 'alias';
																					return (
																						<li key={a.id} className='p-section-card__item'>
																							<span>
																								{a.alias} <span className='p-section-card__kind-tag'>· {kindLabel}</span>
																							</span>
																						</li>
																					);
																				})
																		}
																	</ul>
																	{profileEditing ?
																		<div className='p-section-card__inline-add'>
																			<input
																				value={aliasDraft}
																				onChange={(e) => setAliasDraft(e.target.value)}
																				placeholder='Append other name…'
																				className='p-input p-input--xs p-section-card__flex-input'
																				onKeyDown={(e) => {
																					if (e.key === 'Enter') {
																						e.preventDefault();
																						if (!aliasDraft.trim()) return;
																						const next = aliasDraft.trim();
																						if (aliasKindDraft === 'other_name') {
																							setAltNamesDraft((cur) => (cur.trim() ? `${cur.trim()} · ${next}` : next));
																						} else {
																							const key = `new-${crypto.randomUUID()}`;
																							setAliasRowsDraft((rows) => [
																								...rows,
																								{
																									key,
																									id: null,
																									alias: next,
																									aliasKind: aliasKindDraft,
																									deleted: false,
																								},
																							]);
																						}
																						setAliasDraft('');
																					}
																				}}
																			/>
																			<select
																				value={aliasKindDraft}
																				onChange={(e) => setAliasKindDraft(e.target.value as AliasKind)}
																				className='p-input p-input--xs p-section-card__select-surface'
																				title='Name type'>
																				<option value='other_name'>Other name</option>
																				<option value='name'>Alias</option>
																				<option value='former_name'>Former name</option>
																				<option value='acronym'>Acronym</option>
																			</select>
																			<button
																				type='button'
																				disabled={!aliasDraft.trim()}
																				onClick={() => {
																					if (!aliasDraft.trim()) return;
																					const next = aliasDraft.trim();
																					if (aliasKindDraft === 'other_name') {
																						setAltNamesDraft((cur) => (cur.trim() ? `${cur.trim()} · ${next}` : next));
																					} else {
																						const key = `new-${crypto.randomUUID()}`;
																						setAliasRowsDraft((rows) => [
																							...rows,
																							{
																								key,
																								id: null,
																								alias: next,
																								aliasKind: aliasKindDraft,
																								deleted: false,
																							},
																						]);
																					}
																					setAliasDraft('');
																				}}
																				className='p-btn p-btn--xs p-btn--surface'>
																				Add
																			</button>
																		</div>
																	:	null}
																</div>
															:	null}

															{showCombinedSources ?
																<div className='p-section-card'>
																	<h3 className='p-section-card__title'>
																		Sources &amp; Identifiers
																		{totalPublicIdCount > 0 ? ` (${totalPublicIdCount})` : ''}
																	</h3>
																	{hasRegistryLinks ?
																		<div className='p-sources__hosts'>
																			{typeof meta.wikipediaUrl === 'string' ?
																				<span title={meta.wikipediaUrl}>{wikiHost || 'en.wikipedia.org'}</span>
																			:	null}
																			{preferredWebsite ?
																				<span title={preferredWebsite}>{preferredWebsiteHost || preferredWebsite}</span>
																			:	null}
																		</div>
																	:	null}
																	{(
																		publicIds.filter((idItem) => !pendingDeleteIdentIds.includes(idItem.id)).length > 0 ||
																		hasMetaOnlyCrd ||
																		Boolean(scheduleAIssuerCrdDisplay) ||
																		hasMetaSecFile ||
																		pendingNewIdents.length > 0 ||
																		meta.sic != null ||
																		meta.sicDescription != null
																	) ?
																		<ul className='p-section-card__list p-section-card__list--tight'>
																			{hasMetaOnlyCrd && finraCrd ?
																				<li key='meta-finra-crd'>
																					<span className='p-sources__label'>CRD:</span> <strong>{finraCrd}</strong>
																				</li>
																			:	null}
																			{scheduleAIssuerCrdDisplay ?
																				<li key='meta-schedule-a-issuer-crd' title={scheduleAIssuerCrdLabel || undefined}>
																					<span className='p-sources__label'>{scheduleAIssuerCrdLabel || 'CRD (issuer)'}:</span>{' '}
																					<strong>{scheduleAIssuerCrdDisplay}</strong>
																				</li>
																			:	null}
																			{displayBdSec ?
																				<li key='meta-bd-sec-file'>
																					<span className='p-sources__label'>SEC File:</span> <strong>{displayBdSec}</strong>
																				</li>
																			:	null}
																			{displayIaSec ?
																				<li key='meta-ia-sec-file'>
																					<span className='p-sources__label'>IA SEC File:</span> <strong>{displayIaSec}</strong>
																				</li>
																			:	null}
																			{publicIds
																				.filter((idItem) => !pendingDeleteIdentIds.includes(idItem.id))
																				.map((idItem) => {
																					const scheme = String(idItem.scheme || '').toLowerCase();
																					const label = IDENTIFIER_SCHEME_LABELS[scheme] || scheme.replace(/_/g, ' ');
																					const rawDisplay = scrubEpsteinSourceLabels(idItem.value);
																					const exchangeHint =
																						typeof meta.exchange === 'string' ? meta.exchange
																						: typeof meta.listingExchange === 'string' ? meta.listingExchange
																						: null;
																					const tickerListing =
																						scheme === 'ticker' ?
																							resolveTickerListing(rawDisplay, exchangeHint)
																						:	null;
																					const display =
																						scheme === 'ticker' ?
																							tickerListing ?
																								`${tickerListing.market} · ${tickerListing.symbol}`
																							:	formatTickerListing(rawDisplay, exchangeHint)
																						:	rawDisplay;
																					return (
																						<li key={idItem.id} className='p-section-card__row'>
																							<span className='p-sources__ident'>
																								<span className='p-sources__label'>{label}:</span>{' '}
																								{tickerListing?.country ?
																									<CountryFlags codes={[tickerListing.country]} size='sm' />
																								:	null}{' '}
																								<strong>{display}</strong>
																							</span>
																							{profileEditing ?
																								<button
																									type='button'
																									onClick={() => setPendingDeleteIdentIds((ids) => (ids.includes(idItem.id) ? ids : [...ids, idItem.id]))}
																									className='p-btn p-btn--2xs p-btn--dismiss'
																									title={`Remove ${label}`}>
																									Remove
																								</button>
																							:	null}
																						</li>
																					);
																				})}
																			{pendingNewIdents.map((ident) => (
																				<li key={ident.key} className='p-section-card__row p-section-card__row--pending'>
																					<span>
																						<span className='p-sources__label'>{IDENTIFIER_SCHEME_LABELS[ident.scheme] || ident.scheme}:</span> <strong>{ident.value}</strong>{' '}
																						<span className='p-section-card__pending-tag'>(pending)</span>
																					</span>
																					<button
																						type='button'
																						onClick={() => setPendingNewIdents((rows) => rows.filter((r) => r.key !== ident.key))}
																						className='p-btn p-btn--2xs'>
																						Remove
																					</button>
																				</li>
																			))}
																			{meta.sic != null && String(meta.sic).trim() ?
																				<li key='meta-sic'>
																					<span className='p-sources__label'>SIC:</span>{' '}
																					<strong>
																						{String(meta.sic).trim()}
																						{typeof meta.sicDescription === 'string' && meta.sicDescription.trim() ? ` (${meta.sicDescription.trim()})` : ''}
																					</strong>
																				</li>
																			:	null}
																		</ul>
																	: !(hasRegistryLinks || finraCrd || sourceLabels.length > 0 || urlIds.length > 0 || newsDomainLabels.length > 0) ?
																		<p className='p-section-card__empty'>No sources or identifiers yet.</p>
																	:	null}
																	{profileEditing ?
																		<div className='p-section-card__inline-add p-section-card__inline-add--bordered'>
																			<select
																				value={identSchemeDraft}
																				onChange={(e) => setIdentSchemeDraft(e.target.value)}
																				className='p-input p-input--xs p-section-card__select-surface'>
																				{editableIdentSchemes.map((s) => (
																					<option key={s} value={s}>
																						{IDENTIFIER_SCHEME_LABELS[s] || s}
																					</option>
																				))}
																			</select>
																			<input
																				value={identValueDraft}
																				onChange={(e) => setIdentValueDraft(e.target.value)}
																				placeholder='Value…'
																				className='p-input p-input--xs p-section-card__flex-input'
																				onKeyDown={(e) => {
																					if (e.key === 'Enter') {
																						e.preventDefault();
																						if (!identValueDraft.trim()) return;
																						setPendingNewIdents((rows) => [
																							...rows,
																							{
																								key: `new-${crypto.randomUUID()}`,
																								scheme: identSchemeDraft,
																								value: identValueDraft.trim(),
																							},
																						]);
																						setIdentValueDraft('');
																					}
																				}}
																			/>
																			<button
																				type='button'
																				disabled={!identValueDraft.trim()}
																				onClick={() => {
																					if (!identValueDraft.trim()) return;
																					setPendingNewIdents((rows) => [
																						...rows,
																						{
																							key: `new-${crypto.randomUUID()}`,
																							scheme: identSchemeDraft,
																							value: identValueDraft.trim(),
																						},
																					]);
																					setIdentValueDraft('');
																				}}
																				className='p-btn p-btn--xs p-btn--surface'>
																				Add
																			</button>
																		</div>
																	:	null}
																	{sourceLabels.length > 0 || urlIds.length > 0 || newsDomainLabels.length > 0 ?
																		(() => {
																			const coveredLabels = new Set<string>(urlIds.map((idItem) => sourceLabelFromUrl(String(idItem.value || ''))).filter(Boolean) as string[]);
																			if (preferredWebsiteHost) {
																				coveredLabels.add(preferredWebsiteHost);
																				const shortWeb = sourceLabelFromUrl(`https://${preferredWebsiteHost}`);
																				if (shortWeb) coveredLabels.add(shortWeb);
																			}
																			if (wikiNorm) coveredLabels.add('wikipedia');
																			if (typeof meta.finraVisualizerUrl === 'string') {
																				coveredLabels.add('finra');
																			}
																			if (finraCrd) {
																				coveredLabels.add('finra');
																				if (hasValidSecIaScope(meta.finraIaScope)) coveredLabels.add('sec');
																			}
																			for (const domain of newsDomainLabels) {
																				coveredLabels.add(domain);
																				const short = sourceLabelFromUrl(`https://${domain}`);
																				if (short) coveredLabels.add(short);
																			}
																			const extraLabels = [...newsDomainLabels, ...sourceLabels.filter((label) => !coveredLabels.has(label) && !newsDomainLabels.includes(label))];
																			const visibleUrlIds = urlIds.filter((idItem) => !pendingDeleteIdentIds.includes(idItem.id));
																			if (extraLabels.length === 0 && visibleUrlIds.length === 0) return null;
																			return (
																				<div
																					className={`p-sources__extra ${
																						publicIds.length > 0 || hasRegistryLinks || finraCrd ? 'p-sources__extra--bordered' : ''
																					}`.trim()}>
																					{extraLabels.length > 0 ?
																						<p className='p-sources__extra-p'>
																							<span className='p-sources__label'>Sources:</span> {extraLabels.join(', ')}
																						</p>
																					:	null}
																					{visibleUrlIds.length > 0 ?
																						<ul className={`p-sources__url-list ${extraLabels.length > 0 ? 'p-sources__url-list--mt' : ''}`.trim()}>
																							{visibleUrlIds.slice(0, 8).map((idItem) => {
																								const href = String(idItem.value || '').trim();
																								const label = hostnameFromUrl(href) || href.slice(0, 48);
																								return (
																									<li key={idItem.id} className='p-section-card__row'>
																										<span title={href}>{label}</span>
																										{profileEditing ?
																											<button
																												type='button'
																												onClick={() => setPendingDeleteIdentIds((ids) => (ids.includes(idItem.id) ? ids : [...ids, idItem.id]))}
																												className='p-btn p-btn--2xs p-btn--dismiss'>
																												Remove
																											</button>
																										:	null}
																									</li>
																								);
																							})}
																						</ul>
																					:	null}
																				</div>
																			);
																		})()
																	:	null}
																</div>
															:	null}

															{showLocations ?
																<div className='p-section-card'>
																	<h3 className='p-section-card__title'>
																		Locations ({profileEditing ? locationRowsDraft.filter((r) => !r.deleted).length : detail.locations.length})
																	</h3>
																	{profileEditing ?
																		locationRowsDraft.filter((r) => !r.deleted).length === 0 ?
																			<p className='p-section-card__empty'>No locations yet.</p>
																		:	null
																	: detail.locations.length === 0 ?
																		<p className='p-section-card__empty'>No locations yet.</p>
																	:	null}
																	<ul className='p-section-card__list p-section-card__list--loose'>
																		{profileEditing ?
																			locationRowsDraft
																				.filter((r) => !r.deleted)
																				.slice(0, 20)
																				.map((row) => (
																					<li key={row.key} className='p-section-card__item'>
																						<div className='p-section-card__loc-stack'>
																							<input
																								value={row.raw}
																								onChange={(e) => setLocationRowsDraft((rows) => rows.map((r) => (r.key === row.key ? { ...r, raw: e.target.value } : r)))}
																								className='p-input p-input--xs p-section-card__loc-full'
																								placeholder='Address…'
																							/>
																							<div className='p-section-card__row'>
																								<select
																									value={row.role}
																									onChange={(e) =>
																										setLocationRowsDraft((rows) =>
																											rows.map((r) =>
																												r.key === row.key ?
																													{
																														...r,
																														role: e.target.value as LocationRole,
																													}
																												:	r,
																											),
																										)
																									}
																									className='p-input p-input--xs'>
																									{LOCATION_ROLES.map((r) => (
																										<option key={r} value={r}>
																											{r.replace(/_/g, ' ')}
																										</option>
																									))}
																								</select>
																								<label className='p-section-card__check'>
																									<input
																										type='checkbox'
																										checked={row.confirmed}
																										onChange={(e) =>
																											setLocationRowsDraft((rows) =>
																												rows.map((r) =>
																													r.key === row.key ?
																														{
																															...r,
																															confirmed: e.target.checked,
																														}
																													:	r,
																												),
																											)
																										}
																									/>
																									Confirmed
																								</label>
																								<button
																									type='button'
																									onClick={() => setLocationRowsDraft((rows) => rows.map((r) => (r.key === row.key ? { ...r, deleted: true } : r)))}
																									className='p-btn p-btn--2xs p-btn--rose'>
																									Delete
																								</button>
																							</div>
																						</div>
																					</li>
																				))
																		:	detail.locations.slice(0, 20).map((loc) => (
																				<li key={loc.id} className='p-section-card__item'>
																					<div className='p-section-card__row p-section-card__row--loc'>
																						<span aria-hidden>📍</span>
																						{(() => {
																							const launch = headerLocationMapsLaunch(loc, detail.profile.name);
																							const roleLabel = (
																								<span className='p-section-card__loc-role'>({loc.role.replace(/_/g, ' ')})</span>
																							);
																							const coordsHint =
																								isValidCoordinatePair(loc.lat, loc.lon) ?
																									<span className='p-section-card__loc-coords'>
																										({Number(loc.lat).toFixed(5)}, {Number(loc.lon).toFixed(5)})
																									</span>
																								:	null;
																							if (!launch) {
																								return (
																									<span className='p-section-card__loc-plain'>
																										<span className='p-section-card__loc-text'>{loc.raw}</span> {roleLabel}
																										{coordsHint}
																									</span>
																								);
																							}
																							return (
																								<>
																									<GoogleMapsLink
																										opts={launch.opts}
																										href={launch.href}
																										title={`Open map: ${loc.raw}`}
																										className='p-section-card__loc-maps-link'>
																										<span className='p-section-card__loc-text'>{loc.raw}</span>
																										<span
																											aria-hidden
																											className='overview-summary-panel__maps-icon'
																											title='Opens map popup'>
																											⌖
																										</span>
																									</GoogleMapsLink>
																									{roleLabel}
																									{coordsHint}
																								</>
																							);
																						})()}
																						{loc.confirmed ?
																							<span className='p-section-card__tiny-badge p-section-card__tiny-badge--ok'>confirmed</span>
																						: loc.role === 'residence' ?
																							<span
																								className='p-section-card__tiny-badge p-section-card__tiny-badge--warn'
																								title='Residence is not shown as primary until confirmed'>
																								unconfirmed
																							</span>
																						:	null}
																					</div>
																				</li>
																			))
																		}
																	</ul>
																	{profileEditing ?
																		<div className='p-section-card__inline-add'>
																			<input
																				value={locationDraft}
																				onChange={(e) => setLocationDraft(e.target.value)}
																				placeholder='Add location (e.g. 123 Main St, Dallas, TX)…'
																				className='p-input p-input--xs p-section-card__flex-input--loc'
																			/>
																			<select
																				value={locationRoleDraft}
																				onChange={(e) => setLocationRoleDraft(e.target.value as LocationRole)}
																				className='p-input p-input--xs p-section-card__select-surface'>
																				{LOCATION_ROLES.map((r) => (
																					<option key={r} value={r}>
																						{r.replace(/_/g, ' ')}
																					</option>
																				))}
																			</select>
																			<label className='p-section-card__check'>
																				<input
																					type='checkbox'
																					checked={locationConfirmDraft}
																					onChange={(e) => setLocationConfirmDraft(e.target.checked)}
																				/>
																				Confirmed
																			</label>
																			<button
																				type='button'
																				disabled={!locationDraft.trim()}
																				onClick={() => {
																					if (!locationDraft.trim()) return;
																					setLocationRowsDraft((rows) => [
																						...rows,
																						{
																							key: `new-${crypto.randomUUID()}`,
																							id: null,
																							raw: locationDraft.trim(),
																							role: locationRoleDraft,
																							confirmed: locationConfirmDraft,
																							deleted: false,
																						},
																					]);
																					setLocationDraft('');
																					setLocationConfirmDraft(false);
																				}}
																				className='p-btn p-btn--xs p-btn--surface'>
																				Add
																			</button>
																		</div>
																	:	null}
																</div>
															:	null}
														</div>
													);
												})()}

												{/* Employment History & Education (Person profiles) */}
												{detail.profile.profileType === 'person' ?
													(() => {
														const isFacultyRole = (role?: string | null) =>
															/\b(?:professor|faculty|dean|chancellor|lecturer|instructor|researcher|provost|teacher)\b/i.test(role || '');
														const educationEntries = detail.employmentHistory.filter((e) => e.orgCategory === 'education' && !isFacultyRole(e.role));
														const workEntries = detail.employmentHistory.filter((e) => !(e.orgCategory === 'education' && !isFacultyRole(e.role)));

														const currentWork = workEntries.filter((e) => e.isCurrent === true);
														const previousWork = workEntries.filter((e) => e.isCurrent !== true);

														const renderWorkRow = (emp: (typeof workEntries)[number]) => {
															const hasSpan = Boolean(formatEmploymentDateSpan(emp.startDate, emp.endDate, emp.isCurrent));
															const cleanRole = emp.role && !/^(?:current|previous)\s+registration$/i.test(emp.role.trim()) ? emp.role.trim() : null;
															const showFinraScope =
																emp.firmFinraScope && !/^active$/i.test(emp.firmFinraScope.trim()) ?
																	emp.firmFinraScope.charAt(0).toUpperCase() + emp.firmFinraScope.slice(1).toLowerCase()
																:	null;
															const isCurrentEmp = emp.isCurrent === true;
															return (
																<div key={emp.id} className={isCurrentEmp ? EMP_CARD_CURRENT : EMP_CARD_PREVIOUS}>
																	<div className='p-emp-row__top'>
																		<div className='p-emp-row__main'>
																			{hasSpan ?
																				<span className={isCurrentEmp ? EMP_CHIP_CURRENT : EMP_CHIP_PREVIOUS}>
																					<ProfileDateSpanText startDate={emp.startDate} endDate={emp.endDate} isCurrent={emp.isCurrent} employedSince />
																				</span>
																			:	null}
																			{emp.orgProfileId ?
																				<button type='button' onClick={() => jumpToProfile(emp.orgProfileId!)} className='p-emp-row__link'>
																					{emp.orgName}
																				</button>
																			:	<span>{emp.orgName}</span>}
																			<CountryFlags codes={emp.orgCountryCodes} size='sm' />
																			{emp.firmCrd ?
																				<span className={isCurrentEmp ? 'p-emp-row__crd--current' : 'p-emp-row__crd--prev'}>
																					CRD# <strong>{emp.firmCrd}</strong>
																				</span>
																			:	null}
																			{emp.secNumber ?
																				<span className={isCurrentEmp ? 'p-emp-row__crd--current' : 'p-emp-row__crd--prev'}>
																					SEC# <strong>{emp.secNumber}</strong>
																				</span>
																			:	null}
																			{!emp.firmCrd ?
																				<span className={`p-badge ${TYPE_META[emp.orgCategory].badge}`}>{TYPE_META[emp.orgCategory].label}</span>
																			:	null}
																			{cleanRole ?
																				<span className='p-emp-row__role'>— {cleanRole}</span>
																			:	null}
																		</div>
																		{emp.isCurrent === false ?
																			<div className='p-emp-row__old-wrap'>
																				<span className='p-emp-row__old-tag'>Old</span>
																			</div>
																		:	null}
																	</div>
																	{emp.location || emp.iaOnly || showFinraScope ?
																		<div className='p-emp-row__sub'>
																			{emp.location ?
																				<span>📍 {emp.location}</span>
																			:	null}
																			{emp.iaOnly ?
																				<span className='p-emp-row__ia'>IA only</span>
																			:	null}
																			{showFinraScope ?
																				<span className='p-emp-row__scope'>Firm FINRA: {showFinraScope}</span>
																			:	null}
																		</div>
																	:	null}
																</div>
															);
														};

														return (
															<>
																{/* Employment History — hidden when empty */}
																{workEntries.length > 0 ?
																	<div className='p-section-card'>
																		<h3 className='p-section-card__title'>Employment History ({workEntries.length})</h3>
																		<div className='p-emp-groups'>
																			{currentWork.length > 0 ?
																				<div>
																					<div className='p-emp-group__head p-emp-group__head--current'>Current Employment ({currentWork.length})</div>
																					<div className='p-emp-group__list'>{currentWork.map(renderWorkRow)}</div>
																				</div>
																			:	null}
																			{previousWork.length > 0 ?
																				<div>
																					<div className='p-emp-group__head'>Previous Employment ({previousWork.length})</div>
																					<div className='p-emp-group__list'>{previousWork.map(renderWorkRow)}</div>
																				</div>
																			:	null}
																		</div>

																		<form onSubmit={(e) => void handleAddEmployment(e)} className='p-emp-form'>
																			<input
																				required
																				value={empOrgName}
																				onChange={(e) => setEmpOrgName(e.target.value)}
																				placeholder='Employer / School *'
																				className='p-input p-input--compact p-section-card__select-surface p-emp-form__org'
																			/>
																			<select
																				value={empOrgCategory}
																				onChange={(e) => setEmpOrgCategory(e.target.value as ProfileType)}
																				className='p-input p-input--compact p-section-card__select-surface'>
																				{EMPLOYER_CATEGORY_TYPES.map((t) => (
																					<option key={t} value={t}>
																						{TYPE_META[t].label}
																					</option>
																				))}
																			</select>
																			<input
																				value={empRole}
																				onChange={(e) => setEmpRole(e.target.value)}
																				placeholder='Role / Degree'
																				className='p-input p-input--compact p-section-card__select-surface'
																			/>
																			<input
																				value={empLocation}
																				onChange={(e) => setEmpLocation(e.target.value)}
																				placeholder='Location'
																				className='p-input p-input--compact p-section-card__select-surface'
																			/>
																			<div className='p-emp-form__dates'>
																				<input
																					value={empStart}
																					onChange={(e) => setEmpStart(e.target.value)}
																					onBlur={() => setEmpStart((v) => formatDateDraftOnBlur(v))}
																					placeholder={DATE_INPUT_PLACEHOLDER}
																					title={DATE_INPUT_TITLE}
																					className='p-input p-input--compact p-emp-form__date-input'
																				/>
																				<input
																					value={empEnd}
																					onChange={(e) => setEmpEnd(e.target.value)}
																					onBlur={() => setEmpEnd((v) => formatDateDraftOnBlur(v))}
																					placeholder={DATE_INPUT_PLACEHOLDER}
																					title={DATE_INPUT_TITLE}
																					className='p-input p-input--compact p-emp-form__date-input'
																				/>
																			</div>
																			<div className='p-emp-form__submit-wrap'>
																				<button type='submit' disabled={savingEmp} className='p-btn p-btn--primary'>
																					{savingEmp ? 'Adding…' : '+ Add Entry'}
																				</button>
																			</div>
																		</form>
																	</div>
																:	null}

																{/* Education — hidden when empty */}
																{educationEntries.length > 0 ?
																	<div className='p-section-card'>
																		<h3 className='p-section-card__title'>Education ({educationEntries.length})</h3>
																		<div className='p-emp-group__list'>
																			{educationEntries.map((edu) => {
																				const hasEduSpan = Boolean(formatDateSpan(edu.startDate, edu.endDate, edu.isCurrent, true));
																				return (
																					<div key={edu.id} className='p-edu-row'>
																						<div className='p-emp-row__main'>
																							{hasEduSpan ?
																								<span className='p-edu-row__span'>
																									<ProfileDateSpanText
																										startDate={edu.startDate}
																										endDate={edu.endDate}
																										isCurrent={edu.isCurrent}
																										isEducation
																									/>
																								</span>
																							:	null}
																							{edu.orgProfileId ?
																								<button type='button' onClick={() => jumpToProfile(edu.orgProfileId!)} className='p-emp-row__link'>
																									{edu.orgName}
																								</button>
																							:	<span>{edu.orgName}</span>}
																							<CountryFlags codes={edu.orgCountryCodes} size='sm' />
																							{edu.role ?
																								<span className='p-emp-row__role'>— {edu.role}</span>
																							:	null}
																						</div>
																						<div className='p-edu-row__loc'>
																							{edu.location ?
																								<span>📍 {edu.location}</span>
																							:	null}
																						</div>
																					</div>
																				);
																			})}
																		</div>
																	</div>
																:	null}
															</>
														);
													})()
												:	null}

												{/* Connected Profiles — Historic Events & Regions fold into Timeline only on
												    historic_event / region / structure cards (still listed while Edit so Remove works); firm/person/… keep them here. */}
												{(() => {
													const empPeerIds = new Set(
														detail.profile.profileType === 'person' ? detail.employmentHistory.map((e) => e.orgProfileId).filter((x): x is string => Boolean(x)) : [],
													);
													const foldHistoricPeersAway =
														detail.profile.profileType === 'historic_event' ||
														detail.profile.profileType === 'region' ||
														detail.profile.profileType === 'structure';
													const getConnStatus = (l: ProfileDetail['links'][number]): 'current' | 'old' | null => {
														const role = (l.roleLabel || '').toLowerCase();
														const note = (l.evidenceNote || '').toLowerCase();
														// Hard endDate wins over stale status=current tags in evidence notes
														// (e.g. terminated FINRA firms whose Schedule A rows still say status=current).
														if (Boolean(l.endDate) || /\b(?:previous|former|past|old)\b/.test(role) || note.includes('status=previous')) {
															return 'old';
														}
														if (/\bcurrent\b/.test(role) || note.includes('status=current')) return 'current';
														if ((l.relationType === 'employed_by' || l.relationType === 'registered_at') && l.startDate && !l.endDate) {
															return 'current';
														}
														return null;
													};
													const nonEmpLinks = detail.links.filter((l) => {
														const peerId = l.fromProfileId === detail.profile.id ? l.toProfileId : l.fromProfileId;
														return !empPeerIds.has(peerId);
													});

													const connectedLinks = nonEmpLinks
														.filter((l) => {
															if (l.relationType === 'family_or_associate') return false;
															if (!isStructuralConnectedLink(l)) return false;
															if (classifyLinkProximityCue(l) !== null) return false;
															const peerType = (l.fromProfileId === detail.profile.id ? l.toType : l.fromType) || 'firm';
															if (
																foldHistoricPeersAway &&
																!profileEditing &&
																(peerType === 'historic_event' || peerType === 'region' || peerType === 'structure')
															) {
																return false;
															}
															return true;
														})
														.map((l) => ({ link: l, connStatus: getConnStatus(l) }))
														.sort((a, b) => {
															const chairA = isBoardChairLink(a.link);
															const chairB = isBoardChairLink(b.link);
															if (chairA !== chairB) return chairA ? -1 : 1;
															if (chairA && chairB) {
																const endedA = Boolean(a.link.endDate || a.link.peerEndDate);
																const endedB = Boolean(b.link.endDate || b.link.peerEndDate);
																if (endedA !== endedB) return endedA ? 1 : -1;
															}
															const tierA = connectedLinkTierRank(a.link);
															const tierB = connectedLinkTierRank(b.link);
															if (tierA !== tierB) return tierA - tierB;
															/** Within a tier: current before undated before old; open/most-recent tenure first. */
															return compareConnItemsByTenureRecency(a, b, detail.profile.id);
														});

													const draftById = new Map(connLinkDrafts.map((d) => [d.id, d]));
													const pendingLinkDelete = new Set(connLinkDrafts.filter((d) => d.deleted).map((d) => d.id));
													const activeConnectedCount = connectedLinks.filter((x) => !pendingLinkDelete.has(x.link.id)).length;
													const currentCount = connectedLinks.filter((x) => x.connStatus === 'current' && !pendingLinkDelete.has(x.link.id)).length;
													const oldCount = connectedLinks.filter((x) => x.connStatus === 'old' && !pendingLinkDelete.has(x.link.id)).length;
													const directCount = connectedLinks.filter(
														(x) => isDirectConnectedLink(x.link) && !pendingLinkDelete.has(x.link.id),
													).length;
													const mentionsCount = connectedLinks.filter(
														(x) => isMentionConnectedLink(x.link) && !pendingLinkDelete.has(x.link.id),
													).length;
													const undatedFinraCount =
														detail.profile.profileType === 'firm' ?
															connectedLinks.filter((x) => x.link.relationType === 'registered_at' && !x.link.startDate && !pendingLinkDelete.has(x.link.id)).length
														:	0;
													const kindFilteredLinks =
														connKindFilter === 'direct' ? connectedLinks.filter((x) => isDirectConnectedLink(x.link))
														: connKindFilter === 'mentions' ? connectedLinks.filter((x) => isMentionConnectedLink(x.link))
														:	connectedLinks;
													const filteredLinks =
														connStatusFilter === 'all' ? kindFilteredLinks : kindFilteredLinks.filter((x) => x.connStatus === connStatusFilter);
													const focusProfileId = detail.profile.id;
													const boardChairLinks = filteredLinks
														.filter((x) => !pendingLinkDelete.has(x.link.id) && isBoardChairLink(x.link))
														.sort((a, b) => compareConnItemsByTenureRecency(a, b, focusProfileId));
													const boardChairLinkIds = new Set(boardChairLinks.map((x) => x.link.id));
													const boardRosterLinks = filteredLinks
														.filter(
															(x) =>
																!pendingLinkDelete.has(x.link.id) &&
																!boardChairLinkIds.has(x.link.id) &&
																isBoardRosterLink(x.link),
														)
														.sort((a, b) => compareConnItemsByTenureRecency(a, b, focusProfileId));
													const boardRosterLinkIds = new Set(boardRosterLinks.map((x) => x.link.id));
													const cSuiteLinks = filteredLinks
														.filter(
															(x) =>
																!pendingLinkDelete.has(x.link.id) &&
																!boardChairLinkIds.has(x.link.id) &&
																!boardRosterLinkIds.has(x.link.id) &&
																isCSuiteLink(x.link),
														)
														.sort((a, b) => compareConnItemsByTenureRecency(a, b, focusProfileId));
													const cSuiteLinkIds = new Set(cSuiteLinks.map((x) => x.link.id));

													const profileHasCrd = Boolean(resolveProfileFinraCrd(detail.profile.profileType, detail.profile.metadata, detail.identifiers));
													const isFinraOrSecLink = (l: ProfileDetail['links'][number]): boolean => {
														if (l.peerFinraCrd || l.peerSecCik || l.peerFinraBcScope) return true;
														if (hasValidSecIaScope(l.peerFinraIaScope)) return true;
														if (l.relationType === 'registered_at') return true;
														if (/(?:finra|brokercheck|sec[-_]|iapd)/i.test(String(l.sourceCorpus || ''))) return true;
														if ((l.sources || []).some((s) => /(?:finra|brokercheck|sec[-_]|iapd)/i.test(String(s || '')))) return true;
														return false;
													};
													const isDisabledFinraOrSecLink = (l: ProfileDetail['links'][number], connStatus: 'current' | 'old' | null): boolean => {
														if (connStatus === 'old' || Boolean(l.endDate) || Boolean(l.peerEndDate)) return true;
														// Current registration/employment at THIS firm wins over stale peer-level
														// InActive bc/ia scopes (common on IA-only / firmBcScope=NOTINSCOPE edges).
														if (
															connStatus === 'current' &&
															(l.relationType === 'registered_at' || l.relationType === 'employed_by')
														) {
															return false;
														}
														const bc = l.peerFinraBcScope ? formatFinraScopeLabel(l.peerFinraBcScope) : '';
														const ia = l.peerFinraIaScope ? formatFinraScopeLabel(l.peerFinraIaScope) : '';
														const bcInactive = Boolean(bc && scopeLooksInactive(bc));
														const iaActive = Boolean(ia && !scopeLooksInactive(ia));
														if (bcInactive && !iaActive) return true;
														if (!bc && ia && scopeLooksInactive(ia)) return true;
														return false;
													};

													/** Pin BrokerCheck Direct Owners & Executive Officers at top when firm has BC cache. */
													const bcDirectOwners = detail.profile.profileType === 'firm' ? detail.brokercheckDirectOwners || [] : [];
													type ConnItem = (typeof filteredLinks)[number];
													type DirectOwnerPin = ConnItem & { bcPinKey: string };
													const directOwnerPinned: DirectOwnerPin[] = [];
													const directOwnerLinkIds = new Set<string>();
													const directOwnerBcPositionByPinKey = new Map<string, string>();
													let unmatchedBcDirectOwners: typeof bcDirectOwners = [];
													if (bcDirectOwners.length > 0) {
														const byPeer = new Map<string, ConnItem[]>();
														for (const item of filteredLinks) {
															if (pendingLinkDelete.has(item.link.id)) continue;
															const peerId =
																item.link.fromProfileId === detail.profile.id ? item.link.toProfileId : item.link.fromProfileId;
															const arr = byPeer.get(peerId);
															if (arr) arr.push(item);
															else byPeer.set(peerId, [item]);
														}
														const peerNameOf = (items: ConnItem[]) => {
															const l = items[0]?.link;
															if (!l) return '';
															return (l.fromProfileId === detail.profile.id ? l.toName : l.fromName) || '';
														};
														const peerTypeOf = (items: ConnItem[]) => {
															const l = items[0]?.link;
															if (!l) return '';
															return String(
																(l.fromProfileId === detail.profile.id ? l.toType : l.fromType) || '',
															);
														};
														const rankOwnerLink = (item: ConnItem, position: string | null) => {
															const rel = item.link.relationType;
															const role = String(item.link.roleLabel || '').toUpperCase();
															const pos = String(position || '')
																.toUpperCase()
																.replace(/\s+/g, ' ')
																.trim();
															if (rel === 'employed_by' && pos) {
																const roleN = role.replace(/\s+/g, ' ').trim();
																if (roleN === pos || roleN.includes(pos) || pos.includes(roleN)) return 0;
																const posTok = pos.slice(0, Math.min(24, pos.length));
																if (posTok && roleN.includes(posTok)) return 1;
															}
															if (rel === 'business_tie' && /MANAGING MEMBER|DIRECT OWNER|OWNER/.test(role)) return 2;
															if (rel === 'employed_by') return 3;
															if (rel === 'owned_by') return 4;
															if (rel === 'business_tie') return 5;
															if (rel === 'registered_at') return 6;
															return 7;
														};
														const matchedOwnerKeys = new Set<string>();
														for (const owner of bcDirectOwners) {
															const crd = String(owner.crdNumber || '').trim();
															const ownerKey = `${crd || ''}|${owner.legalName.toUpperCase()}`;
															let peerItems: ConnItem[] | undefined;
															if (crd) {
																for (const items of byPeer.values()) {
																	if (items.some((i) => String(i.link.peerFinraCrd || '').trim() === crd)) {
																		peerItems = items;
																		break;
																	}
																}
															}
															if (!peerItems) {
																for (const items of byPeer.values()) {
																	const pType = peerTypeOf(items);
																	// Person-shaped Schedule A names (with or without Individual CRD) match
																	// person peers and skip firm/structure (avoids "Judith Schultz" ⊆ trust).
																	// Entity owners (no CRD, corporate legal name) match firm/structure only.
																	const personShaped =
																		Boolean(crd) || looksLikeBrokercheckPersonOwnerName(owner.legalName);
																	if (personShaped) {
																		if (pType === 'firm' || pType === 'structure') continue;
																	} else if (pType === 'person') {
																		continue;
																	}
																	if (brokercheckOwnerNamesMatch(peerNameOf(items), owner.legalName)) {
																		peerItems = items;
																		break;
																	}
																}
															}
															if (!peerItems?.length) continue;
															const best = [...peerItems].sort(
																(a, b) => rankOwnerLink(a, owner.position) - rankOwnerLink(b, owner.position),
															)[0];
															if (!best) continue;
															// Already shown under Board Chairs / Board Roster / C-Suite — count as matched, do not duplicate or mark unlinked.
															if (
																boardChairLinkIds.has(best.link.id) ||
																boardRosterLinkIds.has(best.link.id) ||
																cSuiteLinkIds.has(best.link.id)
															) {
																matchedOwnerKeys.add(ownerKey);
																continue;
															}
															const posNorm = String(owner.position || '')
																.toUpperCase()
																.replace(/\s+/g, ' ')
																.trim();
															if (directOwnerLinkIds.has(best.link.id)) {
																// Same peer, distinct Schedule A / officer position (e.g. Kevin's two TRUSTEE-* rows).
																matchedOwnerKeys.add(ownerKey);
																if (!posNorm) continue;
																const alreadySamePos = [...directOwnerBcPositionByPinKey.entries()].some(
																	([k, v]) =>
																		(k === best.link.id || k.startsWith(`${best.link.id}::`)) &&
																		v.toUpperCase().replace(/\s+/g, ' ').trim() === posNorm,
																);
																if (alreadySamePos) continue;
																const pinKey = `${best.link.id}::${posNorm}`;
																directOwnerBcPositionByPinKey.set(pinKey, owner.position || posNorm);
																directOwnerPinned.push({ ...best, bcPinKey: pinKey });
																continue;
															}
															directOwnerLinkIds.add(best.link.id);
															matchedOwnerKeys.add(ownerKey);
															const pinKey = best.link.id;
															if (owner.position) directOwnerBcPositionByPinKey.set(pinKey, owner.position);
															directOwnerPinned.push({ ...best, bcPinKey: pinKey });
														}
														unmatchedBcDirectOwners = bcDirectOwners.filter((owner) => {
															const crd = String(owner.crdNumber || '').trim();
															return !matchedOwnerKeys.has(`${crd || ''}|${owner.legalName.toUpperCase()}`);
														});
													}

													const finraSecActiveLinks: typeof filteredLinks = [];
													const finraSecDisabledLinks: typeof filteredLinks = [];
													const otherConnectedLinks: typeof filteredLinks = [];
													if (profileHasCrd) {
														for (const item of filteredLinks) {
															if (
																directOwnerLinkIds.has(item.link.id) ||
																boardChairLinkIds.has(item.link.id) ||
																boardRosterLinkIds.has(item.link.id) ||
																cSuiteLinkIds.has(item.link.id)
															)
																continue;
															if (isFinraOrSecLink(item.link)) {
																if (isDisabledFinraOrSecLink(item.link, item.connStatus)) {
																	finraSecDisabledLinks.push(item);
																} else {
																	finraSecActiveLinks.push(item);
																}
															} else {
																otherConnectedLinks.push(item);
															}
														}
													}
													const directOwnersSectionCount = directOwnerPinned.length + unmatchedBcDirectOwners.length;
													const useCrdConnGrouping =
														profileHasCrd &&
														(finraSecActiveLinks.length > 0 ||
															finraSecDisabledLinks.length > 0 ||
															directOwnersSectionCount > 0 ||
															boardChairLinks.length > 0 ||
															boardRosterLinks.length > 0 ||
															cSuiteLinks.length > 0);
													const disabledSectionExpanded = disabledFinraOpen || connStatusFilter === 'old';
													const previousConnectedExpanded =
														previousConnectedOpen || connStatusFilter === 'old';
													const finraDisabledIdSet = new Set(finraSecDisabledLinks.map((x) => x.link.id));
													/** Old/previous Connected rows — bottom fold (C-Suite formers + Disabled FINRA keep their own toggles). */
													const previousConnectedLinks = filteredLinks
														.filter(
															(x) =>
																!pendingLinkDelete.has(x.link.id) &&
																connectedItemIsPrevious(x) &&
																!cSuiteLinkIds.has(x.link.id) &&
																!finraDisabledIdSet.has(x.link.id),
														)
														.sort((a, b) => compareConnItemsByTenureRecency(a, b, detail.profile.id));
													const boardChairCurrentLinks = boardChairLinks.filter((x) => !connectedItemIsPrevious(x));
													const boardRosterCurrentLinks = boardRosterLinks.filter((x) => !connectedItemIsPrevious(x));

													return (
														<div className='p-overview-stack'>
															{/* Court Filings, CFPB Complaints & OCR Documents */}
															{detail.profile.profileType !== 'historic_event' ?
																<div className='p-section-card'>
																	<div className='p-section-card__head'>
																		<h3 className='p-section-card__title p-section-card__title--inline'>
																			Court Filings, CFPB &amp; OCR Documents
																			{legalDocsReport?.documents?.length ? ` (${legalDocsReport.documents.length})` : ''}
																		</h3>
																		<button
																			type='button'
																			disabled={fetchingLegalDocs}
																			onClick={() => void handleFetchLegalDocs()}
																			className='p-btn p-btn--2xs p-btn--accent'>
																			{fetchingLegalDocs ?
																				'Fetching & OCRing…'
																			: legalDocsReport?.documents?.length ?
																				'Refresh Court Docs & OCR'
																			:	'Fetch Court Docs & OCR'}
																		</button>
																	</div>

																	{legalDocsReport && legalDocsReport.documents.length > 0 ?
																		<div className='p-legal__body'>
																			{/* CFPB State & Issue Breakdown */}
																			{legalDocsReport.cfpbSummary ?
																				<div className='p-legal__cfpb'>
																					<div className='p-legal__cfpb-row'>
																						<span>CFPB Complaints: {legalDocsReport.cfpbSummary.totalMatching.toLocaleString()}</span>
																						{Object.entries(legalDocsReport.cfpbSummary.byState)
																							.sort((a, b) => b[1] - a[1])
																							.slice(0, 8)
																							.map(([st, cnt]) => (
																								<span key={st} className='p-legal__cfpb-chip'>
																									{st}: {cnt}
																								</span>
																							))}
																					</div>
																					{legalDocsReport.cfpbSummary.topIssues.length > 0 ?
																						<div className='p-legal__cfpb-issues'>
																							Top issues:{' '}
																							{legalDocsReport.cfpbSummary.topIssues
																								.slice(0, 4)
																								.map((i) => `${i.issue} (${i.count})`)
																								.join(' · ')}
																						</div>
																					:	null}
																				</div>
																			:	null}

																			{/* Extracted Typed Litigation / Counterparty Edges */}
																			{legalDocsReport.edges.filter((e) => e.edgeType !== 'CFPB_COMPLAINT_LINKED_STATE').length > 0 ?
																				<div>
																					<div className='p-legal__subhead'>Extracted Filing Relationships</div>
																					<div className='p-legal__edges'>
																						{legalDocsReport.edges
																							.filter((e) => e.edgeType !== 'CFPB_COMPLAINT_LINKED_STATE')
																							.slice(0, 16)
																							.map((edge, idx) => (
																								<span
																									key={`${edge.targetEntity}-${edge.edgeType}-${idx}`}
																									title={edge.evidenceSummary}
																									className='p-legal__edge-chip'>
																									<span>{edge.targetEntity}</span>
																									<span className='p-legal__edge-type'>· {edge.edgeType.toLowerCase().replace(/_/g, ' ')}</span>
																									{edge.jurisdiction ?
																										<span className='p-legal__edge-jur'>{edge.jurisdiction}</span>
																									:	null}
																								</span>
																							))}
																					</div>
																				</div>
																			:	null}

																			{/* Downloaded & OCR'd Court Documents */}
																			<div className='p-emp-group__list'>
																				{legalDocsReport.documents.map((doc) => {
																					const isOpen = expandedOcrDocId === doc.id;
																					const fullText = ocrDocTextById[doc.id];
																					return (
																						<div key={doc.id} className='p-legal__doc'>
																							<div className='p-legal__doc-top'>
																								<div className='p-legal__doc-main'>
																									<div className='p-legal__doc-head'>
																										<span className='p-legal__src-pill'>{doc.source}</span>
																										{doc.dateIssued ?
																											<span className='p-legal__doc-date'>{doc.dateIssued}</span>
																										:	null}
																										<span>
																											<HighlightProfileText text={doc.title} />
																										</span>
																									</div>
																									<div className='p-legal__doc-meta'>
																										<span>{doc.courtOrSource}</span>
																										<span>· {doc.caseOrRecordId}</span>
																										<span>
																											· {doc.extractionMethod} ({doc.textChars.toLocaleString()} chars)
																										</span>
																										{doc.pdfPath ?
																											<span className='p-section-card__tiny-badge p-section-card__tiny-badge--ok'>PDF cached</span>
																										:	null}
																										{doc.matchedVia ?
																											<span className='p-section-card__tiny-badge p-section-card__tiny-badge--warn'>{doc.matchedVia}</span>
																										:	null}
																									</div>
																								</div>
																								<div className='p-legal__doc-actions'>
																									<button type='button' onClick={() => void handleToggleOcrDoc(doc.id)} className='p-btn p-btn--2xs'>
																										{isOpen ? 'Hide text' : 'Read OCR text'}
																									</button>
																									{SHOW_PROFILE_SOURCE_LINKS && doc.sourceUrl ?
																										<a href={doc.sourceUrl} target='_blank' rel='noreferrer' className='p-legal__src-link'>
																											Source ↗
																										</a>
																									:	null}
																								</div>
																							</div>
																							{isOpen ?
																								(() => {
																									const rawOcr =
																										loadingOcrDocId === doc.id && !fullText ?
																											''
																										:	fullText || doc.textExcerpt || 'No text extracted.';
																									const displayOcr =
																										loadingOcrDocId === doc.id && !fullText ?
																											'Loading full extracted text…'
																										:	formatLegalOcrDisplayText(rawOcr) || 'No text extracted.';
																									const copied = ocrTextCopiedId === doc.id;
																									return (
																										<div className='p-legal__ocr'>
																											<button
																												type='button'
																												title={copied ? 'Copied' : 'Copy OCR text'}
																												aria-label={copied ? 'Copied OCR text' : 'Copy OCR text'}
																												className={`p-btn p-detail-head__icon-btn p-legal__ocr-copy${copied ? ' p-detail-head__icon-btn--copied' : ''}`.trim()}
																												disabled={loadingOcrDocId === doc.id && !fullText}
																												onClick={() => {
																													const text = formatLegalOcrDisplayText(fullText || doc.textExcerpt || '');
																													if (!text) return;
																													const mark = () => {
																														setOcrTextCopiedId(doc.id);
																														window.setTimeout(() => {
																															setOcrTextCopiedId((cur) => (cur === doc.id ? null : cur));
																														}, 1400);
																													};
																													const fallback = () => {
																														try {
																															const ta = document.createElement('textarea');
																															ta.value = text;
																															ta.setAttribute('readonly', '');
																															ta.style.position = 'fixed';
																															ta.style.left = '-9999px';
																															document.body.appendChild(ta);
																															ta.select();
																															document.execCommand('copy');
																															document.body.removeChild(ta);
																															mark();
																														} catch {
																															/* non-fatal */
																														}
																													};
																													if (navigator.clipboard?.writeText) {
																														void navigator.clipboard.writeText(text).then(mark).catch(fallback);
																													} else {
																														fallback();
																													}
																												}}
																												>
																												<svg
																													className='icon-sm'
																													viewBox='0 0 24 24'
																													fill='none'
																													stroke='currentColor'
																													strokeWidth='2'
																													strokeLinecap='round'
																													strokeLinejoin='round'
																													aria-hidden='true'>
																													<rect x='9' y='9' width='13' height='13' rx='2' />
																													<path d='M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' />
																												</svg>
																											</button>
																											<div className='p-legal__ocr-body'>
																												{displayOcr}
																											</div>
																										</div>
																									);
																								})()
																							:	null}
																						</div>
																					);
																				})}
																			</div>

																			{legalDocsReport.sources?.courtlistener?.status === 'auth_required' ?
																				<p className='p-legal__note'>CourtListener / RECAP: {legalDocsReport.sources.courtlistener.note}</p>
																			:	null}
																		</div>
																	:	<p className='p-legal__empty'>
																			No cached court filings or CFPB documents yet. Click <strong>Fetch Court Docs &amp; OCR</strong> to query CFPB, GovInfo USCOURTS (PDFs), OSCN,
																			and CourtListener/RECAP.
																		</p>
																	}
																</div>
															:	null}

															<div className='p-section-card'>
																<div className='p-section-card__head p-section-card__head--mb'>
																	<h3 className='p-section-card__title p-section-card__title--inline'>
																		Connected Profiles (
																		{detail.counts.links > detail.links.length ?
																			`showing ${activeConnectedCount.toLocaleString()} of ${detail.counts.links.toLocaleString()}`
																		:	activeConnectedCount.toLocaleString()}
																		{profileEditing && pendingLinkDelete.size > 0 ? ` · ${pendingLinkDelete.size} pending remove` : ''})
																	</h3>
																	<div className='p-conn__controls'>
																		{activeConnectedCount > 0 ?
																			<div className='p-conn__filter-tabs' title='Relationship kind'>
																				{(
																					[
																						{
																							id: 'direct' as const,
																							label: `Direct (${directCount.toLocaleString()})`,
																							show: true,
																						},
																						{
																							id: 'mentions' as const,
																							label: `Mentions (${mentionsCount.toLocaleString()})`,
																							show: mentionsCount > 0,
																						},
																						{
																							id: 'all' as const,
																							label: `All kinds (${activeConnectedCount.toLocaleString()})`,
																							show: mentionsCount > 0 || directCount !== activeConnectedCount,
																						},
																					] as const
																				)
																					.filter((tab) => tab.show)
																					.map((tab) => (
																						<button
																							key={tab.id}
																							type='button'
																							onClick={() => setConnKindFilter(tab.id)}
																							className={`p-conn__filter-btn ${connKindFilter === tab.id ? 'p-conn__filter-btn--active' : ''}`.trim()}>
																							{tab.label}
																						</button>
																					))}
																			</div>
																		:	null}
																		{currentCount > 0 || oldCount > 0 ?
																			<div className='p-conn__filter-tabs' title='Dated current vs old'>
																				{(
																					[
																						{
																							id: 'all' as const,
																							label: `All (${kindFilteredLinks.filter((x) => !pendingLinkDelete.has(x.link.id)).length.toLocaleString()})`,
																							show: true,
																						},
																						{
																							id: 'current' as const,
																							label: `Current (${kindFilteredLinks.filter((x) => x.connStatus === 'current' && !pendingLinkDelete.has(x.link.id)).length.toLocaleString()})`,
																							show: currentCount > 0,
																						},
																						{
																							id: 'old' as const,
																							label: `Old (${kindFilteredLinks.filter((x) => x.connStatus === 'old' && !pendingLinkDelete.has(x.link.id)).length.toLocaleString()})`,
																							show: oldCount > 0,
																						},
																					] as const
																				)
																					.filter((tab) => tab.show)
																					.map((tab) => (
																						<button
																							key={tab.id}
																							type='button'
																							onClick={() => setConnStatusFilter(tab.id)}
																							className={`p-conn__filter-btn ${connStatusFilter === tab.id ? 'p-conn__filter-btn--active' : ''}`.trim()}>
																							{tab.label}
																						</button>
																					))}
																			</div>
																		:	null}
																		{undatedFinraCount > 0 ?
																			<button
																				type='button'
																				disabled={hydratingDates}
																				onClick={() => void handleHydrateFirmDates()}
																				className='p-btn p-btn--2xs p-btn--accent'
																				title='Fetch FINRA BrokerCheck & SEC IAPD employment start/end dates for connected people'>
																				{hydratingDates ? 'Fetching Hire Dates…' : `Fetch Hire Dates (${undatedFinraCount.toLocaleString()})`}
																			</button>
																		:	null}
																		{detail.profile.profileType === 'firm' && (detail.brokercheckDirectOwners || []).length > 0 ?
																			<button
																				type='button'
																				disabled={hydratingDirectOwners}
																				onClick={() => void handleHydrateDirectOwners()}
																				className='p-btn p-btn--2xs p-btn--amber'
																				title='Link BrokerCheck Direct Owners & Executive Officers with positions; hydrate thin peer profiles'>
																				{hydratingDirectOwners ?
																					'Hydrating Direct Owners…'
																				:	`Hydrate Direct Owners (${(detail.brokercheckDirectOwners || []).length})`}
																			</button>
																		:	null}
																	</div>
																</div>
																<p className='p-conn__hint'>
																	Structural ties only: ownership, employment, alumni/faculty, governance, trade/licensing, litigation/docket, and verified client/counsel.
																	County land deeds and other dated public filings stay on the Timeline chronological rail as independent nodes; name matches also pin into that profile&apos;s Overview summary.
																	Default view is All kinds; use Direct for verified structural ties only, or Mentions for blog and directory `mentioned_in` rows.
																	Family stays under Family / Relatives above.
																	{profileEditing ? ' Edit relation, role, dates, and note on each row — or Remove — then Apply.' : ''}
																</p>
																{filteredLinks.length === 0 ?
																	<p className='p-muted-note'>
																		{activeConnectedCount > 0 ?
																			connKindFilter === 'mentions' ?
																				'No directory / mention links in this filter.'
																			: connKindFilter === 'direct' && mentionsCount > 0 ?
																				`No direct connections in this dated filter — try All kinds or Mentions (${mentionsCount}).`
																			: connStatusFilter !== 'all' ?
																				`No ${connStatusFilter} connections in this filter.`
																			:	'No connections in this filter.'
																		: detail.profile.profileType === 'person' && detail.employmentHistory.length > 0 ?
																			'No extra connections yet — employment and schools are listed above. Add other links below.'
																		:	'No connected profiles yet. Search an existing profile below to link it.'}
																	</p>
																:	(() => {
																		const renderConnectedLinkRow = (
																			{ link: l, connStatus, bcPinKey }: ConnItem & { bcPinKey?: string },
																		) => {
																			const isOut = l.fromProfileId === detail.profile.id;
																			const peerId = isOut ? l.toProfileId : l.fromProfileId;
																			const peerName = isOut ? l.toName : l.fromName;
																			const peerType = (isOut ? l.toType : l.fromType) || 'firm';
																			const draft = draftById.get(l.id);
																			const markedRemove = Boolean(draft?.deleted);
																			const showRow = profileEditing || !markedRemove;
																			if (!showRow) return null;
																			const displayRelation = draft?.relationType || l.relationType;
																			const displayRole = draft ? draft.roleLabel : l.roleLabel || '';
																			const displayStart = draft ? draft.startDate : l.startDate || '';
																			const displayEnd = draft ? draft.endDate : l.endDate || '';
																			const displayNote = draft ? draft.evidenceNote : scrubEvidenceNoteSourceTags(l.evidenceNote);
																			const connIsCurrent =
																				connStatus === 'current' ? true
																				: connStatus === 'old' ? false
																				: displayRelation === 'employed_by' || displayRelation === 'registered_at' ? null
																				: false;
																			const spanStart = draft ? normalizeIsoDate(displayStart.trim()).date || displayStart.trim() || null : l.startDate;
																			const spanEnd = draft ? normalizeIsoDate(displayEnd.trim()).date || displayEnd.trim() || null : l.endDate;
																			const classicConnDateSpan = Boolean(
																				formatDateSpan(spanStart, spanEnd, connIsCurrent, peerType === 'education'),
																			);
																			const isBoardChairRow = boardChairLinkIds.has(l.id) || isBoardChairLink({ relationType: displayRelation, roleLabel: displayRole });
																			const isBoardRosterRow =
																				!isBoardChairRow &&
																				(boardRosterLinkIds.has(l.id) ||
																					isBoardRosterLink({ relationType: displayRelation, roleLabel: displayRole }));
																			const isCSuiteRow =
																				!isBoardChairRow &&
																				!isBoardRosterRow &&
																				(cSuiteLinkIds.has(l.id) ||
																					isCSuiteLink({ relationType: displayRelation, roleLabel: displayRole }));
																			const isEmploymentTenureRow =
																				displayRelation === 'employed_by' ||
																				isBoardChairRow ||
																				isBoardRosterRow ||
																				isCSuiteRow;
																			const tenureFields = isEmploymentTenureRow
																				? tenureFieldsFromLink({
																						...l,
																						startDate: spanStart,
																						endDate: spanEnd,
																						tenureStatus:
																							l.tenureStatus ??
																							(connStatus === 'current' ? 'current'
																							: connStatus === 'old' ? 'historical'
																							: spanEnd ? 'historical'
																							: spanStart ? 'current'
																							: 'unknown'),
																					})
																				: null;
																			const tenureChipLabel =
																				tenureFields ?
																					formatTenureRange(tenureFields, {
																						includeAsOf: true,
																						includeVerificationHint: true,
																					})
																				:	null;
																			const hasConnDateSpan =
																				peerType === 'education' ? classicConnDateSpan
																				: isEmploymentTenureRow ? Boolean(tenureChipLabel)
																				: classicConnDateSpan;
																			const isDirectOwnerRow = directOwnerLinkIds.has(l.id);
																			const bcOwnerPosition =
																				(bcPinKey ? directOwnerBcPositionByPinKey.get(bcPinKey) : undefined) ||
																				directOwnerBcPositionByPinKey.get(l.id);
																			const roleFromLink =
																				displayRole && !/^(?:current|previous)\s+registration$/i.test(displayRole.trim()) ? displayRole.trim() : null;
																			const roleClean = (isDirectOwnerRow && bcOwnerPosition ? bcOwnerPosition : roleFromLink) || null;
																			const showRelNote =
																				!profileEditing &&
																				Boolean(displayNote) &&
																				(!roleClean || displayNote.toLowerCase() !== roleClean.toLowerCase()) &&
																				!/^seed relatedslugs$/i.test(displayNote) &&
																				!/^role:/i.test(displayNote) &&
																				!isRedundantConnectedEvidenceNote(displayNote, roleClean);
																			const patchDraft = (
																				patch: Partial<{
																					relationType: ProfileRelationType;
																					roleLabel: string;
																					startDate: string;
																					endDate: string;
																					evidenceNote: string;
																					deleted: boolean;
																				}>,
																			) => {
																				setConnLinkDrafts((rows) => rows.map((r) => (r.id === l.id ? { ...r, ...patch } : r)));
																			};
																			const boardIsHistorical =
																				l.tenureStatus === 'historical' ||
																				connStatus === 'old' ||
																				Boolean(spanEnd && String(spanEnd).trim()) ||
																				/\bformer\b|\bhistorical\b/i.test(String(displayRole || ''));
																			const cSuiteIsCurrent =
																				isCSuiteRow &&
																				(l.tenureStatus === 'current' ||
																					(l.tenureStatus !== 'historical' &&
																						connStatus !== 'old' &&
																						!(spanEnd && String(spanEnd).trim()) &&
																						!/\bformer\b|\bhistorical\b|FORMER_/i.test(String(displayRole || ''))));
																			return (
																				<div
																					key={bcPinKey || l.id}
																					className={`${markedRemove ? 'p-conn__card--removed ' : ''}${
																						isBoardChairRow ?
																							boardIsHistorical ? EMP_CARD_BOARD_CHAIR_HISTORICAL
																							:	EMP_CARD_BOARD_CHAIR
																						: isBoardRosterRow ?
																							boardIsHistorical ? EMP_CARD_BOARD_ROSTER_HISTORICAL
																							:	EMP_CARD_BOARD_ROSTER
																						: isCSuiteRow ?
																							cSuiteIsCurrent ? EMP_CARD_CSUITE_CURRENT
																							:	EMP_CARD_CSUITE_HISTORICAL
																						: isDirectOwnerRow ? EMP_CARD_DIRECT_OWNER
																						: connStatus === 'current' ? EMP_CARD_CURRENT
																						: connStatus === 'old' ? EMP_CARD_PREVIOUS
																						: 'p-conn__card'
																					}`}>
																					<div className='p-emp-row__top'>
																						<div className={`p-conn__main ${markedRemove ? 'p-conn__main--removed' : ''}`.trim()}>
																							{!profileEditing && hasConnDateSpan ?
																								<span
																									className={
																										(tenureFields?.tenureStatus === 'current' || connStatus === 'current') ?
																											EMP_CHIP_CURRENT
																										: tenureFields?.tenureStatus === 'historical' || connStatus === 'old' ?
																											EMP_CHIP_PREVIOUS
																										:	'p-edu-row__span'
																									}
																									title={
																										tenureFields?.tenureVerification === 'needs_filing_check' ?
																											'Tenure dates need filing verification (DEF 14A / 8-K)'
																										:	undefined
																									}>
																									{isEmploymentTenureRow && tenureChipLabel && peerType !== 'education' ?
																										<span>{tenureChipLabel}</span>
																									:	<ProfileDateSpanText
																											startDate={spanStart}
																											endDate={spanEnd}
																											isCurrent={connIsCurrent}
																											isEducation={peerType === 'education'}
																										/>
																									}
																								</span>
																							:	null}
																							{!profileEditing && connStatus === 'old' ?
																								<span className='p-emp-row__old-tag'>Old</span>
																							:	null}
																							{!profileEditing ?
																								<span className='p-conn__rel'>
																									{isOut ? '→' : '←'} {displayRelation.replace(/_/g, ' ')}
																								</span>
																							:	null}
																							<button
																								type='button'
																								onClick={() => jumpToProfile(peerId)}
																								className={`${PROFILE_PEER_JUMP_LINK_CLASS} p-conn__peer-link`}>
																								{peerName}
																							</button>
																							<CountryFlags codes={l.peerCountryCodes} size='sm' />
																							<span className={`p-badge ${TYPE_META[peerType].badge}`}>{TYPE_META[peerType].label}</span>
																							{!profileEditing && roleClean ?
																								<span className='p-conn__role'>({roleClean})</span>
																							:	null}
																							{l.peerPrimaryLocation ?
																								<span className='p-conn__loc'>📍 {l.peerPrimaryLocation}</span>
																							:	null}
																						</div>
																						{profileEditing ?
																							<button type='button' onClick={() => patchDraft({ deleted: !markedRemove })} className='p-btn p-btn--2xs p-btn--dismiss'>
																								{markedRemove ? 'Undo' : 'Remove'}
																							</button>
																						:	null}
																					</div>
																					{profileEditing && draft && !markedRemove ?
																						<div className='p-conn__edit-grid'>
																							<select
																								value={draft.relationType}
																								onChange={(e) => patchDraft({ relationType: e.target.value as ProfileRelationType })}
																								className='p-input p-input--xs p-conn__span-2'>
																								{(CONNECTED_ADD_RELATIONS.includes(draft.relationType) ? CONNECTED_ADD_RELATIONS : (
																									([draft.relationType, ...CONNECTED_ADD_RELATIONS] as ProfileRelationType[])
																								)
																								).map((rel) => (
																									<option key={rel} value={rel}>
																										{rel.replace(/_/g, ' ')}
																									</option>
																								))}
																							</select>
																							<input
																								value={draft.roleLabel}
																								onChange={(e) => patchDraft({ roleLabel: e.target.value })}
																								placeholder='Role / title'
																								className='p-input p-input--xs p-conn__span-2'
																							/>
																							<input
																								value={draft.startDate}
																								onChange={(e) => patchDraft({ startDate: e.target.value })}
																								onBlur={(e) => patchDraft({ startDate: formatDateDraftOnBlur(e.target.value) })}
																								placeholder={DATE_INPUT_PLACEHOLDER}
																								title={DATE_INPUT_TITLE}
																								className='p-input p-input--xs'
																							/>
																							<input
																								value={draft.endDate}
																								onChange={(e) => patchDraft({ endDate: e.target.value })}
																								onBlur={(e) => patchDraft({ endDate: formatDateDraftOnBlur(e.target.value) })}
																								placeholder={DATE_INPUT_PLACEHOLDER}
																								title={DATE_INPUT_TITLE}
																								className='p-input p-input--xs'
																							/>
																							<input
																								value={draft.evidenceNote}
																								onChange={(e) => patchDraft({ evidenceNote: e.target.value })}
																								placeholder='Note'
																								className='p-input p-input--xs p-conn__span-6'
																							/>
																						</div>
																					:	null}
																					{showRelNote ?
																						<p className='p-conn__note'>
																							{isStructuredRecordText(displayNote) ?
																								<HighlightProfileText text={displayNote} />
																							:	displayNote}
																						</p>
																					:	null}
																				</div>
																			);
																		};

																		const renderUnmatchedDirectOwnerRow = (
																			owner: (typeof unmatchedBcDirectOwners)[number],
																			idx: number,
																		) => (
																			<div key={`bc-owner-unmatched-${owner.crdNumber || owner.legalName}-${idx}`} className={EMP_CARD_DIRECT_OWNER}>
																				<div className='p-emp-row__top'>
																					<div className='p-conn__main'>
																						<span className='p-conn__rel'>Direct Owner</span>
																						<span className='p-conn__peer-link p-conn__peer-link--plain'>{owner.legalName}</span>
																						{owner.crdNumber ?
																							<span className='p-badge p-badge--amber'>CRD# {owner.crdNumber}</span>
																						:	<span className='p-badge p-badge--amber'>Entity</span>}
																						{owner.position ?
																							<span className='p-conn__role'>({owner.position})</span>
																						:	null}
																						<span className='p-conn__loc'>Not linked yet — run Hydrate Direct Owners</span>
																					</div>
																				</div>
																			</div>
																		);

																		const nestGovernanceUnderChairs = boardChairCurrentLinks.length > 0;
																		const finraSecActiveCurrentLinks = finraSecActiveLinks.filter(
																			(x) => !connectedItemIsPrevious(x),
																		);
																		const directOwnerPinnedCurrent = directOwnerPinned.filter(
																			(x) => !connectedItemIsPrevious(x),
																		);
																		const directOwnersSectionCurrentCount =
																			directOwnerPinnedCurrent.length + unmatchedBcDirectOwners.length;

																		const renderConnectedSectionBlock = (
																			key: string,
																			title: string,
																			headClass: string,
																			items: ConnItem[],
																		) => {
																			const currentOnly = items.filter((x) => !connectedItemIsPrevious(x));
																			if (currentOnly.length === 0) return null;
																			const sorted =
																				key === 'employed_by' || key === 'board_roster' || key === 'c_suite' ?
																					[...currentOnly].sort((a, b) =>
																						compareConnItemsByTenureRecency(a, b, detail.profile.id),
																					)
																				:	currentOnly;
																			return (
																				<div key={key} className='p-emp-group__list'>
																					<div
																						className={`p-emp-group__head${headClass ? ` ${headClass}` : ''}`.trim()}>
																						{title} ({sorted.length.toLocaleString()})
																					</div>
																					{sorted.map(renderConnectedLinkRow)}
																				</div>
																			);
																		};

																		const renderPreviousConnectedFold = () =>
																			previousConnectedLinks.length > 0 ?
																				<div className='p-conn__previous-box'>
																					<button
																						type='button'
																						onClick={() => setPreviousConnectedOpen((v) => !v)}
																						aria-expanded={previousConnectedExpanded}
																						className='p-conn__previous-toggle'>
																						<span>
																							{previousConnectedExpanded ? '▾' : '▸'} Previous / Old (
																							{previousConnectedLinks.length.toLocaleString()})
																						</span>
																						<span className='p-conn__previous-hint'>
																							{previousConnectedExpanded ? 'Hide' : 'Show'}
																						</span>
																					</button>
																					{previousConnectedExpanded ?
																						<div className='p-conn__previous-body'>
																							{previousConnectedLinks.map(renderConnectedLinkRow)}
																						</div>
																					:	null}
																				</div>
																			:	null;

																		const formerCSuiteExpanded = formerCSuiteOpen || connStatusFilter === 'old';

																		/** Current C-Suite always visible; former/ended folded closed by default. */
																		const renderCSuiteSectionBlock = (items: ConnItem[], key = 'c_suite') => {
																			if (items.length === 0) return null;
																			const byRecency = (list: ConnItem[]) =>
																				[...list].sort((a, b) =>
																					compareConnItemsByTenureRecency(a, b, detail.profile.id),
																				);
																			const currentItems = byRecency(items.filter(cSuiteConnItemIsCurrent));
																			const formerItems = byRecency(items.filter((x) => !cSuiteConnItemIsCurrent(x)));
																			const headCount =
																				formerItems.length > 0 && currentItems.length > 0 ?
																					currentItems.length
																				:	items.length;
																			return (
																				<div key={key} className='p-emp-group__list'>
																					<div className='p-emp-group__head p-emp-group__head--c-suite'>
																						C-Suite ({headCount.toLocaleString()}
																						{formerItems.length > 0 && currentItems.length > 0 ?
																							` · ${items.length.toLocaleString()} total`
																						:	''}
																						)
																					</div>
																					{currentItems.map(renderConnectedLinkRow)}
																					{formerItems.length > 0 ?
																						<div className='p-conn__former-csuite-box'>
																							<button
																								type='button'
																								onClick={() => setFormerCSuiteOpen((v) => !v)}
																								aria-expanded={formerCSuiteExpanded}
																								className='p-conn__former-csuite-toggle'>
																								<span>
																									{formerCSuiteExpanded ? '▾' : '▸'} Former C-Suite (
																									{formerItems.length.toLocaleString()})
																								</span>
																								<span className='p-conn__former-csuite-hint'>
																									{formerCSuiteExpanded ? 'Hide' : 'Show'}
																								</span>
																							</button>
																							{formerCSuiteExpanded ?
																								<div className='p-conn__former-csuite-body'>
																									{formerItems.map(renderConnectedLinkRow)}
																								</div>
																							:	null}
																						</div>
																					:	null}
																				</div>
																			);
																		};

																		const renderBoardChairsGroup = (governanceExtras?: {
																			employedBy: ConnItem[];
																		}) => {
																			const employedBy = (governanceExtras?.employedBy ?? []).filter(
																				(x) => !connectedItemIsPrevious(x),
																			);
																			const nestedCSuite = nestGovernanceUnderChairs ? cSuiteLinks : [];
																			const hasNestedChildren =
																				nestGovernanceUnderChairs &&
																				(boardRosterCurrentLinks.length > 0 ||
																					nestedCSuite.length > 0 ||
																					employedBy.length > 0);
																			if (
																				boardChairCurrentLinks.length === 0 &&
																				!hasNestedChildren &&
																				boardRosterCurrentLinks.length === 0
																			) {
																				return null;
																			}
																			return (
																				<div className='p-emp-group__list'>
																					{boardChairCurrentLinks.length > 0 ?
																						<>
																							<div className='p-emp-group__head p-emp-group__head--board-chairs'>
																								Board Chairs ({boardChairCurrentLinks.length.toLocaleString()})
																							</div>
																							{boardChairCurrentLinks.map(renderConnectedLinkRow)}
																						</>
																					:	null}
																					{hasNestedChildren ?
																						<div className='p-conn__board-roster'>
																							{renderConnectedSectionBlock(
																								'board_roster',
																								'Board Roster',
																								'p-emp-group__head--board-roster',
																								boardRosterCurrentLinks,
																							)}
																							{renderCSuiteSectionBlock(nestedCSuite)}
																							{renderConnectedSectionBlock(
																								'employed_by',
																								'Employed by',
																								'p-emp-group__head--employed-by',
																								employedBy,
																							)}
																						</div>
																					: boardRosterCurrentLinks.length > 0 ?
																						<>
																							<div className='p-emp-group__head p-emp-group__head--board-roster'>
																								Board Roster ({boardRosterCurrentLinks.length.toLocaleString()})
																							</div>
																							<div className='p-emp-group__list'>
																								{boardRosterCurrentLinks.map(renderConnectedLinkRow)}
																							</div>
																						</>
																					:	null}
																				</div>
																			);
																		};

																		const renderDirectOwnersGroup = () =>
																			directOwnersSectionCurrentCount > 0 ?
																				<div className='p-emp-group__list'>
																					<div className='p-emp-group__head p-emp-group__head--direct-owners'>
																						Direct Owners &amp; Executive Officers ({directOwnersSectionCurrentCount.toLocaleString()}
																						{unmatchedBcDirectOwners.length > 0 ?
																							` · ${unmatchedBcDirectOwners.length} unlinked`
																						:	''}
																						)
																					</div>
																					{directOwnerPinnedCurrent.map(renderConnectedLinkRow)}
																					{unmatchedBcDirectOwners.map(renderUnmatchedDirectOwnerRow)}
																				</div>
																			:	null;

																		/** C-Suite at root only when Board Chairs are absent (otherwise nested under chairs). */
																		const renderCSuiteGroup = () =>
																			!nestGovernanceUnderChairs && cSuiteLinks.length > 0 ?
																				renderCSuiteSectionBlock(cSuiteLinks)
																			:	null;

																		const renderSectionedConnectedLists = (items: ConnItem[]) => {
																			const currentItems = items.filter((x) => !connectedItemIsPrevious(x));
																			const parts = partitionConnectedBySection(currentItems, detail.profile.id);
																			const governanceEmployedBy = nestGovernanceUnderChairs ? parts.employed_by : [];
																			if (nestGovernanceUnderChairs) {
																				parts.employed_by = [];
																				parts.c_suite = [];
																			}
																			const governmentItems = parts.government;
																			const nestGovernmentUnderOwnership =
																				parts.ownership.length > 0 && governmentItems.length > 0;
																			if (nestGovernmentUnderOwnership) {
																				parts.government = [];
																			}
																			const nonemptyBase = CONNECTED_SECTION_META.filter((s) => parts[s.key].length > 0);
																							// Education cards: surface yearbook/alumni cohorts first under Connected Profiles.
																							const nonempty =
																								detail.profile.profileType === 'education'
																									? [...nonemptyBase].sort((a, b) => {
																											if (a.key === 'alumni' && b.key !== 'alumni') return -1;
																											if (b.key === 'alumni' && a.key !== 'alumni') return 1;
																											return 0;
																									  })
																								: nonemptyBase;
																			const sectionNode =
																				nonempty.length === 0 ? null : (
																					<>
																						{nonempty.map((s) => {
																							if (s.key === 'ownership' && nestGovernmentUnderOwnership) {
																								return (
																									<div key={s.key} className='p-emp-group__list'>
																										<div
																											className={`p-emp-group__head${s.headClass ? ` ${s.headClass}` : ''}`.trim()}>
																											{s.title} ({parts.ownership.length.toLocaleString()})
																										</div>
																										{parts.ownership.map(renderConnectedLinkRow)}
																										<div className='p-conn__ownership-child'>
																											{renderConnectedSectionBlock(
																												'government',
																												'Government',
																												'p-emp-group__head--government',
																												governmentItems,
																											)}
																										</div>
																									</div>
																								);
																							}
																							const sectionItems =
																								s.key === 'employed_by' || s.key === 'c_suite' ?
																									[...parts[s.key]].sort((a, b) =>
																										compareConnItemsByTenureRecency(a, b, detail.profile.id),
																									)
																								:	parts[s.key];
																							return (
																								<div key={s.key} className='p-emp-group__list'>
																									<div
																										className={`p-emp-group__head${s.headClass ? ` ${s.headClass}` : ''}`.trim()}>
																										{s.title} ({sectionItems.length.toLocaleString()})
																									</div>
																									{sectionItems.map(renderConnectedLinkRow)}
																								</div>
																							);
																						})}
																					</>
																				);
																			return {
																				node: sectionNode,
																				governanceEmployedBy,
																			};
																		};

																		if (!useCrdConnGrouping) {
																			if (
																				directOwnersSectionCurrentCount === 0 &&
																				boardChairCurrentLinks.length === 0 &&
																				boardRosterCurrentLinks.length === 0 &&
																				cSuiteLinks.length === 0
																			) {
																				const onlySections = renderSectionedConnectedLists(filteredLinks);
																				return (
																					<div className='p-conn__groups'>
																						{onlySections.node}
																						{renderPreviousConnectedFold()}
																					</div>
																				);
																			}
																			const restLinks = filteredLinks.filter(
																				(x) =>
																					!directOwnerLinkIds.has(x.link.id) &&
																					!boardChairLinkIds.has(x.link.id) &&
																					!boardRosterLinkIds.has(x.link.id) &&
																					!cSuiteLinkIds.has(x.link.id),
																			);
																			const sectioned = renderSectionedConnectedLists(restLinks);
																			return (
																				<div className='p-conn__groups'>
																					{renderBoardChairsGroup({
																						employedBy: sectioned.governanceEmployedBy,
																					})}
																					{renderDirectOwnersGroup()}
																					{renderCSuiteGroup()}
																					{sectioned.node}
																					{renderPreviousConnectedFold()}
																				</div>
																			);
																		}

																		const sectioned = renderSectionedConnectedLists(otherConnectedLinks);
																		return (
																			<div className='p-conn__groups'>
																				{renderBoardChairsGroup({
																					employedBy: sectioned.governanceEmployedBy,
																				})}
																				{renderDirectOwnersGroup()}
																				{renderCSuiteGroup()}

																				{finraSecActiveCurrentLinks.length > 0 ?
																					<div className='p-emp-group__list'>
																						<div className='p-emp-group__head p-emp-group__head--current'>
																							FINRA / SEC Active ({finraSecActiveCurrentLinks.length.toLocaleString()})
																						</div>
																						{finraSecActiveCurrentLinks.map(renderConnectedLinkRow)}
																					</div>
																				:	null}

																				{finraSecDisabledLinks.length > 0 ?
																					<div className='p-conn__disabled-box'>
																						<button
																							type='button'
																							onClick={() => setDisabledFinraOpen((v) => !v)}
																							aria-expanded={disabledSectionExpanded}
																							className='p-conn__disabled-toggle'>
																							<span>
																								{disabledSectionExpanded ? '▾' : '▸'} Disabled / Inactive FINRA &amp; SEC ({finraSecDisabledLinks.length.toLocaleString()})
																							</span>
																							<span className='p-conn__disabled-hint'>{disabledSectionExpanded ? 'Hide' : 'Show'}</span>
																						</button>
																						{disabledSectionExpanded ?
																							<div className='p-conn__disabled-body'>{finraSecDisabledLinks.map(renderConnectedLinkRow)}</div>
																						:	null}
																					</div>
																				:	null}

																				{sectioned.node}
																				{renderPreviousConnectedFold()}
																			</div>
																		);
																	})()
																}

																<form onSubmit={(e) => void handleAddConnection(e)} className='p-emp-form'>
																	<div className='p-conn__search-wrap p-emp-form__org'>
																		<input
																			required
																			value={connPeer ? connPeer.name : connSearch}
																			onChange={(e) => {
																				setConnPeer(null);
																				setConnSearch(e.target.value);
																				setConnSearchOpen(true);
																			}}
																			onFocus={() => {
																				if (connHits.length > 0) setConnSearchOpen(true);
																			}}
																			placeholder='Search existing profile *'
																			className='p-input p-input--compact p-conn__search-input'
																			autoComplete='off'
																		/>
																		{connSearchOpen && !connPeer && connHits.length > 0 ?
																			<ul className='p-conn__search-hits'>
																				{connHits.map((hit) => (
																					<li key={hit.id}>
																						<button
																							type='button'
																							onClick={() => {
																								setConnPeer(hit);
																								setConnSearch(hit.name);
																								setConnHits([]);
																								setConnSearchOpen(false);
																								if (
																									hit.profileType === 'person' &&
																									(detail.profile.profileType === 'firm' ||
																										detail.profile.profileType === 'government' ||
																										detail.profile.profileType === 'nonprofit' ||
																										detail.profile.profileType === 'education' ||
																										detail.profile.profileType === 'medical_hospital')
																								) {
																									setConnRelation('employed_by');
																								}
																							}}
																							className='p-conn__search-btn'>
																							<span className='p-conn__search-name'>{hit.name}</span>
																							<span className={`p-badge ${TYPE_META[hit.profileType].badge}`}>{TYPE_META[hit.profileType].label}</span>
																						</button>
																					</li>
																				))}
																			</ul>
																		:	null}
																		{connPeer ?
																			<p className='p-conn__search-selected'>
																				Selected: {connPeer.name}{' '}
																				<span className={`p-badge ${TYPE_META[connPeer.profileType].badge}`}>{TYPE_META[connPeer.profileType].label}</span>{' '}
																				<button
																					type='button'
																					className='p-conn__clear-btn'
																					onClick={() => {
																						setConnPeer(null);
																						setConnSearch('');
																					}}>
																					Clear
																				</button>
																			</p>
																		:	null}
																	</div>
																	<select
																		value={connRelation}
																		onChange={(e) => setConnRelation(e.target.value as ProfileRelationType)}
																		className='p-input p-input--compact p-section-card__select-surface'>
																		{CONNECTED_ADD_RELATIONS.map((rel) => (
																			<option key={rel} value={rel}>
																				{rel.replace(/_/g, ' ')}
																			</option>
																		))}
																	</select>
																	<input
																		value={connRole}
																		onChange={(e) => setConnRole(e.target.value)}
																		placeholder='Role / title'
																		className='p-input p-input--compact p-section-card__select-surface'
																	/>
																	<div className='p-emp-form__dates'>
																		<input
																			value={connStart}
																			onChange={(e) => setConnStart(e.target.value)}
																			onBlur={() => setConnStart((v) => formatDateDraftOnBlur(v))}
																			placeholder={DATE_INPUT_PLACEHOLDER}
																			title={DATE_INPUT_TITLE}
																			className='p-input p-input--compact p-emp-form__date-input'
																		/>
																		<input
																			value={connEnd}
																			onChange={(e) => setConnEnd(e.target.value)}
																			onBlur={() => setConnEnd((v) => formatDateDraftOnBlur(v))}
																			placeholder={DATE_INPUT_PLACEHOLDER}
																			title={DATE_INPUT_TITLE}
																			className='p-input p-input--compact p-emp-form__date-input'
																		/>
																	</div>
																	<input
																		value={connNote}
																		onChange={(e) => setConnNote(e.target.value)}
																		placeholder='Note (optional)'
																		className='p-input p-input--compact p-section-card__select-surface p-conn__span-5'
																	/>
																	<div className='p-emp-form__submit-wrap p-conn__span-1'>
																		<button type='submit' disabled={savingConn || !connPeer} className='p-btn p-btn--primary'>
																			{savingConn ? 'Linking…' : '+ Add'}
																		</button>
																	</div>
																</form>

																{/* Same Building Complex & Nearby sections (always expanded when non-empty; hidden when empty) */}
																{(() => {
																	const sameBldgAll = nearbyData?.sameBuildingItems || [];
																	const nearListAll = nearbyData?.nearbyItems || [];
																	if (sameBldgAll.length === 0 && nearListAll.length === 0) return null;
																	const sameBldg =
																		nearbyShowFilter === 'unlinked' ? sameBldgAll.filter((x) => !x.alreadyConnected) : sameBldgAll;
																	const nearList =
																		nearbyShowFilter === 'unlinked' ? nearListAll.filter((x) => !x.alreadyConnected) : nearListAll;
																	const connectedNearbyCount =
																		sameBldgAll.filter((x) => x.alreadyConnected).length +
																		nearListAll.filter((x) => x.alreadyConnected).length;
																	const renderProximityRow = (item: NonNullable<typeof nearbyData>['nearbyItems'][number]) => {
																		const linkedDraft = item.linkId ? draftById.get(item.linkId) : undefined;
																		const markedRemove = Boolean(linkedDraft?.deleted);
																		const peerCurrent = isCurrentPersonOrFirm({
																			profileType: item.profileType,
																			status: (item.status as Profile['status']) || 'active',
																			startDate: item.startDate ?? null,
																			endDate: item.endDate ?? null,
																			summary: '',
																			metadata: {},
																		});
																		const typeBadgeClass =
																			peerCurrent ? CURRENT_ACTOR_BADGE
																			: item.profileType === 'firm' || item.profileType === 'person' || ORG_TYPES_DEFAULT_CURRENT.has(item.profileType) ? INACTIVE_FIRM_BADGE
																			: TYPE_META[item.profileType].badge;
																		const rowTone = peerCurrent ? 'p-prox__row--current' : 'p-prox__row--inactive';
																		return (
																			<div
																				key={item.profileId}
																				className={`p-prox__row ${rowTone} ${markedRemove ? 'p-conn__card--removed' : ''}`.trim()}>
																				<div className={`p-prox__main ${markedRemove ? 'p-conn__main--removed' : ''}`.trim()}>
																					<div className='p-emp-row__main'>
																						<button type='button' onClick={() => jumpToProfile(item.slug || item.profileId)} className='p-emp-row__link'>
																							{item.name}
																						</button>
																						<CountryFlags codes={item.countryCodes} size='sm' />
																						<span className={`p-badge ${typeBadgeClass}`}>{TYPE_META[item.profileType].label}</span>
																						<span
																							className={`p-badge ${
																								item.proximity === 'same_building' ? 'p-prox__pill--same'
																								: item.proximity === 'linked_nearby' || item.proximity === 'same_street' || item.proximity === 'nearby_coords' ?
																									'p-prox__pill--near'
																								:	'p-prox__pill--other'
																							}`}>
																							{item.proximityLabel}
																						</span>
																						{item.linkRoleLabel ?
																							<span className='p-conn__role'>({item.linkRoleLabel})</span>
																						:	null}
																					</div>
																					{item.address ?
																						<div className='p-prox__addr'>📍 {item.address}</div>
																					:	null}
																				</div>
																				{profileEditing && item.linkId && linkedDraft ?
																					<button
																						type='button'
																						onClick={() => setConnLinkDrafts((rows) => rows.map((r) => (r.id === item.linkId ? { ...r, deleted: !markedRemove } : r)))}
																						className='p-btn p-btn--2xs p-btn--dismiss'>
																						{markedRemove ? 'Undo' : 'Remove'}
																					</button>
																				: item.alreadyConnected ?
																					<span className='p-badge p-badge--emerald'>Connected</span>
																				:	<button
																						type='button'
																						disabled={linkingNearbyId === item.profileId}
																						onClick={() => void handleQuickLinkNearby(item)}
																						className='p-btn p-btn--2xs'>
																						{linkingNearbyId === item.profileId ? 'Linking…' : '+ Link'}
																					</button>
																				}
																			</div>
																		);
																	};
																	return (
																		<div className='p-prox__wrap'>
																			<div className='p-prox__head p-prox__head--filters'>
																				<div className='p-conn__filter-tabs' title='Hide peers that already have a Connected Profiles edge'>
																					<button
																						type='button'
																						onClick={() => setNearbyShowFilter('unlinked')}
																						className={`p-conn__filter-btn ${nearbyShowFilter === 'unlinked' ? 'p-conn__filter-btn--active' : ''}`.trim()}>
																						Unlinked (
																						{(
																							sameBldgAll.filter((x) => !x.alreadyConnected).length +
																							nearListAll.filter((x) => !x.alreadyConnected).length
																						).toLocaleString()}
																						)
																					</button>
																					<button
																						type='button'
																						onClick={() => setNearbyShowFilter('all')}
																						className={`p-conn__filter-btn ${nearbyShowFilter === 'all' ? 'p-conn__filter-btn--active' : ''}`.trim()}>
																						All nearby ({(sameBldgAll.length + nearListAll.length).toLocaleString()}
																						{connectedNearbyCount > 0 ? ` · ${connectedNearbyCount} connected` : ''})
																					</button>
																				</div>
																				<span className='p-prox__sub'>
																					{nearbyShowFilter === 'unlinked' ?
																						'Default: peers without an existing edge · + Link stays useful'
																					:	'Includes already-connected neighbors (Connected badge)'}
																				</span>
																			</div>
																			{sameBldg.length > 0 ?
																				<div>
																					<div className='p-prox__head'>
																						<h4 className='p-section-card__title p-section-card__title--inline'>
																							Same Building Complex ({sameBldg.length.toLocaleString()}
																							{nearbyShowFilter === 'unlinked' && sameBldgAll.length !== sameBldg.length ?
																								` of ${sameBldgAll.length.toLocaleString()}`
																							:	''}
																							)
																						</h4>
																						<span className='p-prox__sub'>Closest first</span>
																					</div>
																					<div className='p-emp-group__list'>{sameBldg.map(renderProximityRow)}</div>
																				</div>
																			:	null}

																			{nearList.length > 0 ?
																				<div className={sameBldg.length > 0 || sameBldgAll.length > 0 ? 'p-prox__section--bordered' : undefined}>
																					<div className='p-prox__head'>
																						<h4 className='p-section-card__title p-section-card__title--inline'>
																							Nearby ({nearList.length.toLocaleString()}
																							{nearbyShowFilter === 'unlinked' && nearListAll.length !== nearList.length ?
																								` of ${nearListAll.length.toLocaleString()}`
																							:	''}
																							)
																						</h4>
																						<span className='p-prox__sub'>Closest first · street, corridor, ZIP &amp; distance</span>
																					</div>
																					<div className='p-emp-group__list'>{nearList.map(renderProximityRow)}</div>
																				</div>
																			:	null}
																			{sameBldg.length === 0 && nearList.length === 0 ?
																				<p className='p-muted-note'>
																					{nearbyShowFilter === 'unlinked' && connectedNearbyCount > 0 ?
																						`All ${connectedNearbyCount.toLocaleString()} nearby peers are already connected — switch to All nearby to review them.`
																					:	'No nearby profiles in this filter.'}
																				</p>
																			:	null}
																		</div>
																	);
																})()}
															</div>
														</div>
													);
												})()}
											</div>
										:	null}

										{/* TAB 2: Timeline (year sections) */}
										{profileTab === 'timeline' ?
											<div className='p-overview-stack'>
												{loadingTimeline && timelineTabExtraEntries.length === 0 ?
													<p className='p-muted-note'>Loading timeline…</p>
												: timeline || timelineTabExtraEntries.length > 0 ?
													<>
														{loadingTimeline ?
															<p className='p-muted-note'>Loading full timeline… showing linked events, regions, structures, and PERSON BRIDGE tenures meanwhile.</p>
														:	null}
														{(() => {
																// Never render another profile's cached timeline (route-change leak).
																const timelineForDetail =
																	timeline && detail?.profile?.id && timeline.profile?.id === detail.profile.id ?
																		timeline
																	:	null;
																const baseEntries = timelineForDetail?.entries || [];
																const seenPeerKeys = new Set<string>();
																for (const e of baseEntries) {
																	const titleKey = `${e.eventDate || ''}|${String(e.title || '')
																		.toLowerCase()
																		.replace(/[^a-z0-9]+/g, ' ')
																		.trim()
																		.slice(0, 80)}`;
																	seenPeerKeys.add(titleKey);
																	if (e.linkedProfileId) seenPeerKeys.add(`peer:${e.linkedProfileId}|${e.eventDate || ''}`);
																	if (e.originProfileId && e.originProfileId !== detail?.profile?.id) {
																		seenPeerKeys.add(`peer:${e.originProfileId}|${e.eventDate || ''}`);
																	}
																}
																const peerExtras: TimelineEntry[] = [];
																for (const e of timelineTabExtraEntries) {
																	const titleKey = `${e.eventDate || ''}|${String(e.title || '')
																		.toLowerCase()
																		.replace(/[^a-z0-9]+/g, ' ')
																		.trim()
																		.slice(0, 80)}`;
																	const peerKey = e.linkedProfileId ? `peer:${e.linkedProfileId}|${e.eventDate || ''}` : titleKey;
																	if (seenPeerKeys.has(titleKey) || seenPeerKeys.has(peerKey)) continue;
																	seenPeerKeys.add(titleKey);
																	seenPeerKeys.add(peerKey);
																	peerExtras.push(e);
																}
																const displayEntries =
																	peerExtras.length > 0 ?
																		[...baseEntries, ...peerExtras].sort((a, b) => {
																			const da = a.eventDate || '';
																			const db = b.eventDate || '';
																			if (da && !db) return -1;
																			if (!da && db) return 1;
																			if (da !== db) return db.localeCompare(da);
																			return String(a.title || '').localeCompare(String(b.title || ''));
																		})
																	:	baseEntries;
																if (displayEntries.length === 0) {
																	return (
																		<p className='p-muted-note'>No timeline entries yet. Add one below or link dated historic events to this profile.</p>
																	);
																}
																const sourceDate = detail?.profile?.startDate || null;
																const profileName = String(detail?.profile?.name || '').trim();
																const normTitle = (s: string) =>
																	s
																		.toLowerCase()
																		.replace(/[^a-z0-9]+/g, ' ')
																		.trim();
																const profileNorm = normTitle(profileName);
																const titleMatchesProfile = (title: string) => {
																	if (!profileNorm) return false;
																	const t = normTitle(title);
																	if (!t) return false;
																	return t === profileNorm || t.startsWith(profileNorm) || profileNorm.startsWith(t) || t.includes(profileNorm);
																};
																const matchCount = profileNorm ? displayEntries.filter((e) => titleMatchesProfile(e.title || '')).length : 0;
																const highlightCurrent = displayEntries.length > 1 && matchCount > 0 && matchCount < displayEntries.length;
																const isCurrentArticle = (title: string) => Boolean(highlightCurrent && titleMatchesProfile(title));
																const renderPlainYearSections = (entryList: typeof displayEntries, prefix = '') => {
																	const byYear = new Map<string, typeof displayEntries>();
																	for (const entry of entryList) {
																		const resolved = resolveSummaryTimelineDate(entry.eventDate, sourceDate);
																		const y =
																			resolved && /^\d{4}/.test(resolved) ? resolved.slice(0, 4)
																			: resolved && /\b((?:1[6-9]|20)\d{2})\b/.test(resolved) ? (resolved.match(/\b((?:1[6-9]|20)\d{2})\b/) || [])[1]
																			: 'Undated';
																		const list = byYear.get(y) || [];
																		list.push({ ...entry, eventDate: resolved === 'Undated' ? entry.eventDate : resolved });
																		byYear.set(y, list);
																	}
																	const years = [...byYear.keys()].sort((a, b) => {
																		if (a === 'Undated') return 1;
																		if (b === 'Undated') return -1;
																		return b.localeCompare(a);
																	});
																	return (
																		<div className='p-tl-stack'>
																			{years.map((year) => {
																				const yearEntries = [...(byYear.get(year) || [])].sort((a, b) => {
																					const da = resolveSummaryTimelineDate(a.eventDate, sourceDate);
																					const db = resolveSummaryTimelineDate(b.eventDate, sourceDate);
																					return summaryYearSortKey(db) - summaryYearSortKey(da);
																				});
																				const dateGroups: Array<{
																					key: string;
																					label: string | null;
																					entries: typeof yearEntries;
																				}> = [];
																				const dateIndex = new Map<string, number>();
																				for (const entry of yearEntries) {
																					const spanBounds = parseTimelineEntryBounds(entry);
																					const resolved = resolveSummaryTimelineDate(entry.eventDate, sourceDate);
																					const key = spanBounds?.isRange ? `range:${formatTimelineSpanHeaderLabel(entry)}` : summaryTimelineDateKey(resolved);
																					const existing = dateIndex.get(key);
																					if (existing != null) {
																						dateGroups[existing].entries.push(entry);
																						continue;
																					}
																					dateIndex.set(key, dateGroups.length);
																					dateGroups.push({
																						key,
																						label: spanBounds?.isRange ? formatTimelineSpanHeaderLabel(entry) : summaryTimelineDateLabelInYear(resolved, year),
																						entries: [entry],
																					});
																				}
																				return (
																					<section key={`${prefix}${year}`} className='p-summary-year-sec'>
																						<div className='p-tl-year-head'>
																							{year !== 'Undated' ?
																								<h3 className='p-tl-year-title'>{year}</h3>
																							:	null}
																							<span className='p-summary-year-count'>
																								{yearEntries.length} {yearEntries.length === 1 ? 'entry' : 'entries'}
																								{year !== 'Undated' && dateGroups.length !== yearEntries.length ?
																									` · ${dateGroups.length} dates`
																								:	''}
																							</span>
																						</div>
																						<div className='p-tl-rail'>
																							{dateGroups.map((group) => {
																								const geos = group.entries
																									.map((e) => e.geoLabel)
																									.filter(Boolean)
																									.filter((g, i, arr) => arr.indexOf(g) === i);
																								const urls = group.entries
																									.map((e) => e.sourceUrl)
																									.filter(Boolean)
																									.filter((u, i, arr) => arr.indexOf(u) === i);
																								const multiEntryGroup = group.entries.length > 1;
																								const dateLabel =
																									group.label && group.label !== 'Undated' ? group.label : null;
																								const showMeta =
																									Boolean(dateLabel) || (!multiEntryGroup && (geos.length > 0 || urls.length > 0));
																								return (
																									<article key={`${prefix}${year}-${group.key}`} className='p-summary-rail__item'>
																										<span aria-hidden className='p-tl-dot' />
																										{showMeta ?
																											<div className='p-summary-rail__meta'>
																												{dateLabel ?
																													<span className='p-summary-rail__date'>{dateLabel}</span>
																												:	null}
																												{!multiEntryGroup ?
																													geos.map((geo) => (
																														<span key={String(geo)} className='p-tl-geo'>
																															📍 {geo}
																														</span>
																													))
																												:	null}
																												{SHOW_PROFILE_SOURCE_LINKS && !multiEntryGroup ?
																													urls.map((url) => (
																														<a key={String(url)} href={String(url)} target='_blank' rel='noreferrer' className='p-tl-src'>
																															Source ↗
																														</a>
																													))
																												:	null}
																											</div>
																										:	null}
																										<div className={multiEntryGroup ? 'p-tl-entries--multi' : 'p-tl-entries'}>
																											{group.entries.map((entry) => renderPointCard(entry, multiEntryGroup))}
																										</div>
																									</article>
																								);
																							})}
																						</div>
																					</section>
																				);
																			})}
																		</div>
																	);
																};

																const renderTimelineSpanCard = (chapter: RangeSpanChapter<(typeof displayEntries)[number]>, key: string, depth = 0): ReactNode => {
																	const spanLabel = formatTimelineSpanHeaderLabel(chapter.span);
																	const duration = formatRangeSpanDuration(chapter.bounds);
																	const innerItems: Array<
																		| { kind: 'child'; sortKey: number; chapter: RangeSpanChapter<(typeof displayEntries)[number]> }
																		| { kind: 'point'; sortKey: number; entry: (typeof displayEntries)[number] }
																	> = [
																		...chapter.children.map((child) => ({
																			kind: 'child' as const,
																			sortKey: child.sortKey,
																			chapter: child,
																		})),
																		...chapter.nested.map((n) => ({
																			kind: 'point' as const,
																			sortKey: n.sortKey,
																			entry: n.item,
																		})),
																	].sort((a, b) => {
																		if (a.sortKey !== b.sortKey) return b.sortKey - a.sortKey;
																		if (a.kind !== b.kind) return a.kind === 'child' ? -1 : 1;
																		return 0;
																	});

																	type InnerNode =
																		| { kind: 'child'; chapter: RangeSpanChapter<(typeof displayEntries)[number]> }
																		| {
																				kind: 'dateGroup';
																				dateKey: string;
																				label: string;
																				entries: Array<(typeof displayEntries)[number]>;
																		  };
																	const groupedInner: InnerNode[] = [];
																	for (const item of innerItems) {
																		if (item.kind === 'child') {
																			groupedInner.push({ kind: 'child', chapter: item.chapter });
																			continue;
																		}
																		const resolved = resolveSummaryTimelineDate(item.entry.eventDate, sourceDate);
																		const dateKey = summaryTimelineDateKey(resolved);
																		const prev = groupedInner[groupedInner.length - 1];
																		if (prev && prev.kind === 'dateGroup' && prev.dateKey === dateKey) {
																			prev.entries.push(item.entry);
																		} else {
																			groupedInner.push({
																				kind: 'dateGroup',
																				dateKey,
																				label: summaryTimelineDateLabel(resolved),
																				entries: [item.entry],
																			});
																		}
																	}

																	return (
																		<section key={key} className={`p-tl-span ${depth > 0 ? 'p-tl-span--nested' : ''}`.trim()}>
																			<header className='p-tl-span__head'>
																				<div className='p-tl-span__head-row'>
																					<div className='p-tl-span__head-left'>
																						<span className='p-tl-span__label'>{spanLabel}</span>
																						{duration ?
																							<span className='p-tl-span__meta'>{duration}</span>
																						:	null}
																						{chapter.span.geoLabel ?
																							<span className='p-tl-span__meta'>📍 {chapter.span.geoLabel}</span>
																						:	null}
																						{SHOW_PROFILE_SOURCE_LINKS && chapter.span.sourceUrl ?
																							<a href={String(chapter.span.sourceUrl)} target='_blank' rel='noreferrer' className='p-tl-src p-tl-src--xs'>
																								Source ↗
																							</a>
																						:	null}
																					</div>
																					<span className='p-tl-span__count'>
																						{chapter.totalNestedCount} {chapter.totalNestedCount === 1 ? 'milestone' : 'milestones'}
																					</span>
																				</div>
																				{renderPointCard(chapter.span)}
																			</header>
																			<div className='p-summary-span__rail'>
																				{groupedInner.map((node, ni) => {
																					if (node.kind === 'child') {
																						return (
																							<div key={`${key}-child-${ni}`} className='p-summary-span__child'>
																								{renderTimelineSpanCard(node.chapter, `${key}-c-${ni}`, depth + 1)}
																							</div>
																						);
																					}
																					const geos = node.entries
																						.map((e) => e.geoLabel)
																						.filter(Boolean)
																						.filter((g, i, arr) => arr.indexOf(g) === i);
																					const urls = node.entries
																						.map((e) => e.sourceUrl)
																						.filter(Boolean)
																						.filter((u, i, arr) => arr.indexOf(u) === i);
																					return (
																						<article key={`${key}-pt-${node.dateKey}-${ni}`} className='p-summary-rail__item'>
																							<span aria-hidden className='p-tl-dot' />
																							<div className='p-summary-rail__meta'>
																								<span className='p-tl-span__date'>{node.label}</span>
																								{node.entries.length <= 1 ?
																									geos.map((geo) => (
																										<span key={String(geo)} className='p-tl-geo'>
																											📍 {geo}
																										</span>
																									))
																								:	null}
																								{SHOW_PROFILE_SOURCE_LINKS && node.entries.length <= 1 ?
																									urls.map((url) => (
																										<a key={String(url)} href={String(url)} target='_blank' rel='noreferrer' className='p-tl-src'>
																											Source ↗
																										</a>
																									))
																								:	null}
																							</div>
																							<div className={node.entries.length > 1 ? 'p-tl-entries--multi' : 'p-tl-entries'}>
																								{node.entries.map((entry) => renderPointCard(entry, node.entries.length > 1))}
																							</div>
																						</article>
																					);
																				})}
																			</div>
																		</section>
																	);
																};

																const renderYearSections = (entryList: typeof displayEntries) => {
																	const { stream, hasActiveSpans } = nestTimelineItemsIntoRangeSpans(
																		entryList,
																		(e) => parseTimelineEntryBounds(e),
																		(e) => summaryYearSortKey(resolveSummaryTimelineDate(e.eventDate, sourceDate)),
																	);
																	if (!hasActiveSpans) {
																		return renderPlainYearSections(entryList);
																	}
																	const nodes: ReactNode[] = [];
																	let pending: typeof displayEntries = [];
																	const flushPending = (key: string) => {
																		if (!pending.length) return;
																		nodes.push(<div key={key}>{renderPlainYearSections(pending, `${key}-`)}</div>);
																		pending = [];
																	};
																	stream.forEach((item, idx) => {
																		if (item.kind === 'point') {
																			pending.push(item.item);
																			return;
																		}
																		flushPending(`tl-pts-before-${idx}`);
																		nodes.push(renderTimelineSpanCard(item.chapter, `tl-span-${idx}`));
																	});
																	flushPending('tl-pts-tail');
																	return <div className='p-tl-stack'>{nodes}</div>;
																};

																const renderPointCard = (entry: (typeof displayEntries)[number], showInlineMeta = false) => {
																	const isLandDeedEntry = String(entry.angle || '').toLowerCase() === 'land_records';
																	// OKCR / PublicSearch land_records often use knowledge-sqlite corpus; do not
																	// run Research Drive OCR digest formatting on them (it flattens Grantor/Legal
																	// into one non-clickable summary line).
																	const display =
																		isLandDeedEntry ?
																			{
																				title: String(entry.title || '').trim(),
																				summary: String(entry.summary || '').trim(),
																				isResearchDrive: false,
																			}
																		:	formatResearchDriveTimelineEntry({
																				title: entry.title,
																				summary: entry.summary,
																				sourceCorpus: entry.sourceCorpus,
																			});
																	const displayTitle = scrubTimelineEntryText(
																		formatLandDeedDisplayTitle(entry, display.title || entry.title || ''),
																	);
																	const displaySummary = display.summary || '';
																	const current = isCurrentArticle(displayTitle) || isCurrentArticle(entry.title || '');
																	const jumpKey =
																		entry.linkedProfileSlug ||
																		entry.linkedProfileId ||
																		(entry.originProfileId && entry.originProfileId !== detail?.profile?.id && (entry.originProfileSlug || entry.originProfileId) ?
																			entry.originProfileSlug || entry.originProfileId
																		:	null);
																	const canJump = Boolean(jumpKey) && jumpKey !== detail?.profile?.id && jumpKey !== detail?.profile?.slug;
																	const focusMatch =
																		Boolean(timelineFocusTitle) &&
																		(normTitle(displayTitle) === normTitle(timelineFocusTitle || '') || normTitle(entry.title || '') === normTitle(timelineFocusTitle || ''));
																	const empMetaKind = String(entry.metadata?.kind || '');
																	const isEmpSpan =
																		empMetaKind === 'employment_span' ||
																		(entry.entryKind === 'employment' &&
																			Boolean(entry.endDate) &&
																			empMetaKind !== 'employment_start' &&
																			empMetaKind !== 'employment_end' &&
																			empMetaKind !== 'employment_current');
																	const highlightEntry = isHighlightableTimelineEntry(entry, displayTitle, displaySummary);
																	const isMatchedDeedOrFirm =
																		highlightEntry && (entry.angle === 'land_records' || textMatchesActiveProfile(`${displayTitle} ${displaySummary}`, profileHighlightMatcher));
																	const summaryPinned = Boolean(entry.metadata?.summaryPinned);
																	const matchedPeerName =
																		typeof entry.metadata?.matchedProfileName === 'string' ? String(entry.metadata.matchedProfileName) : null;
																	const canPinToSummary =
																		Boolean(entry.id) &&
																		!entry.originProfileId &&
																		(entry.angle === 'land_records' ||
																			entry.entryKind === 'filing' ||
																			entry.entryKind === 'observation' ||
																			entry.entryKind === 'event');
																	const isLandDeedCard =
																		String(entry.angle || '').toLowerCase() === 'land_records' ||
																		isStructuredRecordText(`${displayTitle} ${displaySummary}`);
																	const landDeedInstrument =
																		String((entry.metadata as { instrument?: string } | null)?.instrument || '')
																			.trim()
																			.toUpperCase() ||
																		`${displayTitle} ${displaySummary}`.match(/\b(I-\d{4}-\d+)\b/i)?.[1]?.toUpperCase() ||
																		`${displayTitle} ${displaySummary}`.match(
																			/\b(?:DEED OF TRUST|RELEASE(?: OF LIEN)?|ASSIGNMENT(?: OF LIEN)?|WARRANTY DEED|SPECIAL WARRANTY DEED|QUITCLAIM|TRUSTEE DEED|ABSTRACT OF JUDGMENT|FINANCING STATEMENT|MTG|QCD|WD|ASSGMENT|ASSIGNMENT)\s+(\d{8,14})\b/i,
																		)?.[1] ||
																		null;
																	// Option 1 compact header for land deeds (County, ST · Type · ID).
																	const landDeedCardTitle =
																		isLandDeedCard ?
																			formatDeedCompactHeaderClient({
																				state:
																					deedStateFromEntry({
																						title: displayTitle,
																						summary: displaySummary,
																						geoLabel: entry.geoLabel,
																						sourceCorpus: entry.sourceCorpus,
																						metadata: entry.metadata as Record<string, unknown> | null,
																					}) ||
																					(landDeedInstrument && /\bI-\d{4}-\d+\b/i.test(landDeedInstrument) ?
																						'Oklahoma'
																					:	null),
																				county:
																					String((entry.metadata as { county?: string } | null)?.county || '')
																						.replace(/,\s*[A-Za-z]{2}$/i, '')
																						.trim() ||
																					(displayTitle.match(/([^·:]+\sCounty)\b/i)?.[1] || '').trim() ||
																					null,
																				docType:
																					extractLandDeedDocType(
																						String(
																							(entry.metadata as { docType?: string; instrumentType?: string } | null)
																								?.docType ||
																								(entry.metadata as { instrumentType?: string } | null)?.instrumentType ||
																								'',
																						),
																						displayTitle,
																						displaySummary,
																					),
																				instrument: landDeedInstrument,
																				fallbackTitle: displayTitle,
																			}) || displayTitle
																		:	displayTitle;
																	return (
																		<div
																			key={entry.id}
																			data-timeline-focus={focusMatch ? '1' : undefined}
																			className={[
																				'p-tl-point',
																				isLandDeedCard ? 'p-summary-tl-deed' : '',
																				focusMatch ? 'p-tl-point--focus'
																				: current ? 'p-tl-point--current'
																				: isEmpSpan ? 'p-tl-point--emp'
																				: summaryPinned ? 'p-tl-point--summary-pinned'
																				: isMatchedDeedOrFirm ? 'p-tl-point--matched'
																				: '',
																			]
																				.filter(Boolean)
																				.join(' ')}>
																			<div className='p-tl-point__head'>
																				{canJump && jumpKey ?
																					<button
																						type='button'
																						onClick={() =>
																							jumpToProfile(String(jumpKey), {
																								tab: 'timeline',
																								focusTimelineTitle: displayTitle,
																								label: entry.linkedProfileName || entry.originProfileSlug || null,
																							})
																						}
																						title={entry.linkedProfileName ? `Open profile: ${entry.linkedProfileName}` : 'Open related event profile'}
																						className='p-tl-point__title-btn'>
																						{highlightEntry ?
																							<HighlightProfileText text={landDeedCardTitle} />
																						:	landDeedCardTitle}
																					</button>
																				:	<div className='p-tl-point__title'>
																						{highlightEntry ?
																							<HighlightProfileText text={landDeedCardTitle} />
																						:	landDeedCardTitle}
																					</div>
																				}
																				{entry.entryKind === 'employment' ?
																					<span className='p-tl-point__tag p-tl-point__tag--emp'>Employment</span>
																				: isLandDeedCard ?
																					null
																				: entry.entryKind === 'filing' ?
																					<span className='p-tl-point__tag p-tl-point__tag--filing'>Disclosure</span>
																				: entry.entryKind === 'milestone' ?
																					<span className='p-tl-point__tag p-tl-point__tag--milestone'>Milestone</span>
																				:	null}
																				{display.isResearchDrive ?
																					<span className='p-tl-point__tag p-tl-point__tag--rd'>Research Drive</span>
																				:	null}
																				{summaryPinned ?
																					<span
																						className='p-tl-point__pill p-tl-point__pill--summary-pin'
																						title={matchedPeerName ? `Matched ${matchedPeerName}` : 'In overview Timeline'}>
																						In summary{matchedPeerName ? ` · ${matchedPeerName}` : ''}
																					</span>
																				:	null}
																				{focusMatch ?
																					<span className='p-tl-point__pill p-tl-point__pill--focus'>Jumped here</span>
																				: current ?
																					<span className='p-tl-point__pill p-tl-point__pill--current'>This event</span>
																				:	null}
																				{canPinToSummary ?
																					<button
																						type='button'
																						className='p-tl-point__pin-btn'
																						title={
																							summaryPinned ?
																								'Remove this filing from the overview Summary Timeline'
																							:	'Add this filing to the overview Summary Timeline'
																						}
																						onClick={() => void handlePinTimelineToSummary(entry.id, summaryPinned)}>
																						{summaryPinned ? 'Unpin from summary' : 'Add to summary'}
																					</button>
																				:	null}
																				{showInlineMeta && entry.geoLabel ?
																					<span className='p-tl-span__meta'>📍 {entry.geoLabel}</span>
																				:	null}
																				{SHOW_PROFILE_SOURCE_LINKS && showInlineMeta && entry.sourceUrl ?
																					<a href={String(entry.sourceUrl)} target='_blank' rel='noreferrer' className='p-tl-src p-tl-src--xs'>
																						Source ↗
																					</a>
																				:	null}
																			</div>
																			{(() => {
																				if (!isLandDeedCard) {
																					return displaySummary && displaySummary !== displayTitle ?
																							<p className='p-tl-point__summary'>
																								{highlightEntry ?
																									<HighlightProfileText
																										text={
																											displaySummary.length > 900 ?
																												`${displaySummary.slice(0, 900).trim()}…`
																											:	displaySummary
																										}
																									/>
																								: displaySummary.length > 900 ?
																									`${displaySummary.slice(0, 900).trim()}…`
																								:	displaySummary}
																							</p>
																						:	null;
																				}
																				// Match Overview deed cards: parties summary + clickable Legal/Survey parcels.
																				// Prefer metadata.legal when present; else parse Legal:/Survey: / Location: Sec… from summary.
																				const metaLegal = normalizeDeedLegalDescription(
																					String((entry.metadata as { legal?: string } | null)?.legal || ''),
																				);
																				const metaLegalKind = String(
																					(entry.metadata as { legalKind?: string; legal_kind?: string } | null)
																						?.legalKind ||
																						(entry.metadata as { legal_kind?: string } | null)?.legal_kind ||
																						'',
																				);
																				const summaryBlob = String(displaySummary || '');
																				const legalLabelMatch = summaryBlob.match(
																					/\b(Legal|Survey):\s*(.+?)(?:\s*(?:[-–—·•]\s*)?(?:Filing fees:|Book:|Pages?:|Mortgage|Consideration|Images:)|$)/i,
																				);
																				const legalFromLabel =
																					legalLabelMatch?.[2]?.replace(/\s+/g, ' ').trim() || '';
																				const deedLegalLabel: 'Survey' | 'Legal' =
																					metaLegalKind === 'tx_survey' ||
																					/^survey$/i.test(legalLabelMatch?.[1] || '') ||
																					(/\bSURVEY\b/i.test(metaLegal || legalFromLabel) &&
																						!/\b(?:LOT|BLOCK|L\d+|B\d+)\b/i.test(metaLegal || legalFromLabel))
																						? 'Survey'
																						: 'Legal';
																				// OCC / school-land well pins often store PLSS as "Location: Sec 16 T23N R12W".
																				const legalFromLocation =
																					summaryBlob
																						.match(
																							/\bLocation:\s*((?:N[ECW]?\/?4|S[ECW]?\/?4|E\/?2|W\/?2|NE|NW|SE|SW)?\s*Sec(?:tion)?\s+\d{1,2}\s+T\d{1,3}[NS]\s+R\d{1,3}[EW](?:\s*,?\s*IM)?)/i,
																						)?.[1]
																						?.replace(/\s+/g, ' ')
																						.trim() ||
																					summaryBlob
																						.match(/\b(S(?:ection)?\s*\d{1,2}\s+T\d{1,3}[NS]\s+R\d{1,3}[EW](?:\s+IM)?)\b/i)?.[1]
																						?.replace(/\s+/g, ' ')
																						.trim() ||
																					'';
												const legalCandidate = metaLegal || legalFromLabel || legalFromLocation || '';
												const legalRefs = extractDeedIndexRefs(legalCandidate);
												const legalIndexBit = formatDeedIndexRefsBit(legalRefs) || '';
												const legalRaw =
													normalizeDeedLegalDescription(
														legalRefs.remainder ||
															(!legalRefs.pairs.length
																? legalCandidate
																: ''),
													) || '';
												const extractedBase = extractDeedPartiesFromSummary(displaySummary || '');
												const extracted = {
													...extractedBase,
													bookPages: extractedBase.bookPages || legalIndexBit || null,
												};
																				// Never leave "Legal: S30…" inside the parties line — that text is
																				// highlight-only and looks clickable but does not open Maps.
																				const partySummary = extracted.parties
																					? formatDeedPartiesDisplay(
																							extracted.parties
																								.replace(/\s*(?:[-–—·•]\s*)?(?:Legal|Survey)\s*:.*$/i, '')
																								.replace(/\s*(?:[-–—·•]\s*)?(?:Filing fees|Mortgage|Consideration|Images?)\s*:.*$/i, '')
																								.trim(),
																						)
																					: null;
																				const metaParcelLabels = parcelLabelsFromDeedMetadata(
																					(entry.metadata as Record<string, unknown> | null) || null,
																				);
																				const parcels =
																					metaParcelLabels.length ? metaParcelLabels
																				: legalRaw ? splitDeedLegalParcels(legalRaw)
																				: [];
																				const deedState =
																					deedStateFromEntry({
																						title: displayTitle,
																						summary: displaySummary,
																						geoLabel: entry.geoLabel,
																						sourceCorpus: entry.sourceCorpus,
																						metadata: entry.metadata as Record<string, unknown> | null,
																					}) ||
																					(landDeedInstrument && /\bI-\d{4}-\d+\b/i.test(landDeedInstrument) ?
																						'Oklahoma'
																					:	null) ||
																					null;
																				const deedCounty =
																					String((entry.metadata as { county?: string } | null)?.county || '')
																						.replace(/,\s*[A-Za-z]{2}$/i, '')
																						.trim() ||
																					(displayTitle.match(/([^·:]+\sCounty)\b/i)?.[1] || '').trim() ||
																					null;
																				return (
																					<>
																						{partySummary && partySummary !== displayTitle && partySummary !== landDeedCardTitle ?
																							<p className='p-tl-point__summary'>
																								<SummaryMarkdown
																							text={
																								partySummary.length > 500 ?
																									`${partySummary.slice(0, 500).trim()}…`
																								:	partySummary
																							}
																							inline
																						/>
																							</p>
																						: !partySummary && displaySummary && displaySummary !== displayTitle && !parcels.length ?
																							<p className='p-tl-point__summary'>
																								{highlightEntry ?
																									<HighlightProfileText
																										text={
																											displaySummary.length > 500 ?
																												`${displaySummary.slice(0, 500).trim()}…`
																											:	displaySummary
																										}
																									/>
																								: displaySummary.length > 500 ?
																									`${displaySummary.slice(0, 500).trim()}…`
																								:	displaySummary}
																							</p>
																						:	null}
																						{parcels.length ?
																							<p className='p-tl-point__summary p-summary-tl-deed__legal'>
																								<span className='p-summary-tl-deed__legal-label'>{deedLegalLabel}</span>{' '}
																								{parcels.map((parcel, i) => {
																									const mapState =
																										deedState ||
																										inferDeedStateFromCountyInstrument({
																											county: deedCounty,
																											blob: `${displayTitle} ${parcel}`,
																										}) ||
																										'';
																									const mapQuery =
																										landLegalMapsQueryClient(parcel, deedCounty, mapState || null) ||
																										`${parcel}${deedCounty ? `, ${deedCounty}` : ''}${mapState ? `, ${mapState}` : ''}`;
																									const href = `https://www.google.com/maps?q=${encodeURIComponent(mapQuery)}&z=${GOOGLE_MAPS_DEFAULT_ZOOM}`;
																									return (
																										<span key={`${parcel}-${i}`}>
																											{i > 0 ?
																												<span className='p-summary-tl-deed__legal-sep'> · </span>
																											:	null}
																											<a
																												href={href}
																												target='_blank'
																												rel='noopener noreferrer'
																												title={`Google Maps: ${mapQuery}`}
																												className='p-summary-tl-deed__parcel'
																												onClick={(event) => {
																													if (
																														event.metaKey ||
																														event.ctrlKey ||
																														event.shiftKey ||
																														event.altKey ||
																														event.button !== 0
																													) {
																														return;
																													}
																													event.preventDefault();
																													event.stopPropagation();
																													openDeedParcelGoogleMapsPopup(mapQuery);
																												}}>
																												{parcel}
																											</a>
																										</span>
																									);
																								})}
																							</p>
																						: extracted.bookPages ?
																							<p className='p-tl-point__summary p-summary-tl-deed__legal'>
																								<span className='p-summary-tl-deed__legal-label'>Record</span>{' '}
																								<span className='p-summary-tl-deed__book'>{extracted.bookPages}</span>
																																									</p>
																						:	null}
																					</>
																				);
																			})()}
																			{isEmpSpan && entry.endDate ?
																				<p className='p-tl-point__through'>Through {entry.endDate}</p>
																			: isEmpSpan && entry.metadata?.isCurrent ?
																				<p className='p-tl-point__through'>Through Present</p>
																			:	null}
																		</div>
																	);
																};

																const useCareerChapters =
																	detail?.profile?.profileType === 'person' &&
																	displayEntries.some((e) => {
																		const k = String(e.metadata?.kind || '');
																		if (k === 'employment_span') return true;
																		if (k === 'employment_start' || k === 'employment_end' || k === 'employment_current')
																			return false;
																		return e.entryKind === 'employment' && Boolean(e.endDate);
																	});

																if (useCareerChapters) {
																	return (
																		<ProfileTimelineCareerView
																			entries={displayEntries}
																			renderPointEntry={(entry) => renderPointCard(entry)}
																			renderUnassignedYearSections={(list) => renderYearSections(list)}
																		/>
																	);
																}

																// One master Timeline: land_records / deeds interleave with corporate
																// milestones by eventDate (newest-first). No trailing Land Records footer.
																return renderYearSections(displayEntries);
															})()
														}

														{/* Add Manual Timeline Observation */}
														<form onSubmit={(e) => void handleAddObservation(e)} className='p-section-card'>
															<h4 className='p-obs-form__title'>+ Add Timeline Observation</h4>
															<div className='p-obs-form__grid'>
																<input
																	value={obsDate}
																	onChange={(e) => setObsDate(e.target.value)}
																	placeholder={DATE_INPUT_PLACEHOLDER}
																	title={DATE_INPUT_TITLE}
																	onBlur={(e) => {
																		const next = formatDateDraftOnBlur(e.target.value);
																		if (next !== e.target.value) setObsDate(next);
																	}}
																	className='p-input p-input--compact p-section-card__select-surface'
																/>
																<select
																	value={obsAngle}
																	onChange={(e) => setObsAngle(e.target.value)}
																	className='p-input p-input--compact p-section-card__select-surface'>
																	<option value='general'>General</option>
																	<option value='civilian_health'>Civilian Health</option>
																	<option value='defense_dod'>Defense / DoD</option>
																	<option value='law_enforcement'>Law Enforcement</option>
																	<option value='regulatory_finra'>Regulatory / FINRA</option>
																	<option value='land_records'>Land Records / Deeds</option>
																	<option value='academic_research'>Academic Research</option>
																	<option value='financial'>Financial</option>
																	<option value='geophysical'>Geophysical</option>
																	<option value='corporate'>Corporate</option>
																	<option value='policy'>Policy</option>
																</select>
																<input
																	value={obsGeo}
																	onChange={(e) => setObsGeo(e.target.value)}
																	placeholder='Location (e.g. Dallas, TX)'
																	className='p-input p-input--compact p-section-card__select-surface'
																/>
																<input
																	required
																	value={obsTitle}
																	onChange={(e) => setObsTitle(e.target.value)}
																	placeholder='Observation title *'
																	className='p-input p-input--compact p-section-card__select-surface p-field--span-2'
																/>
																<input
																	value={obsUrl}
																	onChange={(e) => setObsUrl(e.target.value)}
																	placeholder='Source URL (optional)'
																	className='p-input p-input--compact p-section-card__select-surface'
																/>
																<textarea
																	rows={2}
																	value={obsSummary}
																	onChange={(e) => setObsSummary(e.target.value)}
																	placeholder='Details / evidence / alternative angle notes…'
																	className='p-input p-input--compact p-section-card__select-surface p-field--span-3'
																/>
															</div>
															<div className='p-obs-form__actions'>
																<button type='submit' disabled={savingObs} className='p-btn p-btn--primary'>
																	{savingObs ? 'Saving…' : 'Add to Timeline'}
																</button>
															</div>
														</form>
													</>
												:	null}
											</div>
										:	null}

										{/* TAB 3: Profile Alignments */}
										{profileTab === 'alignments' ?
											<div className='p-align-list'>
												{detail.alignments.length === 0 ?
													<p className='p-muted-note'>
														No alignment candidates recorded for this profile yet. Try clicking <strong>Sync &amp; Align All Data</strong> to scan all corpora.
													</p>
												:	<>
														<p className='p-tab-align-note'>
															<strong>Accept</strong> marks a candidate as reviewed/valid; <strong>Dismiss</strong> rejects it. Name-only Research Drive hits stay as notes until
															you confirm addresses or other facts separately — Accept does not auto-merge document fields onto the dossier.
														</p>
														{detail.alignments.map((al) => {
															const peerId = al.leftProfileId === detail.profile.id ? al.rightProfileId : al.leftProfileId;
															const peerName = al.leftProfileId === detail.profile.id ? al.rightName : al.leftName;
															return (
																<div key={al.id} className='p-align-card'>
																	<div className='p-align-card__top'>
																		<div className='p-align-card__badges'>
																			<span className={`p-badge p-badge--upper ${CAUTION_BADGE[al.cautionTier]}`}>
																				{al.cautionTier.replace(/_/g, ' ')}
																			</span>
																			<span
																				className={`p-badge ${
																					al.alignmentKind === 'possible_match_name_only' ? 'p-badge--amber' : 'p-badge--neutral'
																				}`}>
																				{al.alignmentKind === 'possible_match_name_only' ? 'Name-only match' : al.alignmentKind.replace(/_/g, ' ')}
																			</span>
																			<span className='p-tab-align-peer__label'>score {al.score.toFixed(2)}</span>
																			<span
																				className={`p-badge p-badge--upper ${
																					al.status === 'confirmed' ? 'p-badge--emerald'
																					: al.status === 'dismissed' ? 'p-badge--rose'
																					: 'p-badge--amber'
																				}`}>
																				{al.status === 'confirmed' ?
																					'accepted'
																				: al.status === 'dismissed' ?
																					'dismissed'
																				:	'needs review'}
																			</span>
																		</div>
																		<div className='p-align-card__actions'>
																			{(al.alignmentKind === 'same_entity_alias' || al.alignmentKind === 'shared_identifier') && peerId && peerName ?
																				<button
																					type='button'
																					onClick={() => void handleMergeProfiles(detail.profile.id, peerId, detail.profile.name, peerName)}
																					className='p-btn p-btn--xs p-btn--accent'>
																					Merge into this
																				</button>
																			:	null}
																			{al.status !== 'confirmed' ?
																				<button
																					type='button'
																					disabled={savingAlignmentId === al.id}
																					onClick={() => void handleTriageAlignment(al.id, 'confirmed')}
																					className='p-btn p-btn--xs p-btn--emerald'>
																					{savingAlignmentId === al.id ? 'Saving…' : 'Accept'}
																				</button>
																			:	null}
																			{al.status !== 'dismissed' ?
																				<button
																					type='button'
																					disabled={savingAlignmentId === al.id}
																					onClick={() => void handleTriageAlignment(al.id, 'dismissed')}
																					className='p-btn p-btn--xs p-btn--dismiss'>
																					Dismiss
																				</button>
																			:	null}
																		</div>
																	</div>

																	{peerId && peerName ?
																		<div className='p-tab-align-peer'>
																			<span className='p-tab-align-peer__label'>Aligned with: </span>
																			<button type='button' onClick={() => jumpToProfile(peerId)} className='p-align-card__link'>
																				{peerName}
																			</button>
																		</div>
																	:	null}

																	<p className='p-align-card__rationale'>{scrubEpsteinSourceLabels(al.rationale)}</p>

																	{al.evidence.length > 0 ?
																		<AlignmentEvidenceList
																			evidence={al.evidence}
																			initialLimit={8}
																			alignmentKind={al.alignmentKind}
																			rationale={al.rationale}
																			leftProfileId={al.leftProfileId}
																			rightProfileId={al.rightProfileId}
																			leftName={al.leftName || al.leftSlug}
																			rightName={al.rightName || al.rightSlug}
																			onOpenProfile={jumpToProfile}
																		/>
																	:	null}
																</div>
															);
														})}
													</>
												}
											</div>
										:	null}
									</div>
								</ProfileHighlightContext.Provider>
							}
						</section>
					</div>
				}
			</main>

			{/* Left-rail multi-select context menu */}
			{sidebarListMenu ?
				<div
					ref={sidebarListMenuRef}
					role='menu'
					aria-label='Selected profiles actions'
					style={{ left: `${sidebarListMenu.x}px`, top: `${sidebarListMenu.y}px` }}
					className='p-sel-menu p-sidebar-multi-menu'>
					<div className='p-sel-menu__head'>
						<div className='p-sel-menu__head-text'>
							<div className='p-sel-menu__kicker'>Left list</div>
							<div className='p-sel-menu__quote'>
								{sidebarListMenu.count} selected
							</div>
						</div>
						<button
							type='button'
							onClick={() => setSidebarListMenu(null)}
							className='p-btn p-btn--ghost'
							aria-label='Close list menu'>
							✕
						</button>
					</div>
					<div className='p-sel-menu__list'>
						<button
							type='button'
							role='menuitem'
							disabled={sidebarListMenuBusy || researchFillAllStarting || researchFillAllRunning}
							onClick={() => {
								void handleSidebarBulkBookmarks('add');
							}}
							className='p-sel-menu__item p-sel-menu__item--accent'>
							Add all to bookmarks
						</button>
						<button
							type='button'
							role='menuitem'
							disabled={sidebarListMenuBusy || researchFillAllStarting || researchFillAllRunning}
							onClick={() => {
								void handleSidebarBulkBookmarks('remove');
							}}
							className='p-sel-menu__item'>
							Remove from bookmarks
						</button>
						<button
							type='button'
							role='menuitem'
							disabled={sidebarListMenuBusy || researchFillAllStarting || researchFillAllRunning}
							onClick={() => {
								void handleSidebarResearchFillSelected();
							}}
							className='p-sel-menu__item p-sel-menu__item--emerald'>
							Hydrate selected
							<span className='p-sel-menu__item-hint'>Only these · then stop</span>
						</button>
						<button
							type='button'
							role='menuitem'
							disabled={sidebarListMenuBusy}
							onClick={() => clearSidebarMultiSelect()}
							className='p-sel-menu__item'>
							Clear selection
						</button>
					</div>
				</div>
			:	null}

			{/* Floating Right-Click Selection Menu: Create new page or Connect phrase to existing profile's Other names */}
			{selectionMenu ?
				<div
					ref={selectionMenuRef}
					role='menu'
					aria-label='Selected text profile actions'
					style={{ left: `${selectionMenu.x}px`, top: `${selectionMenu.y}px` }}
					className='p-sel-menu'>
					<div className='p-sel-menu__head'>
						<div className='p-sel-menu__head-text'>
							<div className='p-sel-menu__kicker'>Selected text</div>
							<div className='p-sel-menu__quote' title={selectionMenu.text}>
								“{selectionMenu.text}”
							</div>
						</div>
						<button type='button' onClick={() => setSelectionMenu(null)} className='p-btn p-btn--ghost' aria-label='Close selection menu'>
							✕
						</button>
					</div>

					{selectionMenu.mode === 'menu' ?
						<div className='p-sel-menu__list'>
							<button
								type='button'
								onClick={() => {
									setSelActionError(null);
									setSelCreateConflict(null);
									setSelectionMenu((prev) => (prev ? { ...prev, mode: 'create' } : null));
								}}
								className='p-sel-menu__item p-sel-menu__item--accent'>
								<span>+ Create new profile page…</span>
								<span className='p-sel-menu__item-hint'>{TYPE_META[selCreateType]?.label}</span>
							</button>

							<button
								type='button'
								onClick={() => {
									setSelActionError(null);
									setSelectionMenu((prev) => (prev ? { ...prev, mode: 'connect' } : null));
								}}
								className='p-sel-menu__item p-sel-menu__item--sky'>
								<span>Connect to existing profile…</span>
								<span className='p-sel-menu__item-hint'>Add to Other names</span>
							</button>

							{detail?.profile && selectionMenu.text.toLowerCase() !== detail.profile.name.trim().toLowerCase() ?
								<button
									type='button'
									disabled={selActionBusy}
									onClick={() =>
										void handleSelectionConnectToProfile({
											id: detail.profile.id,
											slug: detail.profile.slug,
											name: detail.profile.name,
											profileType: detail.profile.profileType,
										})
									}
									className='p-sel-menu__item p-sel-menu__item--emerald'>
									<span>Add to this profile’s Other names</span>
									<span className='p-sel-menu__item-hint'>Alias</span>
								</button>
							:	null}

							<div className='p-sel-menu__divider' />

							<button
								type='button'
								onClick={() => {
									void navigator.clipboard?.writeText(selectionMenu.text).catch(() => {});
									setSelectionMenu(null);
								}}
								className='p-sel-menu__item p-sel-menu__item--copy'>
								<span>Copy text</span>
							</button>
						</div>
					: selectionMenu.mode === 'create' ?
						<div className='p-sel-menu__form'>
							<div>
								<label className='p-sel-menu__label'>Page title</label>
								<input
									type='text'
									value={selCreateName}
									onChange={(e) => setSelCreateName(e.target.value)}
									autoFocus
									className='p-input p-input--compact p-sel-menu__input'
								/>
							</div>
							<div>
								<label className='p-sel-menu__label'>Profile type</label>
								<select
									value={selCreateType}
									onChange={(e) => setSelCreateType(e.target.value as ProfileType)}
									className='p-input p-input--compact p-sel-menu__input'>
									{ALL_TYPES.map((t) => (
										<option key={t} value={t}>
											{TYPE_META[t].label}
										</option>
									))}
								</select>
							</div>
							<div className='p-sel-menu__checks'>
								{detail?.profile ?
									<label className='p-sel-menu__check'>
										<input type='checkbox' checked={selCreateLinkCurrent} onChange={(e) => setSelCreateLinkCurrent(e.target.checked)} />
										<span>Link to “{detail.profile.name}”</span>
									</label>
								:	null}
								<label className='p-sel-menu__check'>
									<input
										type='checkbox'
										checked={selCreateAutoResearch}
										onChange={(e) => {
											const on = e.target.checked;
											if (on && selCreateDeedPlace && !(selCreateDeedPlace.county && selCreateDeedPlace.state)) {
												setSelActionError('Hydrate from deed requires county + state on the filing.');
												setSelCreateAutoResearch(false);
												return;
											}
											setSelCreateAutoResearch(on);
											if (on) setSelActionError(null);
										}}
									/>
									<span>Hydrate new page</span>
								</label>
							</div>
							{selCreateDeedPlace ?
								<div className='p-sel-menu__info' title={selCreateDeedPlace.raw}>
									{formatSelCreateDeedPlaceHint(selCreateDeedPlace) ||
										'Deed context detected — county/state required before Hydrate.'}
								</div>
							:	null}
							{selActionError ?
								<div className='p-sel-menu__err'>
									<div>{selActionError}</div>
									{selCreateConflict ?
										<div className='p-sel-menu__err-btns'>
											<button
												type='button'
												disabled={selActionBusy}
												onClick={() => void handleSelectionConnectToProfile(selCreateConflict)}
												className='p-btn p-btn--xs p-btn--sky'>
												Connect to “{selCreateConflict.name}” instead
											</button>
											<button
												type='button'
												disabled={selActionBusy}
												onClick={() => void handleSelectionCreateProfile(false, true)}
												className='p-btn p-btn--xs'>
												Create anyway
											</button>
										</div>
									:	null}
								</div>
							:	null}
							<div className='p-sel-menu__footer'>
								<button
									type='button'
									onClick={() => setSelectionMenu((prev) => (prev ? { ...prev, mode: 'menu' } : null))}
									className='p-btn p-btn--xs p-btn--dismiss'>
									← Back
								</button>
								<div className='p-sel-menu__footer-right'>
									<button
										type='button'
										disabled={selActionBusy}
										onClick={() => void handleSelectionCreateProfile(false)}
										className='p-btn p-btn--xs p-btn--accent'>
										{selActionBusy ? 'Creating…' : 'Create & Stay'}
									</button>
									<button
										type='button'
										disabled={selActionBusy}
										onClick={() => void handleSelectionCreateProfile(true)}
										className='p-btn p-btn--xs p-btn--primary'>
										Create & Open
									</button>
								</div>
							</div>
						</div>
					:	<div className='p-sel-menu__form'>
							<div className='p-sel-menu__info'>
								Saves <strong>“{selectionMenu.text}”</strong> into the chosen profile’s <strong>Other names</strong> so it auto-matches later.
							</div>
							<div>
								<input
									type='text'
									value={selConnectQuery}
									onChange={(e) => setSelConnectQuery(e.target.value)}
									placeholder='Search existing profile by name, alias, slug…'
									autoFocus
									className='p-input p-input--compact p-sel-menu__input'
								/>
							</div>
							{detail?.profile ?
								<label className='p-sel-menu__check'>
									<input type='checkbox' checked={selConnectLinkCurrent} onChange={(e) => setSelConnectLinkCurrent(e.target.checked)} />
									<span>Also link to “{detail.profile.name}”</span>
								</label>
							:	null}
							{selActionError ?
								<div className='p-sel-menu__err'>{selActionError}</div>
							:	null}
							<div className='p-sel-menu__hits'>
								{selConnectLoading ?
									<div className='p-sel-menu__hits-empty'>Searching profiles…</div>
								: selConnectHits.length === 0 ?
									<div className='p-sel-menu__hits-empty'>
										No matching profiles found. Try another search or{' '}
										<button
											type='button'
											onClick={() => setSelectionMenu((prev) => (prev ? { ...prev, mode: 'create' } : null))}
											className='p-align-card__link'>
											create a new page
										</button>
										.
									</div>
								:	selConnectHits.map((hit) => {
										const tm = TYPE_META[hit.profileType];
										return (
											<button
												key={hit.id}
												type='button'
												disabled={selActionBusy}
												onClick={() => void handleSelectionConnectToProfile(hit)}
												className='p-sel-menu__hit-btn'>
												<div className='p-sel-menu__hit-text'>
													<div className='p-sel-menu__hit-name'>{hit.name}</div>
													<div className='p-sel-menu__hit-slug'>{hit.slug}</div>
												</div>
												<span className={`p-badge ${tm?.badge || ''}`}>{tm?.label || hit.profileType}</span>
											</button>
										);
									})
								}
							</div>
							<div className='p-sel-menu__footer'>
								<button
									type='button'
									onClick={() => setSelectionMenu((prev) => (prev ? { ...prev, mode: 'menu' } : null))}
									className='p-btn p-btn--xs p-btn--dismiss'>
									← Back
								</button>
								<button type='button' onClick={() => setSelectionMenu(null)} className='p-btn p-btn--xs p-btn--dismiss'>
									Cancel
								</button>
							</div>
						</div>
					}
				</div>
			:	null}
		</div>
	);
}

/**
 * Deterministic Category IDs header for profile / entity audit payloads.
 * Enforced in :3333 dossier copy, Markdown export, and id-first hydrate prompts
 * because Gemini chat memory is not a hard schema contract.
 */

export type ProfileCategory =
	| 'person'
	| 'firm'
	| 'structure'
	| 'historic_event'
	| 'government'
	| 'education';

export const CATEGORY_ID_KEYS: Record<ProfileCategory, string[]> = {
	person: ['wikidata_qid', 'finra_crd'],
	firm: [
		'sam_uei',
		'cage',
		'lei',
		'finra_crd',
		'sec_bd',
		'tx_sos_file',
		'tx_taxpayer',
		'ticker',
		'wikidata_qid',
	],
	structure: ['parcel_or_facility_id', 'wikidata_qid'],
	historic_event: ['registry_or_agency_code', 'wikidata_qid'],
	government: ['agency_code', 'wikidata_qid'],
	education: ['institution_code', 'wikidata_qid'],
};

/** Paste into Gemini Instructions / Saved info (best-effort; code path is authoritative). */
export const GEMINI_CATEGORY_ID_INSTRUCTION = `For every profile or entity audit/validation response, print a Category IDs header listing slug, profile_id, source_id (or none_on_file), and category-specific registry IDs (person: wikidata_qid, finra_crd; firm: sam_uei, cage, lei, finra_crd, sec_bd, tx_sos_file, tx_taxpayer, ticker, wikidata_qid; structure: parcel_or_facility_id, wikidata_qid; historic_event/government/education: registry_or_agency_code, wikidata_qid).`;

const NONE = 'none_on_file';

export function formatCategoryIdHeader(input: {
	category: ProfileCategory;
	slug: string;
	profile_id: string;
	source_ids?: string[];
	ids: Record<string, string | undefined | null>;
}): string {
	const sources =
		input.source_ids && input.source_ids.length > 0
			? input.source_ids.map((s) => String(s).trim()).filter(Boolean).join(',')
			: NONE;

	const ext = CATEGORY_ID_KEYS[input.category]
		.map((k) => {
			const raw = input.ids[k];
			const v = raw != null && String(raw).trim() ? String(raw).trim() : NONE;
			return `${k}=${v}`;
		})
		.join(' · ');

	return `slug=${input.slug} · profile_id=${input.profile_id} · source_id=${sources} · ${ext}`;
}

export type AuditPrimaryKeyError = { ok: false; reason: string };
export type AuditPrimaryKeyOk = { ok: true; slug: string; profile_id: string };

/** Fail the audit pass if either primary key is absent. */
export function validateAuditPrimaryKeys(input: {
	slug?: string | null;
	profile_id?: string | null;
	profileId?: string | null;
}): AuditPrimaryKeyOk | AuditPrimaryKeyError {
	const slug = String(input.slug || '').trim();
	const profile_id = String(input.profile_id || input.profileId || '').trim();
	if (!slug) return { ok: false, reason: 'missing slug' };
	if (!profile_id) return { ok: false, reason: 'missing profile_id' };
	return { ok: true, slug, profile_id };
}

export function assertAuditPrimaryKeys(input: {
	slug?: string | null;
	profile_id?: string | null;
	profileId?: string | null;
}): { slug: string; profile_id: string } {
	const r = validateAuditPrimaryKeys(input);
	if (!r.ok) throw new Error(`Audit primary keys rejected: ${r.reason}`);
	return { slug: r.slug, profile_id: r.profile_id };
}

/**
 * Block Firm tags on person/structure unless an explicit bridge is allowed
 * (categoryTagsExclusive bridge record / allowFirmBridge).
 */
export function validateCategoryTagHygiene(input: {
	profileType: string;
	categoryTags?: Array<string | null | undefined> | null;
	categoryTagsExclusive?: boolean | null;
	allowFirmBridge?: boolean | null;
}): { ok: boolean; reason?: string } {
	const type = String(input.profileType || '')
		.trim()
		.toLowerCase();
	if (type !== 'person' && type !== 'structure') return { ok: true };
	if (input.allowFirmBridge === true) return { ok: true };
	if (input.categoryTagsExclusive === true) {
		// Exclusive cards should not carry Firm; still reject if Firm is listed.
	}
	const tags = (input.categoryTags || [])
		.map((t) => String(t || '').trim().toLowerCase())
		.filter(Boolean);
	if (tags.includes('firm')) {
		return {
			ok: false,
			reason: `${type} card has Firm category tag without allowFirmBridge — keep facility/person pure or set categoryTagsExclusive`,
		};
	}
	return { ok: true };
}

export function resolveProfileCategory(profileType: string): ProfileCategory {
	const t = String(profileType || '')
		.trim()
		.toLowerCase();
	if (t === 'person') return 'person';
	if (t === 'firm' || t === 'nonprofit' || t === 'org' || t === 'organization') return 'firm';
	if (t === 'structure' || t === 'facility' || t === 'medical_hospital') return 'structure';
	if (t === 'historic_event' || t === 'event') return 'historic_event';
	if (t === 'government') return 'government';
	if (t === 'education' || t === 'university') return 'education';
	if (t === 'region') return 'structure';
	return 'firm';
}

export type IdentifierLike = { scheme?: string | null; value?: string | null };

/** Keep source_id namespaced (sec-bd:*, us-sam-uei:*, lei:*, …) separate from slug. */
export function collectNamespacedSourceIds(identifiers: IdentifierLike[] | null | undefined): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const id of identifiers || []) {
		const scheme = String(id.scheme || '')
			.trim()
			.toLowerCase();
		const value = String(id.value || '').trim();
		if (!value) continue;
		let token = '';
		if (scheme === 'source_id') {
			token = value;
		} else if (scheme === 'sec_bd' || scheme === 'sec-bd') {
			token = value.startsWith('sec-bd:') || value.startsWith('sec:8-') || value.startsWith('8-')
				? value.startsWith('8-')
					? `sec-bd:${value}`
					: value
				: `sec-bd:${value}`;
		} else if (scheme === 'lei') {
			token = value.startsWith('lei:') ? value : `lei:${value}`;
		} else {
			continue;
		}
		const key = token.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(token);
	}
	return out;
}

function takeSourcePrefix(value: string, prefixes: string[]): string | null {
	const v = String(value || '').trim();
	const lower = v.toLowerCase();
	for (const p of prefixes) {
		if (lower.startsWith(p.toLowerCase())) {
			return v.slice(p.length) || v;
		}
	}
	return null;
}

/** Map live profile_identifiers rows → category ID matrix fields. */
export function collectCategoryIds(
	identifiers: IdentifierLike[] | null | undefined,
	opts?: { metadata?: Record<string, unknown> | null },
): Record<string, string | undefined> {
	const ids: Record<string, string | undefined> = {};
	const meta = opts?.metadata || {};

	const set = (k: string, v: string | null | undefined) => {
		if (!v) return;
		const t = String(v).trim();
		if (!t || ids[k]) return;
		ids[k] = t;
	};

	const qMeta = meta.wikidataQid || meta.wikidata;
	if (qMeta) {
		const m = String(qMeta).match(/Q\d+/i);
		if (m) set('wikidata_qid', m[0].toUpperCase());
	}
	if (meta.finraCrd) set('finra_crd', String(meta.finraCrd).replace(/\D/g, ''));
	if (meta.bdSecNumber) {
		const bd = String(meta.bdSecNumber);
		set('sec_bd', bd.startsWith('8-') ? bd : `8-${bd.replace(/\D/g, '')}`);
	}
	if (meta.agencyCode) set('agency_code', String(meta.agencyCode));
	if (meta.institutionCode || meta.ipedsUnitId) {
		set('institution_code', String(meta.institutionCode || meta.ipedsUnitId));
	}

	for (const id of identifiers || []) {
		const scheme = String(id.scheme || '')
			.trim()
			.toLowerCase();
		const value = String(id.value || '').trim();
		if (!value) continue;

		if (scheme === 'wikidata') {
			const m = value.match(/Q\d+/i);
			set('wikidata_qid', m ? m[0].toUpperCase() : value);
			continue;
		}
		if (scheme === 'finra_crd') {
			set('finra_crd', value.replace(/\D/g, '') || value);
			continue;
		}
		if (scheme === 'tx_sos_file' || scheme === 'tx_sos') {
			set('tx_sos_file', value);
			continue;
		}
		if (scheme === 'tx_taxpayer') {
			set('tx_taxpayer', value);
			continue;
		}
		if (scheme === 'ticker') {
			set('ticker', value);
			continue;
		}
		if (scheme === 'lei') {
			set('lei', value.replace(/^lei:/i, ''));
			continue;
		}

		if (scheme === 'source_id') {
			const uei = takeSourcePrefix(value, ['us-sam-uei:', 'sam-uei:', 'uei:']);
			if (uei) {
				set('sam_uei', uei);
				continue;
			}
			const cage = takeSourcePrefix(value, ['cage:']);
			if (cage) {
				set('cage', cage);
				continue;
			}
			const lei = takeSourcePrefix(value, ['lei:']);
			if (lei) {
				set('lei', lei);
				continue;
			}
			const secBd = takeSourcePrefix(value, ['sec-bd:', 'sec:8-']);
			if (secBd) {
				set('sec_bd', secBd.startsWith('8-') ? secBd : `8-${secBd.replace(/\D/g, '')}`);
				continue;
			}
			const parcel = takeSourcePrefix(value, [
				'parcel:',
				'facility:',
				'nbi:',
				'nid:',
				'nrhp:',
				'nps-unit:',
				'hes-lb:',
				'canmore:',
				'os-grid:',
				'api:',
				'ok-occ-api:',
			]);
			if (parcel) {
				set('parcel_or_facility_id', value);
				continue;
			}
			const agency = takeSourcePrefix(value, ['agency:', 'agency-code:', 'fr-agency:', 'usaspending:']);
			if (agency) {
				set('agency_code', value);
				set('registry_or_agency_code', value);
				continue;
			}
			const inst = takeSourcePrefix(value, ['ipeds:', 'nces:', 'opeid:', 'institution:']);
			if (inst) {
				set('institution_code', value);
				continue;
			}
			const eventCode = takeSourcePrefix(value, ['event:', 'event-code:', 'docket:']);
			if (eventCode) {
				set('registry_or_agency_code', value);
				continue;
			}
		}
	}

	return ids;
}

export function formatCategoryIdHeaderFromProfile(input: {
	profileType: string;
	slug: string;
	profileId: string;
	identifiers?: IdentifierLike[] | null;
	metadata?: Record<string, unknown> | null;
}): string {
	const keys = assertAuditPrimaryKeys({ slug: input.slug, profile_id: input.profileId });
	const category = resolveProfileCategory(input.profileType);
	return formatCategoryIdHeader({
		category,
		slug: keys.slug,
		profile_id: keys.profile_id,
		source_ids: collectNamespacedSourceIds(input.identifiers),
		ids: collectCategoryIds(input.identifiers, { metadata: input.metadata }),
	});
}

/** Prepend-ready block for audit / Gemini dumps. */
export function formatCategoryIdHeaderBlock(input: {
	profileType: string;
	slug: string;
	profileId: string;
	identifiers?: IdentifierLike[] | null;
	metadata?: Record<string, unknown> | null;
}): string {
	return `## Category IDs\n${formatCategoryIdHeaderFromProfile(input)}`;
}

/**
 * Types for the real-estate × law sidecar (.data/real-estate-law/real_estate_law.sqlite).
 * Joins to profiles via entity_slug === profiles.slug (ATTACH / application join).
 */

export type ReEstateType =
	| 'fee_simple'
	| 'leasehold'
	| 'life_estate'
	| 'mineral_only'
	| 'surface_only'
	| 'easement_only';

export type LawDomain =
	| 'property_title'
	| 'encumbrance_lien'
	| 'easement_access'
	| 'contract_conveyance'
	| 'land_use_zoning'
	| 'tax_assessment'
	| 'foreclosure_debt'
	| 'eminent_domain'
	| 'environmental'
	| 'landlord_tenant'
	| 'probate_estate';

/** Five conceptual layers from the real-estate law model. */
export type LawLayer =
	| 'property_rights_title'
	| 'encumbrances_restrictions'
	| 'contract_conveyance'
	| 'land_use_zoning_public'
	| 'enforcement_tax_dispute';

export type ReInstrumentType =
	| 'warranty_deed'
	| 'quitclaim_deed'
	| 'mineral_deed'
	| 'mortgage'
	| 'deed_of_trust'
	| 'tax_lien'
	| 'mechanics_lien'
	| 'judgment_lien'
	| 'hoa_lien'
	| 'easement'
	| 'restrictive_covenant'
	| 'lease'
	| 'option_contract'
	| 'purchase_contract'
	| 'lis_pendens'
	| 'foreclosure_notice'
	| 'zoning_order'
	| 'permit'
	| 'plat'
	| 'survey'
	| 'probate_order'
	| 'condemnation_order'
	| 'other';

export type ReInstrumentStatus =
	| 'active'
	| 'released'
	| 'satisfied'
	| 'expired'
	| 'litigated'
	| 'superseded'
	| 'unknown';

export type ReRoleType =
	| 'grantor'
	| 'grantee'
	| 'lessor'
	| 'lessee'
	| 'mortgagor'
	| 'mortgagee'
	| 'lienor'
	| 'lienee'
	| 'easement_dominant'
	| 'easement_servient'
	| 'condemning_authority'
	| 'plaintiff'
	| 'defendant'
	| 'trustee'
	| 'surveyor'
	| 'title_insurer'
	| 'attorney'
	| 'governing_body'
	| 'other';

export type ReParcel = {
	parcel_id: string;
	apn: string | null;
	county_fips: string | null;
	state_code: string;
	situs_address: string | null;
	legal_description: string | null;
	estate_type: ReEstateType | null;
	zoning_code: string | null;
	metadata_json: string | null;
	updated_at: string | null;
};

export type LawAuthority = {
	authority_id: string;
	domain: LawDomain;
	jurisdiction: string;
	citation: string;
	title: string;
	summary: string | null;
	effective_date: string | null;
	source_url: string | null;
	layer: LawLayer | null;
	updated_at: string | null;
};

export type ReInstrument = {
	instrument_id: string;
	instrument_type: ReInstrumentType;
	okcr_type_code: string | null;
	book_page: string | null;
	instrument_num: string | null;
	filing_date: string | null;
	recording_office: string | null;
	county_fips: string | null;
	state_code: string | null;
	priority_rank: number | null;
	status: ReInstrumentStatus | null;
	consideration_usd: number | null;
	source_url: string | null;
	legal_excerpt: string | null;
	metadata_json: string | null;
	updated_at: string | null;
};

export type ReLegalEdge = {
	edge_id: string;
	parcel_id: string;
	instrument_id: string | null;
	authority_id: string | null;
	entity_slug: string | null;
	role_type: ReRoleType;
	effective_from: string | null;
	effective_to: string | null;
	notes: string | null;
	confidence: number;
	source_corpus: string | null;
	evidence_note: string | null;
	updated_at: string | null;
};

/** Ollama / pack extraction payload shape. */
export type ReLawExtractionPayload = {
	parcel: Partial<ReParcel> & { parcel_id: string; state_code: string };
	legal_event: {
		instrument_id: string;
		instrument_type: ReInstrumentType;
		okcr_type_code?: string | null;
		filing_date?: string | null;
		recording_office?: string | null;
		status?: ReInstrumentStatus | null;
		priority_rank?: number | null;
		authority_refs?: Array<{
			authority_id: string;
			domain: LawDomain;
			citation: string;
			title: string;
			layer?: LawLayer;
		}>;
		parties?: Array<{ entity_slug: string; role_type: ReRoleType }>;
	};
};

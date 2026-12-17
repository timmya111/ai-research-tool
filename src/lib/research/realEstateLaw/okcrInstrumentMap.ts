import type { ReInstrumentType } from '@/lib/research/realEstateLaw/types';

/**
 * Map OKCountyRecords short type codes → sidecar instrument_type.
 * Incomplete codes fall through to 'other'. See docs/okcr-instrument-glossary.md.
 */
const MAP: Record<string, ReInstrumentType> = {
	WD: 'warranty_deed',
	'WARRANTY DEED': 'warranty_deed',
	QCD: 'quitclaim_deed',
	'QUITCLAIM DEED': 'quitclaim_deed',
	'QC DEED': 'quitclaim_deed',
	MTG: 'mortgage',
	MORTGAGE: 'mortgage',
	'2ND MTG': 'mortgage',
	'AMENDED MTG': 'mortgage',
	'REL MTG': 'mortgage', // release tracked via status=released on ingest
	DOT: 'deed_of_trust',
	'DEED OF TRUST': 'deed_of_trust',
	'TAX LIEN': 'tax_lien',
	'MECH LIEN': 'mechanics_lien',
	'MECHANICS LIEN': 'mechanics_lien',
	'JUDG LIEN': 'judgment_lien',
	'JUDGMENT LIEN': 'judgment_lien',
	EASEMENT: 'easement',
	'REST COVENANT': 'restrictive_covenant',
	'RESTRICTIVE COVENANT': 'restrictive_covenant',
	'AMEND COVENANTS': 'restrictive_covenant',
	'AMEND RESTRICTI': 'restrictive_covenant',
	LEASE: 'lease',
	'LIS PENDENS': 'lis_pendens',
	PLAT: 'plat',
	SURVEY: 'survey',
	PROBATE: 'probate_order',
	'ADMIN DEED': 'warranty_deed',
	'MINERAL DEED': 'mineral_deed',
};

export function mapOkcrTypeToInstrumentType(code: string | null | undefined): ReInstrumentType {
	if (!code) return 'other';
	const key = code.trim().toUpperCase().replace(/\s+/g, ' ');
	return MAP[key] || MAP[key.replace(/\.$/, '')] || 'other';
}

/** Instruments that participate in a lien priority stack query. */
export function isEncumbranceInstrumentType(t: ReInstrumentType): boolean {
	return (
		t === 'mortgage' ||
		t === 'deed_of_trust' ||
		t === 'tax_lien' ||
		t === 'mechanics_lien' ||
		t === 'judgment_lien' ||
		t === 'hoa_lien' ||
		t === 'lis_pendens'
	);
}

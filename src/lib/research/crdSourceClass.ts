/**
 * FINRA BrokerCheck vs SEC IAPD (AdvisorInfo) source classification.
 *
 * Numeric CRDs are a shared ID space, but pages are independent:
 * - FINRA-only BD (BrokerCheck page, no IAPD)
 * - SEC-only IA / ERA (IAPD page, no BrokerCheck)
 * - Dual (both)
 *
 * Reference shape: finra-sec-data-visualizer-canvas firm/individual detail
 * (`hasFinraData` / `hasSecData`, basicInformation.bcScope / iaScope,
 * bdSECNumber / iaSECNumber, isIAFirm / isBDFirm).
 */

export type CrdSourceClass = 'finra_only' | 'sec_only' | 'dual' | 'unknown';

export type CrdSourcePresence = {
	hasFinraData: boolean | null;
	hasSecData: boolean | null;
	crdSourceClass: CrdSourceClass;
};

function isNotInScope(value: unknown): boolean {
	return String(value || '')
		.trim()
		.toLowerCase()
		.replace(/\s+/g, '') === 'notinscope';
}

function asBool(value: unknown): boolean | null {
	if (value === true || value === false) return value;
	if (value === 1 || value === '1' || value === 'true') return true;
	if (value === 0 || value === '0' || value === 'false') return false;
	return null;
}

function hasText(value: unknown): boolean {
	return Boolean(String(value || '').trim());
}

/**
 * Resolve FINRA/SEC page presence from a visualizer/BrokerCheck/IAPD detail payload
 * plus any previously stored profile metadata.
 */
export function resolveCrdSourcePresence(input: {
	payload?: Record<string, unknown> | null;
	basicInformation?: Record<string, unknown> | null;
	prevMeta?: Record<string, unknown> | null;
}): CrdSourcePresence {
	const payload = input.payload || {};
	const bi = (input.basicInformation ||
		(payload.basicInformation as Record<string, unknown> | undefined) ||
		{}) as Record<string, unknown>;
	const prev = input.prevMeta || {};

	const explicitFinra = asBool(payload.hasFinraData) ?? asBool(prev.hasFinraData);
	const explicitSec = asBool(payload.hasSecData) ?? asBool(prev.hasSecData);

	const bcScope = bi.bcScope ?? prev.finraBcScope ?? null;
	const iaScope = bi.iaScope ?? prev.finraIaScope ?? null;
	const bdSec = bi.bdSECNumber ?? bi.bdSecNumber ?? prev.bdSecNumber ?? null;
	const iaSec = bi.iaSECNumber ?? bi.iaSecNumber ?? prev.iaSecNumber ?? null;
	const isIaFirm = String(bi.isIAFirm || prev.isIAFirm || '').toUpperCase() === 'Y';
	const isBdFirm = String(bi.isBDFirm || bi.isBdFirm || prev.isBDFirm || '').toUpperCase() === 'Y';

	const finraPositive = hasText(bcScope) || hasText(bdSec) || isBdFirm;
	const finraNegative = isNotInScope(bcScope);
	const secPositive = hasText(iaScope) || hasText(iaSec) || isIaFirm;
	const secNegative = isNotInScope(iaScope);

	let hasFinraData = explicitFinra;
	if (hasFinraData == null) {
		if (finraNegative) hasFinraData = false;
		else if (finraPositive) hasFinraData = true;
	}

	let hasSecData = explicitSec;
	if (hasSecData == null) {
		if (secNegative) hasSecData = false;
		else if (secPositive) hasSecData = true;
	}

	// Close the other side when one source is clearly present and the other has
	// no positive signals (e.g. SEC-only IA with null bcScope, not "NotInScope").
	if (hasFinraData == null && hasSecData === true && !finraPositive) hasFinraData = false;
	if (hasSecData == null && hasFinraData === true && !secPositive) hasSecData = false;

	let crdSourceClass: CrdSourceClass = 'unknown';
	if (hasFinraData === true && hasSecData === true) crdSourceClass = 'dual';
	else if (hasFinraData === true && hasSecData === false) crdSourceClass = 'finra_only';
	else if (hasFinraData === false && hasSecData === true) crdSourceClass = 'sec_only';

	return { hasFinraData, hasSecData, crdSourceClass };
}

/** Lead line for stub summaries — never claim FINRA+SEC when only one source exists. */
export function crdRegistrationLead(kind: 'firm' | 'person', crd: string, presence: CrdSourcePresence): string {
	const id = String(crd || '').replace(/\D/g, '');
	if (presence.crdSourceClass === 'sec_only') {
		return kind === 'firm' ?
				`SEC/IAPD registered firm (CRD# ${id} · SEC-only; no BrokerCheck BD page)`
			:	`SEC/IAPD registered individual (CRD# ${id} · SEC-only; no BrokerCheck page)`;
	}
	if (presence.crdSourceClass === 'finra_only') {
		return kind === 'firm' ?
				`FINRA BrokerCheck registered firm (CRD# ${id} · FINRA-only; no IAPD IA page)`
			:	`FINRA BrokerCheck registered individual (CRD# ${id} · FINRA-only; no IAPD page)`;
	}
	if (presence.crdSourceClass === 'dual') {
		return kind === 'firm' ?
				`FINRA/SEC registered firm (CRD# ${id})`
			:	`FINRA/SEC registered individual (CRD# ${id})`;
	}
	return kind === 'firm' ? `Registered firm (CRD# ${id})` : `Registered individual (CRD# ${id})`;
}

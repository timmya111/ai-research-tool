/**
 * Person↔firm tenure helpers — precision, status, and display formatting.
 * Backing store: additive columns on `profile_links` (see schema migrate v8).
 */
import type {
	DatePrecision,
	ProfileLink,
	TenureRoleClass,
	TenureStatus,
	TenureVerification,
} from '@/lib/research/profiles/types';

export type TenureFields = {
	tenureStatus: TenureStatus | null;
	startDate: string | null;
	startPrecision: DatePrecision;
	endDate: string | null;
	endPrecision: DatePrecision;
	asOfDate: string | null;
	tenureVerification: TenureVerification;
	roleClass: TenureRoleClass | null;
};

const TENURE_STATUS = new Set<TenureStatus>(['current', 'historical', 'pending', 'unknown']);
const TENURE_VERIFICATION = new Set<TenureVerification>([
	'verified',
	'needs_filing_check',
	'observed',
	'disputed',
]);
const ROLE_CLASS = new Set<TenureRoleClass>([
	'chair',
	'board',
	'c_suite',
	'executive',
	'staff',
	'government_cabinet',
]);
const PRECISION = new Set<DatePrecision>(['day', 'month', 'year', 'range', 'unknown']);

export function inferDatePrecision(raw: string | null | undefined): DatePrecision {
	const t = String(raw || '').trim();
	if (!t) return 'unknown';
	if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return 'day';
	if (/^\d{4}-\d{2}$/.test(t)) return 'month';
	if (/^\d{2}-\d{4}$/.test(t)) return 'month';
	if (/^\d{4}$/.test(t)) return 'year';
	return 'unknown';
}

/** Normalize stored date strings toward ISO-ish forms for a given precision. */
export function normalizeTenureDate(
	raw: string | null | undefined,
	precision?: DatePrecision | null,
): string | null {
	const t = String(raw || '').trim();
	if (!t) return null;
	const prec = precision || inferDatePrecision(t);
	if (prec === 'month') {
		const my = t.match(/^(\d{2})-(\d{4})$/);
		if (my) return `${my[2]}-${my[1]}`;
		const ym = t.match(/^(\d{4})-(\d{2})(?:-\d{2})?$/);
		if (ym) return `${ym[1]}-${ym[2]}`;
	}
	if (prec === 'year') {
		const y = t.match(/^(\d{4})/);
		if (y) return y[1];
	}
	if (prec === 'day') {
		const d = t.match(/^(\d{4}-\d{2}-\d{2})/);
		if (d) return d[1];
	}
	return t;
}

export function inferTenureRoleClass(roleLabel: string | null | undefined): TenureRoleClass | null {
	const role = String(roleLabel || '');
	if (!role) return null;
	if (
		/\bSECRETARY OF (?:EDUCATION|STATE|DEFENSE|TREASURY|COMMERCE|LABOR|ENERGY|TRANSPORTATION|AGRICULTURE|INTERIOR|HOMELAND SECURITY|VETERANS AFFAIRS|HOUSING)\b/i.test(
			role,
		) ||
		/\b(?:ATTORNEY GENERAL|U\.?S\. SECRETARY|CABINET SECRETARY|SECRETARY_OF_EDUCATION)\b/i.test(role) ||
		/\bgovernment_cabinet\b/i.test(role)
	) {
		return 'government_cabinet';
	}
	if (/^(?:BOARD_CHAIR_AT|EXECUTIVE_CHAIR|NON_EXECUTIVE_CHAIR|SUPERVISORY_BOARD_CHAIR)\b/i.test(role)) {
		return 'chair';
	}
	if (/\b(?:chairman of the board|chair(?:person)? of the board|non-?executive chair|executive chair)\b/i.test(role)) {
		return 'chair';
	}
	if (/^(?:DIRECTOR|DIRECTOR_AT|BOARD_MEMBER|LEAD_INDEPENDENT_DIRECTOR)\b/i.test(role)) return 'board';
	if (
		/\bCHIEF_[A-Z_]+\b/i.test(role) ||
		/\b(?:CEO|CFO|CTO|COO|CIO|CMO|CHRO|CLO|CPO|CO[_-]?CEO|GROUP_CEO|PRESIDENT)\b/i.test(role)
	) {
		return 'c_suite';
	}
	if (/\b(?:EVP|SVP|VICE[ _-]?PRESIDENT|EXECUTIVE)\b/i.test(role)) return 'executive';
	return 'staff';
}

export function deriveTenureStatus(input: {
	tenureStatus?: TenureStatus | null;
	endDate?: string | null;
	startDate?: string | null;
}): TenureStatus {
	const explicit = input.tenureStatus;
	if (explicit && TENURE_STATUS.has(explicit)) return explicit;
	if (input.endDate && String(input.endDate).trim()) return 'historical';
	if (input.startDate && String(input.startDate).trim()) return 'current';
	return 'unknown';
}

export function coerceTenureFields(
	partial: Partial<{
		tenureStatus: string | null;
		startDate: string | null;
		startPrecision: string | null;
		endDate: string | null;
		endPrecision: string | null;
		asOfDate: string | null;
		tenureVerification: string | null;
		roleClass: string | null;
		roleLabel: string | null;
	}>,
): TenureFields {
	const startDate = partial.startDate != null ? String(partial.startDate).trim() || null : null;
	const endDate = partial.endDate != null ? String(partial.endDate).trim() || null : null;
	const startPrecisionRaw = String(partial.startPrecision || '').trim() as DatePrecision;
	const endPrecisionRaw = String(partial.endPrecision || '').trim() as DatePrecision;
	const startPrecision = PRECISION.has(startPrecisionRaw)
		? startPrecisionRaw
		: inferDatePrecision(startDate);
	const endPrecision = PRECISION.has(endPrecisionRaw) ? endPrecisionRaw : inferDatePrecision(endDate);
	const tenureStatusRaw = String(partial.tenureStatus || '').trim() as TenureStatus;
	const tenureStatus =
		TENURE_STATUS.has(tenureStatusRaw) ? tenureStatusRaw : (
			deriveTenureStatus({ tenureStatus: null, startDate, endDate })
		);
	const verRaw = String(partial.tenureVerification || '').trim() as TenureVerification;
	const tenureVerification = TENURE_VERIFICATION.has(verRaw) ? verRaw : 'observed';
	const classRaw = String(partial.roleClass || '').trim() as TenureRoleClass;
	const roleClass =
		ROLE_CLASS.has(classRaw) ? classRaw : inferTenureRoleClass(partial.roleLabel || null);
	const asOfDate = partial.asOfDate != null ? String(partial.asOfDate).trim() || null : null;
	return {
		tenureStatus,
		startDate: normalizeTenureDate(startDate, startPrecision),
		startPrecision,
		endDate: normalizeTenureDate(endDate, endPrecision),
		endPrecision,
		asOfDate,
		tenureVerification,
		roleClass,
	};
}

export function tenureFieldsFromLink(link: ProfileLink): TenureFields {
	return coerceTenureFields({
		tenureStatus: link.tenureStatus ?? null,
		startDate: link.startDate,
		startPrecision: link.startPrecision ?? null,
		endDate: link.endDate,
		endPrecision: link.endPrecision ?? null,
		asOfDate: link.asOfDate ?? null,
		tenureVerification: link.tenureVerification ?? null,
		roleClass: link.roleClass ?? null,
		roleLabel: link.roleLabel,
	});
}

function formatPrecisionHint(precision: DatePrecision): string {
	if (precision === 'month') return ' (mo)';
	if (precision === 'year') return ' (yr)';
	return '';
}

/** Shared chip / bridge label for employment & board tenures. */
export function formatTenureRange(
	row: {
		tenureStatus?: TenureStatus | null;
		startDate?: string | null;
		startPrecision?: DatePrecision | null;
		endDate?: string | null;
		endPrecision?: DatePrecision | null;
		asOfDate?: string | null;
		tenureVerification?: TenureVerification | null;
	},
	opts?: { includeAsOf?: boolean; includeVerificationHint?: boolean },
): string {
	const fields = coerceTenureFields({
		tenureStatus: row.tenureStatus ?? null,
		startDate: row.startDate ?? null,
		startPrecision: row.startPrecision ?? null,
		endDate: row.endDate ?? null,
		endPrecision: row.endPrecision ?? null,
		asOfDate: row.asOfDate ?? null,
		tenureVerification: row.tenureVerification ?? null,
	});

	const startLabel =
		fields.startDate ?
			`${fields.startDate}${formatPrecisionHint(fields.startPrecision)}`
		:	'Start unknown';

	let core: string;
	if (fields.tenureStatus === 'current') {
		core = `${startLabel} → Present`;
	} else if (fields.tenureStatus === 'historical') {
		const endLabel =
			fields.endDate ?
				`${fields.endDate}${formatPrecisionHint(fields.endPrecision)}`
			:	'End unknown';
		core = `${startLabel} → ${endLabel}`;
	} else if (fields.tenureStatus === 'pending') {
		core = `${startLabel} → Pending`;
	} else {
		core = `${startLabel} → Status unconfirmed`;
	}

	const bits = [core];
	if (opts?.includeAsOf !== false && fields.asOfDate && fields.tenureStatus === 'current' && !fields.startDate) {
		bits.push(`as of ${fields.asOfDate}`);
	}
	if (
		opts?.includeVerificationHint &&
		fields.tenureVerification === 'needs_filing_check' &&
		(fields.tenureStatus === 'current' || !fields.startDate)
	) {
		bits.push('needs filing check');
	}
	return bits.join(' · ');
}

/**
 * Process-local active audit context for profile field mutations.
 * enrichProfile sets this so nested writers (FINRA visualizer, free-org, etc.)
 * that call updateProfileFields without an explicit audit arg still get runId + corpus.
 */

export type ActiveProfileAudit = {
	sourceCorpus?: string | null;
	sourceRecordId?: string | null;
	runId?: string | null;
};

let active: ActiveProfileAudit | null = null;

export function getActiveProfileAudit(): ActiveProfileAudit | null {
	return active;
}

export function setActiveProfileAudit(ctx: ActiveProfileAudit | null): void {
	active = ctx;
}

/** Run `fn` with `ctx` active; restores the previous context afterward. */
export function withActiveProfileAudit<T>(ctx: ActiveProfileAudit, fn: () => T): T {
	const prev = active;
	active = ctx;
	try {
		return fn();
	} finally {
		active = prev;
	}
}

export async function withActiveProfileAuditAsync<T>(
	ctx: ActiveProfileAudit,
	fn: () => Promise<T>,
): Promise<T> {
	const prev = active;
	active = ctx;
	try {
		return await fn();
	} finally {
		active = prev;
	}
}

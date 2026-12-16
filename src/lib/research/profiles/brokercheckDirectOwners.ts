/**
 * Load BrokerCheck firm Direct Owners & Executive Officers for Connected Profiles pinning.
 * Prefers finra-visualizer firm_details cache, falls back to brokercheck-reports.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getDataRootDir } from '@/lib/research/profiles/paths';
import type { BrokercheckDirectOwner, ProfileIdentifier } from '@/lib/research/profiles/types';

function resolveFirmCrd(
	metadata: Record<string, unknown> | null | undefined,
	identifiers: ProfileIdentifier[] | null | undefined,
): string | null {
	const fromId = (identifiers || []).find((i) => i.scheme === 'finra_crd');
	const raw =
		(fromId?.value && String(fromId.value).trim()) ||
		(metadata?.finraCrd != null ? String(metadata.finraCrd).trim() : '') ||
		(metadata?.crd != null ? String(metadata.crd).trim() : '');
	if (!raw || !/^\d{1,10}$/.test(raw)) return null;
	return raw;
}

function parseOwnersPayload(raw: unknown): BrokercheckDirectOwner[] {
	if (!raw || typeof raw !== 'object') return [];
	const payload = (raw as { payload?: unknown }).payload;
	const node = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : (raw as Record<string, unknown>);
	const list = Array.isArray(node.directOwners) ? node.directOwners : [];
	const out: BrokercheckDirectOwner[] = [];
	const seen = new Set<string>();
	for (const row of list) {
		if (!row || typeof row !== 'object') continue;
		const o = row as Record<string, unknown>;
		const legalName = String(o.legalName || o.name || o.ownerName || '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!legalName) continue;
		const position = String(o.position || o.title || '')
			.replace(/\s+/g, ' ')
			.trim() || null;
		const crdRaw = String(o.crdNumber ?? o.crd ?? o.crd_number ?? '')
			.trim()
			.replace(/^0+/, '') || '';
		const crdNumber = /^\d{1,10}$/.test(crdRaw) ? crdRaw : null;
		const bcScope = o.bcScope != null ? String(o.bcScope).trim() || null : null;
		const key = `${crdNumber || ''}|${legalName.toUpperCase()}|${(position || '').toUpperCase()}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ legalName, position, crdNumber, bcScope });
	}
	return out;
}

function readOwnersFile(filePath: string): { owners: BrokercheckDirectOwner[]; fetchedAt: string } | null {
	try {
		if (!fs.existsSync(filePath)) return null;
		const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
		const owners = parseOwnersPayload(raw);
		if (!owners.length) return null;
		const fetchedAt = String(raw.fetchedAt || '').trim();
		return { owners, fetchedAt };
	} catch {
		return null;
	}
}

/**
 * Return BrokerCheck Direct Owners & Executive Officers for a firm profile, or [].
 * Safe to call on every firm detail — returns empty when no CRD or no cache hit.
 */
export function loadBrokercheckDirectOwnersForFirm(
	metadata: Record<string, unknown> | null | undefined,
	identifiers: ProfileIdentifier[] | null | undefined,
): BrokercheckDirectOwner[] {
	const crd = resolveFirmCrd(metadata, identifiers);
	if (!crd) return [];
	const root = getDataRootDir();
	const visualizer = readOwnersFile(path.join(root, 'finra-visualizer', 'cache', 'firm_details', `${crd}.json`));
	const reports = readOwnersFile(path.join(root, 'brokercheck-reports', 'firm', `${crd}.json`));
	if (visualizer && reports) {
		// Prefer the newer snapshot when both exist (titles drift over time).
		if (visualizer.fetchedAt && reports.fetchedAt && visualizer.fetchedAt >= reports.fetchedAt) {
			return visualizer.owners;
		}
		if (reports.fetchedAt && visualizer.fetchedAt && reports.fetchedAt > visualizer.fetchedAt) {
			return reports.owners;
		}
		// Default: visualizer (often the dual-source merge used elsewhere).
		return visualizer.owners;
	}
	return visualizer?.owners || reports?.owners || [];
}

export {
	brokercheckOwnerNamesMatch,
	looksLikeBrokercheckPersonOwnerName,
	normalizeBrokercheckOwnerName,
} from '@/lib/research/profiles/brokercheckDirectOwnersMatch';

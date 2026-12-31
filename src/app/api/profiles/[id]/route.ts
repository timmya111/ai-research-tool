import { after, NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { clearResearchStopLatch } from '@/lib/research/ollamaActivity';
import {
	runAutoProfileResearchPipeline,
	shouldScheduleAutoResearch,
} from '@/lib/research/profiles/autoResearchPipeline';
import { extractDatesFromProse } from '@/lib/research/profiles/dateResolver';
import { clampStartDateNotAfterToday } from '@/lib/research/profiles/normalize';
import {
	bdSecNumberForMetadata,
	extractRegulatoryIdsFromText,
} from '@/lib/research/profiles/extractRegulatoryIds';
import { getProfilesDbBackend } from '@/lib/research/profiles/pgPool';
import { getProfileRowPg } from '@/lib/research/profiles/profilesSql';
import {
	addAlias,
	addIdentifier,
	addLocation,
	deleteAlias,
	deleteIdentifier,
	deleteLocation,
	deleteProfile,
	findExistingProfileDuplicate,
	getProfile,
	getProfileDetail,
	recordDuplicateAlignmentCandidates,
	replaceOtherNames,
	touchProfilesForUserAction,
	updateAlias,
	updateLocation,
	updateProfileFields,
} from '@/lib/research/profiles/store';
import {
	formatHistoricEventSummaryToTimeline,
	summaryAlreadyHasTimelinedView,
} from '@/lib/research/profiles/historicEventTimeline';
import {
	ensureSummaryTimelineNewestFirst,
	syncSummaryTimelineToEntries,
} from '@/lib/research/profiles/syncSummaryTimeline';
import {
	LOCATION_ROLES,
	PROFILE_TYPES,
	type AliasKind,
	type IdentifierScheme,
	type LocationRole,
	type ProfileStatus,
	type ProfileType,
} from '@/lib/research/profiles/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await context.params;
	let profileKey = decodeURIComponent(String(id || '').trim());
	// When Postgres is the read SoR, resolve id/slug there first (detail graph may still hydrate from SQLite during cutover).
	if (getProfilesDbBackend() === 'postgres') {
		const pgRow = await getProfileRowPg(profileKey);
		if (!pgRow) {
			return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
		}
		profileKey = String(pgRow.id);
	}
	// Lazy Overview Legal upgrade on view when ## Timeline looks deed-related.
	// upgradeOverview… only touches bullets that lack Legal and match land_records by instrument.
	try {
		const peek = getProfile(profileKey);
		const sum = String(peek?.summary || '');
		if (
			peek &&
			/^##\s+Timeline\b/im.test(sum) &&
			/\b(Deed of Trust|DEED OF TRUST|Release|Mortgage|\bMTG\b|Texas\s*·|Oklahoma\s*·)/i.test(sum)
		) {
			const { upgradeOverviewDeedBulletsFromLandRecords } = await import(
				'@/lib/research/profiles/deedSummaryPins'
			);
			upgradeOverviewDeedBulletsFromLandRecords(peek.id);
		}
	} catch {
		/* best-effort — never block detail */
	}
	const detail = getProfileDetail(profileKey);
	if (!detail) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}
	const url = new URL(request.url);
	const format = String(url.searchParams.get('format') || '').trim().toLowerCase();
	const accept = String(request.headers.get('accept') || '').toLowerCase();
	const wantMd =
		format === 'md' ||
		format === 'markdown' ||
		format === 'txt' ||
		accept.includes('text/markdown') ||
		accept.includes('text/plain');
	if (wantMd) {
		const { formatProfileDetailMarkdown } = await import(
			'@/lib/research/profiles/formatProfileMarkdown'
		);
		const body = formatProfileDetailMarkdown(detail);
		const contentType =
			format === 'txt' || accept.includes('text/plain')
				? 'text/plain; charset=utf-8'
				: 'text/markdown; charset=utf-8';
		return new NextResponse(body, {
			status: 200,
			headers: {
				'Content-Type': contentType,
				'Cache-Control': 'no-store',
				'X-Robots-Tag': 'noindex',
			},
		});
	}
	return NextResponse.json({ ok: true, ...detail }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PATCH(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	try {
		const body = (await request.json()) as Record<string, unknown>;
		const metadataPatch: Record<string, unknown> = {};
		if (body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)) {
			Object.assign(metadataPatch, body.metadata as Record<string, unknown>);
		}
		if (Array.isArray(body.categoryTags)) {
			metadataPatch.categoryTags = body.categoryTags
				.map((t) => String(t) as ProfileType)
				.filter((t) => PROFILE_TYPES.includes(t) && t !== 'person');
		}

		const nextProfileType =
			body.profileType != null ? (String(body.profileType).trim() as ProfileType) : undefined;
		if (nextProfileType !== undefined && !PROFILE_TYPES.includes(nextProfileType)) {
			return NextResponse.json(
				{ ok: false, error: `Invalid profileType: ${String(body.profileType)}` },
				{ status: 400 },
			);
		}

		// Extra duplicate validation check when renaming or changing category on an existing profile.
		const allowDuplicate = body.allowDuplicate === true;
		const existingBeforeUpdate = getProfile(key);
		if (!existingBeforeUpdate) {
			return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
		}
		if (!allowDuplicate) {
			const candidateName =
				body.name != null && String(body.name).trim()
					? String(body.name).trim()
					: existingBeforeUpdate.name;
			const candidateType = nextProfileType ?? existingBeforeUpdate.profileType;
			const nameOrTypeChanging =
				candidateName !== existingBeforeUpdate.name ||
				candidateType !== existingBeforeUpdate.profileType;
			if (nameOrTypeChanging) {
				const dupHit = findExistingProfileDuplicate({
					name: candidateName,
					profileType: candidateType,
					startDate:
						body.startDate !== undefined
							? body.startDate
								? String(body.startDate)
								: null
							: existingBeforeUpdate.startDate,
					endDate:
						body.endDate !== undefined
							? body.endDate
								? String(body.endDate)
								: null
							: existingBeforeUpdate.endDate,
					excludeProfileId: existingBeforeUpdate.id,
				});
				if (dupHit) {
					const ep = dupHit.profile;
					// Surface this duplicate pair in /profiles/alignments immediately so the user can merge or dismiss it.
					recordDuplicateAlignmentCandidates(existingBeforeUpdate.id);
					return NextResponse.json(
						{
							ok: false,
							duplicate: true,
							matchReason: dupHit.matchReason,
							error: `Another matching profile already exists: "${ep.name}" (${ep.profileType.replace(/_/g, ' ')} — ${dupHit.matchReason}).`,
							existingProfile: {
								id: ep.id,
								slug: ep.slug,
								name: ep.name,
								profileType: ep.profileType,
								primaryLocation: dupHit.primaryLocation,
							},
						},
						{ status: 409, headers: { 'Cache-Control': 'no-store' } },
					);
				}
			}
		}

		let patchStartDate =
			body.startDate !== undefined ? (body.startDate ? String(body.startDate) : null) : undefined;
		let patchEndDate =
			body.endDate !== undefined ? (body.endDate ? String(body.endDate) : null) : undefined;
		const summaryForExtract =
			typeof body.summary === 'string' && body.summary.trim() ? String(body.summary) : null;
		const extractedIds = summaryForExtract
			? extractRegulatoryIdsFromText(summaryForExtract)
			: null;
		if (body.summary != null) {
			const effectiveStart =
				patchStartDate !== undefined ? patchStartDate : existingBeforeUpdate.startDate;
			const effectiveEnd =
				patchEndDate !== undefined ? patchEndDate : existingBeforeUpdate.endDate;
			if (!effectiveStart || !effectiveEnd) {
				const extracted = extractDatesFromProse(
					String(body.summary),
					nextProfileType ?? existingBeforeUpdate.profileType,
					body.name != null ? String(body.name) : existingBeforeUpdate.name,
				);
				if (!effectiveStart && extracted.startDate) patchStartDate = extracted.startDate;
				if (!effectiveEnd && extracted.endDate) patchEndDate = extracted.endDate;
			}
		}

		// SEC File numbers live in metadata (bdSecNumber / iaSecNumber); merge before save.
		if (extractedIds) {
			if (extractedIds.bdSecFiles[0] && metadataPatch.bdSecNumber == null) {
				metadataPatch.bdSecNumber = bdSecNumberForMetadata(extractedIds.bdSecFiles[0]);
			}
			if (extractedIds.iaSecFiles[0] && metadataPatch.iaSecNumber == null) {
				metadataPatch.iaSecNumber = extractedIds.iaSecFiles[0];
			}
		}
		const hasMetadataPatchFinal = Object.keys(metadataPatch).length > 0;

		let updated = updateProfileFields(key, {
			name: body.name != null ? String(body.name) : undefined,
			profileType: nextProfileType,
			status: body.status != null ? (String(body.status) as ProfileStatus) : undefined,
			summary: body.summary != null ? String(body.summary) : undefined,
			startDate: patchStartDate,
			endDate: patchEndDate,
			metadata: hasMetadataPatchFinal ? metadataPatch : undefined,
		});
		if (!updated) {
			return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
		}

		// Auto-extract labeled EIN / CIK / CRD / SEC File from updated summary prose → identifiers
		if (extractedIds) {
			for (const ein of extractedIds.eins) {
				addIdentifier({
					profileId: updated.id,
					scheme: 'irs_ein',
					value: ein,
					sourceCorpus: 'manual',
				});
			}
			for (const cik of extractedIds.ciks) {
				addIdentifier({
					profileId: updated.id,
					scheme: 'sec_cik',
					value: cik,
					sourceCorpus: 'manual',
				});
			}
			for (const crd of extractedIds.crds) {
				addIdentifier({
					profileId: updated.id,
					scheme: 'finra_crd',
					value: crd,
					sourceCorpus: 'manual',
				});
			}
			for (const secFile of [...extractedIds.bdSecFiles, ...extractedIds.iaSecFiles]) {
				addIdentifier({
					profileId: updated.id,
					scheme: 'source_id',
					value: `sec:${secFile}`,
					sourceCorpus: 'manual',
				});
			}
			for (const nrhp of extractedIds.nrhpRefs) {
				addIdentifier({
					profileId: updated.id,
					scheme: 'source_id',
					value: `nrhp:${nrhp}`,
					sourceCorpus: 'manual',
				});
			}
			for (const nps of extractedIds.npsUnitCodes) {
				addIdentifier({
					profileId: updated.id,
					scheme: 'source_id',
					value: `nps-unit:${nps}`,
					sourceCorpus: 'manual',
				});
			}
			for (const secFile of extractedIds.secReportingFiles) {
				addIdentifier({
					profileId: updated.id,
					scheme: 'source_id',
					value: `sec-file:${secFile}`,
					sourceCorpus: 'manual',
				});
			}
		}

		let aliasAdded: boolean | undefined;
		if (typeof body.addAlias === 'string' && body.addAlias.trim()) {
			aliasAdded = addAlias({ profileId: updated.id, alias: body.addAlias.trim(), sourceCorpus: 'manual' });
		} else if (body.addAlias && typeof body.addAlias === 'object') {
			const a = body.addAlias as Record<string, unknown>;
			const alias = String(a.alias || '').trim();
			const kindRaw = a.aliasKind != null ? String(a.aliasKind) : 'name';
			const aliasKind = (
				[
					'name',
					'other_name',
					'former_name',
					'acronym',
					'slug',
					'recorder_variant',
					'deed_party',
					'dba',
				].includes(kindRaw)
					? kindRaw
					: 'name'
			) as AliasKind;
			if (alias) {
				aliasAdded = addAlias({
					profileId: updated.id,
					alias,
					aliasKind,
					sourceCorpus: 'manual',
				});
			}
		}
		if (body.updateAlias && typeof body.updateAlias === 'object') {
			const a = body.updateAlias as Record<string, unknown>;
			const aliasId = a.id != null ? String(a.id).trim() : '';
			if (!aliasId) {
				return NextResponse.json({ ok: false, error: 'updateAlias.id is required' }, { status: 400 });
			}
			const kindRaw = a.aliasKind != null ? String(a.aliasKind) : undefined;
			const aliasKind =
				kindRaw && ['name', 'other_name', 'former_name', 'acronym', 'slug'].includes(kindRaw)
					? (kindRaw as AliasKind)
					: undefined;
			const ok = updateAlias({
				id: aliasId,
				profileId: updated.id,
				alias: a.alias != null ? String(a.alias) : undefined,
				aliasKind,
			});
			if (!ok) {
				return NextResponse.json(
					{ ok: false, error: 'Alias not found or conflicts with an existing name' },
					{ status: 404 },
				);
			}
		}
		if (Array.isArray(body.replaceOtherNames)) {
			replaceOtherNames({
				profileId: updated.id,
				names: body.replaceOtherNames.map((n) => String(n ?? '')),
			});
		}
		if (body.addLocation && typeof body.addLocation === 'object') {
			const loc = body.addLocation as Record<string, unknown>;
			if (loc.raw) {
				const roleRaw = loc.role ? String(loc.role) : 'associated';
				const role = (LOCATION_ROLES.includes(roleRaw as LocationRole)
					? roleRaw
					: 'associated') as LocationRole;
				addLocation({
					profileId: updated.id,
					raw: String(loc.raw),
					city: loc.city ? String(loc.city) : null,
					county: loc.county ? String(loc.county) : null,
					state: loc.state ? String(loc.state) : null,
					country: loc.country ? String(loc.country) : null,
					role,
					sourceCorpus: 'manual',
					confirmed: Boolean(loc.confirmed),
				});
			}
		}
		if (body.updateLocation && typeof body.updateLocation === 'object') {
			const loc = body.updateLocation as Record<string, unknown>;
			const locId = loc.id != null ? String(loc.id).trim() : '';
			if (!locId) {
				return NextResponse.json({ ok: false, error: 'updateLocation.id is required' }, { status: 400 });
			}
			const roleRaw = loc.role != null ? String(loc.role) : undefined;
			const role =
				roleRaw && LOCATION_ROLES.includes(roleRaw as LocationRole)
					? (roleRaw as LocationRole)
					: undefined;
			const ok = updateLocation({
				id: locId,
				profileId: updated.id,
				raw: loc.raw != null ? String(loc.raw) : undefined,
				city: loc.city !== undefined ? (loc.city ? String(loc.city) : null) : undefined,
				county: loc.county !== undefined ? (loc.county ? String(loc.county) : null) : undefined,
				state: loc.state !== undefined ? (loc.state ? String(loc.state) : null) : undefined,
				country: loc.country !== undefined ? (loc.country ? String(loc.country) : null) : undefined,
				role,
				confirmed: loc.confirmed !== undefined ? Boolean(loc.confirmed) : undefined,
			});
			if (!ok) {
				return NextResponse.json({ ok: false, error: 'Location not found or invalid' }, { status: 404 });
			}
		}
		if (body.deleteLocation != null) {
			const locId =
				typeof body.deleteLocation === 'object' && body.deleteLocation !== null
					? String((body.deleteLocation as Record<string, unknown>).id || '').trim()
					: String(body.deleteLocation).trim();
			if (!locId) {
				return NextResponse.json({ ok: false, error: 'deleteLocation id is required' }, { status: 400 });
			}
			const ok = deleteLocation({ id: locId, profileId: updated.id });
			if (!ok) {
				return NextResponse.json({ ok: false, error: 'Location not found' }, { status: 404 });
			}
		}
		if (body.deleteAlias != null) {
			const aliasId =
				typeof body.deleteAlias === 'object' && body.deleteAlias !== null
					? String((body.deleteAlias as Record<string, unknown>).id || '').trim()
					: String(body.deleteAlias).trim();
			if (!aliasId) {
				return NextResponse.json({ ok: false, error: 'deleteAlias id is required' }, { status: 400 });
			}
			const ok = deleteAlias({ id: aliasId, profileId: updated.id });
			if (!ok) {
				return NextResponse.json({ ok: false, error: 'Alias not found' }, { status: 404 });
			}
		}
		if (body.addIdentifier && typeof body.addIdentifier === 'object') {
			const ident = body.addIdentifier as Record<string, unknown>;
			const scheme = String(ident.scheme || '').trim();
			const value = String(ident.value || '').trim();
			if (!value || !scheme) {
				return NextResponse.json(
					{ ok: false, error: 'addIdentifier requires a valid scheme and value' },
					{ status: 400 },
				);
			}
			const added = addIdentifier({
				profileId: updated.id,
				scheme,
				value,
				sourceCorpus: 'manual',
			});
			if (!added.ok && !added.skipped) {
				return NextResponse.json(
					{ ok: false, error: added.error || 'Identifier not allowed on this profile type' },
					{ status: 400 },
				);
			}
		}
		if (body.deleteIdentifier != null) {
			const identId =
				typeof body.deleteIdentifier === 'object' && body.deleteIdentifier !== null
					? String((body.deleteIdentifier as Record<string, unknown>).id || '').trim()
					: String(body.deleteIdentifier).trim();
			if (!identId) {
				return NextResponse.json(
					{ ok: false, error: 'deleteIdentifier id is required' },
					{ status: 400 },
				);
			}
			const ok = deleteIdentifier({ id: identId, profileId: updated.id });
			if (!ok) {
				return NextResponse.json({ ok: false, error: 'Identifier not found' }, { status: 404 });
			}
		}

		const userTouch =
			body.userTouch === true ||
			body.userTouch === 1 ||
			body.userTouch === '1' ||
			body.userTouch === 'true';
		const manualEdit =
			userTouch ||
			body.name != null ||
			body.profileType != null ||
			body.summary != null ||
			body.startDate !== undefined ||
			body.endDate !== undefined ||
			body.addAlias != null ||
			body.updateAlias != null ||
			body.replaceOtherNames != null ||
			body.deleteAlias != null ||
			body.addLocation != null ||
			body.updateLocation != null ||
			body.deleteLocation != null ||
			body.addIdentifier != null ||
			body.deleteIdentifier != null;
		if (manualEdit) {
			touchProfilesForUserAction([updated.id]);
			updated = getProfile(updated.id) || updated;
		}
		// Immediately refresh duplicate candidates in /profiles/alignments after profile updates.
		recordDuplicateAlignmentCandidates(updated.id);

		/** Sync Overview ## Timeline dated bullets → Timeline tab (+ linked historic_event mirrors). */
		const syncFlag = body.syncTimelineFromSummary;
		const metaSyncOff =
			(updated.metadata as { syncTimelineFromSummary?: unknown } | undefined)?.syncTimelineFromSummary === false ||
			(updated.metadata as { syncTimelineFromSummary?: unknown } | undefined)?.syncTimelineFromSummary === 0 ||
			(updated.metadata as { syncTimelineFromSummary?: unknown } | undefined)?.syncTimelineFromSummary === '0' ||
			(updated.metadata as { syncTimelineFromSummary?: unknown } | undefined)?.syncTimelineFromSummary === 'false';
		const syncDisabled =
			syncFlag === false ||
			syncFlag === 0 ||
			syncFlag === '0' ||
			syncFlag === 'false' ||
			(metaSyncOff && syncFlag !== true && syncFlag !== 1 && syncFlag !== '1' && syncFlag !== 'true');
		const syncForced =
			syncFlag === true || syncFlag === 1 || syncFlag === '1' || syncFlag === 'true';
		const ollamaReorderFlag = body.ollamaReorderTimeline;
		const ollamaReorderEnabled =
			ollamaReorderFlag === true ||
			ollamaReorderFlag === 1 ||
			ollamaReorderFlag === '1' ||
			ollamaReorderFlag === 'true';
		let timelineSync: (ReturnType<typeof syncSummaryTimelineToEntries> & {
			reorder?: {
				changed: boolean;
				method: 'deterministic' | 'ollama' | 'none';
				datedCount: number;
				error?: string;
			};
		}) | null = null;
		const autoFormatDisabled =
			body.autoFormatTimeline === false ||
			body.autoFormatTimeline === 0 ||
			body.autoFormatTimeline === '0' ||
			body.autoFormatTimeline === 'false';
		if (!syncDisabled && (body.summary != null || syncForced)) {
			let summaryForSync = updated.summary || '';
			let autoFormattedHistoric = false;
			if (
				!autoFormatDisabled &&
				updated.profileType === 'historic_event' &&
				summaryForSync.trim() &&
				!summaryAlreadyHasTimelinedView(summaryForSync)
			) {
				const metaObj = (updated.metadata || {}) as Record<string, unknown>;
				const sourceTag =
					typeof metaObj.newsFeedId === 'string' && metaObj.newsFeedId.trim()
						? metaObj.newsFeedId.trim()
						: null;
				const sourceUrl =
					typeof metaObj.sourceUrl === 'string' && metaObj.sourceUrl.trim()
						? metaObj.sourceUrl.trim()
						: null;
				const formatted = formatHistoricEventSummaryToTimeline(summaryForSync, {
					title: updated.name,
					startDate: updated.startDate,
					sourceTag,
					sourceUrl,
				});
				if (formatted.changed) {
					const patchFields: { summary: string; startDate?: string | null } = {
						summary: formatted.summary,
					};
					if (!updated.startDate && formatted.inferredStartDate) {
						const clamped = clampStartDateNotAfterToday(formatted.inferredStartDate);
						if (clamped) patchFields.startDate = clamped;
					}
					const rewritten = updateProfileFields(updated.id, patchFields);
					if (rewritten) {
						updated = rewritten;
						summaryForSync = rewritten.summary || formatted.summary;
					} else {
						summaryForSync = formatted.summary;
					}
					autoFormattedHistoric = true;
				}
			}
			const reorder = await ensureSummaryTimelineNewestFirst(summaryForSync, {
				useOllama: ollamaReorderEnabled,
			});
			if (reorder.changed && reorder.summary !== summaryForSync) {
				const rewritten = updateProfileFields(updated.id, { summary: reorder.summary });
				if (rewritten) {
					updated = rewritten;
					summaryForSync = rewritten.summary || reorder.summary;
				} else {
					summaryForSync = reorder.summary;
				}
			}
			timelineSync = {
				...syncSummaryTimelineToEntries(updated.id, {
					summary: summaryForSync,
					mirrorToRelated: body.mirrorTimelineToRelated !== false,
				}),
				reorder: {
					changed: reorder.changed || autoFormattedHistoric,
					method: reorder.changed ? reorder.method : autoFormattedHistoric ? 'deterministic' : 'none',
					datedCount: reorder.datedCount,
					...(reorder.error ? { error: reorder.error } : {}),
				},
			};
			if (timelineSync.parsed > 0 || reorder.changed || autoFormattedHistoric) {
				const meta = {
					...(updated.metadata || {}),
					overviewStyle: 'lead_plus_timeline_rail',
					formatMode:
						typeof (updated.metadata || {}).formatMode === 'string' ?
							(updated.metadata as { formatMode?: string }).formatMode
						:	'dated_expressive',
					timelineSyncedAt: new Date().toISOString(),
					timelineSyncedCount: timelineSync.upsertedOwn,
					...(reorder.changed ?
						{
							timelineReorderedAt: new Date().toISOString(),
							timelineReorderMethod: reorder.method,
						}
					:	{}),
				};
				updateProfileFields(updated.id, { metadata: meta });
			}
		}

		// Do NOT auto-run background research/entity discovery on profile edits.
		// Auto-research runs only on profile creation (POST /api/profiles), explicit
		// "Hydrate" (POST /api/profiles/[id]/enrich), or when a caller
		// explicitly passes autoResearch: true.
		const skipAutoResearch =
			body.skipAutoResearch === true ||
			body.skipAutoResearch === 1 ||
			body.skipAutoResearch === '1' ||
			body.skipAutoResearch === 'true';
		const forceAutoResearch =
			body.autoResearch === true ||
			body.autoResearch === 1 ||
			body.autoResearch === '1' ||
			body.autoResearch === 'true';
		const isAutomatedBatchPatch =
			metadataPatch.formattedBy === 'news-rss-format-card' ||
			metadataPatch.formattedBy === 'historic-events-basic-timeline' ||
			metadataPatch.sparseTimelineEnrichedAt != null ||
			metadataPatch.entityCrawledAt != null;
		const autoResearchScheduled =
			!skipAutoResearch &&
			!isAutomatedBatchPatch &&
			forceAutoResearch &&
			shouldScheduleAutoResearch(updated.id, { force: true });
		if (autoResearchScheduled) {
			const pid = updated.id;
			clearResearchStopLatch();
			after(async () => {
				try {
					await runAutoProfileResearchPipeline(pid, {
						trigger: 'update',
						force: forceAutoResearch,
					});
				} catch (err) {
					console.error('[auto-research] update pipeline failed', err);
				}
			});
		}

		const detail = getProfileDetail(updated.id);
		return NextResponse.json(
			{
				ok: true,
				...detail,
				...(timelineSync ? { timelineSync } : {}),
				...(autoResearchScheduled
					? { autoResearch: { scheduled: true, trigger: 'update', profileId: updated.id } }
					: {}),
				...(aliasAdded !== undefined ? { aliasAdded } : {}),
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

export async function DELETE(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await context.params;
	const ok = deleteProfile(decodeURIComponent(String(id || '').trim()));
	if (!ok) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}
	return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
}

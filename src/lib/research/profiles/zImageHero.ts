/**
 * Optional Z-Image-Turbo hero illustration for profile enrich (opt-in).
 * Soft-fails when ComfyUI is down or the profile type should not get AI likeness art.
 * Not used by profile enrichment (enrich route ignores image flags).
 * Call explicitly from tooling if needed; chat generate_image uses ComfyUI directly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { generateImageWithComfy } from '@/lib/research/comfyImage';
import {
	attachVisualFile,
	mergeVisualsIntoMetadata,
	readProfileVisuals,
	type ProfileVisual,
} from '@/lib/research/profiles/visuals';
import { getProfileDetail, updateProfileFields } from '@/lib/research/profiles/store';
import type { EnrichSourceOutcome, ProfileType } from '@/lib/research/profiles/types';

const HERO_FILE = 'z-image-hero.png';

/** Profile types that get an AI illustration during enrich (skip real-person likeness by default). */
const HERO_TYPES = new Set<ProfileType>([
	'firm',
	'nonprofit',
	'government',
	'education',
	'historic_event',
	'structure',
	'region',
	'entity',
]);

function emptyCounts(): EnrichSourceOutcome['countsAdded'] {
	return {
		aliases: 0,
		identifiers: 0,
		locations: 0,
		employments: 0,
		links: 0,
		timelineEntries: 0,
		notes: 0,
	};
}

function buildHeroPrompt(input: {
	name: string;
	profileType: ProfileType;
	summary: string;
}): string {
	const lead = String(input.summary || '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 280);
	const typeLabel = String(input.profileType || 'entity').replace(/_/g, ' ');
	const subject = lead
		? `${input.name} (${typeLabel}). Context: ${lead}`
		: `${input.name}, a ${typeLabel}`;
	return [
		`Documentary research illustration of ${subject}.`,
		'Clear composition, realistic lighting, informative visual suitable for a dossier header.',
		'No watermarks, no logos, no readable text overlays, no captions burned into the image.',
	].join(' ');
}

export async function comfyUiReachable(origin?: string): Promise<boolean> {
	const base = String(origin || process.env.COMFYUI_ORIGIN || 'http://127.0.0.1:8188').replace(/\/$/, '');
	try {
		const res = await fetch(`${base}/`, { signal: AbortSignal.timeout(3_000) });
		return res.ok;
	} catch {
		return false;
	}
}

/**
 * Generate a Z-Image hero and attach it to profile metadata.visuals when missing.
 * Returns an enrich outcome (merged / skipped / error) — never throws to the caller.
 */
export async function generateAndAttachProfileHero(options: {
	profileId: string;
	force?: boolean;
	includePerson?: boolean;
}): Promise<{ outcome: EnrichSourceOutcome; visual?: ProfileVisual }> {
	const detail = getProfileDetail(options.profileId);
	if (!detail) {
		return {
			outcome: {
				source: 'z_image_hero',
				status: 'error',
				fieldsUpdated: [],
				countsAdded: emptyCounts(),
				note: 'Profile not found for hero illustration.',
			},
		};
	}

	const { profile } = detail;
	if (profile.profileType === 'person' && !options.includePerson) {
		return {
			outcome: {
				source: 'z_image_hero',
				status: 'skipped',
				fieldsUpdated: [],
				countsAdded: emptyCounts(),
				note: 'Skipped AI hero for person profiles (likeness).',
			},
		};
	}
	if (!HERO_TYPES.has(profile.profileType) && profile.profileType !== 'person') {
		return {
			outcome: {
				source: 'z_image_hero',
				status: 'skipped',
				fieldsUpdated: [],
				countsAdded: emptyCounts(),
				note: `No Z-Image hero for profile type ${profile.profileType}.`,
			},
		};
	}

	const existing = readProfileVisuals((profile.metadata || {}) as Record<string, unknown>);
	const hasHero =
		existing.some((v) => v.kind === 'hero' && /z-image/i.test(v.fileName)) ||
		existing.some((v) => v.fileName === HERO_FILE);
	if (hasHero && !options.force) {
		return {
			outcome: {
				source: 'z_image_hero',
				status: 'skipped',
				fieldsUpdated: [],
				countsAdded: emptyCounts(),
				note: 'Hero illustration already attached.',
			},
		};
	}

	if (!(await comfyUiReachable())) {
		return {
			outcome: {
				source: 'z_image_hero',
				status: 'skipped',
				fieldsUpdated: [],
				countsAdded: emptyCounts(),
				note: 'ComfyUI not reachable on :8188 — start run_comfyui.sh to enable Z-Image heroes.',
			},
		};
	}

	try {
		const prompt = buildHeroPrompt({
			name: profile.name,
			profileType: profile.profileType,
			summary: profile.summary || '',
		});
		const generated = await generateImageWithComfy({
			prompt,
			width: 1024,
			height: 576,
			steps: 8,
		});
		const bytes = fs.readFileSync(generated.imagePath);
		const { visual } = await attachVisualFile({
			profileId: profile.id,
			fileName: HERO_FILE,
			bytes,
			title: `${profile.name} — illustration`,
			caption: `AI illustration (Z-Image-Turbo) for ${profile.name}`,
			kind: 'hero',
			sourceUrl: generated.imageUrl,
			runOcr: false,
		});
		const nextMeta = mergeVisualsIntoMetadata(
			(getProfileDetail(profile.id)?.profile.metadata || profile.metadata || {}) as Record<string, unknown>,
			[visual],
		);
		updateProfileFields(profile.id, { metadata: nextMeta });
		return {
			outcome: {
				source: 'z_image_hero',
				status: 'merged',
				candidateTitle: visual.title,
				candidateUrl: generated.imageUrl,
				fieldsUpdated: ['visuals'],
				countsAdded: emptyCounts(),
				note: `Attached Z-Image hero (${path.basename(generated.unet)}) → ${visual.fileName}`,
			},
			visual,
		};
	} catch (e: unknown) {
		return {
			outcome: {
				source: 'z_image_hero',
				status: 'error',
				fieldsUpdated: [],
				countsAdded: emptyCounts(),
				note: e instanceof Error ? e.message : String(e),
			},
		};
	}
}

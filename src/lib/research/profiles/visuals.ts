/**
 * Profile visual assets (maps, figures, PDF-extracted images) stored under
 * `.data/profile-visuals/<profileId>/` and referenced from `metadata.visuals`.
 * OCR text is kept beside each image for AI chat "visual feedback".
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { suggestNomenclatureFromImage } from '@/lib/research/ollamaVision';

export type ProfileVisualKind = 'map' | 'figure' | 'hero' | 'pdf_extract' | 'other';

export type ProfileVisual = {
	id: string;
	/** Filename under `.data/profile-visuals/<profileId>/` */
	fileName: string;
	title: string;
	caption?: string;
	kind: ProfileVisualKind;
	sourceUrl?: string | null;
	mimeType?: string;
	ocrText?: string;
	ocrModel?: string | null;
	analysisSummary?: string | null;
	/** PDF page or extract provenance */
	pdfSource?: string | null;
	pdfPage?: number | null;
	createdAt: string;
};

export const PROFILE_VISUALS_ROOT = path.join(process.cwd(), '.data', 'profile-visuals');

export function profileVisualsDir(profileId: string): string {
	return path.join(PROFILE_VISUALS_ROOT, profileId);
}

export function readProfileVisuals(metadata: Record<string, unknown> | null | undefined): ProfileVisual[] {
	const raw = metadata?.visuals;
	if (!Array.isArray(raw)) return [];
	const out: ProfileVisual[] = [];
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
			kind: (['map', 'figure', 'hero', 'pdf_extract', 'other'].includes(String(v.kind))
				? String(v.kind)
				: 'other') as ProfileVisualKind,
			sourceUrl: v.sourceUrl != null ? String(v.sourceUrl) : null,
			mimeType: v.mimeType != null ? String(v.mimeType) : undefined,
			ocrText: v.ocrText != null ? String(v.ocrText) : undefined,
			ocrModel: v.ocrModel != null ? String(v.ocrModel) : null,
			analysisSummary: v.analysisSummary != null ? String(v.analysisSummary) : null,
			pdfSource: v.pdfSource != null ? String(v.pdfSource) : null,
			pdfPage: typeof v.pdfPage === 'number' ? v.pdfPage : v.pdfPage != null ? Number(v.pdfPage) : null,
			createdAt: String(v.createdAt || new Date().toISOString()),
		});
	}
	return out;
}

export function visualPublicUrl(profileIdOrSlug: string, fileName: string): string {
	return `/api/profiles/${encodeURIComponent(profileIdOrSlug)}/visuals/${encodeURIComponent(fileName)}`;
}

/** Build chat/context block so the model can reference OCR + captions for visuals. */
export function formatVisualsForChat(visuals: ProfileVisual[], profileId: string): string {
	if (!visuals.length) return '';
	const parts = ['## Profile visuals (for visual feedback)', ''];
	for (const v of visuals) {
		parts.push(`### ${v.title}`);
		parts.push(`- Kind: ${v.kind}`);
		parts.push(`- Image URL: ${visualPublicUrl(profileId, v.fileName)}`);
		if (v.sourceUrl) parts.push(`- Source: ${v.sourceUrl}`);
		if (v.caption) parts.push(`- Caption: ${v.caption}`);
		if (v.analysisSummary) parts.push(`- Analysis: ${v.analysisSummary}`);
		if (v.ocrText?.trim()) {
			parts.push('- OCR text:');
			parts.push(v.ocrText.trim().slice(0, 4000));
		}
		parts.push('');
	}
	return parts.join('\n');
}

function mimeFromName(fileName: string): string {
	const ext = path.extname(fileName).toLowerCase();
	if (ext === '.png') return 'image/png';
	if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
	if (ext === '.webp') return 'image/webp';
	if (ext === '.gif') return 'image/gif';
	return 'application/octet-stream';
}

export async function ocrLocalImageFile(
	absPath: string,
): Promise<{ ocrText?: string; ocrModel?: string | null; analysisSummary?: string | null; title?: string }> {
	const bytes = fs.readFileSync(absPath);
	const vision = await suggestNomenclatureFromImage({
		imageBase64: bytes.toString('base64'),
		fileName: path.basename(absPath),
		purpose: 'chat',
	});
	return {
		ocrText: vision.ocrText || undefined,
		ocrModel: vision.model || null,
		analysisSummary: vision.analysisSummary || null,
		title: vision.suggestedTitle || undefined,
	};
}

export type AttachVisualInput = {
	profileId: string;
	fileName: string;
	/** Absolute path of already-downloaded file, or omit if writing from bytes */
	absPath?: string;
	bytes?: Buffer;
	title: string;
	caption?: string;
	kind?: ProfileVisualKind;
	sourceUrl?: string | null;
	runOcr?: boolean;
	pdfSource?: string | null;
	pdfPage?: number | null;
};

export async function attachVisualFile(
	input: AttachVisualInput,
): Promise<{ visual: ProfileVisual; absPath: string }> {
	const dir = profileVisualsDir(input.profileId);
	fs.mkdirSync(dir, { recursive: true });
	const safeName = path.basename(input.fileName).replace(/[^\w.\-]+/g, '_');
	const absPath = path.join(dir, safeName);
	if (input.bytes) {
		fs.writeFileSync(absPath, input.bytes);
	} else if (input.absPath && path.resolve(input.absPath) !== absPath) {
		fs.copyFileSync(input.absPath, absPath);
	} else if (!fs.existsSync(absPath)) {
		throw new Error(`visual file missing: ${absPath}`);
	}

	let ocrText: string | undefined;
	let ocrModel: string | null | undefined;
	let analysisSummary: string | null | undefined;
	let title = input.title;
	if (input.runOcr !== false) {
		try {
			const ocr = await ocrLocalImageFile(absPath);
			ocrText = ocr.ocrText;
			ocrModel = ocr.ocrModel;
			analysisSummary = ocr.analysisSummary;
			if (!title?.trim() && ocr.title) title = ocr.title;
		} catch {
			/* OCR optional */
		}
	}

	const visual: ProfileVisual = {
		id: crypto.randomUUID(),
		fileName: safeName,
		title: title || safeName,
		caption: input.caption,
		kind: input.kind || 'other',
		sourceUrl: input.sourceUrl ?? null,
		mimeType: mimeFromName(safeName),
		ocrText,
		ocrModel: ocrModel ?? null,
		analysisSummary: analysisSummary ?? null,
		pdfSource: input.pdfSource ?? null,
		pdfPage: input.pdfPage ?? null,
		createdAt: new Date().toISOString(),
	};
	return { visual, absPath };
}

/**
 * Extract embedded images from a PDF (pdfimages), OCR each with Ollama, return
 * ProfileVisual-ready records. Does not write profile metadata — caller merges.
 */
export async function extractPdfEmbeddedVisuals(options: {
	profileId: string;
	pdfPath: string;
	maxImages?: number;
	minBytes?: number;
	runOcr?: boolean;
	kind?: ProfileVisualKind;
}): Promise<ProfileVisual[]> {
	const pdfPath = path.resolve(options.pdfPath);
	if (!fs.existsSync(pdfPath)) throw new Error(`PDF not found: ${pdfPath}`);
	const maxImages = Math.max(1, Math.min(40, options.maxImages ?? 12));
	const minBytes = Math.max(2_000, options.minBytes ?? 8_000);
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-visuals-'));
	const visuals: ProfileVisual[] = [];
	try {
		const prefix = path.join(tmpDir, 'img');
		const listed = spawnSync('pdfimages', ['-list', pdfPath], { encoding: 'utf8', timeout: 30_000 });
		const extract = spawnSync('pdfimages', ['-all', pdfPath, prefix], {
			encoding: 'utf8',
			timeout: 120_000,
		});
		if (extract.status !== 0) {
			// fallback png-only
			spawnSync('pdfimages', ['-png', pdfPath, prefix], { encoding: 'utf8', timeout: 120_000 });
		}
		const files = fs
			.readdirSync(tmpDir)
			.filter((f) => /\.(png|jpg|jpeg|ppm|tif|tiff)$/i.test(f))
			.map((f) => path.join(tmpDir, f))
			.filter((p) => {
				try {
					return fs.statSync(p).size >= minBytes;
				} catch {
					return false;
				}
			})
			.sort()
			.slice(0, maxImages);

		let idx = 0;
		for (const file of files) {
			idx += 1;
			const ext = path.extname(file).toLowerCase() || '.png';
			const outName = `pdf-extract-${String(idx).padStart(2, '0')}${ext === '.ppm' ? '.png' : ext}`;
			let bytes = fs.readFileSync(file);
			let finalName = outName;
			if (ext === '.ppm') {
				const pngOut = path.join(tmpDir, outName);
				const conv = spawnSync('convert', [file, pngOut], { encoding: 'utf8', timeout: 30_000 });
				if (conv.status === 0 && fs.existsSync(pngOut)) {
					bytes = fs.readFileSync(pngOut);
					finalName = outName;
				} else {
					continue;
				}
			}
			const pageGuess =
				listed.status === 0
					? Number(
							String(listed.stdout || '')
								.split('\n')
								.find((line) => line.includes(path.basename(file).replace(/\.\w+$/, '')))
								?.trim()
								.split(/\s+/)[1],
						) || null
					: null;
			const { visual } = await attachVisualFile({
				profileId: options.profileId,
				fileName: finalName,
				bytes,
				title: `PDF figure ${idx}`,
				kind: options.kind || 'pdf_extract',
				runOcr: options.runOcr !== false,
				pdfSource: path.basename(pdfPath),
				pdfPage: Number.isFinite(pageGuess as number) ? (pageGuess as number) : null,
			});
			visuals.push(visual);
		}
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
	return visuals;
}

export function mergeVisualsIntoMetadata(
	metadata: Record<string, unknown> | null | undefined,
	incoming: ProfileVisual[],
): Record<string, unknown> {
	const base = { ...(metadata || {}) };
	const existing = readProfileVisuals(base);
	const byFile = new Map(existing.map((v) => [v.fileName, v]));
	for (const v of incoming) {
		byFile.set(v.fileName, v);
	}
	base.visuals = [...byFile.values()];
	base.visualsUpdatedAt = new Date().toISOString();
	return base;
}

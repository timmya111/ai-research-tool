import { spawnSync } from 'node:child_process';
import { htmlToPlainText, suggestNomenclatureFromImage, suggestTitleFromPaste } from '@/lib/research/ollamaVision';
import { ingestNote } from '@/lib/research/knowledge/ingest';
import { MAX_DOCUMENT_CHARS, type KnowledgeSourceType } from '@/lib/research/knowledge/types';

const TEXT_EXTS = new Set([
	'.txt',
	'.md',
	'.markdown',
	'.csv',
	'.tsv',
	'.json',
	'.html',
	'.htm',
	'.xml',
	'.log',
	'.yml',
	'.yaml',
]);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff']);

/** Cap for text injected into a single chat ask (separate from knowledge store limit). */
const MAX_CHAT_CONTEXT_CHARS = 14_000;

function extOf(name: string): string {
	const m = String(name || '')
		.toLowerCase()
		.match(/(\.[a-z0-9]+)$/);
	return m?.[1] || '';
}

function truncateText(text: string): string {
	const t = String(text || '');
	if (t.length <= MAX_DOCUMENT_CHARS) return t;
	return `${t.slice(0, MAX_DOCUMENT_CHARS - 80)}\n\n…[truncated for knowledge store limit]`;
}

function truncateChatContext(text: string): string {
	const t = String(text || '');
	if (t.length <= MAX_CHAT_CONTEXT_CHARS) return t;
	return `${t.slice(0, MAX_CHAT_CONTEXT_CHARS - 80)}\n\n…[truncated for chat attachment context]`;
}

function extractPdfText(buffer: Buffer): string {
	const result = spawnSync('pdftotext', ['-layout', '-nopgbrk', '-', '-'], {
		input: buffer,
		encoding: 'buffer',
		maxBuffer: 200 * 1024 * 1024,
	});
	if (result.status !== 0) {
		const err = String(result.stderr || result.error || 'pdftotext failed');
		throw new Error(`PDF text extract failed: ${err.slice(0, 200)}`);
	}
	return Buffer.from(result.stdout || []).toString('utf8');
}

export type AttachmentIngestResult = {
	id?: string;
	projectId?: string;
	title: string;
	sourceType: KnowledgeSourceType;
	skipped?: boolean;
	suggestedTitle?: string;
	detectedUrl?: string | null;
	ocrModel?: string;
	logoOrBrand?: string | null;
	/** Full text / OCR for chat ask context. */
	extractedText?: string;
	/** Short analysis (vision summary, extract notes). */
	analysisSummary?: string;
	analysisKind?: 'ocr' | 'pdf_text' | 'plain_text' | 'none';
	fileName?: string;
	persisted?: boolean;
	visionOk?: boolean;
	visionError?: string | null;
};

export async function ingestPastedContent(options: {
	projectId: string;
	text: string;
	title?: string;
	url?: string | null;
}): Promise<AttachmentIngestResult> {
	const raw = String(options.text || '');
	const looksHtml = /<\/?[a-z][\s\S]*>/i.test(raw);
	const plain = looksHtml ? htmlToPlainText(raw) : raw;
	const text = truncateText(plain);
	const url = options.url != null ? String(options.url).trim() || null : null;
	const title =
		String(options.title || '').trim() || suggestTitleFromPaste(raw, url) || 'pasted note';
	const saved = await ingestNote({
		projectId: options.projectId,
		title,
		text,
		url,
		sourceType: 'note',
		metadata: { kind: 'paste', pastedAsHtml: looksHtml },
	});
	return {
		id: saved.id,
		projectId: saved.projectId,
		title: saved.title,
		sourceType: 'note',
		skipped: saved.skipped,
		suggestedTitle: title,
		detectedUrl: url,
		extractedText: truncateChatContext(plain),
		analysisSummary: 'Pasted text attached to this question.',
		analysisKind: 'plain_text',
		persisted: true,
	};
}

export async function ingestUploadedFile(options: {
	projectId?: string | null;
	fileName: string;
	mimeType?: string;
	bytes: Buffer;
	title?: string;
	/** Persist into the knowledge project (default true when projectId set). */
	persist?: boolean;
	/** Use fuller OCR + analysis for chat ask context. */
	forChat?: boolean;
}): Promise<AttachmentIngestResult> {
	const fileName = String(options.fileName || 'upload').slice(0, 180);
	const ext = extOf(fileName);
	const mime = String(options.mimeType || '').toLowerCase();
	const isImage = IMAGE_EXTS.has(ext) || mime.startsWith('image/');
	const isPdf = ext === '.pdf' || mime === 'application/pdf';
	const isText =
		TEXT_EXTS.has(ext) ||
		mime.startsWith('text/') ||
		mime === 'application/json' ||
		mime === 'application/xml';
	const projectId = options.projectId ? String(options.projectId).trim() : '';
	const persist = Boolean(projectId) && options.persist !== false;
	const forChat = options.forChat !== false;

	if (isImage) {
		const b64 = options.bytes.toString('base64');
		const vision = await suggestNomenclatureFromImage({
			imageBase64: b64,
			fileName,
			purpose: forChat ? 'chat' : 'library',
		});
		const title =
			String(options.title || '').trim() ||
			vision.suggestedTitle ||
			fileName.replace(/\.[a-z0-9]+$/i, '') ||
			'screenshot';
		const bodyParts = [
			`## Screenshot / image attachment`,
			`- File: ${fileName}`,
			vision.detectedUrl ? `- Detected URL: ${vision.detectedUrl}` : null,
			vision.logoOrBrand ? `- Logo/brand: ${vision.logoOrBrand}` : null,
			vision.model ? `- OCR model: ${vision.model}` : null,
			vision.analysisSummary ? `\n## Analysis\n${vision.analysisSummary}` : null,
			'',
			'## Extracted text',
			vision.ocrText || '(no readable text detected)',
		].filter(Boolean);
		const text = truncateText(bodyParts.join('\n'));
		const chatParts = [
			vision.analysisSummary ? `Analysis: ${vision.analysisSummary}` : null,
			vision.detectedUrl ? `Detected URL: ${vision.detectedUrl}` : null,
			vision.logoOrBrand ? `Logo/brand: ${vision.logoOrBrand}` : null,
			vision.ocrText ? `OCR text:\n${vision.ocrText}` : 'OCR text: (none detected)',
		].filter(Boolean);
		const extractedText = truncateChatContext(chatParts.join('\n\n'));
		const analysisSummary =
			vision.analysisSummary ||
			(vision.ok
				? `Image OCR via ${vision.model || 'vision model'}.`
				: vision.error || 'Vision OCR unavailable.');

		let savedId: string | undefined;
		let savedProjectId: string | undefined;
		let skipped: boolean | undefined;
		if (persist) {
			const saved = await ingestNote({
				projectId,
				title,
				text,
				url: vision.detectedUrl || null,
				sourceType: 'image',
				metadata: {
					kind: 'image',
					fileName,
					mimeType: mime || null,
					ocrModel: vision.model || null,
					logoOrBrand: vision.logoOrBrand || null,
					bytes: options.bytes.length,
					visionOk: vision.ok,
					visionError: vision.error || null,
					forChat: true,
				},
			});
			savedId = saved.id;
			savedProjectId = saved.projectId;
			skipped = saved.skipped;
		}

		return {
			id: savedId,
			projectId: savedProjectId,
			title,
			sourceType: 'image',
			skipped,
			suggestedTitle: title,
			detectedUrl: vision.detectedUrl || null,
			ocrModel: vision.model,
			logoOrBrand: vision.logoOrBrand || null,
			extractedText,
			analysisSummary,
			analysisKind: 'ocr',
			fileName,
			persisted: persist,
			visionOk: vision.ok,
			visionError: vision.error || null,
		};
	}

	let extracted = '';
	let analysisKind: AttachmentIngestResult['analysisKind'] = 'none';
	let analysisSummary = '';
	if (isPdf) {
		extracted = extractPdfText(options.bytes);
		analysisKind = 'pdf_text';
		analysisSummary = extracted.trim()
			? `PDF text extracted with pdftotext (${extracted.trim().length.toLocaleString()} chars).`
			: 'PDF text extract was empty (likely a scanned PDF).';
	} else if (isText) {
		extracted = options.bytes.toString('utf8');
		if (ext === '.html' || ext === '.htm' || /<\/?[a-z][\s\S]*>/i.test(extracted)) {
			extracted = htmlToPlainText(extracted);
		}
		analysisKind = 'plain_text';
		analysisSummary = `Plain text / document extract (${extracted.trim().length.toLocaleString()} chars).`;
	} else {
		throw new Error(
			`Unsupported file type (${fileName || mime || 'unknown'}). Use text/markdown/csv/json/html/pdf or an image/screenshot.`,
		);
	}

	const text = truncateText(
		[`## Uploaded file: ${fileName}`, '', extracted.trim() || '(empty extract)'].join('\n'),
	);
	const title =
		String(options.title || '').trim() ||
		suggestTitleFromPaste(extracted, null) ||
		fileName.replace(/\.[a-z0-9]+$/i, '') ||
		'upload';
	const extractedText = truncateChatContext(extracted.trim() || '(empty extract)');

	let savedId: string | undefined;
	let savedProjectId: string | undefined;
	let skipped: boolean | undefined;
	if (persist) {
		const saved = await ingestNote({
			projectId,
			title,
			text,
			sourceType: 'file',
			metadata: {
				kind: 'file',
				fileName,
				mimeType: mime || null,
				bytes: options.bytes.length,
				ext,
				forChat: true,
			},
		});
		savedId = saved.id;
		savedProjectId = saved.projectId;
		skipped = saved.skipped;
	}

	return {
		id: savedId,
		projectId: savedProjectId,
		title,
		sourceType: 'file',
		skipped,
		suggestedTitle: title,
		extractedText,
		analysisSummary,
		analysisKind,
		fileName,
		persisted: persist,
	};
}

/** Format one or more chat attachments into prompt context for this ask. */
export function formatAttachmentContextForPrompt(
	attachments: Array<{
		fileName?: string;
		title?: string;
		analysisSummary?: string;
		extractedText?: string;
		analysisKind?: string;
		ocrModel?: string;
	}>,
): string {
	const parts: string[] = [];
	for (const [i, a] of attachments.entries()) {
		const label = a.title || a.fileName || `attachment ${i + 1}`;
		const kind = a.analysisKind || 'file';
		const header = [
			`### User-attached for this question: ${label}`,
			`- Kind: ${kind}`,
			a.fileName ? `- File: ${a.fileName}` : null,
			a.ocrModel ? `- OCR model: ${a.ocrModel}` : null,
			a.analysisSummary ? `- Analysis: ${a.analysisSummary}` : null,
		]
			.filter(Boolean)
			.join('\n');
		const body = String(a.extractedText || '').trim() || '(no extract)';
		parts.push(`${header}\n\n${body}`);
	}
	if (!parts.length) return '';
	return [
		'## Attachments for this question',
		'The user dragged these files into the ask box. Treat them as primary evidence for this question (ahead of general knowledge-store retrieval).',
		'',
		...parts,
	].join('\n');
}

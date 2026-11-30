'use client';

import {
	forwardRef,
	useCallback,
	useImperativeHandle,
	useRef,
	useState,
} from 'react';

/** Per-file upload limit for chat drag-drop / file picker. */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 8;
export const MAX_UPLOAD_LABEL = '200 MB';

const ACCEPT =
	'.pdf,.txt,.md,.markdown,.csv,.tsv,.json,.html,.htm,.xml,.log,.yml,.yaml,text/*,application/pdf,application/json,image/*,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff';

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function formatBytes(n: number): string {
	if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
	if (n >= 1024 * 1024) return `${Math.round(n / (1024 * 1024))} MB`;
	if (n >= 1024) return `${Math.round(n / 1024)} KB`;
	return `${n} B`;
}

export type ChatAttachmentResult = {
	fileName: string;
	title: string;
	sourceType?: string;
	extractedText?: string;
	analysisSummary?: string;
	analysisKind?: string;
	ocrModel?: string;
	detectedUrl?: string | null;
	logoOrBrand?: string | null;
	persisted?: boolean;
	documentId?: string;
	visionOk?: boolean;
	visionError?: string | null;
};

type Props = {
	projectId: string | null;
	disabled?: boolean;
	/** Fired after OCR/extract succeeds — assets are meant for the current ask. */
	onAttached?: (info: {
		title?: string;
		titles?: string[];
		count?: number;
		attachments: ChatAttachmentResult[];
	}) => void;
	onError?: (message: string) => void;
	onBusyChange?: (busy: boolean) => void;
	/** Hide the paperclip button (drag-drop only). */
	hideButton?: boolean;
};

export type ComposerAttachHandle = {
	uploadFiles: (files: FileList | File[] | null) => Promise<void>;
	openFilePicker: () => void;
	busy: boolean;
};

export const ComposerAttach = forwardRef<ComposerAttachHandle, Props>(
	function ComposerAttach(
		{ projectId, disabled, onAttached, onError, onBusyChange, hideButton = false },
		ref,
	) {
		const [busy, setBusy] = useState(false);
		const fileRef = useRef<HTMLInputElement | null>(null);

		const setBusyState = useCallback(
			(next: boolean) => {
				setBusy(next);
				onBusyChange?.(next);
			},
			[onBusyChange],
		);

		const readResponse = async (res: Response): Promise<Record<string, unknown>> => {
			const body = await res.text();
			try {
				const data: unknown = JSON.parse(body);
				if (isRecord(data)) return data;
				throw new Error('Invalid response');
			} catch {
				const detail = body
					.replace(/<[^>]*>/g, ' ')
					.replace(/\s+/g, ' ')
					.trim()
					.slice(0, 240);
				throw new Error(detail || `Request failed (${res.status})`);
			}
		};

		const uploadFiles = useCallback(
			async (files: FileList | File[] | null) => {
				const input = fileRef.current;
				if (!files || files.length === 0) {
					if (input) input.value = '';
					return;
				}
				const list = Array.from(files);
				if (list.length > MAX_UPLOAD_FILES) {
					onError?.(`Choose no more than ${MAX_UPLOAD_FILES} files at a time.`);
					if (input) input.value = '';
					return;
				}
				const oversized = list.find((file) => file.size > MAX_UPLOAD_BYTES);
				if (oversized) {
					onError?.(
						`${oversized.name} is ${formatBytes(oversized.size)} — max ${MAX_UPLOAD_LABEL} per file.`,
					);
					if (input) input.value = '';
					return;
				}
				setBusyState(true);
				try {
					const form = new FormData();
					if (projectId) form.set('projectId', projectId);
					form.set('forChat', '1');
					form.set('persist', projectId ? '1' : '0');
					for (const file of list) {
						form.append('files', file);
					}
					const res = await fetch('/api/knowledge/attachments', {
						method: 'POST',
						body: form,
					});
					const data = await readResponse(res);
					const results = Array.isArray(data.results) ? data.results : [];
					if (!res.ok || data.ok !== true) {
						const firstErr = results.find(
							(r) => isRecord(r) && r.ok !== true && typeof r.error === 'string',
						)?.error;
						throw new Error(
							(typeof firstErr === 'string' && firstErr) ||
								(typeof data.error === 'string' && data.error) ||
								`upload failed (${res.status})`,
						);
					}
					const successful = results.filter((r) => isRecord(r) && r.ok === true);
					const attachments: ChatAttachmentResult[] = successful.map((result) => {
						const r = result as Record<string, unknown>;
						return {
							fileName:
								(typeof r.fileName === 'string' && r.fileName) ||
								(typeof r.title === 'string' && r.title) ||
								'file',
							title:
								(typeof r.title === 'string' && r.title) ||
								(typeof r.suggestedTitle === 'string' && r.suggestedTitle) ||
								(typeof r.fileName === 'string' && r.fileName) ||
								'attachment',
							sourceType: typeof r.sourceType === 'string' ? r.sourceType : undefined,
							extractedText:
								typeof r.extractedText === 'string' ? r.extractedText : undefined,
							analysisSummary:
								typeof r.analysisSummary === 'string' ? r.analysisSummary : undefined,
							analysisKind:
								typeof r.analysisKind === 'string' ? r.analysisKind : undefined,
							ocrModel: typeof r.ocrModel === 'string' ? r.ocrModel : undefined,
							detectedUrl:
								typeof r.detectedUrl === 'string' ? r.detectedUrl : null,
							logoOrBrand:
								typeof r.logoOrBrand === 'string' ? r.logoOrBrand : null,
							persisted: r.persisted === true,
							documentId: typeof r.id === 'string' ? r.id : undefined,
							visionOk: typeof r.visionOk === 'boolean' ? r.visionOk : undefined,
							visionError:
								typeof r.visionError === 'string' ? r.visionError : null,
						};
					});
					const titles = attachments.map((a) => a.title).filter(Boolean);
					const okCount = attachments.length;
					const failures = results.filter((r) => isRecord(r) && r.ok !== true);
					onAttached?.({
						title: titles[0],
						titles,
						count: okCount,
						attachments,
					});
					if (failures.length) {
						onError?.(
							`Processed ${okCount} file${okCount === 1 ? '' : 's'}; ${failures
								.map((failure) => {
									if (!isRecord(failure)) return 'File: upload failed';
									const fileName =
										typeof failure.fileName === 'string' ? failure.fileName : 'File';
									const error =
										typeof failure.error === 'string' ? failure.error : 'upload failed';
									return `${fileName}: ${error}`;
								})
								.join('; ')}`,
						);
					}
				} catch (e: unknown) {
					onError?.(e instanceof Error ? e.message : String(e));
				} finally {
					setBusyState(false);
					if (input) input.value = '';
				}
			},
			[projectId, onAttached, onError, setBusyState],
		);

		const openFilePicker = useCallback(() => {
			if (disabled || busy) return;
			fileRef.current?.click();
		}, [disabled, busy]);

		useImperativeHandle(
			ref,
			() => ({
				uploadFiles,
				openFilePicker,
				busy,
			}),
			[uploadFiles, openFilePicker, busy],
		);

		return (
			<div className="relative flex flex-col items-stretch">
				{!hideButton ? (
					<button
						type="button"
						disabled={disabled || busy}
						aria-label={`Attach file or image for this question (max ${MAX_UPLOAD_LABEL}). Or drag onto the ask box.`}
						title={`Attach for this question (max ${MAX_UPLOAD_LABEL}). Images are OCR’d automatically.`}
						onClick={openFilePicker}
						className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#3b82f6]/40 bg-[lab(5_4.06_-17.11_/0.55)] text-sm font-bold leading-none text-[#e8eeff] hover:bg-[lab(5_4.06_-17.11_/0.75)] disabled:cursor-wait disabled:opacity-60"
					>
						{busy ? '…' : '📎'}
					</button>
				) : null}
				<input
					ref={fileRef}
					type="file"
					multiple
					accept={ACCEPT}
					className="hidden"
					onChange={(e) => void uploadFiles(e.target.files)}
				/>
			</div>
		);
	},
);

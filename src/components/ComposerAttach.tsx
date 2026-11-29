'use client';

import { useEffect, useRef, useState } from 'react';

type AttachMode = 'menu' | 'note' | 'paste' | null;

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const MAX_UPLOAD_FILES = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

type Props = {
	projectId: string | null;
	disabled?: boolean;
	onAttached?: (info: { title?: string; titles?: string[]; count?: number }) => void;
	onError?: (message: string) => void;
};

export function ComposerAttach({ projectId, disabled, onAttached, onError }: Props) {
	const [open, setOpen] = useState<AttachMode>(null);
	const [busy, setBusy] = useState(false);
	const [title, setTitle] = useState('');
	const [text, setText] = useState('');
	const [url, setUrl] = useState('');
	const rootRef = useRef<HTMLDivElement | null>(null);
	const fileRef = useRef<HTMLInputElement | null>(null);
	const imageRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		if (!open) return;
		const onDoc = (e: MouseEvent) => {
			const el = rootRef.current;
			if (!el) return;
			if (e.target instanceof Node && !el.contains(e.target)) setOpen(null);
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') setOpen(null);
		};
		document.addEventListener('mousedown', onDoc);
		window.addEventListener('keydown', onKey);
		return () => {
			document.removeEventListener('mousedown', onDoc);
			window.removeEventListener('keydown', onKey);
		};
	}, [open]);

	const requireProject = () => {
		if (projectId) return true;
		onError?.('Select or create a knowledge project before attaching.');
		return false;
	};

	const readResponse = async (res: Response): Promise<Record<string, unknown>> => {
		const body = await res.text();
		try {
			const data: unknown = JSON.parse(body);
			if (isRecord(data)) return data;
			throw new Error('Invalid response');
		} catch {
			const detail = body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
			throw new Error(detail || `Request failed (${res.status})`);
		}
	};

	const saveJson = async (body: Record<string, unknown>) => {
		if (!requireProject()) return;
		setBusy(true);
		try {
			const res = await fetch('/api/knowledge/attachments', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ projectId, ...body }),
			});
			const data = await readResponse(res);
			if (!res.ok || data.ok !== true) {
				throw new Error(
					(typeof data.error === 'string' && data.error) || `attach failed (${res.status})`,
				);
			}
			setTitle('');
			setText('');
			setUrl('');
			setOpen(null);
			const savedTitle = typeof data.title === 'string' ? data.title : undefined;
			onAttached?.({ title: savedTitle, titles: savedTitle ? [savedTitle] : [], count: 1 });
		} catch (e: unknown) {
			onError?.(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const uploadFiles = async (files: FileList | File[] | null, kind: 'file' | 'image') => {
		const input = kind === 'file' ? fileRef.current : imageRef.current;
		if (!files || files.length === 0) {
			if (input) input.value = '';
			return;
		}
		if (!projectId) {
			requireProject();
			if (input) input.value = '';
			return;
		}
		if (files.length > MAX_UPLOAD_FILES) {
			onError?.(`Choose no more than ${MAX_UPLOAD_FILES} files at a time.`);
			if (input) input.value = '';
			return;
		}
		const oversized = Array.from(files).find((file) => file.size > MAX_UPLOAD_BYTES);
		if (oversized) {
			onError?.(`${oversized.name} exceeds the 12 MiB per-file upload limit.`);
			if (input) input.value = '';
			return;
		}
		setBusy(true);
		try {
			const form = new FormData();
			form.set('projectId', projectId);
			if (title.trim()) form.set('title', title.trim());
			for (const file of Array.from(files)) {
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
			const okCount = successful.length;
			const titles = successful
				.map((result) => (typeof result.title === 'string' ? result.title : ''))
				.filter(Boolean);
			const firstTitle =
				titles[0];
			const failures = results.filter(
				(r) => isRecord(r) && r.ok !== true,
			);
			setTitle('');
			setOpen(null);
			onAttached?.({ title: firstTitle, titles, count: okCount });
			if (failures.length) {
				onError?.(
					`Uploaded ${okCount} file${okCount === 1 ? '' : 's'}; ${failures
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
			setBusy(false);
			if (input) input.value = '';
		}
	};

	return (
		<div ref={rootRef} className="relative flex flex-col items-stretch">
			<button
				type="button"
				disabled={disabled || busy}
				aria-label="Attach note, paste, file, or screenshot"
				title="Attach note / paste / files / screenshots"
				aria-expanded={open != null}
				onClick={() => setOpen((v) => (v ? null : 'menu'))}
				className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#3b82f6]/40 bg-[lab(5_4.06_-17.11_/0.55)] text-sm font-bold leading-none text-[#e8eeff] hover:bg-[lab(5_4.06_-17.11_/0.75)] disabled:cursor-wait disabled:opacity-60"
			>
				{busy ? '…' : '+'}
			</button>

			{open === 'menu' ? (
				<div
					role="menu"
					className="absolute bottom-[calc(100%+6px)] right-0 z-50 w-56 overflow-hidden rounded-lg border border-[#3b82f6]/40 bg-[#050a1c] text-[#e8eeff] shadow-lg"
				>
					<p className="border-b border-[var(--app-border)] px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide opacity-60">
						Add to knowledge
					</p>
					<button
						type="button"
						role="menuitem"
						className="block w-full cursor-pointer px-2.5 py-2 text-left text-xs hover:bg-[lab(5_4.06_-17.11_/0.65)]"
						onClick={() => setOpen('note')}
					>
						Note
					</button>
					<button
						type="button"
						role="menuitem"
						className="block w-full cursor-pointer px-2.5 py-2 text-left text-xs hover:bg-[lab(5_4.06_-17.11_/0.65)]"
						onClick={() => setOpen('paste')}
					>
						Paste web content
					</button>
					<button
						type="button"
						role="menuitem"
						className="block w-full cursor-pointer px-2.5 py-2 text-left text-xs hover:bg-[lab(5_4.06_-17.11_/0.65)]"
						onClick={() => fileRef.current?.click()}
					>
						Upload documents
					</button>
					<button
						type="button"
						role="menuitem"
						className="block w-full cursor-pointer px-2.5 py-2 text-left text-xs hover:bg-[lab(5_4.06_-17.11_/0.65)]"
						onClick={() => imageRef.current?.click()}
					>
						Screenshot / image
						<span className="mt-0.5 block text-[10px] font-normal opacity-60">
							OCR names from URL / logo / text
						</span>
					</button>
				</div>
			) : null}

			{open === 'note' || open === 'paste' ? (
				<div className="absolute bottom-[calc(100%+6px)] right-0 z-50 w-[min(92vw,22rem)] rounded-lg border border-[#3b82f6]/40 bg-[#050a1c] p-2.5 text-[#e8eeff] shadow-lg">
					<p className="m-0 mb-2 text-xs font-semibold">
						{open === 'paste' ? 'Paste saved web content' : 'Add note'}
					</p>
					<input
						value={title}
						onChange={(e) => setTitle(e.target.value)}
						placeholder={open === 'paste' ? 'Title (optional — auto from content/URL)' : 'Title (optional)'}
						className="mb-1.5 w-full rounded-md border border-[var(--app-border)] bg-transparent px-2 py-1.5 text-xs"
					/>
					{open === 'paste' ? (
						<input
							value={url}
							onChange={(e) => setUrl(e.target.value)}
							placeholder="Source URL (optional)"
							className="mb-1.5 w-full rounded-md border border-[var(--app-border)] bg-transparent px-2 py-1.5 text-xs"
						/>
					) : null}
					<textarea
						value={text}
						onChange={(e) => setText(e.target.value)}
						rows={6}
						placeholder={
							open === 'paste'
								? 'Paste article text or HTML copied from the web…'
								: 'Write a freeform research note…'
						}
						className="mb-2 w-full resize-y rounded-md border border-[var(--app-border)] bg-transparent px-2 py-1.5 text-xs"
					/>
					<div className="flex justify-end gap-1.5">
						<button
							type="button"
							className="cursor-pointer rounded-md border border-[var(--app-border)] px-2 py-1 text-[11px]"
							onClick={() => setOpen('menu')}
							disabled={busy}
						>
							Back
						</button>
						<button
							type="button"
							disabled={busy || !text.trim()}
							className="cursor-pointer rounded-md border-none bg-[#F97316] px-2.5 py-1 text-[11px] font-semibold text-white disabled:opacity-50"
							onClick={() =>
								void saveJson(
									open === 'paste'
										? { mode: 'paste', text, title: title || undefined, url: url || undefined }
										: { mode: 'note', text, title: title || undefined },
								)
							}
						>
							{busy ? 'Saving…' : 'Save'}
						</button>
					</div>
				</div>
			) : null}

			<input
				ref={fileRef}
				type="file"
				multiple
				accept=".pdf,.txt,.md,.markdown,.csv,.tsv,.json,.html,.htm,.xml,.log,.yml,.yaml,text/*,application/pdf,application/json"
				className="hidden"
				onChange={(e) => void uploadFiles(e.target.files, 'file')}
			/>
			<input
				ref={imageRef}
				type="file"
				multiple
				accept="image/*,.png,.jpg,.jpeg,.webp,.gif"
				className="hidden"
				onChange={(e) => void uploadFiles(e.target.files, 'image')}
			/>
		</div>
	);
}

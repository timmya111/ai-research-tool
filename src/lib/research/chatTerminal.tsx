'use client';

import { Fragment, type ReactNode } from 'react';

/** Split user bubble text from trailing `📎 Attached: a, b` line. */
export function splitUserAttachments(content: string): {
	body: string;
	attachments: string[];
} {
	const raw = String(content || '');
	const m = /\n\n📎 Attached:\s*(.+)\s*$/.exec(raw);
	if (!m) return { body: raw, attachments: [] };
	const body = raw.slice(0, m.index).trimEnd();
	const attachments = m[1]
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	return { body, attachments };
}

export function attachmentIcon(name: string): string {
	const n = String(name || '').toLowerCase();
	if (/\.pdf(\b|$)/.test(n) || /\bpdf\b/.test(n)) return '📄';
	if (/\.(png|jpe?g|gif|webp|tiff?|bmp)(\b|$)/.test(n) || /\bocr\b/.test(n)) return '🖼';
	if (/\.(txt|md|markdown|html?|csv|tsv|json|xml)(\b|$)/.test(n)) return '📝';
	if (/\.(docx?|rtf|odt)(\b|$)/.test(n)) return '📃';
	return '📎';
}

/**
 * Colorize research keywords in plain text for the terminal chat view.
 * Safe to run on segments that are already outside markdown tokens.
 */
export function colorizeTerminalPlain(text: string, keyOffset = 0): ReactNode[] {
	const src = String(text || '');
	if (!src) return [];
	const re =
		/(\bCRD[#:\s]*\d+\b|\b(?:Firm|Individual)\s+CRD#?\b|\b(?:Observation)\b|\bWorth a closer look\b|\bStronger indicators?\b|\b(?:WD|QCD|MD|AFF|POA|REL|MTG|DTD|DLC|LIS|JUD|UCC)\b(?:\s*#?\s*[\dA-Za-z-]+)?|\bError:\b|\bhttps?:\/\/[^\s)>\]]+|\b\d{4}-\d{2}-\d{2}\b)/gi;
	const nodes: ReactNode[] = [];
	let last = 0;
	let m: RegExpExecArray | null;
	let key = keyOffset;
	while ((m = re.exec(src)) != null) {
		if (m.index > last) nodes.push(src.slice(last, m.index));
		const token = m[0];
		const lower = token.toLowerCase();
		let cls = 'chat-term-kw';
		if (/^crd/.test(lower) || /crd#$/.test(lower) || /^(firm|individual)\s+crd/.test(lower)) {
			cls = 'chat-term-kw chat-term-kw-crd';
		} else if (lower === 'observation') {
			cls = 'chat-term-kw chat-term-kw-obs';
		} else if (lower.startsWith('worth a closer')) {
			cls = 'chat-term-kw chat-term-kw-look';
		} else if (lower.startsWith('stronger')) {
			cls = 'chat-term-kw chat-term-kw-strong';
		} else if (/^(wd|qcd|md|aff|poa|rel|mtg|dtd|dlc|lis|jud|ucc)\b/i.test(token)) {
			cls = 'chat-term-kw chat-term-kw-inst';
		} else if (lower.startsWith('error:')) {
			cls = 'chat-term-kw chat-term-kw-error';
		} else if (/^https?:\/\//i.test(token)) {
			cls = 'chat-term-kw chat-term-kw-url';
		} else if (/^\d{4}-\d{2}-\d{2}$/.test(token)) {
			cls = 'chat-term-kw chat-term-kw-date';
		}
		if (cls.includes('kw-url')) {
			nodes.push(
				<a
					key={key++}
					href={token}
					target="_blank"
					rel="noreferrer"
					className={cls}
				>
					{token}
				</a>,
			);
		} else {
			nodes.push(
				<span key={key++} className={cls}>
					{token}
				</span>,
			);
		}
		last = m.index + token.length;
	}
	if (last < src.length) nodes.push(src.slice(last));
	return nodes.length ? nodes : [src];
}

/** Render plain (non-markdown) user text with keyword colors + line breaks. */
export function TerminalPlain({ text }: { text: string }) {
	const lines = String(text || '').split('\n');
	return (
		<span className="chat-term-plain whitespace-pre-wrap">
			{lines.map((line, i) => (
				<Fragment key={i}>
					{colorizeTerminalPlain(line, i * 100)}
					{i < lines.length - 1 ? <br /> : null}
				</Fragment>
			))}
		</span>
	);
}

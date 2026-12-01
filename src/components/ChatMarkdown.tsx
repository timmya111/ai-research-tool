'use client';

import { Fragment, type ReactNode } from 'react';
import { colorizeTerminalPlain } from '@/lib/research/chatTerminal';

type Block =
	| { type: 'table'; headers: string[]; rows: string[][] }
	| { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
	| { type: 'hr' }
	| { type: 'list'; ordered: boolean; items: string[] }
	| { type: 'paragraph'; text: string }
	| { type: 'blank' };

function isTableSep(line: string): boolean {
	const t = line.trim();
	if (!t.includes('|')) return false;
	return /^\|?[\s:|-]+\|[\s:|-]*\|?$/.test(t) && /-+/.test(t);
}

function splitRow(line: string): string[] {
	let s = line.trim();
	if (s.startsWith('|')) s = s.slice(1);
	if (s.endsWith('|')) s = s.slice(0, -1);
	return s.split('|').map((c) => c.trim());
}

function looksLikeTableStart(lines: string[], i: number): boolean {
	const a = lines[i]?.trim() ?? '';
	const b = lines[i + 1]?.trim() ?? '';
	if (!a.includes('|') || !b) return false;
	return isTableSep(b) && splitRow(a).length >= 2;
}

function parseBlocks(src: string): Block[] {
	const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
	const blocks: Block[] = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i] ?? '';
		const trimmed = line.trim();

		if (!trimmed) {
			blocks.push({ type: 'blank' });
			i += 1;
			continue;
		}

		if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
			blocks.push({ type: 'hr' });
			i += 1;
			continue;
		}

		const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed);
		if (heading) {
			blocks.push({
				type: 'heading',
				level: Math.min(4, heading[1].length) as 1 | 2 | 3 | 4,
				text: heading[2].trim(),
			});
			i += 1;
			continue;
		}

		if (looksLikeTableStart(lines, i)) {
			const headers = splitRow(lines[i] ?? '');
			i += 2; // skip header + separator
			const rows: string[][] = [];
			while (i < lines.length) {
				const rowLine = lines[i] ?? '';
				if (!rowLine.trim() || !rowLine.includes('|') || isTableSep(rowLine)) break;
				const cells = splitRow(rowLine);
				while (cells.length < headers.length) cells.push('');
				rows.push(cells.slice(0, Math.max(headers.length, cells.length)));
				i += 1;
			}
			blocks.push({ type: 'table', headers, rows });
			continue;
		}

		const ordered = /^\d+\.\s+/.test(trimmed);
		const unordered = /^[-*+]\s+/.test(trimmed);
		if (ordered || unordered) {
			const items: string[] = [];
			while (i < lines.length) {
				const itemLine = (lines[i] ?? '').trim();
				if (!itemLine) break;
				if (ordered && !/^\d+\.\s+/.test(itemLine)) break;
				if (unordered && !/^[-*+]\s+/.test(itemLine)) break;
				items.push(itemLine.replace(ordered ? /^\d+\.\s+/ : /^[-*+]\s+/, ''));
				i += 1;
			}
			blocks.push({ type: 'list', ordered, items });
			continue;
		}

		const para: string[] = [line];
		i += 1;
		while (i < lines.length) {
			const next = lines[i] ?? '';
			const nt = next.trim();
			if (!nt) break;
			if (/^#{1,4}\s+/.test(nt) || /^---+$/.test(nt) || looksLikeTableStart(lines, i)) break;
			if (/^\d+\.\s+/.test(nt) || /^[-*+]\s+/.test(nt)) break;
			para.push(next);
			i += 1;
		}
		blocks.push({ type: 'paragraph', text: para.join('\n') });
	}

	return blocks;
}

function isNumericCell(text: string): boolean {
	const t = text.replace(/\*\*/g, '').replace(/,/g, '').trim();
	if (!t || t === '—' || t === '-') return false;
	return /^-?\d+(\.\d+)?%?$/.test(t) || /^m\s*[≥>=]?\s*\d/i.test(t);
}

/** Inline markdown: **bold**, `code`, [text](url) + terminal keyword colors on plain spans. */
function renderInline(text: string): ReactNode[] {
	const nodes: ReactNode[] = [];
	const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
	let last = 0;
	let m: RegExpExecArray | null;
	let key = 0;
	while ((m = re.exec(text)) != null) {
		if (m.index > last) {
			nodes.push(...colorizeTerminalPlain(text.slice(last, m.index), key));
			key += 40;
		}
		const token = m[0];
		if (token.startsWith('**')) {
			nodes.push(
				<strong key={key++} className="chat-term-strong font-semibold">
					{token.slice(2, -2)}
				</strong>,
			);
		} else if (token.startsWith('`')) {
			nodes.push(
				<code key={key++} className="chat-term-code">
					{token.slice(1, -1)}
				</code>,
			);
		} else {
			const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
			if (link) {
				nodes.push(
					<a
						key={key++}
						href={link[2]}
						target="_blank"
						rel="noreferrer"
						className="chat-term-kw chat-term-kw-url"
					>
						{link[1]}
					</a>,
				);
			} else {
				nodes.push(token);
			}
		}
		last = m.index + token.length;
	}
	if (last < text.length) nodes.push(...colorizeTerminalPlain(text.slice(last), key));
	return nodes;
}

function TableBlock({ headers, rows }: { headers: string[]; rows: string[][] }) {
	const colCount = Math.max(headers.length, ...rows.map((r) => r.length), 0);
	const numericCols = Array.from({ length: colCount }, (_, col) => {
		const samples = rows.map((r) => r[col] ?? '').filter(Boolean);
		if (samples.length === 0) return false;
		const hits = samples.filter(isNumericCell).length;
		return hits >= Math.ceil(samples.length * 0.6);
	});

	return (
		<div className="chat-md-table-wrap my-2 max-w-full overflow-x-auto">
			<table className="chat-md-table w-max min-w-full border-collapse text-[length:var(--term-font-size,13px)] leading-snug">
				<thead>
					<tr>
						{headers.map((h, i) => (
							<th
								key={`h-${i}`}
								className={`whitespace-nowrap px-2 py-1 font-semibold ${
									numericCols[i] ? 'text-right' : 'text-left'
								}`}
							>
								{renderInline(h)}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((row, ri) => (
						<tr key={`r-${ri}`}>
							{Array.from({ length: colCount }, (_, ci) => {
								const cell = row[ci] ?? '';
								return (
									<td
										key={`c-${ri}-${ci}`}
										className={`px-2 py-1 align-top ${
											numericCols[ci]
												? 'whitespace-nowrap text-right tabular-nums'
												: 'text-left'
										}`}
									>
										{renderInline(cell)}
									</td>
								);
							})}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

const headingClass: Record<1 | 2 | 3 | 4, string> = {
	1: 'chat-term-h mt-2.5 mb-1 text-[1.05em]',
	2: 'chat-term-h mt-2.5 mb-1 text-[1.02em]',
	3: 'chat-term-h mt-2 mb-1 text-[1em]',
	4: 'chat-term-h mt-1.5 mb-0.5 text-[0.98em]',
};

export default function ChatMarkdown({ content }: { content: string }) {
	const blocks = parseBlocks(content);

	return (
		<div className="chat-md chat-term-md text-[length:var(--term-font-size,13px)] leading-[var(--term-line-height,1.45)]">
			{blocks.map((block, i) => {
				if (block.type === 'blank') {
					return <div key={i} className="h-1.5" aria-hidden />;
				}
				if (block.type === 'hr') {
					return <hr key={i} className="chat-term-hr my-2.5" />;
				}
				if (block.type === 'heading') {
					const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4';
					return (
						<Tag key={i} className={headingClass[block.level]}>
							<span className="chat-term-h-prefix" aria-hidden>
								{'#'.repeat(block.level)}{' '}
							</span>
							{renderInline(block.text)}
						</Tag>
					);
				}
				if (block.type === 'table') {
					return <TableBlock key={i} headers={block.headers} rows={block.rows} />;
				}
				if (block.type === 'list') {
					const ListTag = block.ordered ? 'ol' : 'ul';
					return (
						<ListTag
							key={i}
							className={`chat-term-list my-1 pl-4 ${block.ordered ? 'list-decimal' : 'list-disc'}`}
						>
							{block.items.map((item, j) => (
								<li key={j} className="my-0.5 pl-0.5">
									{renderInline(item)}
								</li>
							))}
						</ListTag>
					);
				}
				return (
					<p key={i} className="my-1 whitespace-pre-wrap">
						{block.text.split('\n').map((line, li, arr) => (
							<Fragment key={li}>
								{renderInline(line)}
								{li < arr.length - 1 ? <br /> : null}
							</Fragment>
						))}
					</p>
				);
			})}
		</div>
	);
}

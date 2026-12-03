/**
 * Markdown → sanitized HTML for profile overview summaries.
 * Uses marked for structure and isomorphic-dompurify against XSS.
 */
import DOMPurify from 'isomorphic-dompurify';
import { marked, Renderer, type Tokens } from 'marked';

const renderer = new Renderer();

renderer.strong = function strong(this: Renderer, { tokens }: Tokens.Strong) {
	const inner = tokens?.length ? this.parser.parseInline(tokens) : '';
	// Overview summaries: no bold emphasis — unwrap **…** to plain text.
	return inner;
};

renderer.em = function em(this: Renderer, { tokens }: Tokens.Em) {
	const inner = tokens?.length ? this.parser.parseInline(tokens) : '';
	// Keep italics subtle; no weight bump.
	return `<em class="summary-md__em">${inner}</em>`;
};

renderer.link = function link(this: Renderer, { href, title, tokens }: Tokens.Link) {
	const inner = tokens?.length ? this.parser.parseInline(tokens) : '';
	const safeHref = String(href || '').trim();
	if (!/^https?:\/\//i.test(safeHref) && !safeHref.startsWith('/') && !safeHref.startsWith('#')) {
		return inner;
	}
	const titleAttr = title ? ` title="${escapeAttr(title)}"` : '';
	return `<a href="${escapeAttr(safeHref)}" target="_blank" rel="noreferrer" class="summary-md__link"${titleAttr}>${inner}</a>`;
};

renderer.paragraph = function paragraph(this: Renderer, { tokens }: Tokens.Paragraph) {
	const inner = tokens?.length ? this.parser.parseInline(tokens) : '';
	return `<p class="summary-md__p">${inner}</p>`;
};

renderer.list = function list(this: Renderer, token: Tokens.List) {
	const body = token.items.map((item) => this.listitem(item)).join('');
	const tag = token.ordered ? 'ol' : 'ul';
	const cls = token.ordered ? 'summary-md__list summary-md__list--ordered' : 'summary-md__list';
	return `<${tag} class="${cls}">${body}</${tag}>`;
};

renderer.listitem = function listitem(this: Renderer, item: Tokens.ListItem) {
	const inner = item.tokens?.length ? this.parser.parse(item.tokens) : '';
	return `<li class="summary-md__item">${inner.replace(/^<p class="[^"]*">/, '').replace(/<\/p>$/, '')}</li>`;
};

renderer.codespan = ({ text }: Tokens.Codespan) =>
	`<code class="summary-md__code">${escapeHtml(text)}</code>`;

renderer.code = ({ text }: Tokens.Code) =>
	`<pre class="summary-md__pre"><code class="summary-md__pre-code">${escapeHtml(text)}</code></pre>`;

marked.use({
	renderer,
	gfm: true,
	breaks: false,
});

const ALLOWED_TAGS = [
	'p',
	'br',
	'strong',
	'em',
	'b',
	'i',
	'a',
	'ul',
	'ol',
	'li',
	'code',
	'pre',
	'span',
	'h1',
	'h2',
	'h3',
	'h4',
];
const ALLOWED_ATTR = ['href', 'title', 'target', 'rel', 'class'];

function escapeHtml(s: string): string {
	return String(s || '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function escapeAttr(s: string): string {
	return escapeHtml(s).replace(/'/g, '&#39;');
}

export function summaryMarkdownToHtml(markdown: string, { inline = false }: { inline?: boolean } = {}): string {
	const src = String(markdown || '').trim();
	if (!src) return '';
	const raw = inline ? marked.parseInline(src, { async: false }) : marked.parse(src, { async: false });
	return DOMPurify.sanitize(String(raw || ''), {
		ALLOWED_TAGS,
		ALLOWED_ATTR,
		ALLOW_DATA_ATTR: false,
	});
}

/**
 * Windowed PDF scrape (via existing fetch_url / pdftotext) + deterministic LEAD_ONLY edges.
 * Never mints FATHER_OF / SPOUSE into live graph from this path — banner / staging only.
 */
import { runResearchTool } from '@/lib/research/tools';

export type SeedGraphEdge = {
	source: string;
	target: string;
	relationType: string;
	evidenceSnippet: string;
	sourceUrl: string;
	confidence: 'high' | 'medium';
	/** Always LEAD_ONLY from seed pipeline — require RequireBeforeEdge to promote. */
	status: 'LEAD_ONLY';
};

export async function scrapePdfWindows(
	pdfUrl: string,
	targetName: string,
	sourceId?: string,
): Promise<{ status: 'ok' | 'scanned_or_empty' | 'error'; windows: string[] }> {
	try {
		const ran = await runResearchTool('fetch_url', {
			url: pdfUrl,
			maxChars: 48_000,
			maxPdfs: 0,
			downloadPdfs: false,
		});
		const r = (ran.result || {}) as Record<string, unknown>;
		const fullText = String(r.text || r.excerpt || r.body || '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!ran.ok || fullText.length < 60) {
			return { status: fullText.length ? 'scanned_or_empty' : 'error', windows: [] };
		}

		const searchTokens = [
			targetName,
			targetName.split(/\s+/).pop() || '',
			sourceId || '',
		].filter((t) => t.length > 2);

		const windows: string[] = [];
		const lowerText = fullText.toLowerCase();

		for (const token of searchTokens) {
			let idx = lowerText.indexOf(token.toLowerCase());
			while (idx !== -1 && windows.length < 8) {
				const start = Math.max(0, idx - 500);
				const end = Math.min(fullText.length, idx + token.length + 500);
				windows.push(fullText.slice(start, end));
				idx = lowerText.indexOf(token.toLowerCase(), idx + 600);
			}
			if (windows.length > 0) break;
		}

		return { status: windows.length ? 'ok' : 'scanned_or_empty', windows };
	} catch {
		return { status: 'error', windows: [] };
	}
}

export function extractDeterministicEdges(
	subject: string,
	textBlocks: { text: string; url: string }[],
	mode: 'person' | 'corporate',
): SeedGraphEdge[] {
	const edges: SeedGraphEdge[] = [];
	const seen = new Set<string>();

	const patterns =
		mode === 'person'
			? [
					{
						type: 'kin_or_spouse',
						regex:
							/(?:survived by|predeceased by|married to|wife|husband|son of|daughter of|mother|father|brother|sister|née)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})/g,
					},
					{
						type: 'maiden_name',
						regex: /([A-Z][a-z]+\s+[A-Z][a-z]+)\s*\(née\s+([A-Z][a-z]+)\)/g,
					},
				]
			: [
					{
						type: 'subsidiary_or_parent',
						regex:
							/(?:subsidiary of|wholly owned by|parent company|acquired by|merged with)\s+([A-Z][A-Za-z0-9&.,\s]{2,45}(?:Inc|LLC|Ltd|Corp|Holdings|Capital|Bank|Group|LP|PLC))/g,
					},
					{
						type: 'officer_or_agent',
						regex:
							/(?:Managing Director|Chief Executive Officer|Registered Agent|Beneficial Owner|Signatory|Trustee)[:\s-]+([A-Z][a-z]+(?:\s+[A-Z]\.?)?\s+[A-Z][a-z]+)/g,
					},
					{
						type: 'institutional_tie',
						regex:
							/(?:joint venture with|credit facility with|underwritten by|custodian)\s+([A-Z][A-Za-z0-9&.,\s]{2,45}(?:Inc|LLC|Ltd|Corp|Holdings|Capital|Bank|Group|LP|PLC))/g,
					},
				];

	for (const block of textBlocks) {
		for (const { type, regex } of patterns) {
			regex.lastIndex = 0;
			let match: RegExpExecArray | null;
			while ((match = regex.exec(block.text)) !== null) {
				const extractedEntity = String(match[type === 'maiden_name' ? 2 : 1] || '')
					.trim()
					.replace(/[.,;]$/, '');
				const edgeKey = `${subject}->${type}->${extractedEntity}`.toLowerCase();

				if (
					extractedEntity.length > 3 &&
					extractedEntity.toLowerCase() !== subject.toLowerCase() &&
					!seen.has(edgeKey)
				) {
					seen.add(edgeKey);
					edges.push({
						source: subject,
						target: extractedEntity,
						relationType: type,
						evidenceSnippet: match[0].trim().slice(0, 240),
						sourceUrl: block.url,
						confidence: /\.pdf(\?|$)/i.test(block.url) ? 'high' : 'medium',
						status: 'LEAD_ONLY',
					});
				}
			}
		}
	}

	return edges;
}

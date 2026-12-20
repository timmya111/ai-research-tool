import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { DEFAULT_RESEARCH_MODEL, ollamaChat } from '@/lib/research/ollama';
import {
	datasetIdForPreset,
	listDatasetMetaForProfile,
	loadDataset,
	type DatasetId,
} from '@/lib/research/profiles/chartDatasets';
import {
	CHART_PRESETS,
	CHART_SPEC_JSON_SCHEMA,
	parseChartSpec,
	presetToChartSpec,
	type ChartPreset,
} from '@/lib/research/profiles/chartSpec';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 90;

type Ctx = { params: Promise<{ type: string; slug: string }> };

function extractJsonObject(text: string): unknown {
	const raw = String(text || '').trim();
	if (!raw) return null;
	try {
		return JSON.parse(raw);
	} catch {
		const start = raw.indexOf('{');
		const end = raw.lastIndexOf('}');
		if (start >= 0 && end > start) {
			try {
				return JSON.parse(raw.slice(start, end + 1));
			} catch {
				return null;
			}
		}
		return null;
	}
}

export async function POST(request: Request, ctx: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { type, slug } = await ctx.params;
	const meta = listDatasetMetaForProfile(type, slug);
	if (!meta) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}

	let body: { prompt?: string; preset?: string; grain?: string } = {};
	try {
		body = (await request.json()) as typeof body;
	} catch {
		body = {};
	}

	const presetRaw = String(body.preset || '').trim() as ChartPreset;
	const prompt = String(body.prompt || '').trim();

	// Deterministic presets — no Ollama.
	if (presetRaw && (CHART_PRESETS as readonly string[]).includes(presetRaw)) {
		const spec = presetToChartSpec(presetRaw, meta.profile.name);
		const series = loadDataset(meta.profile, datasetIdForPreset(presetRaw), {
			grain: (body.grain as 'year') || 'year',
			limit: 5000,
		});
		return NextResponse.json(
			{
				ok: true,
				mode: 'preset',
				spec,
				datasets: { [series.dataset_id]: series },
				profile: meta.profile,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	}

	if (!prompt) {
		return NextResponse.json(
			{ ok: false, error: 'Provide preset or prompt' },
			{ status: 400 },
		);
	}

	const catalog = meta.datasets.map((d) => ({
		dataset_id: d.dataset_id,
		columns: d.columns,
		row_count: d.row_count,
		date_min: d.date_min,
		date_max: d.date_max,
		sample: d.sample,
	}));

	const userPrompt = `Profile: ${meta.profile.name} (${meta.profile.slug}, type=${meta.profile.profile_type})

Available datasets (numbers live in SQLite — pick dataset_id and keys only; never invent values):
${JSON.stringify(catalog, null, 2)}

User request: ${prompt}

Return one Chart Spec JSON object. Prefer datasets with row_count > 0. Use dataZoom true for long time ranges. tooltip_fields must include exact date/time keys and source/tier when present.`;

	try {
		const { message } = await ollamaChat({
			model: DEFAULT_RESEARCH_MODEL,
			think: false,
			optionMode: 'tool',
			format: CHART_SPEC_JSON_SCHEMA,
			activityLabel: `Chart spec: ${meta.profile.name}`,
			ollamaOptions: { temperature: 0.1, num_predict: 768 },
			messages: [
				{
					role: 'system',
					content:
						'You design research chart specs as JSON only. Choose chart_type, dataset_id, axes, tooltip_fields, and optional markLine annotations. Never invent numeric series — bind dataset_id to the catalog.',
				},
				{ role: 'user', content: userPrompt },
			],
		});

		const parsed = parseChartSpec(extractJsonObject(message.content || ''));
		if (!parsed) {
			return NextResponse.json(
				{ ok: false, error: 'Model returned invalid chart spec', raw: message.content },
				{ status: 502 },
			);
		}

		const series = loadDataset(meta.profile, parsed.dataset_id as DatasetId, {
			grain: (body.grain as 'year') || 'year',
			limit: 5000,
		});

		return NextResponse.json(
			{
				ok: true,
				mode: 'ollama',
				spec: parsed,
				datasets: { [series.dataset_id]: series },
				profile: meta.profile,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const msg = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: msg }, { status: 500 });
	}
}

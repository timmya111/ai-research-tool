/**
 * Text-to-image via local ComfyUI sidecar (:8188), pinned to the 5060 Ti.
 * Default workflow: Z-Image-Turbo (UNET + Qwen CLIP + Flux VAE).
 * Saves under .data/charts so /api/charts/<id> can serve the PNG.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
	chartFilePath,
	chartMimeType,
	ensureChartsDir,
} from '@/lib/research/charts/paths';

export type GenerateImageArgs = {
	prompt?: string;
	negativePrompt?: string;
	width?: number;
	height?: number;
	steps?: number;
	seed?: number;
	/** Diffusion / UNET filename under models/diffusion_models */
	unet?: string;
	/** CLIP / text encoder under models/text_encoders */
	clip?: string;
	/** VAE under models/vae */
	vae?: string;
	/** Legacy alias — treated as unet name if provided */
	checkpoint?: string;
};

export type GenerateImageResult = {
	ok: true;
	chartId: string;
	imageUrl: string;
	imagePath: string;
	mimeType: string;
	format: 'png';
	title: string;
	prompt: string;
	unet: string;
	clip: string;
	vae: string;
	comfyOrigin: string;
	hint: string;
};

function comfyOrigin(): string {
	const raw = String(process.env.COMFYUI_ORIGIN || '')
		.trim()
		.replace(/\/$/, '');
	return raw || 'http://127.0.0.1:8188';
}

function clampDim(n: unknown, fallback: number): number {
	const v = Number(n);
	if (!Number.isFinite(v)) return fallback;
	const rounded = Math.round(v / 8) * 8;
	return Math.max(256, Math.min(1280, rounded));
}

type ObjectInfo = Record<
	string,
	{ input?: { required?: Record<string, unknown> } }
>;

async function fetchObjectInfo(origin: string): Promise<ObjectInfo | null> {
	try {
		const res = await fetch(`${origin}/object_info`, { signal: AbortSignal.timeout(8_000) });
		if (!res.ok) return null;
		return (await res.json()) as ObjectInfo;
	} catch {
		return null;
	}
}

function comboNames(info: ObjectInfo | null, classType: string, field: string): string[] {
	const req = info?.[classType]?.input?.required?.[field];
	if (!Array.isArray(req) || !Array.isArray(req[0])) return [];
	return (req[0] as unknown[]).map(String).filter(Boolean);
}

function pickName(available: string[], preferred: string[], envKey: string): string | null {
	const fromEnv = String(process.env[envKey] || '').trim();
	if (fromEnv && (available.length === 0 || available.includes(fromEnv))) return fromEnv;
	for (const p of preferred) {
		if (available.includes(p)) return p;
	}
	// Prefer z-image / turbo / int8 names when listing
	const ranked = [...available].sort((a, b) => {
		const score = (n: string) => {
			const s = n.toLowerCase();
			if (/z_image_turbo.*int8/.test(s)) return 0;
			if (/z_image_turbo/.test(s)) return 1;
			if (/flux.*klein|klein/.test(s)) return 2;
			if (/fp8_mixed|int8/.test(s)) return 3;
			return 5;
		};
		return score(a) - score(b) || a.localeCompare(b);
	});
	return ranked[0] || preferred[0] || null;
}

/**
 * Official Z-Image-Turbo txt2img graph (Comfy-Org template):
 * UNETLoader → ModelSamplingAuraFlow → KSampler
 * CLIPLoader(lumina2) → CLIPTextEncode → (+ ConditioningZeroOut as negative)
 * EmptySD3LatentImage → KSampler → VAEDecode → SaveImage
 */
function buildZImageWorkflow(opts: {
	unet: string;
	clip: string;
	vae: string;
	prompt: string;
	width: number;
	height: number;
	steps: number;
	seed: number;
}): Record<string, unknown> {
	return {
		'30': {
			class_type: 'CLIPLoader',
			inputs: {
				clip_name: opts.clip,
				type: 'lumina2',
				device: 'default',
			},
		},
		'29': {
			class_type: 'VAELoader',
			inputs: { vae_name: opts.vae },
		},
		'28': {
			class_type: 'UNETLoader',
			inputs: {
				unet_name: opts.unet,
				weight_dtype: 'default',
			},
		},
		'27': {
			class_type: 'CLIPTextEncode',
			inputs: {
				text: opts.prompt,
				clip: ['30', 0],
			},
		},
		'33': {
			class_type: 'ConditioningZeroOut',
			inputs: { conditioning: ['27', 0] },
		},
		'13': {
			class_type: 'EmptySD3LatentImage',
			inputs: {
				width: opts.width,
				height: opts.height,
				batch_size: 1,
			},
		},
		'11': {
			class_type: 'ModelSamplingAuraFlow',
			inputs: {
				shift: 3,
				model: ['28', 0],
			},
		},
		'3': {
			class_type: 'KSampler',
			inputs: {
				seed: opts.seed,
				steps: opts.steps,
				cfg: 1,
				sampler_name: 'res_multistep',
				scheduler: 'simple',
				denoise: 1,
				model: ['11', 0],
				positive: ['27', 0],
				negative: ['33', 0],
				latent_image: ['13', 0],
			},
		},
		'8': {
			class_type: 'VAEDecode',
			inputs: {
				samples: ['3', 0],
				vae: ['29', 0],
			},
		},
		'9': {
			class_type: 'SaveImage',
			inputs: {
				filename_prefix: 'research_z_image',
				images: ['8', 0],
			},
		},
	};
}

async function waitForImage(
	origin: string,
	promptId: string,
	timeoutMs = 240_000,
): Promise<{ filename: string; subfolder: string; type: string }> {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		const res = await fetch(`${origin}/history/${promptId}`, {
			signal: AbortSignal.timeout(10_000),
		});
		if (res.ok) {
			const hist = (await res.json()) as Record<
				string,
				{
					outputs?: Record<
						string,
						{ images?: Array<{ filename: string; subfolder?: string; type?: string }> }
					>;
					status?: { status_str?: string; completed?: boolean };
				}
			>;
			const entry = hist[promptId];
			if (entry?.outputs) {
				for (const node of Object.values(entry.outputs)) {
					const img = node.images?.[0];
					if (img?.filename) {
						return {
							filename: img.filename,
							subfolder: img.subfolder || '',
							type: img.type || 'output',
						};
					}
				}
			}
			const st = entry?.status?.status_str;
			if (st === 'error') {
				throw new Error('ComfyUI reported error status for this prompt');
			}
		}
		await new Promise((r) => setTimeout(r, 1200));
	}
	throw new Error('ComfyUI timed out waiting for image');
}

async function downloadComfyImage(
	origin: string,
	meta: { filename: string; subfolder: string; type: string },
): Promise<Buffer> {
	const url = new URL('/view', origin);
	url.searchParams.set('filename', meta.filename);
	if (meta.subfolder) url.searchParams.set('subfolder', meta.subfolder);
	url.searchParams.set('type', meta.type || 'output');
	const res = await fetch(url.toString(), { signal: AbortSignal.timeout(60_000) });
	if (!res.ok) throw new Error(`ComfyUI /view HTTP ${res.status}`);
	return Buffer.from(await res.arrayBuffer());
}

export async function generateImageWithComfy(args: GenerateImageArgs): Promise<GenerateImageResult> {
	const prompt = String(args.prompt || '').trim();
	if (!prompt) throw new Error('prompt required');
	const origin = comfyOrigin();
	const width = clampDim(args.width, 1024);
	const height = clampDim(args.height, 1024);
	// Z-Image-Turbo is distilled for ~8 steps
	const steps = Math.max(4, Math.min(30, Math.floor(Number(args.steps) || 8)));
	const seed =
		Number.isFinite(Number(args.seed)) && Number(args.seed) >= 0
			? Math.floor(Number(args.seed))
			: Math.floor(Math.random() * 2 ** 31);

	let healthOk = false;
	try {
		const health = await fetch(`${origin}/`, { signal: AbortSignal.timeout(3_000) });
		healthOk = health.ok;
	} catch {
		healthOk = false;
	}
	if (!healthOk) {
		throw new Error(
			`ComfyUI not reachable at ${origin}. Start: bash ~/.grok/long-running-background-tasks/run_comfyui.sh after weights are in models/diffusion_models + text_encoders + vae.`,
		);
	}

	const info = await fetchObjectInfo(origin);
	const unets = comboNames(info, 'UNETLoader', 'unet_name');
	const clips = comboNames(info, 'CLIPLoader', 'clip_name');
	const vaes = comboNames(info, 'VAELoader', 'vae_name');

	const unetPreferred = [
		String(args.unet || args.checkpoint || '').trim(),
		'z_image_turbo_int8_convrot.safetensors',
		'z_image_turbo_bf16.safetensors',
	].filter(Boolean);
	const clipPreferred = [
		String(args.clip || '').trim(),
		'qwen_3_4b_fp8_mixed.safetensors',
		'qwen_3_4b.safetensors',
	].filter(Boolean);
	const vaePreferred = [String(args.vae || '').trim(), 'ae.safetensors'].filter(Boolean);

	const unet = pickName(unets, unetPreferred, 'COMFYUI_UNET');
	const clip = pickName(clips, clipPreferred, 'COMFYUI_CLIP');
	const vae = pickName(vaes, vaePreferred, 'COMFYUI_VAE');

	if (!unet || !clip || !vae) {
		throw new Error(
			`Z-Image-Turbo weights missing. Need files under ComfyUI/models/: diffusion_models/z_image_turbo_*.safetensors, text_encoders/qwen_3_4b*.safetensors, vae/ae.safetensors. Seen unets=${unets.length} clips=${clips.length} vaes=${vaes.length}.`,
		);
	}

	const workflow = buildZImageWorkflow({
		unet,
		clip,
		vae,
		prompt,
		width,
		height,
		steps,
		seed,
	});

	const queueRes = await fetch(`${origin}/prompt`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ prompt: workflow }),
		signal: AbortSignal.timeout(30_000),
	});
	const queueText = await queueRes.text();
	if (!queueRes.ok) {
		throw new Error(`ComfyUI /prompt HTTP ${queueRes.status}: ${queueText.slice(0, 300)}`);
	}
	let queued: { prompt_id?: string; error?: unknown; node_errors?: unknown };
	try {
		queued = JSON.parse(queueText) as {
			prompt_id?: string;
			error?: unknown;
			node_errors?: unknown;
		};
	} catch {
		throw new Error(`ComfyUI /prompt returned non-JSON: ${queueText.slice(0, 200)}`);
	}
	const nodeErrors =
		queued.node_errors && typeof queued.node_errors === 'object'
			? Object.keys(queued.node_errors as object)
			: [];
	if (queued.error || nodeErrors.length > 0) {
		throw new Error(
			`ComfyUI rejected prompt: ${JSON.stringify(queued.error || queued.node_errors).slice(0, 500)}`,
		);
	}
	const promptId = String(queued.prompt_id || '');
	if (!promptId) throw new Error('ComfyUI did not return prompt_id');

	const meta = await waitForImage(origin, promptId);
	const buffer = await downloadComfyImage(origin, meta);

	ensureChartsDir();
	const chartId = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
	const imagePath = chartFilePath(chartId, 'png');
	fs.writeFileSync(imagePath, buffer);

	const title = prompt.length > 72 ? `${prompt.slice(0, 69)}…` : prompt;
	const imageUrl = `/api/charts/${chartId}`;
	return {
		ok: true,
		chartId,
		imageUrl,
		imagePath,
		mimeType: chartMimeType('png'),
		format: 'png',
		title,
		prompt,
		unet,
		clip,
		vae,
		comfyOrigin: origin,
		hint: `Embed as ![${title}](${imageUrl}). Generated with Z-Image-Turbo (${unet}) via ComfyUI.`,
	};
}

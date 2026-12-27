export type OllamaActivityTask = {
	id: string;
	kind: 'chat' | 'auto_research' | 'identity_verify' | 'timeline_sync' | 'ollama_call' | 'profiles_sync' | 'research_fill_all';
	title: string;
	step: string;
	stepNumber: number | null;
	totalSteps: number | null;
	model: string | null;
	targetSlug?: string | null;
	startedAt: string;
	updatedAt: string;
};

export type OllamaLoadedModel = {
	name: string;
	parameterSize: string | null;
	quantization: string | null;
	sizeVramGb: number | null;
	/** Bytes not on GPU (size - size_vram), when Ollama reports both. */
	sizeSystemGb: number | null;
	/** 0–100 share of model weights on GPU (null when unknown). */
	gpuPercent: number | null;
	contextLength: number | null;
	expiresAt: string | null;
};

/** Host NVIDIA adapter inventory for the Ollama status strip. */
export type OllamaGpuInfo = {
	name: string;
	uuid: string | null;
	busId: string | null;
	/** Total framebuffer VRAM in GiB (nvidia-smi MiB / 1024), or catalog estimate. */
	totalVramGb: number | null;
	usedVramGb: number | null;
	/** False when nvidia-smi cannot open the device (driver error) but the card is still present. */
	queryOk: boolean;
};

export type OllamaBackgroundWorkerStatus = {
	id: string;
	label: string;
	alive: boolean;
	state: string;
	pid: number | null;
	model: string | null;
	step: string;
	currentItem: string | null;
	enrichedTotal: number;
	total: number;
	ratePerMin: number | null;
	etaHours: number | null;
	updatedAt: string | null;
};

export type OllamaActivitySnapshot = {
	ok: boolean;
	reachable: boolean;
	activeWork: boolean;
	loadedModels: OllamaLoadedModel[];
	inAppTasks: OllamaActivityTask[];
	workers: OllamaBackgroundWorkerStatus[];
	/** Discrete NVIDIA GPUs visible to the host (incl. ones nvidia-smi cannot query). */
	gpus: OllamaGpuInfo[];
	/** Sum of per-GPU totalVramGb when known. */
	totalVramGb: number | null;
	/** Sum of per-GPU usedVramGb when known (partial if some GPUs failed query). */
	usedVramGb: number | null;
	checkedAt: string;
	/** Live SearX/fetch capture ring for Process Terminal. */
	crawlLog?: import('@/lib/research/liveCrawlLog').LiveCrawlSnapshot;

};

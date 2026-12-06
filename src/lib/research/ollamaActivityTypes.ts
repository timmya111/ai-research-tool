export type OllamaActivityTask = {
	id: string;
	kind: 'chat' | 'auto_research' | 'identity_verify' | 'timeline_sync' | 'ollama_call';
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
	/** Weights currently in GPU VRAM (0 if the runner is on CPU). */
	sizeVramGb: number | null;
	/** Weights in system RAM (Ollama size minus size_vram). */
	sizeSystemGb: number | null;
	contextLength: number | null;
	expiresAt: string | null;
};

export type OllamaGpuDeviceStatus = {
	name: string | null;
	totalGb: number | null;
	usedGb: number | null;
	freeGb: number | null;
	utilPercent: number | null;
};

export type OllamaGpuStatus = OllamaGpuDeviceStatus & {
	/** Per-device breakdown when Ollama can see more than one GPU (totals are summed). */
	devices?: OllamaGpuDeviceStatus[];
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
	gpu: OllamaGpuStatus | null;
	/** Models the running daemon reported from GET /api/tags. */
	installedCount: number;
	/** Manifests on disk (user ~/.ollama and/or the systemd ollama home). */
	diskInstalledCount: number;
	tagsError: string | null;
	defaultModel: string | null;
	version: string | null;
	inAppTasks: OllamaActivityTask[];
	workers: OllamaBackgroundWorkerStatus[];
	checkedAt: string;
};

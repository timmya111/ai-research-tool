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
	sizeVramGb: number | null;
	contextLength: number | null;
	expiresAt: string | null;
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
	checkedAt: string;
};

/**
 * Node-only server boot side effects (Ollama + kiwix-serve).
 * Imported from instrumentation.ts only when NEXT_RUNTIME === 'nodejs'
 * so Edge bundling never sees child_process / path / process.cwd.
 * Spawns are detached: `register()` must return before Next accepts requests,
 * and model pulls / VRAM warm must not block that.
 */
export async function ensureLocalSidecarsOnBoot(): Promise<void> {
	// Avoid double-spawn under Turbopack HMR re-evals
	const g = globalThis as typeof globalThis & {
		__artSidecarsEnsureStarted?: boolean;
		__artOllamaWarmStarted?: boolean;
	};
	if (g.__artSidecarsEnsureStarted) return;
	g.__artSidecarsEnsureStarted = true;

	try {
		const { spawn } = await import('node:child_process');
		const path = await import('node:path');
		const fs = await import('node:fs');
		const scripts = ['ensure-ollama.sh', 'ensure-kiwix-serve.sh', 'ensure-comfyui.sh'];
		for (const name of scripts) {
			if (name === 'ensure-kiwix-serve.sh' && process.env.SKIP_KIWIX_ENSURE === '1') continue;
			if (name === 'ensure-ollama.sh' && process.env.SKIP_OLLAMA_ENSURE === '1') continue;
			if (name === 'ensure-comfyui.sh' && process.env.SKIP_COMFYUI_ENSURE === '1') continue;
			const scriptPath = path.join(process.cwd(), 'scripts', name);
			if (!fs.existsSync(scriptPath)) continue;
			const child = spawn('bash', [scriptPath], {
				detached: true,
				stdio: 'ignore',
				env: process.env,
			});
			child.unref();
		}
	} catch (err) {
		console.warn('[instrumentation] sidecar ensure spawn failed', err);
	}

	scheduleOllamaCoreWarm(g);
}

function scheduleOllamaCoreWarm(g: { __artOllamaWarmStarted?: boolean }): void {
	if (g.__artOllamaWarmStarted) return;
	if (process.env.SKIP_OLLAMA_WARM === '1' || process.env.SKIP_OLLAMA_ENSURE === '1') return;
	g.__artOllamaWarmStarted = true;
	// Detached: do not await — Next must accept requests while weights load.
	const delayMs = Math.max(0, Number(process.env.RESEARCH_OLLAMA_WARM_DELAY_MS) || 2500);
	setTimeout(() => {
		void (async () => {
			try {
				const { warmCoreOllamaStack } = await import('@/lib/research/ollama');
				const result = await warmCoreOllamaStack();
				if (!result.ok) {
					console.warn(
						'[instrumentation] Ollama core warm incomplete',
						result.results.map((r) => `${r.model}:${r.ok ? 'ok' : r.error}`).join('; '),
					);
				} else {
					console.info(
						'[instrumentation] Ollama core warm pinned',
						result.results.map((r) => `${r.model}${r.loadDurationMs != null ? ` ${r.loadDurationMs}ms` : ''}`).join(', '),
					);
				}
			} catch (err) {
				console.warn('[instrumentation] Ollama core warm failed', err);
			}
		})();
	}, delayMs);
}

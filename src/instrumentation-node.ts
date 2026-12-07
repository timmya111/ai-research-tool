/**
 * Node-only server boot side effects (Ollama + kiwix-serve).
 * Imported from instrumentation.ts only when NEXT_RUNTIME === 'nodejs'
 * so Edge bundling never sees child_process / path / process.cwd.
 * Spawns are detached: `register()` must return before Next accepts requests,
 * and model pulls must not block that.
 */
export async function ensureLocalSidecarsOnBoot(): Promise<void> {
	// Avoid double-spawn under Turbopack HMR re-evals
	const g = globalThis as typeof globalThis & { __artSidecarsEnsureStarted?: boolean };
	if (g.__artSidecarsEnsureStarted) return;
	g.__artSidecarsEnsureStarted = true;

	try {
		const { spawn } = await import('node:child_process');
		const path = await import('node:path');
		const scripts = ['ensure-ollama.sh', 'ensure-kiwix-serve.sh', 'ensure-comfyui.sh'];
		for (const name of scripts) {
			if (name === 'ensure-kiwix-serve.sh' && process.env.SKIP_KIWIX_ENSURE === '1') continue;
			if (name === 'ensure-ollama.sh' && process.env.SKIP_OLLAMA_ENSURE === '1') continue;
			if (name === 'ensure-comfyui.sh' && process.env.SKIP_COMFYUI_ENSURE === '1') continue;
			const child = spawn('bash', [path.join(process.cwd(), 'scripts', name)], {
				detached: true,
				stdio: 'ignore',
				env: process.env,
			});
			child.unref();
		}
	} catch (err) {
		console.warn('[instrumentation] sidecar ensure spawn failed', err);
	}
}

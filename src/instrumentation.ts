/**
 * Next.js server boot hook — ensure Ollama and offline Wikipedia (kiwix-serve) are up.
 * Node-only work lives in instrumentation-node.ts so Edge never loads
 * child_process / path / process.cwd (see Next instrumentation docs).
 */
export async function register() {
	if (process.env.NEXT_RUNTIME === 'nodejs') {
		const { ensureLocalSidecarsOnBoot } = await import('./instrumentation-node');
		await ensureLocalSidecarsOnBoot();
	}
}

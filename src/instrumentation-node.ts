/**
 * Node-only server boot side effects (kiwix-serve ensure).
 * Imported from instrumentation.ts only when NEXT_RUNTIME === 'nodejs'
 * so Edge bundling never sees child_process / path / process.cwd.
 */
export async function ensureKiwixOnBoot(): Promise<void> {
	if (process.env.SKIP_KIWIX_ENSURE === '1') return;

	// Avoid double-spawn under Turbopack HMR re-evals
	const g = globalThis as typeof globalThis & { __artKiwixEnsureStarted?: boolean };
	if (g.__artKiwixEnsureStarted) return;
	g.__artKiwixEnsureStarted = true;

	try {
		const { spawn } = await import('node:child_process');
		const path = await import('node:path');
		const script = path.join(process.cwd(), 'scripts', 'ensure-kiwix-serve.sh');
		const child = spawn('bash', [script], {
			detached: true,
			stdio: 'ignore',
			env: process.env,
		});
		child.unref();
	} catch (err) {
		console.warn('[instrumentation] kiwix ensure spawn failed', err);
	}
}

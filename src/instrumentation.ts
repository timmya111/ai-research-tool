/**
 * Next.js server boot hook — ensure offline Wikipedia (kiwix-serve) is up.
 * Skipped when SKIP_KIWIX_ENSURE=1. Soft-fails so a missing ZIM/Docker never blocks the app.
 */
export async function register() {
	if (process.env.NEXT_RUNTIME === 'edge') return;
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

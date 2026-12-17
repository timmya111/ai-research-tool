import fs from 'node:fs';
import path from 'node:path';

/** Repo root: ai-research-tool (two levels up from src/lib/research/realEstateLaw). */
export function getRealEstateLawRoot(): string {
	const fromEnv = process.env.REAL_ESTATE_LAW_DIR?.trim();
	if (fromEnv) return path.resolve(fromEnv);
	// src/lib/research/realEstateLaw → ../../../../.data/real-estate-law
	return path.resolve(process.cwd(), '.data', 'real-estate-law');
}

export function getRealEstateLawDbPath(): string {
	const fromEnv = process.env.REAL_ESTATE_LAW_DB?.trim();
	if (fromEnv) return path.resolve(fromEnv);
	return path.join(getRealEstateLawRoot(), 'real_estate_law.sqlite');
}

export function getRealEstateLawSchemaPath(): string {
	return path.join(getRealEstateLawRoot(), 'schema', 'real_estate_law.sql');
}

export function getRealEstateLawSeedDir(): string {
	return path.join(getRealEstateLawRoot(), 'seeds');
}

export function ensureRealEstateLawDirs(): void {
	const root = getRealEstateLawRoot();
	for (const d of [root, path.join(root, 'schema'), path.join(root, 'seeds')]) {
		fs.mkdirSync(d, { recursive: true });
	}
}

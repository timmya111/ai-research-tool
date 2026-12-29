import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';

export type ResearchNote = {
	id: string;
	title: string;
	body: string;
	createdAt: string;
	updatedAt: string;
	source: string;
	linkedProfileId: string | null;
};

function nowIso(): string {
	return new Date().toISOString();
}

function rowToNote(row: Record<string, unknown>): ResearchNote {
	return {
		id: String(row.id || ''),
		title: String(row.title || ''),
		body: String(row.body || ''),
		createdAt: String(row.created_at || ''),
		updatedAt: String(row.updated_at || ''),
		source: String(row.source || 'chat'),
		linkedProfileId: row.linked_profile_id != null ? String(row.linked_profile_id) : null,
	};
}

export function ensureResearchNotesTable(dbOverride?: DatabaseSync): void {
	const db = dbOverride ?? getProfilesDb();
	db.exec(`
CREATE TABLE IF NOT EXISTS research_notes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'chat',
  linked_profile_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_research_notes_updated ON research_notes(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_research_notes_title ON research_notes(lower(title));
`);
}

export function countResearchNotes(dbOverride?: DatabaseSync): number {
	const db = dbOverride ?? getProfilesDb();
	ensureResearchNotesTable(db);
	const row = db.prepare(`SELECT COUNT(*) AS c FROM research_notes`).get() as { c?: number } | undefined;
	return Number(row?.c || 0);
}

export function listResearchNotes(
	opts: { q?: string; limit?: number; offset?: number } = {},
	dbOverride?: DatabaseSync,
): { notes: ResearchNote[]; total: number } {
	const db = dbOverride ?? getProfilesDb();
	ensureResearchNotesTable(db);
	const limit = Math.max(1, Math.min(200, Number(opts.limit || 60)));
	const offset = Math.max(0, Number(opts.offset || 0));
	const q = String(opts.q || '').trim().toLowerCase();

	if (q) {
		const like = `%${q.replace(/[%_]/g, '')}%`;
		const totalRow = db
			.prepare(
				`SELECT COUNT(*) AS c FROM research_notes
         WHERE lower(title) LIKE ? OR lower(body) LIKE ?`,
			)
			.get(like, like) as { c?: number } | undefined;
		const rows = db
			.prepare(
				`SELECT * FROM research_notes
         WHERE lower(title) LIKE ? OR lower(body) LIKE ?
         ORDER BY updated_at DESC
         LIMIT ? OFFSET ?`,
			)
			.all(like, like, limit, offset) as Array<Record<string, unknown>>;
		return { notes: rows.map(rowToNote), total: Number(totalRow?.c || 0) };
	}

	const totalRow = db.prepare(`SELECT COUNT(*) AS c FROM research_notes`).get() as { c?: number } | undefined;
	const rows = db
		.prepare(
			`SELECT * FROM research_notes
       ORDER BY updated_at DESC
       LIMIT ? OFFSET ?`,
		)
		.all(limit, offset) as Array<Record<string, unknown>>;
	return { notes: rows.map(rowToNote), total: Number(totalRow?.c || 0) };
}

export function getResearchNote(id: string, dbOverride?: DatabaseSync): ResearchNote | null {
	const db = dbOverride ?? getProfilesDb();
	ensureResearchNotesTable(db);
	const row = db.prepare(`SELECT * FROM research_notes WHERE id = ? LIMIT 1`).get(id) as
		| Record<string, unknown>
		| undefined;
	return row ? rowToNote(row) : null;
}

export function saveResearchNote(
	opts: {
		id?: string;
		title: string;
		body: string;
		source?: string;
		linkedProfileId?: string | null;
	},
	dbOverride?: DatabaseSync,
): { ok: true; note: ResearchNote; created: boolean } | { ok: false; error: string } {
	const db = dbOverride ?? getProfilesDb();
	ensureResearchNotesTable(db);
	const title = String(opts.title || '').trim();
	const bodyRaw = String(opts.body ?? '');
	// Keep leading indentation (markdown code / lists); only strip trailing whitespace.
	const body = bodyRaw.replace(/^\uFEFF/, '').replace(/\s+$/u, '');
	if (!title && !body.trim()) return { ok: false, error: 'title or body required' };
	const resolvedTitle =
		title || body.split('\n').find((l) => l.trim())?.trim().slice(0, 120) || 'Untitled note';
	const now = nowIso();
	const existingId = opts.id ? String(opts.id).trim() : '';
	if (existingId) {
		const prev = getResearchNote(existingId, db);
		if (!prev) return { ok: false, error: 'Note not found' };
		const source =
			opts.source != null ? String(opts.source).trim() || prev.source : prev.source;
		const linked =
			opts.linkedProfileId === undefined
				? prev.linkedProfileId
				: opts.linkedProfileId != null && String(opts.linkedProfileId).trim()
					? String(opts.linkedProfileId).trim()
					: null;
		db.prepare(
			`UPDATE research_notes
       SET title = ?, body = ?, updated_at = ?, source = ?, linked_profile_id = ?
       WHERE id = ?`,
		).run(resolvedTitle, body, now, source, linked, existingId);
		const note = getResearchNote(existingId, db);
		if (!note) return { ok: false, error: 'Note update failed' };
		return { ok: true, note, created: false };
	}

	const source = String(opts.source || 'chat').trim() || 'chat';
	const linked =
		opts.linkedProfileId != null && String(opts.linkedProfileId).trim()
			? String(opts.linkedProfileId).trim()
			: null;
	const id = crypto.randomUUID();
	db.prepare(
		`INSERT INTO research_notes(id, title, body, created_at, updated_at, source, linked_profile_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
	).run(id, resolvedTitle, body, now, now, source, linked);
	const note = getResearchNote(id, db);
	if (!note) return { ok: false, error: 'Note create failed' };
	return { ok: true, note, created: true };
}

export function deleteResearchNote(
	id: string,
	dbOverride?: DatabaseSync,
): { ok: true; removed: boolean } | { ok: false; error: string } {
	const db = dbOverride ?? getProfilesDb();
	ensureResearchNotesTable(db);
	const info = db.prepare(`DELETE FROM research_notes WHERE id = ?`).run(id) as { changes?: number };
	return { ok: true, removed: Number(info.changes || 0) > 0 };
}

/** Chat tool entrypoint. */
export async function saveNoteTool(args: {
	title?: string;
	body?: string;
	id?: string;
	source?: string;
	linkedProfileId?: string;
}): Promise<Record<string, unknown>> {
	const result = saveResearchNote({
		id: args.id,
		title: String(args.title || ''),
		body: String(args.body || ''),
		source: args.source || 'chat-save-note',
		linkedProfileId: args.linkedProfileId,
	});
	if (!result.ok) return { ok: false, error: result.error };
	return {
		ok: true,
		created: result.created,
		note: result.note,
		total: countResearchNotes(),
	};
}

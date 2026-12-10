/**
 * Watch-rule notifications: stack conditions; alert when enough become true/false
 * as new profile/article signals arrive (organic “paths cross”).
 */

export type NotificationConditionKind =
	/** Profile name / slug / alias contains text. */
	| 'profile_mentions'
	/** Profile has an identifier scheme (optional exact value). */
	| 'profile_has_id'
	/** Profile type is person | firm | org | … */
	| 'profile_type'
	/** Timeline / summary text contains keyword. */
	| 'profile_status_text'
	/** Knowledge / article / ingest text contains keyword. */
	| 'article_mentions'
	/** Two distinct profiles share the same identifier scheme (+ optional value). */
	| 'shared_identifier_crossing'
	/** Free-tag from the evaluating event (e.g. enrich source name). */
	| 'event_tag';

export type NotificationCondition = {
	id: string;
	kind: NotificationConditionKind;
	/** When true, condition must hold; when false, must not hold. */
	expect: boolean;
	/** Kind-specific params (query, scheme, value, profileType, tag, …). */
	params: Record<string, string>;
};

export type WatchRule = {
	id: string;
	title: string;
	enabled: boolean;
	/** Fire when at least this many conditions match their expect (default 2). */
	minMatch: number;
	conditions: NotificationCondition[];
	createdAt: string;
	updatedAt: string;
	/** Optional cooldown seconds between fires for the same rule (default 3600). */
	cooldownSec?: number;
	lastFiredAt?: string | null;
};

export type AlertEvidence = {
	conditionId: string;
	kind: NotificationConditionKind;
	matched: boolean;
	detail: string;
};

export type AlertItem = {
	id: string;
	ruleId: string;
	ruleTitle: string;
	firedAt: string;
	summary: string;
	evidence: AlertEvidence[];
	read: boolean;
	hrefs: string[];
	/** Event that triggered evaluation. */
	trigger?: string;
};

export type NotificationEvent = {
	type:
		| 'profile_updated'
		| 'profile_enriched'
		| 'article_ingested'
		| 'manual'
		| 'heartbeat';
	at?: string;
	profileId?: string;
	profileSlug?: string;
	profileName?: string;
	profileType?: string;
	text?: string;
	tags?: string[];
	docId?: string;
	title?: string;
};

export type NotificationsStore = {
	updatedAt: string;
	rules: WatchRule[];
	inbox: AlertItem[];
};

export const CONDITION_KIND_LABELS: Record<NotificationConditionKind, string> = {
	profile_mentions: 'Profile mentions',
	profile_has_id: 'Profile has ID',
	profile_type: 'Profile type',
	profile_status_text: 'Profile status / timeline text',
	article_mentions: 'Article / ingest mentions',
	shared_identifier_crossing: 'Shared ID crossing (2+ profiles)',
	event_tag: 'Event tag',
};

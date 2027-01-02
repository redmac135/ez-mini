import type { OAuthProvider } from '@ez/auth/providers';

export interface Env {
	SESSIONS: KVNamespace;
	IDENTITY_UNLINKER: DurableObjectNamespace;
	/** Each device's sign-in sessions; see auth/device-sessions.ts. */
	DEVICE_SESSIONS: DurableObjectNamespace;
	DEVICE_REQUEST_LIMIT?: RateLimit;
	LOGIN_REQUEST_LIMIT?: RateLimit;
	LOGIN_EMAIL_LIMIT?: RateLimit;
	LINK_WRITE_LIMIT?: RateLimit;
	SUPABASE_URL: string;
	SUPABASE_PUBLISHABLE_KEY: string;
	RESEND_API_KEY?: string;
	/** Local development only; invitation mail is sent to this loopback sink. */
	DEV_MAILBOX_URL?: string;
	ENVIRONMENT?: string;
	API_PUBLIC_URL?: string;
	CORS_ORIGINS?: string;
	COOKIE_DOMAIN?: string;
	CRDT_TOPIC_SECRET?: string;
	CRDT_WORKER_KEY?: string;
	/** `enforce` refuses updates that reuse another author's Yjs client ids; otherwise they are only logged. */
	CLIENT_ID_BINDING?: string;
	/** Per-page live editing rooms. Without it, pages sync on the usual triggers only. */
	PAGE_LIVE?: DurableObjectNamespace;
	/** Photos in entries and pages; see photos/routes.ts. Without it, photo uploads answer 503. */
	PHOTOS?: R2Bucket;
	/** Google Places (New) key for place search; set with `wrangler secret put`. Search is off without it. */
	GOOGLE_PLACES_API_KEY?: string;
}

export interface StoredSession {
	sessionId: string;
	deviceId: string;
	userId: string;
	email: string | null;
	username?: string | null;
	displayName?: string | null;
	supabaseAccessToken: string;
	supabaseRefreshToken: string;
	expiresAt: number | null;
	createdAt: number;
	lastUsedAt: number;
}

export interface PublicSession {
	sessionId: string;
	userId: string;
	email: string | null;
	username: string;
	displayName: string;
	createdAt: number;
	lastUsedAt: number;
	active: boolean;
}

export interface RequestContext {
	deviceId: string;
	activeSessionId: string | null;
	/** A signed-in session of this device that the request names for itself. See SESSION_HEADER. */
	requestedSessionId?: string | null;
	headers: Headers;
}

export interface SupabaseSessionResponse {
	access_token: string;
	refresh_token: string;
	expires_at?: number;
	user: {
		id: string;
		email?: string;
		user_metadata?: Record<string, unknown>;
		identities?: SupabaseIdentity[];
	};
}

export interface SupabaseIdentity {
	identity_id: string;
	provider: string;
	identity_data?: Record<string, unknown>;
	created_at?: string;
	updated_at?: string;
}

export interface SupabaseUserProfile {
	id: string;
	email?: string;
	user_metadata?: Record<string, unknown>;
	identities?: SupabaseIdentity[];
}

export interface OAuthFlow {
	flowId: string;
	deviceId: string;
	provider: OAuthProvider;
	intent: 'sign-in' | 'link';
	codeVerifier: string;
	returnTo: string;
	sessionId: string | null;
	createdAt: number;
}

export interface RemoteRepeatHabitRow {
	id: string;
	user_id: string;
	title: string;
	target_count: number;
	recurrence: unknown;
	replaces_habit_id: string | null;
	archived_at: string | null;
	deleted_at: string | null;
	created_at: string;
	updated_at: string;
	sync_updated_at: string;
}

export interface RemoteRepeatCompletionRow {
	user_id: string;
	habit_id: string;
	completed_on: string;
	count: number;
	created_at: string;
	updated_at: string;
	sync_updated_at: string;
}

export interface RemoteJourneyEntry {
	id: string;
	user_id: string;
	text: string;
	created_at: string;
	updated_at: string;
	sync_updated_at: string;
	deleted_at: string | null;
	place?: string | null;
	/** Google place id for `place`, kept so a map can find it again; null for a typed place. */
	place_id?: string | null;
	written_at?: string | null;
	/** The time in `created_at` was chosen, not just when the entry was written. */
	time_set?: boolean;
}

export interface RemoteDistancePage {
	id: string;
	user_id: string;
	data: { name: string; text: string; positions: Record<string, { x: number; y: number }> };
	created_at: string;
	updated_at: string;
	sync_updated_at: string;
	deleted_at: string | null;
}

export interface RemoteConnectRecord {
	id: string;
	user_id: string;
	kind: 'contact' | 'interaction';
	data: Record<string, unknown>;
	created_at: string;
	updated_at: string;
	sync_updated_at: string;
	deleted_at: string | null;
}

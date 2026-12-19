import { normalizeCachedAuthSession, type AuthSessionSummary } from '@ez/auth';
import type { OfflineAuthStore, PendingAuthActions } from '@ez/account';

export const AUTH_SESSIONS_KEY = 'blank-auth-sessions';
export const AUTH_PENDING_KEY = 'blank-auth-pending';

interface Storage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

const EMPTY: PendingAuthActions = { switchTo: null, signOuts: [] };

/**
 * The signed-in accounts and the account actions waiting for the server, kept in this
 * browser's storage. Tabs share them, so a switch made in one tab while offline is what the
 * others show too. Only session summaries are kept, never tokens.
 */
export function createOfflineAuthStore(storage: Storage): OfflineAuthStore {
	return {
		readSessions() {
			try {
				const raw = storage.getItem(AUTH_SESSIONS_KEY);
				if (!raw) return null;
				const parsed = JSON.parse(raw) as unknown;
				if (!Array.isArray(parsed)) return null;
				return parsed
					.map((entry) => normalizeCachedAuthSession(entry))
					.filter((entry): entry is AuthSessionSummary => entry !== null);
			} catch {
				return null;
			}
		},
		writeSessions(sessions) {
			try {
				// Only the fields of a session summary are written, whatever the caller passes.
				const summaries = sessions
					.map((entry) => normalizeCachedAuthSession(entry))
					.filter((entry): entry is AuthSessionSummary => entry !== null);
				storage.setItem(AUTH_SESSIONS_KEY, JSON.stringify(summaries));
			} catch {
				// Storage is a cache of what the server said; the account list is rebuilt online.
			}
		},
		readPending() {
			try {
				const raw = storage.getItem(AUTH_PENDING_KEY);
				if (!raw) return { ...EMPTY };
				const parsed = JSON.parse(raw) as Partial<PendingAuthActions>;
				const switchTo = typeof parsed.switchTo === 'string' ? parsed.switchTo : null;
				return {
					switchTo,
					...(switchTo !== null &&
						typeof parsed.switchQueuedAt === 'number' &&
						Number.isFinite(parsed.switchQueuedAt) && { switchQueuedAt: parsed.switchQueuedAt }),
					signOuts: Array.isArray(parsed.signOuts)
						? parsed.signOuts.filter(
								(entry) =>
									!!entry && typeof entry.sessionId === 'string' && typeof entry.userId === 'string'
							)
						: []
				};
			} catch {
				return { ...EMPTY };
			}
		},
		writePending(pending) {
			try {
				storage.setItem(AUTH_PENDING_KEY, JSON.stringify(pending));
			} catch {
				// Without storage the action is lost on reload; the tab still shows the new account.
			}
		}
	};
}

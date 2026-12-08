/**
 * Live "something changed" notices for the open CRDT page.
 *
 * The Worker derives a per-page topic and the database sends `{ page_id, head_seq }` to
 * it after each accepted update. The browser joins that public Supabase Realtime channel
 * with the publishable key only; it never holds a Supabase credential, and document bytes
 * still come from the cookie-authenticated API. A missed ring costs nothing: the regular
 * sync triggers still catch up.
 */

export interface DoorbellChannel {
	unsubscribe(): void;
}

export interface DoorbellTransport {
	join(topic: string, onRing: (payload: unknown) => void): DoorbellChannel;
	close(): void;
}

export interface DoorbellOptions {
	/** Returns the topic for a page, or null when live updates are unavailable. */
	getTopic(pageId: string, signal: AbortSignal): Promise<string | null>;
	connect(): Promise<DoorbellTransport | null>;
	onRing(pageId: string, headSeq: string): void;
}

export interface Doorbell {
	/** Listens for one page, or none. Safe to call on every state change. */
	watch(pageId: string | null): void;
	close(): void;
}

export function createDoorbell(options: DoorbellOptions): Doorbell {
	let watchedId: string | null = null;
	let channel: DoorbellChannel | null = null;
	let pending: AbortController | null = null;
	let transport: Promise<DoorbellTransport | null> | null = null;
	const unavailable = new Set<string>();

	function stop() {
		pending?.abort();
		pending = null;
		channel?.unsubscribe();
		channel = null;
	}

	async function start(pageId: string, controller: AbortController) {
		try {
			const topic = await options.getTopic(pageId, controller.signal);
			if (controller.signal.aborted) return;
			if (!topic) {
				unavailable.add(pageId);
				return;
			}
			transport ??= options.connect().catch(() => null);
			const connected = await transport;
			if (controller.signal.aborted || !connected) return;
			channel = connected.join(topic, (payload) => {
				const ring = readRing(payload);
				if (ring && ring.pageId === pageId && watchedId === pageId) {
					options.onRing(pageId, ring.headSeq);
				}
			});
		} catch {
			// Live updates are an optimization; sync triggers still run.
		} finally {
			if (pending === controller) pending = null;
		}
	}

	return {
		watch(pageId) {
			if (pageId === watchedId) return;
			stop();
			watchedId = pageId;
			if (!pageId || unavailable.has(pageId)) return;
			const controller = new AbortController();
			pending = controller;
			void start(pageId, controller);
		},
		close() {
			stop();
			watchedId = null;
			const closing = transport;
			transport = null;
			void closing?.then((connected) => connected?.close());
		}
	};
}

function readRing(payload: unknown): { pageId: string; headSeq: string } | null {
	const body =
		payload && typeof payload === 'object' && 'payload' in payload
			? (payload as { payload: unknown }).payload
			: payload;
	if (!body || typeof body !== 'object') return null;
	const { page_id: pageId, head_seq: headSeq } = body as Record<string, unknown>;
	return typeof pageId === 'string' && typeof headSeq === 'string' && /^\d+$/.test(headSeq)
		? { pageId, headSeq }
		: null;
}

/** Supabase Realtime transport, loaded only once a CRDT page is open and online. */
export async function connectSupabaseRealtime(
	supabaseUrl: string,
	publishableKey: string
): Promise<DoorbellTransport | null> {
	if (!supabaseUrl || !publishableKey) return null;
	const { RealtimeClient } = await import('@supabase/realtime-js');
	const client = new RealtimeClient(new URL('/realtime/v1', supabaseUrl).toString(), {
		params: { apikey: publishableKey }
	});
	return {
		join(topic, onRing) {
			const channel = client
				.channel(topic, { config: { private: false, broadcast: { self: false } } })
				.on('broadcast', { event: 'doc' }, onRing)
				.subscribe();
			return { unsubscribe: () => void client.removeChannel(channel) };
		},
		close() {
			void client.removeAllChannels().finally(() => client.disconnect());
		}
	};
}

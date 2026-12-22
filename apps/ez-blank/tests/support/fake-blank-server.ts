import * as Y from 'yjs';
import type { AccountApi, DocApi, DocResponse, PushBody } from '../../src/lib/blank/sync';
import type { PageLink } from '../../src/lib/blank/local-store';

/**
 * The Blank API and database as protocol 4 behaves, in memory: pages are Yjs update logs,
 * the server decides access, and every rule the clients rely on is enforced here.
 */

export class ApiError extends Error {
	constructor(
		readonly status: number,
		message = `HTTP ${status}`
	) {
		super(message);
	}
}

interface ServerPage {
	id: string;
	owner: string;
	createdAt: string;
	updatedAt: string;
	deletedAt: string | null;
	log: Uint8Array[];
	changeSeq: number;
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));

export class FakeBlankServer {
	readonly pages = new Map<string, ServerPage>();
	/** pageId → userId → role */
	readonly shares = new Map<string, Map<string, 'view' | 'edit'>>();
	readonly links = new Map<string, { path: string; role: 'view' | 'edit' }>();
	private readonly clocks = new Map<string, number>();
	private time = Date.parse('2030-01-01T00:00:00Z');
	offline = false;
	/** Page text longer than this is refused with 413, like the Worker's size limit. */
	maxContentLength = 1_000_000;
	/** Every request, for assertions. */
	readonly requests: string[] = [];
	/** Runs before a request is answered, to interleave other work. */
	beforeAnswer: ((request: string) => Promise<void> | void) | null = null;
	/** Runs after the shared list is read and before it reaches the client, to delay an answer. */
	afterShared: ((request: string) => Promise<void> | void) | null = null;

	private now() {
		this.time += 1000;
		return new Date(this.time).toISOString();
	}

	private tick(owner: string) {
		const next = (this.clocks.get(owner) ?? 0) + 1;
		this.clocks.set(owner, next);
		return next;
	}

	private async enter(request: string) {
		this.requests.push(request);
		if (this.offline) throw new TypeError('Failed to fetch');
		await this.beforeAnswer?.(request);
		if (this.offline) throw new TypeError('Failed to fetch');
	}

	roleOf(pageId: string, userId: string): 'owner' | 'edit' | 'view' | null {
		const page = this.pages.get(pageId);
		if (!page || page.deletedAt !== null) return null;
		if (page.owner === userId) return 'owner';
		return this.shares.get(pageId)?.get(userId) ?? null;
	}

	share(pageId: string, userId: string, role: 'view' | 'edit') {
		const shares = this.shares.get(pageId) ?? new Map();
		shares.set(userId, role);
		this.shares.set(pageId, shares);
	}

	unshare(pageId: string, userId: string) {
		this.shares.get(pageId)?.delete(userId);
	}

	text(pageId: string) {
		const page = this.pages.get(pageId);
		if (!page) return null;
		const doc = new Y.Doc();
		for (const update of page.log) Y.applyUpdate(doc, update);
		const text = doc.getText('content').toString();
		doc.destroy();
		return text;
	}

	/** Writes as another client would, such as a collaborator on another device. */
	appendAs(pageId: string, update: Uint8Array) {
		const page = this.pages.get(pageId)!;
		page.log.push(update);
		page.updatedAt = this.now();
		page.changeSeq = this.tick(page.owner);
		return String(page.log.length);
	}

	private doc(page: ServerPage, since: string, role: 'owner' | 'edit' | 'view'): DocResponse {
		const head = page.log.length;
		if (BigInt(since) > BigInt(head)) throw new ApiError(409);
		if (role === 'owner') {
			return {
				role,
				head_seq: String(head),
				snapshot: null,
				updates: page.log.slice(Number(since)).map((update, index) => ({
					seq: String(Number(since) + index + 1),
					update: b64(update)
				}))
			};
		}
		return {
			role,
			head_seq: String(head),
			snapshot: b64(Y.mergeUpdates(page.log.length ? page.log : [new Uint8Array([0, 0])])),
			updates: []
		};
	}

	api(userId: string): AccountApi {
		return {
			feed: async (since) => {
				await this.enter(`${userId} GET feed ${since}`);
				const cursor = this.clocks.get(userId) ?? 0;
				return {
					cursor: String(cursor),
					pages: [...this.pages.values()]
						.filter(
							(page) => page.owner === userId && (since === null || page.changeSeq > Number(since))
						)
						.sort((left, right) => left.changeSeq - right.changeSeq)
						.map((page) => ({
							id: page.id,
							created_at: page.createdAt,
							updated_at: page.updatedAt,
							deleted_at: page.deletedAt,
							head_seq: String(page.log.length)
						}))
				};
			},
			shared: async () => {
				await this.enter(`${userId} GET shared`);
				const answer = {
					pages: [...this.pages.values()]
						.filter((page) => page.deletedAt === null && page.owner !== userId)
						.flatMap((page) => {
							const role = this.shares.get(page.id)?.get(userId);
							return role
								? [
										{
											id: page.id,
											role,
											created_at: page.createdAt,
											updated_at: page.updatedAt,
											head_seq: String(page.log.length)
										}
									]
								: [];
						})
				};
				await this.afterShared?.(`${userId} GET shared`);
				return answer;
			},
			getDoc: async (pageId, since) => {
				await this.enter(`${userId} GET doc ${pageId} ${since}`);
				const role = this.roleOf(pageId, userId);
				if (!role) throw new ApiError(404);
				return this.doc(this.pages.get(pageId)!, since, role);
			},
			pushDoc: async (pageId, body: PushBody) => {
				await this.enter(`${userId} POST doc ${pageId}${body.create ? ' create' : ''}`);
				{
					const sized = new Y.Doc();
					for (const update of this.pages.get(pageId)?.log ?? []) Y.applyUpdate(sized, update);
					Y.applyUpdate(sized, unb64(body.update));
					const tooLarge = sized.getText('content').length > this.maxContentLength;
					sized.destroy();
					if (tooLarge) throw new ApiError(413);
				}
				if (body.create) {
					const existing = this.pages.get(pageId);
					if (existing && (existing.owner !== userId || existing.deletedAt))
						throw new ApiError(404);
					if (!existing) {
						const now = this.now();
						this.pages.set(pageId, {
							id: pageId,
							owner: userId,
							createdAt: body.created_at ?? now,
							updatedAt: now,
							deletedAt: null,
							log: [],
							changeSeq: this.tick(userId)
						});
					}
				}
				const role = this.roleOf(pageId, userId);
				if (!role) throw new ApiError(404);
				if (role === 'view') throw new ApiError(403);
				// The Worker validates the update by applying it.
				const doc = new Y.Doc();
				for (const update of this.pages.get(pageId)!.log) Y.applyUpdate(doc, update);
				Y.applyUpdate(doc, unb64(body.update));
				doc.destroy();
				return { seq: this.appendAs(pageId, unb64(body.update)) };
			},
			deletePage: async (pageId) => {
				await this.enter(`${userId} DELETE ${pageId}`);
				const page = this.pages.get(pageId);
				if (!page || page.owner !== userId) return { deleted: false };
				if (!page.deletedAt) {
					page.deletedAt = this.now();
					page.changeSeq = this.tick(userId);
				}
				return { deleted: true };
			}
		};
	}

	linkApi(link: PageLink): DocApi {
		const find = () => {
			for (const [pageId, entry] of this.links) {
				if (entry.path === link.path && entry.role === link.role) return pageId;
			}
			return null;
		};
		return {
			getDoc: async (pageId, since) => {
				await this.enter(`link GET doc ${pageId} ${since}`);
				const page = this.pages.get(pageId);
				if (find() !== pageId || !page || page.deletedAt) throw new ApiError(404);
				return this.doc(page, since, link.role);
			},
			pushDoc: async (pageId, body) => {
				await this.enter(`link POST doc ${pageId}`);
				const page = this.pages.get(pageId);
				if (find() !== pageId || !page || page.deletedAt) throw new ApiError(404);
				if (link.role !== 'edit') throw new ApiError(403);
				return { seq: this.appendAs(pageId, unb64(body.update)) };
			}
		};
	}
}

#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';

/**
 * Checks Blank's page sync, sharing, invitation email and live relay end to end against the
 * local development stack: the development Worker on :1350, the Supabase stand-in on :54321
 * (`node supabase/dev/stack.mjs up`) and the invitation mailbox on :1354. Accounts sign in
 * with real one-time codes, read from the stand-in's mail catcher. It uses only `.test`
 * addresses and never reaches anything outside this machine.
 *
 *   node apps/api/scripts/dev-stack-check.mjs
 */

const API = process.env.EZ_DEV_API ?? 'http://127.0.0.1:1350/v1';
const MAILPIT = process.env.EZ_DEV_MAILPIT ?? 'http://127.0.0.1:54324';
const MAILBOX = process.env.EZ_DEV_MAILBOX ?? 'http://127.0.0.1:1354';
const ORIGIN = 'http://localhost:1351';
const VERSION = { 'x-ez-client': 'blank@0.2.0', 'x-ez-sync-protocol': '4' };

for (const url of [API, MAILPIT, MAILBOX]) {
	if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url)) {
		throw new Error(`Refusing a non-local address: ${url}`);
	}
}

const run = randomUUID().slice(0, 8);
const address = (name) => `${name}-${run}@ez-mini.test`;
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const unb64 = (text) => new Uint8Array(Buffer.from(text, 'base64'));
let failures = 0;

function check(label, condition, detail = '') {
	if (condition) process.stdout.write(`ok   ${label}\n`);
	else {
		failures += 1;
		process.stdout.write(`FAIL ${label}${detail ? `: ${detail}` : ''}\n`);
	}
}

/** One browser's cookies, as the Worker sets them. */
class Device {
	cookies = new Map();
	async request(path, { method = 'GET', body, headers = {} } = {}) {
		const response = await fetch(`${API}${path}`, {
			method,
			headers: {
				...VERSION,
				origin: ORIGIN,
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
				cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
				...headers
			},
			body: body === undefined ? undefined : JSON.stringify(body)
		});
		for (const header of response.headers.getSetCookie()) {
			const [pair] = header.split(';');
			const index = pair.indexOf('=');
			this.cookies.set(pair.slice(0, index), pair.slice(index + 1));
		}
		const text = await response.text();
		let json = null;
		try {
			json = text ? JSON.parse(text) : null;
		} catch {
			json = text;
		}
		return { status: response.status, body: json };
	}
}

async function latestCode(email, after) {
	for (let attempt = 0; attempt < 30; attempt += 1) {
		const list = await (
			await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)
		).json();
		const message = (list.messages ?? []).find((entry) => Date.parse(entry.Created) >= after);
		if (message) {
			const full = await (await fetch(`${MAILPIT}/api/v1/message/${message.ID}`)).json();
			const code = /\b(\d{6,8})\b/.exec(full.Text ?? '')?.[1];
			if (code) return code;
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw new Error(`No sign-in code arrived for ${email}.`);
}

async function signIn(email) {
	const device = new Device();
	const startedAt = Date.now() - 1000;
	const login = await device.request('/auth/login', { method: 'POST', body: { email } });
	if (login.status !== 200) throw new Error(`Login for ${email} failed: ${JSON.stringify(login)}`);
	const token = await latestCode(email, startedAt);
	const verify = await device.request('/auth/verify', {
		method: 'POST',
		body: { email, token }
	});
	if (verify.status !== 200) {
		throw new Error(`Verify for ${email} failed: ${JSON.stringify(verify)}`);
	}
	return device;
}

function readDoc(response) {
	const doc = new Y.Doc();
	for (const update of [
		...(response.snapshot ? [response.snapshot] : []),
		...(response.updates ?? []).map((entry) => entry.update)
	]) {
		Y.applyUpdate(doc, unb64(update));
	}
	return doc;
}

function listen(device, pageId) {
	const messages = [];
	let closed = null;
	const url = `${API.replace(/^http/, 'ws')}/pages/${pageId}/live?client=blank@0.2.0&protocol=4`;
	const socket = new WebSocket(url, {
		headers: {
			origin: ORIGIN,
			cookie: [...device.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
		}
	});
	socket.onmessage = (event) => messages.push(JSON.parse(event.data));
	socket.onclose = (event) => (closed = event.code);
	const until = async (predicate, ms = 8000) => {
		const end = Date.now() + ms;
		while (Date.now() < end) {
			if (predicate()) return true;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		return false;
	};
	return { socket, messages, until, closed: () => closed };
}

const ann = await signIn(address('ann'));
const bea = await signIn(address('bea'));
check('two accounts sign in with codes from the local mail catcher', true);

// Ann creates a page by its first document update.
const pageId = randomUUID();
const annDoc = new Y.Doc();
annDoc.getText('content').insert(0, 'Trip plans');
const created = await ann.request(`/pages/${pageId}/doc`, {
	method: 'POST',
	body: {
		update: b64(Y.encodeStateAsUpdate(annDoc)),
		client_id: annDoc.clientID,
		create: true,
		created_at: new Date().toISOString()
	}
});
check('a page is created by its first update', created.status === 200, JSON.stringify(created));
const feed = await ann.request('/pages/feed');
const listed = feed.body?.pages?.find((page) => page.id === pageId);
check(
	'the owner feed lists it without its text',
	listed && !('content' in listed) && !('title' in listed),
	JSON.stringify(feed.body)
);

// Sharing with an existing account takes effect at once.
const share = await ann.request(`/pages/${pageId}/shares`, {
	method: 'PUT',
	body: { email: address('bea'), role: 'edit' }
});
check('sharing with an existing account', share.status === 200, JSON.stringify(share));
const shared = await bea.request('/pages/shared');
check(
	'the recipient lists the shared page with its role',
	shared.body?.pages?.some((page) => page.id === pageId && page.role === 'edit'),
	JSON.stringify(shared.body)
);
const beaRead = await bea.request(`/pages/${pageId}/doc?since_seq=0`);
const beaDoc = readDoc(beaRead.body);
check(
	'the recipient reads the document',
	beaDoc.getText('content').toString() === 'Trip plans',
	JSON.stringify(beaRead)
);

// Live: Bea's room receives Ann's stored update.
const room = listen(bea, pageId);
const joined = await room.until(() => room.messages.some((message) => message.type === 'welcome'));
check('the recipient joins the page live room', joined, `closed ${room.closed()}`);
const vector = Y.encodeStateVector(annDoc);
annDoc.getText('content').insert(10, ' for June');
const pushed = await ann.request(`/pages/${pageId}/doc`, {
	method: 'POST',
	body: { update: b64(Y.encodeStateAsUpdate(annDoc, vector)), client_id: annDoc.clientID }
});
const relayed = await room.until(() =>
	room.messages.some((message) => message.type === 'update' && message.seq === pushed.body?.seq)
);
check('a stored update reaches the live room at once', relayed, JSON.stringify(room.messages));
for (const message of room.messages) {
	if (message.type === 'update') Y.applyUpdate(beaDoc, unb64(message.update));
}
check(
	'the relayed update merges on the recipient',
	beaDoc.getText('content').toString() === 'Trip plans for June'
);

// Bea edits; Ann's next read merges it.
const beaVector = Y.encodeStateVector(beaDoc);
beaDoc.getText('content').insert(0, 'Our ');
const beaPush = await bea.request(`/pages/${pageId}/doc`, {
	method: 'POST',
	body: { update: b64(Y.encodeStateAsUpdate(beaDoc, beaVector)), client_id: beaDoc.clientID }
});
check('an editor appends an update', beaPush.status === 200, JSON.stringify(beaPush));
const annRead = await ann.request(`/pages/${pageId}/doc?since_seq=2`);
for (const entry of annRead.body?.updates ?? []) Y.applyUpdate(annDoc, unb64(entry.update));
check(
	'the owner merges the editor’s update',
	annDoc.getText('content').toString() === 'Our Trip plans for June',
	annDoc.getText('content').toString()
);

// Invitation email to someone without an account goes to the local mailbox only.
const cleo = address('cleo');
const invited = await ann.request(`/pages/${pageId}/invitations`, {
	method: 'POST',
	body: { email: cleo, role: 'view' }
});
check('inviting someone without an account', invited.status === 200, JSON.stringify(invited));
const mailbox = await (await fetch(`${MAILBOX}/messages`)).json();
const invitation = mailbox.find((message) => message.to?.[0] === cleo);
check(
	'the invitation email is in the local mailbox with the page link',
	invitation?.text?.includes(`http://localhost:1351/?invite=${pageId}`),
	JSON.stringify(mailbox)
);
const cleoDevice = await signIn(cleo);
const cleoShared = await cleoDevice.request('/pages/shared');
check(
	'the invited address gets view access once it signs up',
	cleoShared.body?.pages?.some((page) => page.id === pageId && page.role === 'view'),
	JSON.stringify(cleoShared.body)
);
const cleoWrite = await cleoDevice.request(`/pages/${pageId}/doc`, {
	method: 'POST',
	body: { update: b64(Y.encodeStateAsUpdate(new Y.Doc())), client_id: 9 }
});
check('a viewer cannot write', cleoWrite.status === 403, JSON.stringify(cleoWrite));

// Revoking access closes the recipient's live room and removes the page from its list.
const revoked = await ann.request(`/pages/${pageId}/shares/${encodeURIComponent(address('bea'))}`, {
	method: 'DELETE'
});
check('revoking access', revoked.status === 200, JSON.stringify(revoked));
// The close handshake can take several seconds on a local Worker.
const closedOnRevoke = await room.until(() => room.closed() !== null, 30000);
check(
	'the revoked recipient’s live room closes',
	closedOnRevoke && room.closed() === 4403,
	`${room.closed()}`
);
const afterRevoke = await bea.request('/pages/shared');
check(
	'the revoked page leaves the recipient’s list',
	!afterRevoke.body?.pages?.some((page) => page.id === pageId),
	JSON.stringify(afterRevoke.body)
);
const revokedRead = await bea.request(`/pages/${pageId}/doc?since_seq=0`);
check(
	'the revoked recipient cannot read it',
	revokedRead.status === 404,
	JSON.stringify(revokedRead)
);

// Deleting wins everywhere.
const deleted = await ann.request(`/pages/${pageId}`, { method: 'DELETE' });
check('the owner deletes the page', deleted.body?.deleted === true, JSON.stringify(deleted));
const cleoAfter = await cleoDevice.request(`/pages/${pageId}/doc?since_seq=0`);
check('a deleted page is gone for recipients', cleoAfter.status === 404, JSON.stringify(cleoAfter));
const feedAfter = await ann.request(`/pages/feed?since=${feed.body.cursor}`);
check(
	'the owner feed reports the delete',
	feedAfter.body?.pages?.some((page) => page.id === pageId && page.deleted_at),
	JSON.stringify(feedAfter.body)
);
const legacy = await ann.request('/pages/sync', {
	method: 'POST',
	body: { id: pageId, title: 'x', content: 'x' }
});
check('whole-text sync is refused', legacy.status === 426, JSON.stringify(legacy));

room.socket.close();
process.stdout.write(
	failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`
);
process.exitCode = failures === 0 ? 0 : 1;

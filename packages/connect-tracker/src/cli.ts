#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createConnectApi, pushPending } from './api.ts';
import { contactsFromRecords } from './match.ts';
import { readDiscordPackage } from './sources/discord.ts';
import { readEmail } from './sources/email.ts';
import { readIMessageDatabase } from './sources/imessage.ts';
import { readInstagramExport } from './sources/instagram.ts';
import { readWhatsAppExports } from './sources/whatsapp.ts';
import { track } from './track.ts';
import type { RemoteRecord, Thread } from './types.ts';

const usage = `connect-tracker: proposes connect check-ins from chat exports.

Records (contacts and existing interactions) come from a JSON file or the API:
  --records FILE          JSON from GET /v1/connect/records ({records:[...]} or [...])
  --api URL               read records from the API (env CONNECT_DEVICE_ID, CONNECT_SESSION_ID)
  --push                  with --api, send the new proposals (otherwise nothing is sent)

Sources (each may repeat):
  --whatsapp PATH         an exported chat .txt, or a folder of them
  --whatsapp-self NAME    your name in WhatsApp exports, if not "You"
  --instagram DIR         unzipped Instagram "Download your information" (JSON)
  --instagram-self NAME   your Instagram display name (needed with a single chat)
  --discord DIR           unzipped Discord data package
  --imessage FILE         chat.db (Mac) or sms.db (iPhone backup)
  --email PATH            mbox file or folder of .eml files
  --me ADDRESS            your email address (repeat for each)

Options:
  --tz ZONE               default America/Toronto
  --since YYYY-MM-DD      propose every chat from this day on (default: 30 days ago);
                          older chats only set each person's latest
  --email-subjects        use an email's subject as the note
  --include-groups        count group chats too
  --out FILE              write proposals and the unmatched list as JSON
`;

const { values } = parseArgs({
	options: {
		records: { type: 'string' },
		api: { type: 'string' },
		push: { type: 'boolean', default: false },
		whatsapp: { type: 'string', multiple: true, default: [] },
		'whatsapp-self': { type: 'string', multiple: true, default: [] },
		instagram: { type: 'string', multiple: true, default: [] },
		'instagram-self': { type: 'string' },
		discord: { type: 'string', multiple: true, default: [] },
		imessage: { type: 'string', multiple: true, default: [] },
		email: { type: 'string', multiple: true, default: [] },
		me: { type: 'string', multiple: true, default: [] },
		tz: { type: 'string', default: 'America/Toronto' },
		since: { type: 'string' },
		'email-subjects': { type: 'boolean', default: false },
		'include-groups': { type: 'boolean', default: false },
		out: { type: 'string' },
		help: { type: 'boolean', default: false }
	}
});

if (values.help || (!values.records && !values.api)) {
	process.stdout.write(usage);
	process.exit(values.help ? 0 : 1);
}

let records: RemoteRecord[];
let api: ReturnType<typeof createConnectApi> | null = null;
if (values.api) {
	const deviceId = process.env.CONNECT_DEVICE_ID;
	const sessionId = process.env.CONNECT_SESSION_ID;
	if (!deviceId || !sessionId) throw new Error('Set CONNECT_DEVICE_ID and CONNECT_SESSION_ID.');
	api = createConnectApi({ baseUrl: values.api, deviceId, sessionId });
	records = await api.listRecords();
} else {
	const parsed = JSON.parse(await readFile(values.records!, 'utf8'));
	records = Array.isArray(parsed) ? parsed : parsed.records;
}

const threads: Thread[] = [];
for (const path of values.whatsapp) {
	threads.push(
		...(await readWhatsAppExports(path, {
			selfNames: values['whatsapp-self'],
			timeZone: values.tz
		}))
	);
}
for (const path of values.instagram) {
	threads.push(...(await readInstagramExport(path, { selfName: values['instagram-self'] })));
}
for (const path of values.discord) threads.push(...(await readDiscordPackage(path)));
for (const path of values.imessage) threads.push(...readIMessageDatabase(path));
for (const path of values.email) {
	if (!values.me.length) throw new Error('Pass --me with your email address.');
	threads.push(
		...(await readEmail(path, { selfAddresses: values.me, subjects: values['email-subjects'] }))
	);
}

const result = track(threads, contactsFromRecords(records), records, {
	timeZone: values.tz,
	since: values.since,
	emailSubjects: values['email-subjects'],
	includeGroups: values['include-groups']
});

process.stdout.write(
	`${threads.length} chats read; ${result.records.length} new check-ins to confirm; ` +
		`${result.skipped.length} skipped; ${result.unmatched.length} people not in connect.\n`
);
if (values.out) {
	await writeFile(values.out, `${JSON.stringify(result, null, '\t')}\n`);
	process.stdout.write(`Wrote ${values.out}\n`);
}
if (values.push) {
	if (!api) throw new Error('--push needs --api.');
	const sent = await pushPending(api, result.records);
	process.stdout.write(`Sent ${sent.length} pending check-ins.\n`);
}

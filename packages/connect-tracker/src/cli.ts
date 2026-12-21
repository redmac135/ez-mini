#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createConnectApi, pushPending } from './api.ts';
import { contactsFromRecords } from './match.ts';
import { readDiscordPackage } from './sources/discord.ts';
import { BEEPER_DEFAULT_URL, readBeeper } from './sources/beeper.ts';
import { readIMessageDatabase } from './sources/imessage.ts';
import { readInstagramExport } from './sources/instagram.ts';
import { readWhatsAppExports } from './sources/whatsapp.ts';
import { track } from './track.ts';
import type { RemoteRecord, Thread } from './types.ts';

const usage = `connect-tracker: proposes connect check-ins from your chats.

Records (contacts and existing interactions) come from a JSON file or the API:
  --records FILE          JSON from GET /v1/connect/records ({records:[...]} or [...])
  --api URL               read records from the API (env CONNECT_DEVICE_ID, CONNECT_SESSION_ID)
  --push                  with --api, send the new proposals (otherwise nothing is sent)

Live chats through Beeper Desktop's local API (token in env BEEPER_ACCESS_TOKEN):
  --beeper                read chats from Beeper Desktop
  --beeper-url URL        default ${BEEPER_DEFAULT_URL}
  --beeper-days N         how far back to read, default 365

Exports and files, for history Beeper doesn't have (each may repeat):
  --whatsapp PATH         an exported chat .txt, or a folder of them
  --whatsapp-self NAME    your name in WhatsApp exports, if not "You"
  --instagram DIR         unzipped Instagram "Download your information" (JSON)
  --instagram-self NAME   your Instagram display name (needed with a single chat)
  --discord DIR           unzipped Discord data package
  --imessage FILE         chat.db (Mac) or sms.db (iPhone backup)

Options:
  --tz ZONE               default America/Toronto
  --since YYYY-MM-DD      propose every chat from this day on (default: 30 days ago);
                          older chats only set each person's latest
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
		beeper: { type: 'boolean', default: false },
		'beeper-url': { type: 'string', default: BEEPER_DEFAULT_URL },
		'beeper-days': { type: 'string', default: '365' },
		tz: { type: 'string', default: 'America/Toronto' },
		since: { type: 'string' },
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
if (values.beeper) {
	const accessToken = process.env.BEEPER_ACCESS_TOKEN;
	if (!accessToken) throw new Error('Set BEEPER_ACCESS_TOKEN.');
	const days = Number(values['beeper-days']);
	const beeper = await readBeeper({
		baseUrl: values['beeper-url'],
		accessToken,
		sinceMs: Date.now() - days * 86_400_000,
		includeGroups: values['include-groups']
	});
	threads.push(...beeper.threads);
	const skipped = Object.entries(beeper.skippedNetworks);
	if (skipped.length) {
		process.stdout.write(
			`Skipped chats on ${skipped.map(([name, count]) => `${name} (${count})`).join(', ')}.\n`
		);
	}
}

const result = track(threads, contactsFromRecords(records), records, {
	timeZone: values.tz,
	since: values.since,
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

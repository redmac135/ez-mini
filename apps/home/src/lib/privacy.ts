import { CONTACT_EMAIL } from './apps.ts';

/** A run of text in the policy: plain, bold, code, or a link. */
export type Part = string | { strong: string } | { code: string } | { text: string; href: string };

export type Block = { paragraph: Part[] } | { list: Part[][] };

export type Section = { heading?: string; blocks: Block[] };

const contact: Part = { text: CONTACT_EMAIL, href: `mailto:${CONTACT_EMAIL}` };

/**
 * The privacy policy at /privacy. Keep every statement in step with what the apps and the API
 * actually store, and update PRIVACY_EFFECTIVE_DATE when it changes.
 */
export const PRIVACY_SECTIONS: readonly Section[] = [
	{
		blocks: [
			{
				paragraph: [
					'ez-mini is a set of small apps, blank, repeat, journey, connect and distance among them, made by ' +
						'Ethan Zhao. This policy covers the apps, this site at mini.ethanzhao.ca and the API ' +
						'at mini.api.ethanzhao.ca. "We" means Ethan Zhao.'
				]
			}
		]
	},
	{
		heading: 'Without an account',
		blocks: [
			{
				paragraph: [
					"The apps are local-first. What you write is saved in your browser's storage on your " +
						'device (IndexedDB and localStorage) and is not sent to us until you sign in.'
				]
			}
		]
	},
	{
		heading: 'Your account',
		blocks: [
			{
				paragraph: [
					'You can sign in with a code sent to your email, or with GitHub, Microsoft or Google. ' +
						'Accounts are run by Supabase. We receive your email address and, from the provider ' +
						'you choose, the basic profile details it shares, such as your name, profile picture ' +
						'link and account ID. We use them only to sign you in, to let you link more than one ' +
						'sign-in method, and to show your account in Profile.'
				]
			},
			{
				paragraph: [
					'With Google, we ask only for your basic profile and email address (the ',
					{ code: 'openid' },
					', ',
					{ code: 'email' },
					' and ',
					{ code: 'profile' },
					" scopes). We don't access your Gmail, Drive, contacts or any other Google data. " +
						"ez-mini's use and transfer of information received from Google APIs adheres to the ",
					{
						text: 'Google API Services User Data Policy',
						href: 'https://developers.google.com/terms/api-services-user-data-policy'
					},
					', including the Limited Use requirements.'
				]
			}
		]
	},
	{
		heading: 'What syncs when you sign in',
		blocks: [
			{
				list: [
					[
						{ strong: 'blank:' },
						' your pages and their edit history, sharing settings and links, the email ' +
							'addresses you invite, your username and display name, and which page you last ' +
							'had open.'
					],
					[{ strong: 'repeat:' }, ' your habits and the days you completed them.'],
					[{ strong: 'journey:' }, ' your journal entries.'],
					[
						{ strong: 'connect:' },
						' the people you add (names, ways to reach them, birthdays, cities, time zones and ' +
							'notes), how often you want to keep in touch, and the check-ins and meetups you log.'
					],
					[
						{ strong: 'distance:' },
						' your pages: their names, the text you write (the people in it, how close they ' +
							'are and their groups) and where each person sits on the map.'
					]
				]
			},
			{
				paragraph: [
					'This data passes through our API on Cloudflare and is stored in a Supabase database ' +
						'so it can sync between your devices. It is not end-to-end encrypted. We look at it ' +
						'only when we need to run or fix the service, or when you ask us to.'
				]
			}
		]
	},
	{
		heading: 'Sharing',
		blocks: [
			{
				paragraph: [
					'When you share a blank page, the people you choose can see it. A public page can be ' +
						'read by anyone with its address, and an unlisted link by anyone who has that link. ' +
						'People you invite by email get an email from us. While you edit a shared page, ' +
						"others on it see your display name and cursor. Visitors who aren't signed in get a " +
						'random anonymous name and device ID.'
				]
			}
		]
	},
	{
		heading: 'Cookies and browser storage',
		blocks: [
			{
				paragraph: [
					'The API sets two cookies on mini.api.ethanzhao.ca: a random device ID and your ' +
						'current sign-in session. Both last up to 90 days and are used only to keep you ' +
						"signed in. The apps keep your data and settings in your browser's storage. We use " +
						'no advertising, analytics or tracking cookies or scripts, and this site sets no ' +
						'cookies.'
				]
			}
		]
	},
	{
		heading: 'Services we use',
		blocks: [
			{
				list: [
					[{ strong: 'Supabase' }, ' runs accounts and the database and sends sign-in emails.'],
					[
						{ strong: 'Cloudflare' },
						' hosts the apps, this site and the API. It keeps request logs, which include IP ' +
							'addresses, and we use IP addresses to limit abusive traffic.'
					],
					[{ strong: 'GitHub, Microsoft and Google' }, ', when you choose them to sign in.'],
					[
						{ strong: 'Google Fonts' },
						' serves the font the apps and this site use, so Google receives your IP address ' +
							'and browser details when a page loads.'
					]
				]
			},
			{
				paragraph: [
					"These services may process data in countries other than yours. We don't sell your " +
						'data, share it with advertisers or use it for advertising.'
				]
			}
		]
	},
	{
		heading: 'Keeping and deleting your data',
		blocks: [
			{
				paragraph: [
					'Sign-in sessions end 90 days after you last use them. Signing out of blank removes ' +
						"that account's pages from your device, and clearing your browser's site data " +
						'removes everything an app saved there. You can export your blank pages as a ' +
						'file at any time.'
				]
			},
			{
				paragraph: [
					'To delete your account and the data synced to it, email ',
					contact,
					". We'll delete it and let you know when it's done. We back up the database every " +
						'night, encrypted, and keep each backup for about 90 days. Copies of photos are kept for ' +
						'up to two months. Deleted data stays in those backups until they expire.'
				]
			}
		]
	},
	{
		heading: 'Children',
		blocks: [
			{
				paragraph: [
					"ez-mini is not meant for children under 13, and we don't knowingly collect their data."
				]
			}
		]
	},
	{
		heading: 'Changes',
		blocks: [
			{
				paragraph: ["If this policy changes, we'll update this page and the date at the top."]
			}
		]
	},
	{
		heading: 'Contact',
		blocks: [{ paragraph: ['Questions about your data: ', contact, '.'] }]
	}
];

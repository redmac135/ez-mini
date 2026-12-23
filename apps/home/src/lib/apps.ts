export type MiniApp = {
	/** Shown in lowercase on the home page, like the site's own name. */
	name: string;
	description: string;
	/** The app's production address. An app without one is listed as coming soon. */
	url?: string;
};

export const MINI_APPS: readonly MiniApp[] = [
	{
		name: 'blank',
		description: 'Markdown pages that work offline and sync.',
		url: 'https://blank.ethanzhao.ca'
	},
	{
		name: 'repeat',
		description: 'A habit tracker with a calendar.',
		url: 'https://repeat.ethanzhao.ca'
	},
	{
		name: 'journey',
		description: 'A journal with a calendar and a timeline.',
		url: 'https://journey.ethanzhao.ca'
	},
	{
		name: 'connect',
		description: 'Keep in touch with the people who matter.',
		url: 'https://connect.ethanzhao.ca'
	},
	{
		name: 'distance',
		description: 'A map of who is close to whom.',
		url: 'https://distance.ethanzhao.ca'
	}
];

export const SOURCE_URL = 'https://github.com/redmac135/ez-mini';

/** Where people can ask about their data or ask for their account to be deleted. */
export const CONTACT_EMAIL = 'ethan.yzhao@outlook.com';

export const PRIVACY_EFFECTIVE_DATE = 'December 21, 2026';

export type MiniApp = {
	name: string;
	description: string;
	/** The app's production address. An app without one is listed as coming soon. */
	url?: string;
};

export const MINI_APPS: readonly MiniApp[] = [
	{
		name: 'Blank',
		description: 'Markdown pages that work offline and sync.',
		url: 'https://blank.ethanzhao.ca'
	},
	{
		name: 'Repeat',
		description: 'A habit tracker with a calendar.',
		url: 'https://repeat.ethanzhao.ca'
	},
	{
		name: 'Journey',
		description: 'A journal with a calendar and a timeline.',
		url: 'https://journey.ethanzhao.ca'
	},
	{
		name: 'ez-connect',
		description: 'Keep in touch with the people who matter.',
		url: 'https://connect.ethanzhao.ca'
	}
];

export const SOURCE_URL = 'https://github.com/redmac135/ez-mini';

/** Where people can ask about their data or ask for their account to be deleted. */
export const CONTACT_EMAIL = 'ethan.yzhao@outlook.com';

export const PRIVACY_EFFECTIVE_DATE = 'December 21, 2026';

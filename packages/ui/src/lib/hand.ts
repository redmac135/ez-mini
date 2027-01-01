/**
 * The hand someone holds their phone in, which decides the corner its Add and Save buttons sit in.
 *
 * Every app has its own address and so its own storage. The choice is therefore also kept in a cookie
 * they share, which makes one choice count in all of them, signed out and offline too. An app on a
 * home screen has its own cookies and keeps its own choice.
 */
export type Hand = 'left' | 'right';

type Choice = { hand: Hand; at: number };

const KEY = 'ez-hand';
const YEAR = 365 * 24 * 60 * 60;

/** `left.1767290000000`: the hand, and when it was chosen. */
function parse(value: string | null | undefined): Choice | null {
	const match = /^(left|right)\.(\d+)$/.exec(value ?? '');
	return match ? { hand: match[1] as Hand, at: Number(match[2]) } : null;
}

function fromCookie() {
	const prefix = `${KEY}=`;
	const pair = document.cookie.split('; ').find((part) => part.startsWith(prefix));
	return parse(pair?.slice(prefix.length));
}

function fromStorage() {
	try {
		return parse(localStorage.getItem(KEY));
	} catch {
		return null;
	}
}

/** `journey.example.com` shares with every other app under `example.com`. */
function sharedDomain() {
	const names = location.hostname.split('.');
	const isAddress = /^[\d.]+$/.test(location.hostname);
	return names.length > 2 && !isAddress ? `; Domain=${names.slice(1).join('.')}` : '';
}

function keep({ hand, at }: Choice) {
	const value = `${hand}.${at}`;
	try {
		localStorage.setItem(KEY, value);
	} catch {
		// The cookie still has it.
	}
	const secure = location.protocol === 'https:' ? '; Secure' : '';
	document.cookie = `${KEY}=${value}; Path=/; Max-Age=${YEAR}; SameSite=Lax${secure}${sharedDomain()}`;
}

/** Puts the choice on the page, where the buttons' styles read it. */
function show() {
	const cookie = fromCookie();
	const stored = fromStorage();
	// The later one counts: another app may have changed the cookie, or the browser dropped it.
	const choice = cookie && stored ? (cookie.at >= stored.at ? cookie : stored) : (cookie ?? stored);
	// Safari forgets a cookie that a page wrote after 7 days, so each visit writes it again.
	if (choice) keep(choice);
	document.body.dataset.hand = choice?.hand ?? 'right';
}

/** Keeps the page on the chosen hand, also when it was changed in another app meanwhile. */
export function followHand(): () => void {
	const check = () => {
		if (document.visibilityState === 'visible') show();
	};
	show();
	document.addEventListener('visibilitychange', check);
	return () => document.removeEventListener('visibilitychange', check);
}

export function shownHand(): Hand {
	return document.body.dataset.hand === 'left' ? 'left' : 'right';
}

export function chooseHand(hand: Hand) {
	keep({ hand, at: Date.now() });
	document.body.dataset.hand = hand;
}

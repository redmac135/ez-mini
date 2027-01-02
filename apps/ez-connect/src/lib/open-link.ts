import { NATIVE } from '@ez/native';

/** A website opens beside Connect. The app has no tabs, and hands every link to the phone. */
export function openLink(href: string) {
	if (href.startsWith('http') && !NATIVE) window.open(href, '_blank', 'noopener');
	else window.location.href = href;
}

import { pageText } from '../text';
import * as Y from 'yjs';
import { mountNow } from './now';
import { mountGroups } from './groups';
import { mountWindow } from './window';
import { mountCodeMirror } from './codemirror';

export interface Variant { caretAt(line: number): void; text(): string }
const query = new URLSearchParams(location.search);
const kind = query.get('v')!;
const lines = Number(query.get('lines'));
const doc = new Y.Doc();
const shared = doc.getText('content');
shared.insert(0, pageText(lines));
const app = document.getElementById('app')!;
const from = performance.now();
const variant = { now: mountNow, groups: mountGroups, window: mountWindow, cm: mountCodeMirror }[kind]!(app, shared);
requestAnimationFrame(() => setTimeout(() => {
	Object.assign(window, { variant, shared, openMs: Math.round(performance.now() - from) });
}));

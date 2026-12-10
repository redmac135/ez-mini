import type { EditorState } from '@ez/editor';
import type { EditorSession } from './session';
import { updatePageState } from './session';

export interface PageAppState {
	session: EditorSession;
	loaded: boolean;
}

export interface PageAppTransition {
	state: PageAppState;
	persistedSession: EditorSession | null;
}

export interface PageEditorUpdate {
	pageId: string;
	state: EditorState;
}

export function applyHydratedSession(session: EditorSession): PageAppState {
	return {
		session,
		loaded: true
	};
}

/**
 * Text typed before hydration becomes its own page beside the stored ones, so it
 * never replaces stored content.
 */
export function keepPreHydrationDrafts(
	stored: EditorSession,
	preHydration: EditorSession,
	userId: string
): EditorSession {
	const storedIds = new Set(stored.pages.map((page) => page.id));
	const drafts = preHydration.pages
		.filter(
			(page) =>
				!storedIds.has(page.id) &&
				!page.link &&
				page.deletedAt === null &&
				page.content.trim().length > 0
		)
		.map((page) => ({ ...page, userId }));
	if (drafts.length === 0) return stored;

	// A first visit stores only an untouched blank page; the draft takes its place.
	const onlyBlankPage =
		stored.pages.length === 1 && stored.pages[0]!.isEphemeral && stored.pages[0]!.content === '';
	const activeDraft = drafts.find((page) => page.id === preHydration.activePageId) ?? drafts[0]!;

	return {
		...stored,
		pages: [...(onlyBlankPage ? [] : stored.pages), ...drafts],
		activePageId: activeDraft.id
	};
}

export function applySessionUpdate(
	state: PageAppState,
	nextSession: EditorSession
): PageAppTransition {
	return {
		state: {
			...state,
			session: nextSession
		},
		persistedSession: state.loaded ? nextSession : null
	};
}

export function applyEditorStateUpdate(
	state: PageAppState,
	editorUpdate: PageEditorUpdate
): PageAppTransition {
	if (!state.session.pages.some((page) => page.id === editorUpdate.pageId)) {
		return {
			state,
			persistedSession: null
		};
	}

	return applySessionUpdate(state, {
		...state.session,
		pages: state.session.pages.map((page) =>
			page.id === editorUpdate.pageId ? updatePageState(page, editorUpdate.state) : page
		)
	});
}

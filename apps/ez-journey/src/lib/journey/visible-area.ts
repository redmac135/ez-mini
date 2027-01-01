/**
 * Keeps `element`, a fixed full-screen box, over the part of the page that can be seen.
 *
 * A phone's keyboard covers the page instead of resizing it, and the browser then slides the page
 * up to show the caret, which takes anything fixed to the top out of sight. So while something
 * covers the page, the box gets the size and place of what is left. `page` is a fixed box that
 * always covers the whole page, to compare with. Meanwhile `element` carries `data-keyboard`.
 */
export function followVisibleArea(element: HTMLElement, page: HTMLElement): () => void {
	const viewport = window.visualViewport;
	if (!viewport) return () => {};
	const fit = () => {
		// Zooming in also shows less of the page, but then the box should stay where it is.
		const zoomed = Math.abs(viewport.scale - 1) > 0.01;
		const covered = !zoomed && page.offsetHeight - viewport.height > 1;
		element.toggleAttribute('data-keyboard', covered);
		element.style.top = covered ? `${viewport.offsetTop}px` : '';
		element.style.bottom = covered ? 'auto' : '';
		element.style.height = covered ? `${viewport.height}px` : '';
	};
	fit();
	viewport.addEventListener('resize', fit);
	viewport.addEventListener('scroll', fit);
	return () => {
		viewport.removeEventListener('resize', fit);
		viewport.removeEventListener('scroll', fit);
	};
}

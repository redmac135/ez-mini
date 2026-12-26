/// <reference types="@sveltejs/kit" />

import { build, files, prerendered, version } from '$service-worker';
import { serveOffline } from '@ez/pwa/worker';

serveOffline({
	app: 'blank',
	build,
	files,
	prerendered,
	version,
	// Only a PDF export needs its fonts, about 31 MB. A new version doesn't wait for them.
	optional: (path) => path.endsWith('.ttf')
});

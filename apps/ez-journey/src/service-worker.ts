/// <reference types="@sveltejs/kit" />

import { build, files, prerendered, version } from '$service-worker';
import { serveOffline } from '@ez/pwa/worker';

serveOffline({ app: 'journey', build, files, prerendered, version });

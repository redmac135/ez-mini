import config from './playwright.config';

/** The start-up measurement (startup.bench.ts), which takes a minute or two. */
export default { ...config, testMatch: '*.bench.ts' };

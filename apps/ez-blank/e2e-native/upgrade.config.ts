import config from './playwright.config';

/** Installing over a release that is out (install.upgrade.ts). It changes this computer's own Blank. */
export default { ...config, testMatch: '*.upgrade.ts', timeout: 180_000 };

import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

export interface TestedApp {
	/** Its product name, which its tests' class in Swift starts with too: `Blank`, `BlankTests`. */
	name: string;
	/** The identifier in its tauri.conf.json. */
	id: string;
	/** Its folder of iPhone tests. */
	tests: URL;
	/** What a new iPhone has already agreed to, as `simctl privacy` names it. */
	allowed?: string[];
}

/**
 * The simulated iPhone that one app's tests share: `prepare` is their Playwright global setup, and
 * `run` runs one test of their Swift class on a newly installed app.
 */
export function simulatedIphone({ name, id, tests, allowed = [] }: TestedApp) {
	const folder = fileURLToPath(tests);
	const app = join(folder, `../src-tauri/gen/apple/build/arm64-sim/${name}.app`);
	const build = join(folder, '.build');
	/** The screens the tests took, one folder for each test. */
	const pictures = join(folder, 'pictures');
	const suite = `${name}Tests`;

	/** For project.yml, which reads paths from its own folder. */
	const environment = {
		...process.env,
		SUITE: suite,
		TESTS: relative(here, folder),
		TESTS_ID: `${id}.tests`
	};
	function run(command: string, ...args: string[]) {
		const options = { cwd: here, env: environment, maxBuffer: 64 * 1024 * 1024 };
		try {
			return execFileSync(command, args, { ...options, encoding: 'utf8' });
		} catch (error) {
			// Xcode says what is wrong where it says everything else.
			const { stdout } = error as { stdout?: string };
			throw new Error(`${command} ${args[0]} failed.\n${stdout?.slice(-8000)}`, { cause: error });
		}
	}
	const simctl = (...args: string[]) => run('xcrun', 'simctl', ...args);
	const iphone = () => process.env.EZ_IPHONE!;
	const project = () => [
		...['-project', `${suite}.xcodeproj`, '-scheme', suite],
		...['-destination', `id=${iphone()}`, '-derivedDataPath', build]
	];

	/** A new simulated iPhone, and the tests built for it. */
	async function prepare() {
		if (process.platform !== 'darwin') throw new Error('These tests need a Mac with Xcode.');
		await rm(pictures, { recursive: true, force: true });
		await mkdir(build, { recursive: true });
		process.env.EZ_IPHONE = simctl('create', `${name} tests`, 'iPhone 17').trim();
		// Else the simulator takes the Mac's keyboard for its own and shows none.
		run('defaults', 'write', 'com.apple.iphonesimulator', 'ConnectHardwareKeyboard', '-bool', 'NO');
		simctl('bootstatus', iphone(), '-b');
		// A new iPhone explains its keyboard first, over the keyboard.
		const keyboard = ['com.apple.keyboard.preferences', 'DidShowContinuousPathIntroduction'];
		simctl('spawn', iphone(), 'defaults', 'write', ...keyboard, '-bool', 'YES');
		// Somewhere, for an app that asks where it is: Toronto.
		simctl('location', iphone(), 'set', '43.6532,-79.3832');
		run('xcodegen', 'generate', '--spec', 'project.yml', '--quiet');
		run('xcodebuild', 'build-for-testing', ...project(), '-quiet');
		// The first start of an app on a new iPhone can take minutes, and the tests expect a usual one.
		simctl('install', iphone(), app);
		execFileSync('xcrun', ['simctl', 'launch', iphone(), id], {
			env: { ...process.env, SIMCTL_CHILD_EZ_API_URL: 'http://127.0.0.1:9/v1' }
		});
		return () => {
			simctl('shutdown', iphone());
			simctl('delete', iphone());
		};
	}

	/**
	 * Installs the app as new, with nothing in the keychain, and runs one test. `api` is the API it
	 * talks to; without one, nothing answers. `asks` has the iPhone ask about everything again.
	 */
	async function runTest(
		test: string,
		{ api, asks = false }: { api?: string; asks?: boolean } = {}
	) {
		simctl('uninstall', iphone(), id);
		simctl('keychain', iphone(), 'reset');
		simctl('install', iphone(), app);
		if (asks) simctl('privacy', iphone(), 'reset', 'all', id);
		else for (const service of allowed) simctl('privacy', iphone(), 'grant', service, id);

		const results = join(build, `${test}.xcresult`);
		await rm(results, { recursive: true, force: true });
		const args = [`-only-testing:${suite}/${suite}/${test}`, '-resultBundlePath', results];
		// Not execFileSync: the API these tests talk to answers from this process.
		const xcode = spawn('xcodebuild', ['test-without-building', ...project(), ...args], {
			cwd: here,
			// xcodebuild hands these on, without the prefix.
			env: { ...process.env, TEST_RUNNER_APP_ID: id, ...(api && { TEST_RUNNER_EZ_API_URL: api }) }
		});
		let output = '';
		for (const stream of [xcode.stdout, xcode.stderr]) {
			stream.on('data', (part) => (output += part));
		}
		const code = await new Promise((done) => xcode.once('close', done));
		// Kept beside those of the retry, which would take their place.
		await savePictures(code === 0 ? test : `${test}-failed`, results);
		if (code !== 0) {
			const failures = output.split('\n').filter((line) => /error:|failed/i.test(line));
			throw new Error(
				`${test} failed.\n${(failures.length ? failures.slice(0, 20) : [output.slice(-4000)]).join('\n')}`
			);
		}
	}

	async function savePictures(test: string, results: string) {
		const shots = join(pictures, test);
		await rm(shots, { recursive: true, force: true });
		await mkdir(shots, { recursive: true });
		run(
			'xcrun',
			'xcresulttool',
			'export',
			'attachments',
			'--path',
			results,
			'--output-path',
			shots
		);
		const manifest = JSON.parse(await readFile(join(shots, 'manifest.json'), 'utf8')) as {
			attachments: Attachment[];
		}[];
		for (const { exportedFileName, suggestedHumanReadableName } of manifest.flatMap(
			(entry) => entry.attachments
		)) {
			// Xcode adds a number and an id to the name the test gave, and names its own with quotes,
			// which an artifact can't hold.
			const given = suggestedHumanReadableName
				.replace(/_\d+_[\dA-F-]{36}(?=\.)/, '')
				.replace(/["<>|*?:]/g, '');
			await rename(join(shots, exportedFileName), join(shots, given));
		}
	}

	return { prepare, run: runTest };
}

interface Attachment {
	exportedFileName: string;
	suggestedHumanReadableName: string;
}

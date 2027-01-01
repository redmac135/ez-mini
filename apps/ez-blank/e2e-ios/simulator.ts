import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const APP = fileURLToPath(
	new URL('../src-tauri/gen/apple/build/arm64-sim/Blank.app', import.meta.url)
);
const BUILD = join(here, '.build');
/** The screens the tests took, one folder for each test. */
const PICTURES = join(here, 'pictures');

const run = (command: string, ...args: string[]) =>
	execFileSync(command, args, { cwd: here, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const simctl = (...args: string[]) => run('xcrun', 'simctl', ...args);
const iphone = () => process.env.BLANK_IPHONE!;

/** A new simulated iPhone, and the tests built for it. */
export default async function prepare() {
	if (process.platform !== 'darwin') throw new Error('These tests need a Mac with Xcode.');
	await rm(PICTURES, { recursive: true, force: true });
	process.env.BLANK_IPHONE = simctl('create', 'Blank tests', 'iPhone 17').trim();
	// Else the simulator takes the Mac's keyboard for its own and shows none.
	run('defaults', 'write', 'com.apple.iphonesimulator', 'ConnectHardwareKeyboard', '-bool', 'NO');
	simctl('bootstatus', iphone(), '-b');
	// A new iPhone explains its keyboard first, over the keyboard.
	const keyboard = ['com.apple.keyboard.preferences', 'DidShowContinuousPathIntroduction'];
	simctl('spawn', iphone(), 'defaults', 'write', ...keyboard, '-bool', 'YES');
	run('xcodegen', 'generate', '--spec', 'project.yml', '--quiet');
	run('xcodebuild', 'build-for-testing', ...project(), '-quiet');
	// The first start of an app on a new iPhone can take minutes, and the tests expect a usual one.
	simctl('install', iphone(), APP);
	execFileSync('xcrun', ['simctl', 'launch', iphone(), 'ca.ethanzhao.blank'], {
		env: { ...process.env, SIMCTL_CHILD_BLANK_API_URL: 'http://127.0.0.1:9/v1' }
	});
	return () => {
		simctl('shutdown', iphone());
		simctl('delete', iphone());
	};
}

const project = () => [
	...['-project', 'BlankTests.xcodeproj', '-scheme', 'BlankTests'],
	...['-destination', `id=${iphone()}`, '-derivedDataPath', BUILD]
];

/** Installs the app as new, with nothing in the keychain, and runs one test of BlankTests.swift. */
export async function runOnIphone(name: string, environment: Record<string, string> = {}) {
	simctl('uninstall', iphone(), 'ca.ethanzhao.blank');
	simctl('keychain', iphone(), 'reset');
	simctl('install', iphone(), APP);

	const results = join(BUILD, `${name}.xcresult`);
	await rm(results, { recursive: true, force: true });
	// Not execFileSync: the API these tests talk to answers from this process.
	const args = [`-only-testing:BlankTests/BlankTests/${name}`, '-resultBundlePath', results];
	const test = spawn('xcodebuild', ['test-without-building', ...project(), ...args], {
		cwd: here,
		// xcodebuild hands these on, without the prefix.
		env: {
			...process.env,
			...Object.fromEntries(
				Object.entries(environment).map(([key, value]) => [`TEST_RUNNER_${key}`, value])
			)
		}
	});
	let output = '';
	for (const stream of [test.stdout, test.stderr]) stream.on('data', (part) => (output += part));
	const code = await new Promise((done) => test.once('close', done));
	await savePictures(name, results);
	if (code !== 0) {
		const failures = output.split('\n').filter((line) => /error:|failed/i.test(line));
		throw new Error(
			`${name} failed.\n${(failures.length ? failures.slice(0, 20) : [output.slice(-4000)]).join('\n')}`
		);
	}
}

interface Attachment {
	exportedFileName: string;
	suggestedHumanReadableName: string;
}

async function savePictures(name: string, results: string) {
	const folder = join(PICTURES, name);
	await rm(folder, { recursive: true, force: true });
	await mkdir(folder, { recursive: true });
	run('xcrun', 'xcresulttool', 'export', 'attachments', '--path', results, '--output-path', folder);
	const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8')) as {
		attachments: Attachment[];
	}[];
	for (const { exportedFileName, suggestedHumanReadableName } of manifest.flatMap(
		(test) => test.attachments
	)) {
		// Xcode adds a number and an id to the name the test gave, and names its own with quotes,
		// which an artifact can't hold.
		const given = suggestedHumanReadableName
			.replace(/_\d+_[\dA-F-]{36}(?=\.)/, '')
			.replace(/["<>|*?:]/g, '');
		await rename(join(folder, exportedFileName), join(folder, given));
	}
}

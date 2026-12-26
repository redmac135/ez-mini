import { spawnSync } from 'node:child_process';

// The app's window as Windows itself sees and moves it.

const USER32 = `
Add-Type -Namespace Test -Name User32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr window, int x, int y, int width, int height, bool repaint);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int how);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, int[] sides);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint how, UIntPtr extra);
[DllImport("user32.dll")] public static extern void mouse_event(uint how, uint x, uint y, uint button, UIntPtr extra);
'@
`;

export function powershell(script: string) {
	const result = spawnSync('powershell', ['-NoProfile', '-Command', USER32 + script], {
		encoding: 'utf8'
	});
	if (result.status !== 0) throw new Error(result.stderr);
	return result.stdout.trim();
}

export function moveWindow(
	pid: number,
	to: { x: number; y: number; width: number; height: number }
) {
	powershell(
		`[void][Test.User32]::MoveWindow((Get-Process -Id ${pid}).MainWindowHandle, ${to.x}, ${to.y}, ${to.width}, ${to.height}, $true)`
	);
}

export function minimizeWindow(pid: number) {
	powershell(`[void][Test.User32]::ShowWindow((Get-Process -Id ${pid}).MainWindowHandle, 6)`);
}

/** Left, top, width and height of the app's window on the screen. */
export function windowOf(pid: number) {
	const [left, top, right, bottom] = powershell(
		`$sides = New-Object int[] 4; [void][Test.User32]::GetWindowRect((Get-Process -Id ${pid}).MainWindowHandle, $sides); $sides -join ' '`
	)
		.split(' ')
		.map(Number);
	return [left, top, right! - left!, bottom! - top!];
}

/** Presses Alt+Left or Alt+Right on the keyboard, as Windows hands it to the app in front. */
export function pressAltArrow(pid: number, arrow: 'left' | 'right') {
	const [ALT, UP, EXTENDED] = [0x12, 2, 1];
	const key = arrow === 'left' ? 0x25 : 0x27;
	const press = (code: number, how: number) =>
		`[Test.User32]::keybd_event(${code}, 0, ${how}, [UIntPtr]::Zero)`;
	powershell(
		[
			`[void][Test.User32]::SetForegroundWindow((Get-Process -Id ${pid}).MainWindowHandle)`,
			press(ALT, 0),
			press(key, EXTENDED),
			press(key, EXTENDED | UP),
			press(ALT, UP)
		].join('; ')
	);
}

/** Clicks the mouse's back or forward button over the middle of the app's window. */
export function clickSideButton(pid: number, button: 'back' | 'forward') {
	const [left, top, width, height] = windowOf(pid) as [number, number, number, number];
	const [DOWN, UP] = [0x80, 0x100];
	const which = button === 'back' ? 1 : 2;
	powershell(
		[
			`[void][Test.User32]::SetForegroundWindow((Get-Process -Id ${pid}).MainWindowHandle)`,
			`[void][Test.User32]::SetCursorPos(${Math.round(left + width / 2)}, ${Math.round(top + height / 2)})`,
			`[Test.User32]::mouse_event(${DOWN}, 0, 0, ${which}, [UIntPtr]::Zero)`,
			`[Test.User32]::mouse_event(${UP}, 0, 0, ${which}, [UIntPtr]::Zero)`
		].join('; ')
	);
}

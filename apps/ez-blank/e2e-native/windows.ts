import { spawnSync } from 'node:child_process';

// The app's window as Windows itself sees and moves it.

const USER32 = `
Add-Type -Namespace Test -Name User32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr window, int x, int y, int width, int height, bool repaint);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int how);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, int[] sides);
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

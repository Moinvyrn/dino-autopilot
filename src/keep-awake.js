// Keeps the computer awake and the screen on while the dino plays. With the screen off Chrome
// stops drawing the game, which pauses the run. Best effort: if no helper is available the run
// still works, it just pauses while the screen is off.
import { spawn } from 'node:child_process';

export function keepAwake({ platform = process.platform, env = process.env } = {}) {
  const pid = String(process.pid);
  const reason = 'Dino Autopilot is playing';
  const helpers = [];
  if (platform === 'darwin') {
    helpers.push(['caffeinate', ['-d', '-i', '-m', '-w', pid]]);   // ends by itself when we exit
  } else if (platform === 'win32') {
    const script = [
      "$k = Add-Type -Name Power -Namespace DinoAutopilot -PassThru -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'",
      '$null = $k::SetThreadExecutionState(0x80000003)',   // ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
      `while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 15 }`,
    ].join('\n');
    helpers.push(['powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]]);
  } else {
    const untilWeExit = ['tail', `--pid=${pid}`, '-f', '/dev/null'];
    if (/gnome/i.test(env.XDG_CURRENT_DESKTOP || '')) {
      helpers.push(['gnome-session-inhibit', ['--app-id', 'dino-autopilot', '--inhibit', 'idle', '--inhibit', 'suspend', '--reason', reason, ...untilWeExit]]);
    }
    helpers.push(['systemd-inhibit', ['--what=idle:sleep', '--who=Dino Autopilot', `--why=${reason}`, '--mode=block', ...untilWeExit]]);
  }

  let child = null, released = false;
  const tryHelper = (i) => {
    if (released || i >= helpers.length) return;
    const [cmd, args] = helpers[i];
    const c = spawn(cmd, args, { stdio: 'ignore', windowsHide: true });
    child = c;
    let movedOn = false;
    const next = () => { if (!movedOn) { movedOn = true; tryHelper(i + 1); } };
    c.once('error', next);                                                // not installed
    c.once('exit', (code) => { if (!released && code !== 0) next(); });   // refused
  };
  tryHelper(0);
  return function release() {
    released = true;
    try { child?.kill(); } catch {}
  };
}

// Finding Chrome, its profiles and its DevTools port; opening windows.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';

/** Where each Google Chrome channel keeps its program and its user data folder. */
export function chromeChannels({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === 'win32') {
    const p = path.win32;
    const local = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local');
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], local].filter(Boolean);
    const channel = (name, folder) => ({
      name,
      exes: roots.map((r) => p.join(r, 'Google', folder, 'Application', 'chrome.exe')),
      userDataDir: p.join(local, 'Google', folder, 'User Data'),
    });
    return [
      channel('Google Chrome', 'Chrome'), channel('Google Chrome Beta', 'Chrome Beta'),
      channel('Google Chrome Dev', 'Chrome Dev'), channel('Google Chrome Canary', 'Chrome SxS'),
    ];
  }
  if (platform === 'darwin') {
    const p = path.posix;
    const support = p.join(home, 'Library', 'Application Support', 'Google');
    const channel = (name, dataFolder) => ({
      name,
      exes: ['/Applications', p.join(home, 'Applications')].map((a) => p.join(a, `${name}.app`, 'Contents', 'MacOS', name)),
      userDataDir: p.join(support, dataFolder),
    });
    return [
      channel('Google Chrome', 'Chrome'), channel('Google Chrome Beta', 'Chrome Beta'),
      channel('Google Chrome Dev', 'Chrome Dev'), channel('Google Chrome Canary', 'Chrome Canary'),
    ];
  }
  const p = path.posix;
  const config = env.CHROME_CONFIG_HOME || env.XDG_CONFIG_HOME || p.join(home, '.config');
  const dirs = (env.PATH || '/usr/bin:/bin').split(':').filter(Boolean);
  const channel = (name, commands, dataFolder, fixed = []) => ({
    name,
    exes: [...commands.flatMap((c) => dirs.map((d) => p.join(d, c))), ...fixed],
    userDataDir: p.join(config, dataFolder),
  });
  return [
    channel('Google Chrome', ['google-chrome-stable', 'google-chrome'], 'google-chrome', ['/opt/google/chrome/chrome']),
    channel('Google Chrome Beta', ['google-chrome-beta'], 'google-chrome-beta', ['/opt/google/chrome-beta/chrome']),
    channel('Google Chrome Dev', ['google-chrome-unstable'], 'google-chrome-unstable', ['/opt/google/chrome-unstable/chrome']),
    channel('Google Chrome Canary', ['google-chrome-canary'], 'google-chrome-canary', ['/opt/google/chrome-canary/chrome']),
  ];
}

/**
 * Picks the Chrome to use: the one given with --chrome, or the first installed channel.
 * Returns { name, exe, userDataDir } or null when Chrome isn't installed.
 */
export function findChrome({ chrome, userDataDir } = {}, { exists = existsSync, ...where } = {}) {
  const channels = chromeChannels(where);
  if (chrome) {
    const known = channels.find((c) => c.exes.includes(chrome));
    return { name: known?.name || 'Chrome', exe: chrome, userDataDir: userDataDir || known?.userDataDir || channels[0].userDataDir };
  }
  for (const c of channels) {
    const exe = c.exes.find((e) => exists(e));
    if (exe) return { name: c.name, exe, userDataDir: userDataDir || c.userDataDir };
  }
  return null;
}

/** Profiles from Chrome's "Local State" file, in Chrome's own order. Account emails are left out. */
export function listProfiles(userDataDir, { read = readFileSync } = {}) {
  let state;
  try { state = JSON.parse(read(path.join(userDataDir, 'Local State'), 'utf8')); } catch { return []; }
  const info = state?.profile || {};
  const cache = info.info_cache || {};
  const order = [...new Set([...(info.profiles_order || []), ...Object.keys(cache).sort(byProfileNumber)])];
  return order
    .filter((dir) => cache[dir] && !cache[dir].is_ephemeral && !cache[dir].is_omitted_from_profile_list)
    .map((dir) => ({
      dir,
      name: cache[dir].name || dir,
      account: cache[dir].gaia_name || '',
      lastUsed: dir === info.last_used,
    }));
}

function byProfileNumber(a, b) {
  const n = (s) => (s === 'Default' ? 0 : Number(/\d+$/.exec(s)?.[0] ?? 1e9));
  return n(a) - n(b) || a.localeCompare(b);
}

/** Finds a profile by folder name ("Profile 4"), profile name ("Work") or account name. */
export function matchProfile(profiles, query) {
  const q = query.trim().toLowerCase();
  const exact = profiles.filter((p) => [p.dir, p.name, p.account].some((v) => v.toLowerCase() === q));
  if (exact.length) return exact;
  return profiles.filter((p) => [p.name, p.account].some((v) => v.toLowerCase().includes(q)));
}

/** The Chrome version that last used this user data folder, e.g. "156.0.8078.73". */
export function lastChromeVersion(userDataDir) {
  try { return readFileSync(path.join(userDataDir, 'Last Version'), 'utf8').trim() || null; } catch { return null; }
}

/** Chrome writes its DevTools port and browser path here while remote debugging is on. */
export function readDevToolsActivePort(userDataDir) {
  try {
    const [port, wsPath] = readFileSync(path.join(userDataDir, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
    if (!/^\d+$/.test(port) || !wsPath?.startsWith('/devtools/browser/')) return null;
    return { port: Number(port), wsUrl: `ws://127.0.0.1:${port}${wsPath}` };
  } catch {
    return null;
  }
}

/** True if something accepts TCP connections on this local port. */
export function isPortOpen(port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * Runs Chrome with these arguments, detached, so it keeps running after we exit. If Chrome is
 * already running for that user data folder, it passes the request (e.g. a new window) to the
 * running browser and exits.
 */
export function runChrome(exe, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { stdio: 'ignore', detached: true });
    child.once('error', (err) => reject(new Error(`Couldn't start Chrome (${exe}): ${err.message}`)));
    child.once('spawn', () => { child.unref(); resolve(child); });
  });
}

/** Folder for the tool's own files: the separate window's Chrome profile and the logs. */
export function appDataDir({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (env.DINO_AUTOPILOT_HOME) return env.DINO_AUTOPILOT_HOME;
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'dino-autopilot');
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', 'dino-autopilot');
  return path.posix.join(env.XDG_DATA_HOME || path.posix.join(home, '.local', 'share'), 'dino-autopilot');
}

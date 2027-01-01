// The dino-autopilot command: pick a Chrome profile, open the dino game there, let it play.
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CDP } from './cdp.js';
import {
  appDataDir, findChrome, isPortOpen, lastChromeVersion, listProfiles, matchProfile, readDevToolsActivePort, runChrome,
} from './chrome.js';
import { keepAwake } from './keep-awake.js';
import { c, fmt, interactive, liveBlock, restoreTerminal, select, spinner } from './ui.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const AUTOPILOT_JS = readFileSync(new URL('./page/autopilot.js', import.meta.url), 'utf8');
const START_PAGE = fileURLToPath(new URL('./page/start.html', import.meta.url));
export const MAX_SCORE = 999999;               // the score counter has six digits, then wraps to 000000
const PROFILE_SUPPORT_SINCE = 144;             // Chrome version with chrome://inspect/#remote-debugging
const ALLOW_TIMEOUT_MS = 3 * 60 * 1000;

const SEPARATE_WINDOW_FLAGS = [
  '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble',
  // this profile stores no passwords: don't ask for the keyring (Linux) or Keychain (macOS)
  '--password-store=basic', '--use-mock-keychain',
  // keep the game at full speed even when the window is in the background
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  // keep this profile small and quiet: no component downloads, sync or extensions
  '--disable-component-update', '--disable-background-networking', '--disable-default-apps', '--disable-sync',
  '--disable-extensions', '--disable-features=Translate,OptimizationHints,OptimizationGuideModelDownloading,MediaRouter',
  '--window-size=1100,640',
];

export class UsageError extends Error {}

export function parseArgs(argv) {
  const opts = { target: MAX_SCORE };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i], inline;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 0) { inline = arg.slice(eq + 1); arg = arg.slice(0, eq); }
    const value = () => {
      if (inline !== undefined) return inline;
      const v = argv[++i];
      if (v === undefined || v.startsWith('-')) throw new UsageError(`${arg} needs a value.`);
      return v;
    };
    switch (arg) {
      case '-p': case '--profile': opts.profile = value(); break;
      case '-s': case '--separate': opts.separate = true; break;
      case '-t': case '--target': opts.target = parseScore(value()); break;
      case '-l': case '--list': opts.list = true; break;
      case '--chrome': opts.chrome = value(); break;
      case '--user-data-dir': opts.userDataDir = value(); break;
      case '-h': case '--help': opts.help = true; break;
      case '-v': case '--version': opts.version = true; break;
      default: throw new UsageError(`Unknown option: ${argv[i]}`);
    }
  }
  if (opts.profile && opts.separate) throw new UsageError('Use --profile or --separate, not both.');
  return opts;
}

export function parseScore(text) {
  const n = Number(String(text).replace(/[,_\s]/g, ''));
  if (!Number.isInteger(n) || n < 1 || n > MAX_SCORE) {
    throw new UsageError(`The target must be a whole number from 1 to ${fmt.int(MAX_SCORE)} (the highest score the game can show).`);
  }
  return n;
}

export function helpText() {
  return `
${c.bold('Dino Autopilot')} ${pkg.version}
Lets Chrome's dino game play itself, all the way to ${fmt.int(MAX_SCORE)}, the highest score it can show.

${c.bold('Usage')}
  dino-autopilot                   pick where to play, then watch the dino play
  dino-autopilot --profile NAME    play in this profile (its name, or its folder like "Profile 2")
  dino-autopilot --separate        play in a separate Chrome window (no setup needed)

${c.bold('Options')}
  -t, --target SCORE        stop at this score instead (1 to ${fmt.int(MAX_SCORE)})
  -l, --list                list your Chrome profiles
      --chrome PATH         the Chrome program to use
      --user-data-dir DIR   Chrome's user data folder, if it isn't in the usual place
  -h, --help                show this help
  -v, --version             show the version

Works offline. Nothing is downloaded or sent anywhere.
`;
}

const say = (line = '') => console.log(line ? `  ${line}` : '');
const fail = (msg) => console.error(`  ${c.red('✖')} ${msg}`);

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    fail(e.message);
    say(`Run ${c.bold('dino-autopilot --help')} to see the options.`);
    return 2;
  }
  if (opts.help) { console.log(helpText()); return 0; }
  if (opts.version) { console.log(pkg.version); return 0; }

  const browser = findChrome(opts);
  if (!browser) {
    fail("Couldn't find Google Chrome. Install it from https://www.google.com/chrome/ or point to it with --chrome PATH.");
    return 1;
  }
  const profiles = listProfiles(browser.userDataDir);
  if (opts.list) { printProfiles(browser, profiles); return 0; }

  say();
  say(`${c.bold('🦖 Dino Autopilot')} ${c.dim(pkg.version)}`);
  say();

  let where;
  try {
    where = await chooseWhere(opts, profiles);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    fail(e.message);
    return 2;
  }
  if (!where) return 130;

  const controller = new AbortController();
  const abort = () => controller.abort();
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  const log = openLog();
  log.write({ event: 'start', version: pkg.version, chrome: lastChromeVersion(browser.userDataDir), platform: process.platform,
    mode: where.separate ? 'separate' : 'profile', target: opts.target });
  let game = null;
  try {
    game = await openGame(browser, where, controller.signal, opts);
    return await play(game, opts.target, controller.signal, log);
  } catch (e) {
    if (controller.signal.aborted) {
      const stoppedAt = game ? await game.cdp.evaluate(game.sessionId,
        'window.__dinoAutopilot ? (__dinoAutopilot.stop(), Runner.getInstance().distanceMeter.getActualDistance(Math.ceil(Runner.getInstance().distanceRan))) : null').catch(() => null) : null;
      say();
      say(stoppedAt !== null ? `Stopped at ${fmt.int(stoppedAt)}. The autopilot is off; the game is yours now.` : 'Cancelled.');
      log.write({ event: 'stopped', score: stoppedAt });
      return 130;
    }
    fail(e.message);
    log.write({ event: 'error', message: String(e.stack || e) });
    say(c.dim(`Details: ${log.file}`));
    return 1;
  } finally {
    restoreTerminal();
    game?.cdp.close();
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}

function printProfiles(browser, profiles) {
  console.log(`${browser.name} profiles in ${browser.userDataDir}:`);
  if (!profiles.length) console.log('  (none found)');
  const w = Math.max(0, ...profiles.map((p) => p.name.length));
  for (const p of profiles) {
    console.log(`  ${p.name.padEnd(w)}  ${c.dim(p.dir)}${p.account && p.account !== p.name ? `  ${p.account}` : ''}${p.lastUsed ? c.dim('  (last used)') : ''}`);
  }
}

async function chooseWhere(opts, profiles) {
  if (opts.separate) return { separate: true };
  if (opts.profile) {
    const found = matchProfile(profiles, opts.profile);
    if (found.length === 1) return { profile: found[0] };
    const names = profiles.map((p) => p.name).join(', ') || 'none found';
    throw new UsageError(found.length
      ? `"${opts.profile}" matches more than one profile: ${found.map((p) => `${p.name} (${p.dir})`).join(', ')}.`
      : `No Chrome profile called "${opts.profile}". Profiles: ${names}.`);
  }
  if (!interactive) throw new UsageError('Choose where to play with --profile NAME or --separate.');
  const items = [{ label: 'Separate window', hint: 'no setup needed · uses its own Chrome profile' }, ...profiles.map((p) => ({
    label: p.name,
    hint: [p.account && p.account !== p.name ? p.account : '', p.lastUsed ? 'last used' : ''].filter(Boolean).join(' · '),
  }))];
  say(c.bold('Where should the dino play?'));
  say();
  const picked = await select(items);
  say();
  if (picked === null) return null;
  return picked === 0 ? { separate: true } : { profile: profiles[picked - 1] };
}

// ---------------------------------------------------------------- opening the game

async function openGame(browser, where, signal, opts) {
  const nonce = randomBytes(8).toString('hex');
  const startUrl = `${pathToFileURL(START_PAGE).href}?session=${nonce}`;
  let cdp, openWindow;
  if (where.separate) {
    const userDataDir = path.join(appDataDir(), 'chrome-profile');
    mkdirSync(userDataDir, { recursive: true });
    openWindow = () => runChrome(browser.exe, [`--user-data-dir=${userDataDir}`, ...SEPARATE_WINDOW_FLAGS, '--new-window', startUrl]);
    const sp = spinner('Opening a separate Chrome window…');
    try {
      await openWindow();
      const port = await waitForDevTools(userDataDir, { signal, timeoutMs: 30000 });
      if (!port) throw new Error("Chrome started, but its DevTools port didn't come up.");
      cdp = await abortable(CDP.connect(port.wsUrl, { timeoutMs: 15000 }), signal);
    } catch (e) { sp.fail('Opening a separate Chrome window'); throw e; }
    sp.ok('Opened a separate Chrome window');
  } else {
    const { profile } = where;
    const userDataDir = browser.userDataDir;
    openWindow = () => runChrome(browser.exe, [
      ...(opts.userDataDir ? [`--user-data-dir=${userDataDir}`] : []), `--profile-directory=${profile.dir}`, '--new-window', startUrl,
    ]);
    const major = Number(lastChromeVersion(userDataDir)?.split('.')[0]);
    if (major && major < PROFILE_SUPPORT_SINCE) {
      say(`${c.yellow('!')} This is Chrome ${major}. Playing in your own profile needs Chrome ${PROFILE_SUPPORT_SINCE} or newer.`);
      say('  Update Chrome, or run with --separate.');
    }
    let port = await liveDevTools(userDataDir);
    if (!port) {
      await openWindow();   // a window in that profile, showing the same steps
      port = await waitForDevTools(userDataDir, { signal, timeoutMs: 5000 });
    }
    if (!port) {
      say(`Chrome needs one setting so the autopilot can open the game in ${c.bold(profile.name)}'s profile:`);
      say(`  1. In Chrome, open a new tab and go to ${c.cyan('chrome://inspect/#remote-debugging')}`);
      say(`  2. Tick ${c.bold('Allow remote debugging for this browser instance')}`);
      say(`  3. Click ${c.bold('Allow')} when Chrome asks`);
      say(c.dim('The window that just opened in that profile shows the same steps.'));
      say();
      const sp = spinner('Waiting for remote debugging to be turned on…');
      port = await waitForDevTools(userDataDir, { signal }).catch((e) => { sp.stop(); throw e; });
      sp.ok('Remote debugging is on');
    }
    const sp = spinner(`Chrome is asking for permission. Click ${c.bold('Allow')} in the Chrome window.`);
    try {
      cdp = await abortable(CDP.connect(port.wsUrl, { timeoutMs: ALLOW_TIMEOUT_MS }), signal);
    } catch (e) {
      if (signal.aborted) { sp.stop(); throw e; }
      sp.fail(e.code === 'TIMEOUT' ? 'No answer from Chrome within 3 minutes.' : "Chrome didn't allow the connection.");
      throw new Error('Run dino-autopilot again and click Allow when Chrome asks.');
    }
    sp.ok('Connected to Chrome');
  }
  try {
    return { cdp, where, ...(await openGameTab(cdp, nonce, openWindow, signal)) };
  } catch (e) {
    cdp.close();
    throw e;
  }
}

async function liveDevTools(userDataDir) {
  const info = readDevToolsActivePort(userDataDir);
  return info && (await isPortOpen(info.port)) ? info : null;
}

async function waitForDevTools(userDataDir, { signal, timeoutMs = 0 }) {
  const t0 = Date.now();
  for (;;) {
    const info = await liveDevTools(userDataDir);
    if (info) return info;
    if (timeoutMs && Date.now() - t0 >= timeoutMs) return null;
    await sleep(500, null, { signal });
  }
}

/** Finds the window we opened (by its one-time URL), turns that tab into the game. */
async function openGameTab(cdp, nonce, openWindow, signal) {
  const sp = spinner('Opening the dino game…');
  try {
    const findTab = async () => (await cdp.send('Target.getTargets')).targetInfos
      .find((t) => t.type === 'page' && t.url.includes(`session=${nonce}`));
    let tab = await findTab();
    if (!tab) {
      // Not opened yet, or that tab was used for something else: open another one.
      await openWindow();
      for (let i = 0; !tab && i < 60; i++) { await sleep(250, null, { signal }); tab = await findTab(); }
    }
    if (!tab) throw new Error("Couldn't find the Chrome window opened for the game.");
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: tab.targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Page.navigate', { url: 'chrome://dino' }, sessionId);
    let ready = false;
    for (let i = 0; i < 150 && !ready; i++) {
      await sleep(100, null, { signal });
      ready = await cdp.evaluate(sessionId, '(() => { try { return !!Runner.getInstance().tRex; } catch { return false; } })()').catch(() => false);
    }
    if (!ready) throw new Error("The dino game didn't load.");
    await cdp.send('Page.bringToFront', {}, sessionId).catch(() => {});
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch(() => {});
    sp.ok('Opened the dino game');
    return { targetId: tab.targetId, sessionId };
  } catch (e) {
    if (signal.aborted) sp.stop(); else sp.fail('Opening the dino game');
    throw e;
  }
}

// ---------------------------------------------------------------- playing

async function play(game, target, signal, log) {
  const { cdp, sessionId, where } = game;
  await cdp.evaluate(sessionId, `window.__dinoAutopilotOptions = ${JSON.stringify({ target })}; true`);
  await cdp.evaluate(sessionId, AUTOPILOT_JS);
  await cdp.evaluate(sessionId, '__dinoAutopilot.start()');

  let gone = null;
  const off = cdp.on((m) => {
    if (m.method === 'Connection.closed') gone ??= 'Chrome was closed.';
    else if ((m.method === 'Target.detachedFromTarget' && m.params.sessionId === sessionId) ||
             (m.method === 'Inspector.detached' && m.sessionId === sessionId)) gone ??= 'The game window was closed.';
  });
  const releaseAwake = keepAwake();
  const block = liveBlock();
  const startedAt = Date.now();
  const samples = [];                       // [time, score] over the last two minutes, for the finish estimate
  let lastLog = 0, lastLine = 0, crashNote = '', resumeTries = 0, lastScore = -1, movedAt = Date.now();

  say();
  say(`${c.green('▶')} The dino is playing in ${where.separate ? 'the separate window' : `${c.bold(where.profile.name)}'s profile`}. Sit back.`);
  say(c.dim('  Keep the game window visible; Chrome pauses games in hidden windows. Ctrl+C stops.'));
  say();
  try {
    for (;;) {
      if (gone) throw new Error(gone);
      let r;
      try {
        r = await cdp.evaluate(sessionId, '({ s: __dinoAutopilot.status(), crashes: __dinoAutopilot.takeCrashes() })');
      } catch (e) {
        if (gone) throw new Error(gone);
        if (/__dinoAutopilot is not defined/.test(e.message)) throw new Error('The game tab was reloaded or left, so the autopilot stopped.');
        throw e;
      }
      const s = r.s, now = Date.now();
      for (const crash of r.crashes) {
        log.write({ event: 'crash', ...crash });
        crashNote = `Crashed at ${fmt.int(crash.score)} (details in the log).`;
      }
      if (s.error) log.write({ event: 'page-error', error: s.error });
      if (s.state === 'paused' && resumeTries++ < 5) await cdp.evaluate(sessionId, '__dinoAutopilot.start()').catch(() => {});
      if (s.state === 'playing') resumeTries = 0;

      // A minimized window isn't always reported as hidden (Linux), but its game stops: the score stands still.
      if (s.score !== lastScore) { lastScore = s.score; movedAt = now; }
      if (s.state === 'playing' && now - movedAt > 3000) s.state = 'hidden';

      if (s.speed < s.maxSpeed) samples.length = 0;   // estimate the finish from time at top speed only
      samples.push([now, s.score]);
      while (samples.length > 2 && now - samples[0][0] > 120000) samples.shift();
      if (now - lastLog > 5 * 60000) { lastLog = now; log.write({ event: 'status', ...s }); }

      if (s.state === 'finished') {
        block.render(statusLines(s, startedAt, samples, crashNote));
        block.keep();
        log.write({ event: 'finished', ...s, tookMs: now - startedAt });
        await finale(game, s, startedAt);
        return 0;
      }
      if (interactive) block.render(statusLines(s, startedAt, samples, crashNote));
      else if (now - lastLine > 60000) { lastLine = now; console.log(plainStatus(s, startedAt)); }
      await sleep(1000, null, { signal });
    }
  } finally {
    off();
    releaseAwake();
    block.keep();
  }
}

function statusLines(s, startedAt, samples, crashNote) {
  const L = (label) => c.dim(label.padEnd(10));
  const pct = s.score / s.target;
  const top = s.speed >= s.maxSpeed;
  const speed = `${s.speed.toFixed(1)}${top ? ' (top speed)' : ''}`;
  const closest = s.closest === null ? '–' : `${Math.round(s.closest)} px`;
  const crashes = s.crashes ? `${s.crashes} (best ${fmt.int(s.best)})` : 'none';
  let finish = '–';
  if (s.state === 'finished') finish = 'done';
  else if (samples.length > 10) {
    const [t0, s0] = samples[0], [t1, s1] = samples[samples.length - 1];
    const rate = (s1 - s0) / (t1 - t0);                          // points per ms
    if (rate > 0 && s.state === 'playing') {
      const left = (s.target - s.score) / rate;
      finish = `in ~${fmt.duration(left)}, ${fmt.clock(new Date(Date.now() + left))}`;
    }
  }
  const state = {
    ready: c.dim('Getting ready…'),
    starting: c.dim('Starting…'),
    playing: `${c.green('●')} Playing`,
    hidden: `${c.yellow('●')} Paused: the game window is hidden or minimized. It goes on when you show it again.`,
    paused: `${c.yellow('●')} Paused. Resuming…`,
    crashed: `${c.red('●')} Crashed at ${fmt.int(s.score)}. Trying again in a moment (attempt ${s.attempt + 1}).`,
    finished: `${c.green('●')} Finished`,
    stopped: c.dim('Stopped'),
  }[s.state] || s.state;
  return [
    `  ${L('Score')}${c.bold(fmt.int(s.score).padStart(7))} ${c.dim(`of ${fmt.int(s.target)}`)}   ${fmt.bar(pct)} ${(pct * 100).toFixed(1)}%`,
    `  ${L('Speed')}${speed.padEnd(20)}${L('Cleared')}${fmt.int(s.passed)} obstacles`,
    `  ${L('Running')}${fmt.duration(Date.now() - startedAt).padEnd(20)}${L('Finish')}${finish}`,
    `  ${L('Closest')}${closest.padEnd(20)}${L('Crashes')}${crashes}`,
    '',
    `  ${state}`,
    ...(crashNote && s.state !== 'crashed' ? [`  ${c.dim(crashNote)}`] : []),
  ];
}

function plainStatus(s, startedAt) {
  return `[${fmt.duration(Date.now() - startedAt)}] score ${fmt.int(s.score)} of ${fmt.int(s.target)} · ${s.state} · speed ${s.speed} · ` +
    `${fmt.int(s.passed)} obstacles · crashes ${s.crashes}`;
}

async function finale(game, s, startedAt) {
  const file = await saveScreenshot(game, s.score);
  const took = fmt.duration(Date.now() - startedAt);
  say();
  if (s.score >= MAX_SCORE) say(`${c.bold('🏁 Done!')} The dino reached ${c.bold(fmt.int(s.score))}, the highest score the game can show.`);
  else say(`${c.bold('🏁 Done!')} The dino reached ${c.bold(fmt.int(s.score))}.`);
  say(`   It took ${took}${s.crashes ? `, with ${s.crashes} crash${s.crashes > 1 ? 'es' : ''} on the way` : ', without a single crash'}.`);
  if (s.highScore >= s.score) say(`   It's saved as the dino high score in ${game.where.separate ? 'the separate window' : `${game.where.profile.name}'s profile`}.`);
  say('   The game stays frozen on the final score. Reload the tab to play yourself.');
  if (file) say(`   Screenshot: ${file}`);
  if (!game.where.separate) {
    say();
    say(c.dim('Remote debugging is still on in Chrome. If you don\'t need it, turn it off at chrome://inspect/#remote-debugging.'));
  }
  say();
}

async function saveScreenshot(game, score) {
  try {
    const shot = game.cdp.send('Page.captureScreenshot', { format: 'png' }, game.sessionId);
    const { data } = await Promise.race([shot, sleep(5000).then(() => { throw new Error('timeout'); })]);
    const name = `dino-autopilot-${score}.png`;
    for (const dir of [process.cwd(), appDataDir()]) {
      try {
        mkdirSync(dir, { recursive: true });
        const file = path.join(dir, name);
        writeFileSync(file, Buffer.from(data, 'base64'));
        return file;
      } catch {}
    }
  } catch {}
  return null;
}

// ---------------------------------------------------------------- helpers

function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

/** A JSON-lines log per run, for figuring out what happened (e.g. to attach to a bug report). */
function openLog() {
  const dir = path.join(appDataDir(), 'logs');
  const file = path.join(dir, `run-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  let ok = true;
  try { mkdirSync(dir, { recursive: true }); } catch { ok = false; }
  return {
    file,
    write(entry) {
      if (!ok) return;
      try { appendFileSync(file, `${JSON.stringify({ t: new Date().toISOString(), ...entry })}\n`); } catch { ok = false; }
    },
  };
}

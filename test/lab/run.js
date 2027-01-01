// Stress test: plays the real game in headless Chrome with a simulated clock, far faster than
// real time, at several screen refresh rates at once. Exits with 1 if the dino ever crashes.
//
//   node test/lab/run.js                      quick check: 60 Hz and 144 Hz up to 5,000 points
//   node test/lab/run.js --target 200000 --hz 30,60,75,120,144,240 [--jitter 0.7] [--drops 0.01]
//                        [--seed 1] [--minutes 60] [--stop-on-crash] [--traces FILE] [--autopilot FILE]
//
// --traces FILE appends every crash (with the last frames before it) to FILE as JSON lines.
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { CDP } from '../../src/cdp.js';
import { findChrome, readDevToolsActivePort, runChrome } from '../../src/chrome.js';

const { values: a } = parseArgs({
  options: {
    target: { type: 'string', default: '5000' }, hz: { type: 'string', default: '60,144' },
    jitter: { type: 'string', default: '0.7' }, drops: { type: 'string', default: '0.01' },
    seed: { type: 'string', default: '1' }, minutes: { type: 'string', default: '60' },
    chrome: { type: 'string' }, autopilot: { type: 'string' }, traces: { type: 'string' },
    'stop-on-crash': { type: 'boolean', default: false },
  },
});
const target = Number(a.target), maxMs = Number(a.minutes) * 60000;
const configs = a.hz.split(',').map((hz, i) => ({
  name: `${hz}Hz`, hz: Number(hz), seed: Number(a.seed) + i * 7919, jitterMs: Number(a.jitter),
  dropProb: Number(a.drops), dropMax: 2, capMs: 25, stopOnCrash: a['stop-on-crash'],
}));
const autopilotJs = readFileSync(a.autopilot || new URL('../../src/page/autopilot.js', import.meta.url), 'utf8');
const labJs = readFileSync(new URL('./page.js', import.meta.url), 'utf8');
const browser = findChrome({ chrome: a.chrome });
if (!browser) { console.error('Chrome not found (pass --chrome PATH)'); process.exit(2); }

// Headless Chromes still running, so Ctrl+C can stop them and remove their profiles too.
const running = new Set();
async function cleanUp({ chrome, dir }) {
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const exited = new Promise((resolve) => chrome.once('exit', resolve));
    chrome.kill();
    await Promise.race([exited, sleep(5000)]);
  }
  // Chrome can still write a file or two while it shuts down, so remove the profile twice.
  for (let i = 0; i < 2; i++) {
    await sleep(500);
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
  }
}
let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    await Promise.all([...running].map(cleanUp));
    process.exit(130);
  });
}

async function runOne(cfg) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dino-lab-'));
  const chrome = await runChrome(browser.exe, [
    `--user-data-dir=${dir}`, '--headless=new', '--mute-audio', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    '--password-store=basic', '--use-mock-keychain',
    '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking',
    '--disable-default-apps', '--disable-features=Translate,OptimizationHints,OptimizationGuideModelDownloading,MediaRouter',
    'about:blank',
  ]);
  const run = { chrome, dir };
  running.add(run);
  let cdp;
  try {
    let port = null;
    for (let i = 0; i < 150 && !port; i++) { await sleep(100); port = readDevToolsActivePort(dir); }
    if (!port) throw new Error('Chrome did not start');
    cdp = await CDP.connect(port.wsUrl, { timeoutMs: 10000 });
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.navigate', { url: 'chrome://dino' }, sessionId);
    for (let i = 0; i < 100; i++) {
      if (await cdp.evaluate(sessionId, '(() => { try { return !!Runner.getInstance().tRex; } catch { return false; } })()')) break;
      await sleep(100);
    }
    await cdp.evaluate(sessionId, `window.__dinoAutopilotOptions = ${JSON.stringify({ target })}; true`);
    await cdp.evaluate(sessionId, autopilotJs);
    await cdp.evaluate(sessionId, labJs);
    await cdp.evaluate(sessionId, `__lab.setup(${JSON.stringify(cfg)})`);
    if (!(await cdp.evaluate(sessionId, '__lab.boot()'))) throw new Error('the game did not start');
    const t0 = Date.now();
    let last, lastPrint = 0;
    for (;;) {
      last = await cdp.evaluate(sessionId, '__lab.run(3000)');
      const s = last.status;
      if (Date.now() - lastPrint > 15000 || last.done) {
        lastPrint = Date.now();
        console.log(`[${cfg.name}] score ${s.score} · game ${last.gameHours} h · real ${last.realSec} s · crashes ${last.crashes.length}` +
          ` · obstacles ${s.passed} · closest ${s.closest} px · plan ${s.planMsAvg}/${s.planMsMax} ms${s.error ? ' · ERROR' : ''}`);
      }
      if (last.done || (cfg.stopOnCrash && last.crashes.length) || Date.now() - t0 > maxMs) break;
    }
    const crashLog = await cdp.evaluate(sessionId, '__dinoAutopilot.takeCrashes()');
    const s = last.status;
    return { name: cfg.name, done: last.done, score: s.score, crashes: last.crashes, closest: s.closest, error: s.error, crashLog,
      fingerprint: `frames ${s.frames} jumps ${s.jumps} ducks ${s.ducks} drops ${s.drops} releases ${s.releases} obstacles ${s.passed}`, plan: `${s.planMsAvg}/${s.planMsMax} ms` };
  } finally {
    cdp?.close();
    await cleanUp(run);
    running.delete(run);
  }
}

function report(r) {
  const good = r.done && !r.crashes?.length && !r.error;
  console.log(`${good ? 'PASS' : 'FAIL'} ${r.name}: score ${r.score ?? '-'}, crashes ${JSON.stringify(r.crashes ?? [])}, closest ${r.closest ?? '-'} px` +
    `${r.fingerprint ? ` · ${r.fingerprint} · plan ${r.plan}` : ''}${r.done === false ? ', did not reach the target in time' : ''}` +
    `${r.error ? `\n  error: ${r.error}` : ''}`);
  for (const c of r.crashLog || []) {
    const t = c.trace.at(-1) || {};
    if (!a.traces) console.log(`  crash at ${c.score}: frame ${c.frames}, speed ${t.sp}, last action ${t.act}`);
    else appendFileSync(a.traces, JSON.stringify({ config: r.name, ...c }) + '\n');
  }
  if (a.traces && r.crashLog?.length) console.log(`  crash traces: ${a.traces}`);
  return good;
}

console.log(`Playing to ${target.toLocaleString('en-US')} at ${configs.map((c) => c.name).join(', ')} (jitter ${a.jitter} ms, drops ${a.drops})`);
const results = await Promise.all(configs.map((cfg) => runOne(cfg).catch((e) => ({ name: cfg.name, error: String(e.stack || e) })).then(report)));
process.exit(results.every(Boolean) ? 0 : 1);

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { appDataDir, chromeChannels, findChrome, listProfiles, matchProfile, readDevToolsActivePort } from '../src/chrome.js';

const linux = { platform: 'linux', env: { PATH: '/usr/local/bin:/usr/bin' }, home: '/home/ana' };
const mac = { platform: 'darwin', env: {}, home: '/Users/ana' };
const win = {
  platform: 'win32', home: 'C:\\Users\\ana',
  env: { LOCALAPPDATA: 'C:\\Users\\ana\\AppData\\Local', PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)' },
};

test('Chrome locations on Linux', () => {
  const [stable] = chromeChannels(linux);
  assert.equal(stable.userDataDir, '/home/ana/.config/google-chrome');
  assert.ok(stable.exes.includes('/usr/bin/google-chrome-stable'));
  assert.ok(stable.exes.includes('/opt/google/chrome/chrome'));
  assert.equal(chromeChannels({ ...linux, env: { ...linux.env, XDG_CONFIG_HOME: '/cfg' } })[0].userDataDir, '/cfg/google-chrome');
  assert.equal(chromeChannels({ ...linux, env: { ...linux.env, CHROME_CONFIG_HOME: '/cc' } })[0].userDataDir, '/cc/google-chrome');
});

test('Chrome locations on macOS', () => {
  const [stable, , , canary] = chromeChannels(mac);
  assert.deepEqual(stable.exes, [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Users/ana/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]);
  assert.equal(stable.userDataDir, '/Users/ana/Library/Application Support/Google/Chrome');
  assert.equal(canary.userDataDir, '/Users/ana/Library/Application Support/Google/Chrome Canary');
});

test('Chrome locations on Windows', () => {
  const [stable, , , canary] = chromeChannels(win);
  assert.deepEqual(stable.exes, [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Users\\ana\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
  ]);
  assert.equal(stable.userDataDir, 'C:\\Users\\ana\\AppData\\Local\\Google\\Chrome\\User Data');
  assert.equal(canary.userDataDir, 'C:\\Users\\ana\\AppData\\Local\\Google\\Chrome SxS\\User Data');
});

test('findChrome takes the first installed channel, or the one given', () => {
  const installed = new Set(['/opt/google/chrome-beta/chrome']);
  const beta = findChrome({}, { ...linux, exists: (p) => installed.has(p) });
  assert.equal(beta.name, 'Google Chrome Beta');
  assert.equal(beta.userDataDir, '/home/ana/.config/google-chrome-beta');
  assert.equal(findChrome({}, { ...linux, exists: () => false }), null);
  const custom = findChrome({ chrome: '/opt/google/chrome-beta/chrome' }, { ...linux, exists: () => false });
  assert.equal(custom.userDataDir, '/home/ana/.config/google-chrome-beta');
  const other = findChrome({ chrome: '/x/chromium', userDataDir: '/x/data' }, { ...linux, exists: () => false });
  assert.deepEqual(other, { name: 'Chrome', exe: '/x/chromium', userDataDir: '/x/data' });
});

const localState = JSON.stringify({
  profile: {
    last_used: 'Profile 2',
    profiles_order: ['Profile 2', 'Default'],
    info_cache: {
      Default: { name: 'Person 1', gaia_name: '', user_name: '' },
      'Profile 2': { name: 'Work', gaia_name: 'Ana Silva', user_name: 'ana@example.com' },
      'Profile 3': { name: 'Guesty', is_ephemeral: true },
      'Profile 10': { name: 'Later', gaia_name: 'Later' },
      'Profile 4': { name: 'Hidden', is_omitted_from_profile_list: true },
      'Profile 5': { name: 'Kids' },
    },
  },
});

test('listProfiles reads Local State in Chrome\'s order, without emails', () => {
  const profiles = listProfiles('/data', { read: () => localState });
  assert.deepEqual(profiles, [
    { dir: 'Profile 2', name: 'Work', account: 'Ana Silva', lastUsed: true },
    { dir: 'Default', name: 'Person 1', account: '', lastUsed: false },
    { dir: 'Profile 5', name: 'Kids', account: '', lastUsed: false },
    { dir: 'Profile 10', name: 'Later', account: 'Later', lastUsed: false },
  ]);
  assert.ok(!JSON.stringify(profiles).includes('@'));
});

test('listProfiles copes with a missing or broken Local State', () => {
  assert.deepEqual(listProfiles('/data', { read: () => { throw new Error('ENOENT'); } }), []);
  assert.deepEqual(listProfiles('/data', { read: () => '{oops' }), []);
  assert.deepEqual(listProfiles('/data', { read: () => '{}' }), []);
});

test('matchProfile finds profiles by folder, name or account', () => {
  const profiles = listProfiles('/data', { read: () => localState });
  assert.deepEqual(matchProfile(profiles, 'profile 2').map((p) => p.name), ['Work']);
  assert.deepEqual(matchProfile(profiles, 'WORK').map((p) => p.name), ['Work']);
  assert.deepEqual(matchProfile(profiles, 'ana silva').map((p) => p.name), ['Work']);
  assert.deepEqual(matchProfile(profiles, 'kid').map((p) => p.name), ['Kids']);
  assert.deepEqual(matchProfile(profiles, 'e').map((p) => p.name), ['Person 1', 'Later']);
  assert.deepEqual(matchProfile(profiles, 'nobody'), []);
});

test('readDevToolsActivePort parses the file Chrome writes', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dino-test-'));
  try {
    assert.equal(readDevToolsActivePort(dir), null);
    writeFileSync(path.join(dir, 'DevToolsActivePort'), '9222\n/devtools/browser/abc-123');
    assert.deepEqual(readDevToolsActivePort(dir), { port: 9222, wsUrl: 'ws://127.0.0.1:9222/devtools/browser/abc-123' });
    writeFileSync(path.join(dir, 'DevToolsActivePort'), 'garbage');
    assert.equal(readDevToolsActivePort(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('appDataDir per platform', () => {
  assert.equal(appDataDir(linux), '/home/ana/.local/share/dino-autopilot');
  assert.equal(appDataDir({ ...linux, env: { XDG_DATA_HOME: '/data' } }), '/data/dino-autopilot');
  assert.equal(appDataDir(mac), '/Users/ana/Library/Application Support/dino-autopilot');
  assert.equal(appDataDir(win), 'C:\\Users\\ana\\AppData\\Local\\dino-autopilot');
  assert.equal(appDataDir({ ...linux, env: { DINO_AUTOPILOT_HOME: '/elsewhere' } }), '/elsewhere');
});

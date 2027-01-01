// Entry point of the download-and-run version: Node.js with the app packed inside. It writes the
// app's files to its data folder and runs them from there, where Chrome can open the start page.
const { getAsset } = require('node:sea');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const files = JSON.parse(getAsset('app.json', 'utf8'));
const { version } = JSON.parse(files['package.json']);
const env = process.env;
// the same folder as appDataDir() in src/chrome.js
const home = env.DINO_AUTOPILOT_HOME || (process.platform === 'win32'
  ? path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'dino-autopilot')
  : process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'dino-autopilot')
    : path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'dino-autopilot'));
const dir = path.resolve(home, 'app', version);
for (const [name, text] of Object.entries(files)) {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const { main } = createRequire(__filename)(path.join(dir, 'src', 'cli.js'));
main().then(async (code) => {
  process.exitCode = code;
  // Opened with a double-click on Windows: the window closes when we exit, so let people read the last message.
  if (process.platform === 'win32' && process.argv.length === 2 && process.stdin.isTTY) {
    console.log('\n  Press Enter to close this window.');
    process.stdin.resume();
    await new Promise((resolve) => process.stdin.once('data', resolve));
    process.stdin.pause();
  }
});

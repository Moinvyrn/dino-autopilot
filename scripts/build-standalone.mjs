// Builds the download-and-run version for this computer's system into dist/. Needs Node.js 26.
// The result is Node.js itself with the app packed inside (see standalone-main.cjs).
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const run = (cmd, args) => execFileSync(cmd, args, { cwd: dist, stdio: 'inherit' });

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
const files = { 'package.json': readFileSync(path.join(root, 'package.json'), 'utf8') };
for (const f of readdirSync(path.join(root, 'src'), { recursive: true })) {
  if (/\.(js|html)$/.test(f)) files[`src/${f.replaceAll('\\', '/')}`] = readFileSync(path.join(root, 'src', f), 'utf8');
}
writeFileSync(path.join(dist, 'app.json'), JSON.stringify(files));

const exe = process.platform === 'win32' ? 'dino-autopilot.exe' : 'dino-autopilot';
writeFileSync(path.join(dist, 'sea-config.json'), JSON.stringify({
  main: path.join(root, 'scripts', 'standalone-main.cjs'),
  output: path.join(dist, exe),
  disableExperimentalSEAWarning: true,
  assets: { 'app.json': path.join(dist, 'app.json') },
}));
run(process.execPath, ['--build-sea', 'sea-config.json']);

// the file people download, e.g. dino-autopilot-macos-arm64.zip
const name = `dino-autopilot-${{ win32: 'windows', darwin: 'macos' }[process.platform] ?? process.platform}-${process.arch}`;
if (process.platform === 'win32') {
  copyFileSync(path.join(dist, exe), path.join(dist, `${name}.exe`));
} else if (process.platform === 'darwin') {
  run('codesign', ['--force', '--sign', '-', exe]);
  run('zip', ['-q', `${name}.zip`, exe]);
} else {
  run('tar', ['-czf', `${name}.tar.gz`, exe]);
}

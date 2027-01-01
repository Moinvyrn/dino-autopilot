#!/usr/bin/env node
// Entry point. Checks the Node version first, so older Nodes get a clear message.
const [major] = process.versions.node.split('.').map(Number);
if (major < 22 || typeof globalThis.WebSocket !== 'function') {
  console.error(`Dino Autopilot needs Node.js 22 or newer (this is ${process.version}). Get it from https://nodejs.org/`);
  process.exit(1);
}
const { main } = await import('../src/cli.js');
process.exitCode = await main();

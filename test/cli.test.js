import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_SCORE, UsageError, parseArgs, parseScore } from '../src/cli.js';
import { fmt } from '../src/ui.js';

test('defaults to the highest score the game can show', () => {
  assert.equal(MAX_SCORE, 999999);
  assert.deepEqual(parseArgs([]), { target: 999999 });
});

test('parses options', () => {
  assert.deepEqual(parseArgs(['--profile', 'Work']), { target: 999999, profile: 'Work' });
  assert.deepEqual(parseArgs(['--profile=Profile 2', '-t', '50,000']), { target: 50000, profile: 'Profile 2' });
  assert.deepEqual(parseArgs(['-s', '--target=1000']), { target: 1000, separate: true });
  assert.deepEqual(parseArgs(['--list', '--chrome', '/x/chrome', '--user-data-dir', '/x/data']),
    { target: 999999, list: true, chrome: '/x/chrome', userDataDir: '/x/data' });
  assert.equal(parseArgs(['-h']).help, true);
  assert.equal(parseArgs(['--version']).version, true);
});

test('rejects bad options', () => {
  assert.throws(() => parseArgs(['--nope']), UsageError);
  assert.throws(() => parseArgs(['--profile']), UsageError);
  assert.throws(() => parseArgs(['--profile', '--separate']), UsageError);
  assert.throws(() => parseArgs(['--profile', 'Work', '--separate']), UsageError);
});

test('target scores', () => {
  assert.equal(parseScore('1'), 1);
  assert.equal(parseScore('999,999'), 999999);
  assert.equal(parseScore('25_000'), 25000);
  for (const bad of ['0', '-5', '1000000', '12.5', 'lots', '']) assert.throws(() => parseScore(bad), UsageError, bad);
});

test('formatting', () => {
  assert.equal(fmt.int(999999), '999,999');
  assert.equal(fmt.duration(45_000), '45s');
  assert.equal(fmt.duration(200_000), '3m 20s');
  assert.equal(fmt.duration(14.2 * 3600_000), '14h 12m');
  const now = new Date(2026, 0, 10, 20, 0);
  assert.match(fmt.clock(new Date(2026, 0, 11, 7, 15), now), /tomorrow$/);
  assert.doesNotMatch(fmt.clock(new Date(2026, 0, 10, 23, 0), now), /tomorrow/);
});

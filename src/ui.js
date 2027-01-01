// Terminal helpers: colors, a list picker, a spinner and a block of lines redrawn in place.

const out = process.stdout;
const useColor = out.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
const paint = (open, close) => (s) => (useColor ? `\x1b[${open}m${s}\x1b[${close}m` : String(s));
export const c = {
  bold: paint(1, 22), dim: paint(2, 22), red: paint(31, 39), green: paint(32, 39),
  yellow: paint(33, 39), cyan: paint(36, 39),
};
export const interactive = Boolean(out.isTTY && process.stdin.isTTY);

const HIDE_CURSOR = '\x1b[?25l', SHOW_CURSOR = '\x1b[?25h';
let cursorHidden = false;
function hideCursor() { if (out.isTTY && !cursorHidden) { out.write(HIDE_CURSOR); cursorHidden = true; } }
export function restoreTerminal() {
  if (cursorHidden) { out.write(SHOW_CURSOR); cursorHidden = false; }
  if (process.stdin.isTTY && process.stdin.isRaw) process.stdin.setRawMode(false);
}

/** Lines that are redrawn in place on a terminal (or printed once each when output is not a terminal). */
export function liveBlock() {
  let height = 0;
  return {
    render(lines) {
      if (!out.isTTY) return;
      hideCursor();
      let s = height ? `\x1b[${height}A` : '';
      for (const line of lines) s += `\x1b[2K${line}\n`;
      if (lines.length < height) s += '\x1b[0J';
      out.write(s);
      height = lines.length;
    },
    /** Leaves what is on screen and starts fresh below it. */
    keep() { height = 0; restoreTerminal(); },
    /** Removes the block from the screen. */
    clear() { if (height && out.isTTY) out.write(`\x1b[${height}A\x1b[0J`); height = 0; restoreTerminal(); },
  };
}

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
/** A one-line spinner; ends with ok()/fail()/stop(). */
export function spinner(text) {
  const block = liveBlock();
  let i = 0;
  const draw = () => block.render([`${c.cyan(FRAMES[i++ % FRAMES.length])} ${text}`]);
  if (out.isTTY) draw(); else console.log(`… ${text}`);
  const timer = out.isTTY ? setInterval(draw, 80) : null;
  const end = (symbol, msg) => {
    clearInterval(timer);
    if (out.isTTY) { block.render([`${symbol} ${msg ?? text}`]); block.keep(); } else if (msg) console.log(`${symbol} ${msg}`);
  };
  return {
    set text(t) { text = t; if (!out.isTTY) console.log(`… ${t}`); },
    ok: (msg) => end(c.green('✔'), msg),
    fail: (msg) => end(c.red('✖'), msg),
    stop: () => { clearInterval(timer); block.clear(); },
  };
}

/**
 * Arrow-key picker. items: [{ label, hint }]. Resolves to the chosen index, or null on Esc/Ctrl+C.
 * Number keys pick directly.
 */
export function select(items, { initial = 0 } = {}) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const block = liveBlock();
    const width = Math.max(...items.map((it) => it.label.length));
    let i = initial;
    const draw = () => block.render(items.map((it, k) => {
      const n = c.dim(String(k + 1).padStart(2));
      const label = it.label.padEnd(width);
      const hint = it.hint ? `  ${c.dim(it.hint)}` : '';
      return k === i ? `${c.cyan('❯')}${n}  ${c.bold(c.cyan(label))}${hint}` : ` ${n}  ${label}${hint}`;
    }).concat('', c.dim('   ↑/↓ to move · Enter to choose · Ctrl+C to quit')));
    const finish = (value) => {
      stdin.off('data', onKey);
      stdin.setRawMode(false);
      stdin.pause();
      block.render(items.map((it, k) => (k === value ? `${c.green('✔')}  ${c.bold(it.label)}` : null)).filter(Boolean));
      block.keep();
      resolve(value);
    };
    const onKey = (key) => {
      if (key === '\u0003' || key === '\u001b' || key === 'q') return finish(null);
      if (key === '\r' || key === '\n') return finish(i);
      if (key === '\u001b[A' || key === 'k') i = (i - 1 + items.length) % items.length;
      else if (key === '\u001b[B' || key === 'j') i = (i + 1) % items.length;
      else if (/^[1-9]$/.test(key) && Number(key) <= items.length) return finish(Number(key) - 1);
      draw();
    };
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    stdin.on('data', onKey);
    draw();
  });
}

export const fmt = {
  int: (n) => Math.round(n).toLocaleString('en-US'),
  duration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
    if (m) return `${m}m ${String(sec).padStart(2, '0')}s`;
    return `${sec}s`;
  },
  clock(date, now = new Date()) {
    const t = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const days = Math.round((startOfDay(date) - startOfDay(now)) / 864e5);
    return days === 0 ? t : days === 1 ? `${t} tomorrow` : `${t} on ${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
  },
  bar(fraction, width = 20) {
    const f = Math.min(1, Math.max(0, fraction));
    const full = Math.floor(f * width);
    return c.green('█'.repeat(full)) + c.dim('░'.repeat(width - full));
  },
};
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

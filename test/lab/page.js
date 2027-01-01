// Lab driver, injected into chrome://dino in a headless test Chrome after the autopilot.
// Replaces the clock and the game's random numbers, turns off drawing, and then steps the real
// Runner.update() loop as fast as it can, with frame times like a real screen would give.
(() => {
  const runner = Runner.getInstance();
  const realNow = window.__dinoAutopilotClock.realNow;
  const mulberry32 = (a) => () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const lab = (window.__lab = { crashes: [], frames: 0, gameMs: 0, realMs: 0, done: false });

  // cfg: { seed, hz, jitterMs, dropProb, dropMax, capMs }
  lab.setup = (cfg) => {
    lab.cfg = cfg;
    // Drop the game's pending real frame first: if it ran later, between our ticks, it would
    // draw random numbers at an unpredictable moment and the run wouldn't be repeatable.
    cancelAnimationFrame(runner.raqId);
    runner.raqId = 0;
    runner.updatePending = false;
    window.requestAnimationFrame = () => 1;
    window.cancelAnimationFrame = () => {};
    Math.random = mulberry32(cfg.seed >>> 0);                    // the game's obstacle choices
    // Clouds and the ground were set up at page load with unseeded random numbers, and when
    // the next cloud appears decides when the game draws its next random number: start over.
    runner.horizon.clouds = [];
    runner.horizon.reset();
    const jr = mulberry32((cfg.seed ^ 0x9e3779b9) >>> 0);       // frame timing noise
    const gauss = () => { let u = 0; while (u === 0) u = jr(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * jr()); };
    let now = 100000, vsync = 100000;
    performance.now = () => now;
    runner.time = now;
    // The dino's idle blink ran on real time until now, and how far along it is decides whether
    // the first frame draws a random number (a finished blink picks the next delay): reset it.
    Object.assign(runner.tRex, { currentFrame: 0, timer: 0, animStartTime: now, blinkCount: 0 });
    runner.tRex.setBlinkDelay();
    // Drawing is off, except for the clear at the start of each frame: it also lets Chrome drop
    // the canvas commands recorded so far. Without it the tab's memory grows by about half a
    // kilobyte a frame, and a long run ends with the tab crashing.
    const C = CanvasRenderingContext2D.prototype;
    for (const m of ['drawImage', 'fillRect', 'fill', 'strokeRect', 'rect', 'beginPath', 'arc', 'stroke']) C[m] = function () {};
    const interval = 1000 / cfg.hz;
    // A frame lasts one vsync interval (sometimes a few, when frames are dropped), plus the
    // difference in callback delay between this frame and the last one. Long steps are capped
    // like the autopilot's clock guard does in a real browser.
    lab.sampleDt = () => {
      let skip = 1;
      if (cfg.dropProb && jr() < cfg.dropProb) skip += 1 + Math.floor(jr() * (cfg.dropMax || 1));
      vsync += interval * skip;
      const t = vsync + Math.abs(gauss()) * (cfg.jitterMs || 0);
      let dt = t - now;
      if (dt > cfg.capMs) dt = cfg.capMs;
      return Math.max(dt, 0.01);
    };
    lab.tick = (dt) => { now += dt; lab.gameMs += dt; runner.update(); };
  };

  lab.boot = () => {
    window.__dinoAutopilot.start();                               // first jump starts the game
    // In a real window a resize often comes just as the game opens, and the game's delayed resize
    // handler then pauses it in its first jump. Do that here too, and resume it the way the
    // terminal side does: the autopilot has to get the game going again.
    lab.tick(lab.sampleDt());
    runner.adjustDimensions();
    if (window.__dinoAutopilot.status().state === 'paused') window.__dinoAutopilot.start();
    let introMs = 0;
    for (let i = 0; i < 100000; i++) {
      const dt = lab.sampleDt();
      lab.tick(dt);
      if (runner.playingIntro && (introMs += dt) >= 400) {       // skip the 0.4 s CSS intro
        runner.containerEl.style.webkitAnimation = '';
        runner.startGame();
        return true;
      }
    }
    return false;
  };

  lab.run = (budgetMs) => {
    const t0 = realNow();
    const stopOnCrash = !!lab.cfg.stopOnCrash;
    for (let i = 1; ; i++) {
      lab.tick(lab.sampleDt());
      lab.frames++;
      if (runner.crashed) {
        lab.crashes.push(window.__dinoAutopilot.status().score);
        if (stopOnCrash) break;
        runner.restart();
        continue;
      }
      if (runner.paused && window.__dinoAutopilot.status().state === 'finished') { lab.done = true; break; }
      if ((i & 1023) === 0 && realNow() - t0 > budgetMs) break;
    }
    lab.realMs += realNow() - t0;
    return lab.summary();
  };

  lab.summary = () => ({
    frames: lab.frames, gameHours: +(lab.gameMs / 3.6e6).toFixed(3), realSec: +(lab.realMs / 1000).toFixed(1),
    crashes: lab.crashes, done: lab.done, status: window.__dinoAutopilot.status(),
  });
  return true;
})();

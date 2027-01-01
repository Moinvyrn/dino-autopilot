// Dino Autopilot: the part that runs inside the chrome://dino tab.
//
// Every frame it reads the game's live state, simulates the game's own jump physics and
// obstacle movement ahead, and picks run / duck / jump / fast-drop so that the smallest gap
// to any hitbox stays as large as possible (a bottleneck dynamic program over the next few
// hundred frames). It presses keys through the game's normal keyboard handlers; the game's
// rules, physics and scoring are not changed.
//
// It is self-contained: once started it plays, retries after a crash and stops on the target
// score by itself, so the page keeps going even if the controlling terminal goes away.
//
// Options (window.__dinoAutopilotOptions, set before this script runs):
//   target          score to stop at (default 999999, the most the game can show)
//   restartDelayMs  pause before trying again after a crash (default 3000)
//
// API: window.__dinoAutopilot = { start(), status(), takeCrashes(), stop() }
(() => {
  'use strict';
  if (window.__dinoAutopilot) window.__dinoAutopilot.stop();

  // ---------------- compatibility check ----------------
  const missing = [];
  const need = (name, test) => { try { if (!test()) missing.push(name); } catch { missing.push(name); } };
  need('Runner', () => typeof Runner === 'function' && Runner.getInstance() && Runner.getInstance().tRex);
  need('Runner.update', () => typeof Runner.prototype.update === 'function');
  need('obstacles', () => Array.isArray(Runner.getInstance().horizon.obstacles));
  need('collisionBoxes', () => collisionBoxes.running.length > 0 && collisionBoxes.ducking.length > 0);
  need('animFrames', () => animFrames[2].msPerFrame > 0);
  need('tRex.config', () => ['width', 'height', 'initialJumpVelocity', 'gravity', 'maxJumpHeight', 'dropVelocity',
    'speedDropCoefficient'].every((k) => typeof Runner.getInstance().tRex.config[k] === 'number'));
  need('distanceMeter', () => typeof Runner.getInstance().distanceMeter.getActualDistance === 'function');
  if (missing.length) {
    throw new Error(`This Chrome version changed the dino game in a way the autopilot doesn't know yet (missing: ${missing.join(', ')}).`);
  }

  const runner = Runner.getInstance();
  const tRex = runner.tRex;
  const ST = { CRASHED: 0, DUCKING: 1, JUMPING: 2, RUNNING: 3, WAITING: 4 };
  const KEY_JUMP = 38, KEY_DUCK = 40, KEY_RESTART = 13;
  const EPS = 1e-6;
  const CAP = 40;            // clearance (px) beyond which a gap counts as "safe enough"
  const CLOCK_CAP_MS = 25;   // longest time step the game is allowed to see (see clock guard)
  const opts = Object.assign({ target: 999999, restartDelayMs: 3000 }, window.__dinoAutopilotOptions || {});

  const RUN_BOXES = collisionBoxes.running.map((b) => [b.x, b.y, b.width, b.height]);
  const DUCK_BOXES = collisionBoxes.ducking.map((b) => [b.x, b.y, b.width, b.height]);

  // ---------------- guards for long real-time runs ----------------
  const listeners = [];
  const listen = (target, type, fn, options) => { target.addEventListener(type, fn, options); listeners.push([target, type, fn, options]); };

  // Real keyboard, mouse and touch input must not reach the game while the autopilot plays:
  // a click anywhere ends the current jump early (pointerup -> endJump) and a key press can
  // jump or duck at the wrong moment. Only the autopilot's own key events get through.
  const OWN = Symbol('dinoAutopilot');
  const GAME_KEYS = new Set([9, 13, 32, 37, 38, 39, 40]);   // keys that would also scroll, tab or toggle
  let blockedInputs = 0, lastBlockedAt = 0;
  const blockInput = (e) => {
    if (e[OWN]) return;
    e.stopImmediatePropagation();
    blockedInputs++; lastBlockedAt = Date.now();
    if (e.type.startsWith('key')) {
      if (!e.ctrlKey && !e.metaKey && !e.altKey && GAME_KEYS.has(e.keyCode)) e.preventDefault();   // keep browser shortcuts working
    } else if (e.cancelable) e.preventDefault();
  };
  for (const type of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'click', 'touchstart', 'touchend']) {
    listen(window, type, blockInput, { capture: true, passive: false });
  }

  // Focus changes, hiding the tab and resizing make the game pause, and on resume it puts the
  // dino back on the ground mid-jump. Keep those events away from the game.
  const swallow = (e) => e.stopImmediatePropagation();
  listen(window, 'blur', swallow, true);
  listen(window, 'focus', swallow, true);
  listen(window, 'resize', swallow, true);
  listen(document, 'visibilitychange', swallow, true);

  // When Chrome stops drawing the tab (minimized, covered, screen off) the game would see one
  // huge time step when it comes back and teleport every obstacle. Each step the game sees is
  // capped instead, so a hidden window just pauses the run. Installed once per page and kept
  // across reinstalls, so the game clock never jumps.
  let clock = window.__dinoAutopilotClock;
  if (!clock) {
    const base = performance.now.bind(performance);
    clock = window.__dinoAutopilotClock = { realNow: base, stalls: 0, longestStallMs: 0 };
    let lastReal = base(), virt = lastReal;
    performance.now = function () {
      const r = base(); let d = r - lastReal; lastReal = r;
      if (d > CLOCK_CAP_MS) { clock.stalls++; if (d > clock.longestStallMs) clock.longestStallMs = d; d = CLOCK_CAP_MS; }
      virt += d; return virt;
    };
  }
  const realNow = clock.realNow;

  // ---------------- input: synthetic key events into the game's own handlers ----------------
  let duckHeld = false;
  const send = (type, keyCode) => {
    const e = new KeyboardEvent(type, { keyCode, bubbles: true, cancelable: true });
    e[OWN] = true;
    document.dispatchEvent(e);
  };
  // A tap gives a full jump: keyup before min height is reached is a no-op in endJump().
  const tapJump = () => { send('keydown', KEY_JUMP); send('keyup', KEY_JUMP); };
  const pressDuck = () => { if (duckHeld) send('keyup', KEY_DUCK); send('keydown', KEY_DUCK); duckHeld = true; };
  const releaseDuck = () => { if (duckHeld) { send('keyup', KEY_DUCK); duckHeld = false; } };
  const standUp = () => { if (duckHeld || (tRex.ducking && !tRex.jumping)) { send('keyup', KEY_DUCK); duckHeld = false; } };

  // ---------------- frame timing ----------------
  const DTN = 120;
  const dts = new Float64Array(DTN);
  let dtCount = 0, dtIdx = 0, lastTime = 0, medDt = 1000 / 60, predDt = 1000 / 60, medAge = 99;
  function recordDt(dt) {
    if (!(dt > 1 && dt < 200)) return;            // ignore zero-length (play/restart) and stall frames
    dts[dtIdx] = dt; dtIdx = (dtIdx + 1) % DTN; if (dtCount < DTN) dtCount++;
    if (++medAge >= 15) {                          // refresh median now and then
      const a = Array.from(dts.subarray(0, dtCount)).sort((x, y) => x - y);
      medDt = a[a.length >> 1]; medAge = 0;
      let s = 0, n = 0;                                  // mean of inliers (within 30% of median)
      for (const x of a) if (x > medDt * 0.7 && x < medDt * 1.3) { s += x; n++; }
      predDt = n ? s / n : medDt;
    }
  }
  // Expected per-frame displacement, using the game's exact expression incl. its floor().
  function meanDisp(speed) {
    let s = 0, n = 0;
    for (let i = 0; i < dtCount; i++) {
      const dt = dts[i];
      if (dt > medDt * 1.3 || dt < medDt * 0.7) continue;
      s += Math.floor(((speed * 60) / 1e3) * dt); n++;
    }
    return n ? s / n : Math.floor(((speed * 60) / 1e3) * medDt);
  }

  // ---------------- planner state ----------------
  const HMAX = 480, YOFF = 128, YN = 384, MAXT = 1200;
  const memoVal = new Float32Array((HMAX + 2) * YN * 2);
  const memoGen = new Uint32Array((HMAX + 2) * YN * 2);
  let gen = 1;
  const V = new Float64Array(HMAX + 2), Jv = new Float64Array(HMAX + 2);
  const mk = () => ({ y: new Int16Array(MAXT + 2), d: new Uint8Array(MAXT + 2) });
  const gTr = [], cTr = [];                        // ground-jump / current-air trajectories
  const gL = new Int32Array(MAXT + 2);
  const trBuf = (arr, k) => arr[k] || (arr[k] = mk());

  let nOb = 0, H = 0, TX = 0, TW = 44, TH = 47, GROUND = 93;
  const obX = new Float64Array(32), obD = new Float64Array(32), obY = new Float64Array(32);
  const obW = new Float64Array(32), obH = new Float64Array(32), obB = [];
  const boxCache = new WeakMap();
  const obBoxes = (o) => {
    let b = boxCache.get(o);
    if (!b) { b = o.collisionBoxes.map((c) => [c.x, c.y, c.width, c.height]); boxCache.set(o, b); }
    return b;
  };

  // A fast drop that ends exactly at ground level leaves the dino ducking but still in its
  // jump, where the jump key does nothing. Letting go of the duck key gets it out, but only once
  // it falls a whole pixel in one frame, and on fast screens (120 Hz and up) that can take half
  // a second. There the autopilot lets go of a fast drop just before landing instead: as soon as
  // one long frame could end the drop on the ground.
  function letGo(y, v, dt) {
    if (v * dt * 0.7 >= animFrames[ST.RUNNING].msPerFrame * 0.5) return false;   // out within a frame anyway
    return GROUND - y <= Math.round((v * tRex.config.speedDropCoefficient * CLOCK_CAP_MS) / animFrames[ST.JUMPING].msPerFrame);
  }

  // Jump physics, mirroring Trex.updateJump() and the speed-drop/duck rule in Trex.update(),
  // plus the autopilot's own early let-go of fast drops (letGo).
  // Fills out.y[t], out.d[t] (tRex y and ducking flag in frame t, as seen by the collision
  // check); returns the landing frame (where reset() puts it back on the ground).
  function simAir(out, y, v, speedDrop, reached, status, dropAt, dt, tc, minJumpY, ducking = false) {
    for (let t = 1; t <= MAXT; t++) {
      if (t === dropAt && !speedDrop) { speedDrop = true; v = 1; }
      else if (speedDrop && letGo(y, v, dt)) speedDrop = false;
      const fe = dt / animFrames[status].msPerFrame;
      if (speedDrop) y += Math.round(v * tc.speedDropCoefficient * fe);
      else y += Math.round(v * fe);
      v += tc.gravity * fe;
      if (y < minJumpY || speedDrop) reached = true;
      if ((y < tc.maxJumpHeight || speedDrop) && reached && v < tc.dropVelocity) v = tc.dropVelocity;
      if (y > GROUND) { out.y[t] = GROUND; out.d[t] = 0; return t; }
      out.y[t] = y; out.d[t] = ducking ? 1 : 0;
      // The game makes the dino duck here, and the autopilot usually lets go at once (decide()).
      if (speedDrop && y === GROUND) { speedDrop = false; status = ST.RUNNING; }
    }
    return MAXT;
  }

  // Gap between the tRex (at y, ducking or not) and obstacle i shifted by `shift` px.
  // Matches Runner.checkForCollision(): collision iff outer boxes overlap AND some inner
  // pair overlaps, so clearance = max(outer gap, min inner gap); < 0 means a crash.
  function clearanceOne(i, ox, y, duck, cap) {
    const tx1 = TX + 1, ty1 = y + 1, tx2 = tx1 + TW - 2, ty2 = ty1 + TH - 2;
    const ox1 = ox + 1, oy1 = obY[i] + 1, ox2 = ox1 + obW[i] - 2, oy2 = oy1 + obH[i] - 2;
    let g = ox1 - tx2, t;
    t = tx1 - ox2; if (t > g) g = t;
    t = oy1 - ty2; if (t > g) g = t;
    t = ty1 - oy2; if (t > g) g = t;
    if (g >= cap) return cap;
    let inner = Infinity;
    const tb = duck ? DUCK_BOXES : RUN_BOXES, bb = obB[i];
    for (let a = 0; a < tb.length; a++) {
      const A = tb[a], ax1 = tx1 + A[0], ay1 = ty1 + A[1], ax2 = ax1 + A[2], ay2 = ay1 + A[3];
      for (let b = 0; b < bb.length; b++) {
        const B = bb[b], bx1 = ox1 + B[0], by1 = oy1 + B[1], bx2 = bx1 + B[2], by2 = by1 + B[3];
        let h = bx1 - ax2;
        t = ax1 - bx2; if (t > h) h = t;
        t = by1 - ay2; if (t > h) h = t;
        t = ay1 - by2; if (t > h) h = t;
        if (h < inner) inner = h;
      }
    }
    const c = g > inner ? g : inner;
    return c < cap ? c : cap;
  }
  function clRaw(j, y, duck) {
    let best = CAP;
    for (let i = 0; i < nOb; i++) {
      const c = clearanceOne(i, obX[i] - j * obD[i], y, duck, best);
      if (c < best) best = c;
    }
    return best;
  }
  function cl(j, y, duck) {
    if (j > H) return CAP;
    const yi = y + YOFF;
    if (yi < 0 || yi >= YN) return clRaw(j, y, duck);
    const idx = (j * YN + yi) * 2 + duck;
    if (memoGen[idx] === gen) return memoVal[idx];
    const v = clRaw(j, y, duck);
    memoGen[idx] = gen; memoVal[idx] = v;
    return v;
  }
  const vAt = (j) => (j > H ? CAP : V[j]);

  // Backward DP over decision points j = H..1 for "standing on the ground at j".
  // V[j] = best achievable bottleneck clearance. Jv[j] = the same, as long as only jumps
  // that beat staying on the ground count, which is all decide() needs: the search starts
  // at the stay value, so a jump is dropped as soon as it can't beat it, and no jump is
  // tried at all where staying on the ground is already as safe as it gets.
  function solveGround(Ln, ds) {
    const t0 = gTr[0];
    for (let j = H; j >= 1; j--) {
      const cr = cl(j, GROUND, 0), cd = cl(j, GROUND, 1);
      let best = Math.min(cr > cd ? cr : cd, vAt(j + 1));
      if (best < CAP) {
        let P = CAP;
        for (let t = 1; t <= Ln; t++) {
          if (t >= 2 && t < Ln && t % ds === 0 && P > best) {   // fast-drop before jump frame t
            const tr = gTr[t], L = gL[t];
            let v = P;
            for (let u = t; u <= L; u++) {
              const c = cl(j + u - 1, tr.y[u], tr.d[u]);
              if (c < v) { v = c; if (v <= best) break; }
            }
            if (v > best) { const g = vAt(j + L); if (g < v) v = g; if (v > best) best = v; }
          }
          const c = cl(j + t - 1, t0.y[t], t0.d[t]);
          if (c < P) P = c;
          if (P <= best) break;
        }
        if (P > best) { const g = vAt(j + Ln); const v = P < g ? P : g; if (v > best) best = v; }
      }
      Jv[j] = best;
      V[j] = best;
    }
  }

  // ---------------- stats / telemetry ----------------
  const stats = {
    frames: 0, planned: 0, jumps: 0, ducks: 0, drops: 0, releases: 0, crashes: 0, best: 0,
    planMsTotal: 0, planMsMax: 0, minClear: Infinity, obstaclesPassed: 0, dupFramesDropped: 0,
    lastError: null, finishedAt: null,
  };
  const pendingCrashes = [];
  const ring = []; const RING = 90;
  const minByOb = new WeakMap();
  let lastAction = 'none';

  const scoreNow = () => runner.distanceMeter.getActualDistance(Math.ceil(runner.distanceRan));

  const tracked = [];   // [{o, min}] obstacles not yet banked
  function bank(rec) {
    stats.obstaclesPassed++;
    if (rec.min < stats.minClear) stats.minClear = rec.min;
  }
  function trackClearance() {
    // Actual gap this frame (positions after this frame's movement, as the game checked them).
    TX = tRex.xPos; TW = tRex.config.width; TH = tRex.config.height;
    const obs = runner.horizon.obstacles;
    for (const o of obs) if (!o.remove && !minByOb.has(o)) { const r = { o, min: Infinity }; minByOb.set(o, r); tracked.push(r); }
    const y = tRex.yPos, duck = tRex.ducking ? 1 : 0;
    for (let k = tracked.length - 1; k >= 0; k--) {
      const r = tracked[k], o = r.o;
      if (o.remove || !obs.includes(o) || o.xPos + o.width < TX) { tracked.splice(k, 1); if (r.min !== Infinity) bank(r); continue; }
      nOb = 1; obX[0] = o.xPos; obD[0] = 0; obY[0] = o.yPos; obW[0] = o.width;
      obH[0] = o.typeConfig.height; obB[0] = obBoxes(o);
      const c = clearanceOne(0, o.xPos, y, duck, 1000);
      if (c < r.min) r.min = c;
    }
  }

  function snapshot() {
    ring.push({
      f: stats.frames, dt: +(runner.time - lastTime).toFixed(3), sp: +runner.currentSpeed.toFixed(4),
      y: tRex.yPos, v: +tRex.jumpVelocity.toFixed(3), j: tRex.jumping ? 1 : 0, du: tRex.ducking ? 1 : 0,
      sd: tRex.speedDrop ? 1 : 0, st: tRex.status, x: tRex.xPos, act: lastAction,
      ob: runner.horizon.obstacles.map((o) => [o.typeConfig.type, o.xPos, o.yPos, o.size, o.speedOffset || 0]),
    });
    if (ring.length > RING) ring.shift();
  }

  // ---------------- decision ----------------
  function decide() {
    const tc = tRex.config;
    TX = tRex.xPos; TW = tc.width; TH = tc.height; GROUND = tRex.groundYPos;
    const speed = runner.currentSpeed;
    nOb = 0; H = 0;
    let nearest = Infinity;
    for (const o of runner.horizon.obstacles) {
      if (o.remove || o.xPos + o.width < TX - CAP) continue;
      if (nOb >= 32) break;
      const d = meanDisp(speed + (o.typeConfig.speedOffset ? o.speedOffset : 0));
      obX[nOb] = o.xPos; obD[nOb] = d; obY[nOb] = o.yPos; obW[nOb] = o.width;
      obH[nOb] = o.typeConfig.height; obB[nOb] = obBoxes(o);
      const pass = Math.ceil((o.xPos + o.width + CAP - TX) / Math.max(d, 0.25)) + 2;
      if (pass > H) H = pass;
      if (o.xPos < nearest) nearest = o.xPos;
      nOb++;
    }
    const onGround = !tRex.jumping;
    if (nOb === 0) return onGround ? 'run' : 'cont';
    if (H > HMAX) H = HMAX;

    const dt = predDt;
    const v0 = tc.initialJumpVelocity - speed / 10;
    const minJumpY = tRex.minJumpHeight;
    // Quick exit: everything is farther than any jump started now could reach.
    const Ln = simAir(trBuf(gTr, 0), GROUND, v0, false, false, ST.JUMPING, Infinity, dt, tc, minJumpY);
    if (onGround && !tRex.ducking) {
      const reach = TX + TW + CAP + 20 + meanDisp(speed + 1) * (Ln + 3);
      if (nearest > reach) return 'run';
    }

    gen++;
    if (gen >= 0xfffffff0) { memoGen.fill(0); gen = 1; }
    gL[0] = Ln;
    // Future drops are tried about every 1/60 s: on fast screens, trying one at every frame
    // costs far more and gains nothing. (Whether to drop right now is still decided each frame.)
    const ds = Math.max(1, Math.round(1000 / 60 / dt));
    for (let k = Math.max(2, ds); k < Ln; k += ds)
      gL[k] = simAir(trBuf(gTr, k), GROUND, v0, false, false, ST.JUMPING, k, dt, tc, minJumpY);
    solveGround(Ln, ds);
    stats.planned++;

    if (onGround) {
      const next = vAt(2);
      const vRun = Math.min(cl(1, GROUND, 0), next);
      const vDuck = Math.min(cl(1, GROUND, 1), next);
      const vJump = Jv[1];
      const best = Math.max(vRun, vDuck, vJump);
      if (vRun >= best - EPS) return 'run';
      if (vDuck >= best - EPS) return 'duck';
      return 'jump';
    }
    if (tRex.speedDrop) return letGo(tRex.yPos, tRex.jumpVelocity, dt) ? 'release' : 'cont';
    if (tRex.ducking) {
      // Stuck ducking after a fast drop that ended exactly on the ground (see letGo): let go of
      // the key, unless ducking is safer.
      const keep = rideOut(trBuf(cTr, 0), ST.DUCKING, true, dt);
      const up = rideOut(trBuf(cTr, 1), ST.RUNNING, false, dt);
      return up > keep + EPS ? 'release' : 'cont';
    }
    // Airborne: drop now, or keep flying (possibly dropping later)?
    const c0 = trBuf(cTr, 0);
    const n0 = simAir(c0, tRex.yPos, tRex.jumpVelocity, false, tRex.reachedMinHeight, tRex.status, Infinity, dt, tc, minJumpY);
    let P = CAP, bestCont = -1e9, dropNow = -1e9;
    for (let t = 1; t <= n0; t++) {
      if (t < n0) {
        const tr = trBuf(cTr, t);
        const L = simAir(tr, tRex.yPos, tRex.jumpVelocity, false, tRex.reachedMinHeight, tRex.status, t, dt, tc, minJumpY);
        let v = P;
        for (let u = t; u <= L; u++) { const c = cl(u, tr.y[u], tr.d[u]); if (c < v) v = c; }
        const g = vAt(L + 1); if (g < v) v = g;
        if (t === 1) dropNow = v; else if (v > bestCont) bestCont = v;
      }
      const c = cl(t, c0.y[t], c0.d[t]); if (c < P) P = c;
    }
    { const g = vAt(n0 + 1); const v = P < g ? P : g; if (v > bestCont) bestCont = v; }
    return dropNow > bestCont + EPS ? 'drop' : 'cont';
  }

  // Value of staying in the air from here with no more key presses, in the given status.
  function rideOut(tr, status, ducking, dt) {
    const n = simAir(tr, tRex.yPos, tRex.jumpVelocity, false, tRex.reachedMinHeight, status, Infinity, dt, tRex.config, tRex.minJumpHeight, ducking);
    let v = vAt(n + 1);
    for (let t = 1; t <= n; t++) { const c = cl(t, tr.y[t], tr.d[t]); if (c < v) v = c; }
    return v;
  }

  function act(a) {
    lastAction = a;
    if (a === 'run') { standUp(); return; }
    if (a === 'duck') { if (!tRex.ducking) { pressDuck(); stats.ducks++; } return; }
    if (a === 'jump') { standUp(); tapJump(); stats.jumps++; return; }
    if (a === 'drop') { pressDuck(); stats.drops++; return; }
    if (a === 'release') { send('keyup', KEY_DUCK); duckHeld = false; stats.releases++; return; }
    // 'cont': keep whatever is happening in the air
  }

  // ---------------- finishing ----------------
  function finish(score) {
    finished = true; enabled = false;
    releaseDuck();
    stats.finishedAt = Date.now();
    // What the game would do at game over: keep the best score (shown as HI, saved in the profile).
    if (typeof runner.saveHighScore === 'function' && runner.distanceRan > runner.highestScore) runner.saveHighScore(runner.distanceRan);
    // Draw one more frame so the new HI shows. Almost no time has passed, so nothing moves and
    // the score stays put. The every-100-points flash is reset first, or that frame could land
    // on a blank flash.
    runner.distanceMeter.achievement = false;
    update0.call(runner);
    // Freeze on the exact number: with the clock guard a frame adds under 1 point, so the first
    // frame at or over the target shows the target itself.
    runner.stop();
    stats.best = Math.max(stats.best, score);
  }

  // ---------------- crashes ----------------
  let restartTimer = 0;
  function onCrash() {
    stats.crashes++;
    lastAction = 'crashed';
    snapshot();                                    // the frame it crashed in
    const score = scoreNow();
    if (score > stats.best) stats.best = score;
    pendingCrashes.push({
      attempt: stats.crashes, score, at: Date.now(), frames: stats.frames,
      timing: { medDt, predDt, recentDts: ring.slice(-30).map((r) => r.dt) },
      visibility: document.visibilityState, clockStalls: clock.stalls,
      msSinceBlockedInput: lastBlockedAt ? Date.now() - lastBlockedAt : null,
      trace: ring.slice(-45),
    });
    if (pendingCrashes.length > 20) pendingCrashes.shift();
    releaseDuck();
    tracked.length = 0;
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => { restartTimer = 0; if (enabled && runner.crashed) send('keyup', KEY_RESTART); }, opts.restartDelayMs);
  }

  // ---------------- frame hook ----------------
  let busy = false, enabled = true, finished = false, wasCrashed = runner.crashed;
  function afterFrame() {
    if (busy) return;
    busy = true;
    try {
      const t = runner.time;
      const dt = t - lastTime;
      if (runner.playing && !runner.crashed) recordDt(dt);
      if (runner.crashed && !wasCrashed && enabled) onCrash();
      wasCrashed = runner.crashed;
      if (!enabled || !runner.playing || runner.crashed || runner.paused) return;
      stats.frames++;
      if (runner.playingIntro || !runner.activated) return;
      trackClearance();
      const score = scoreNow();
      if (score > stats.best) stats.best = score;
      if (score >= opts.target) { finish(score); return; }
      const p0 = realNow();
      const a = decide();
      const ms = realNow() - p0;
      stats.planMsTotal += ms; if (ms > stats.planMsMax) stats.planMsMax = ms;
      act(a);
      snapshot();
    } catch (err) {
      stats.lastError = String((err && err.stack) || err);
    } finally {
      lastTime = runner.time;
      busy = false;
    }
  }

  // The game can end up with two requestAnimationFrame loops (pressing start while the idle
  // blink loop is still scheduled starts a second one; both then reschedule forever), which
  // splits every frame into two uneven update() steps. rAF passes the frame timestamp, so a
  // second callback in the same frame is dropped and that extra loop simply ends.
  const update0 = Runner.prototype.update;
  let lastRafTs = -1;
  runner.update = function (rafTs) {
    if (typeof rafTs === 'number') {
      if (rafTs === lastRafTs) { stats.dupFramesDropped++; return; }
      lastRafTs = rafTs;
    }
    update0.call(this);
    afterFrame();
  };

  function state() {
    if (finished) return 'finished';
    if (!enabled) return 'stopped';
    if (runner.crashed) return 'crashed';
    if (runner.paused) return 'paused';   // also when the game paused before it got going
    if (!runner.activated && !runner.playing) return 'ready';
    if (runner.playingIntro) return 'starting';
    if (!runner.playing) return 'paused';
    return document.visibilityState === 'visible' ? 'playing' : 'hidden';
  }

  window.__dinoAutopilot = {
    start() {
      if (runner.crashed) send('keyup', KEY_RESTART);
      else {
        // A window resize from before the autopilot was added can pause the game during its
        // first jump, before the game has really started. Resume it, then jump again.
        if (runner.paused) send('keyup', KEY_JUMP);   // the game's own resume
        if (!runner.activated && !tRex.jumping) tapJump();   // the first jump starts the game
      }
      return state();
    },
    status() {
      const score = scoreNow();
      return {
        state: state(), score, best: Math.max(stats.best, score), target: opts.target,
        speed: +runner.currentSpeed.toFixed(2), maxSpeed: runner.config.maxSpeed,
        attempt: stats.crashes + 1, crashes: stats.crashes, passed: stats.obstaclesPassed,
        closest: Number.isFinite(stats.minClear) ? stats.minClear : null,
        jumps: stats.jumps, ducks: stats.ducks, drops: stats.drops, releases: stats.releases, frames: stats.frames,
        frameMs: +medDt.toFixed(2), planMsAvg: stats.planned ? +(stats.planMsTotal / stats.planned).toFixed(3) : 0,
        planMsMax: +stats.planMsMax.toFixed(2), clockStalls: clock.stalls, longestStallMs: Math.round(clock.longestStallMs),
        blockedInputs, dupFramesDropped: stats.dupFramesDropped, highScore: runner.distanceMeter.getActualDistance(runner.highestScore),
        finishedAt: stats.finishedAt, error: stats.lastError,
      };
    },
    takeCrashes() { return pendingCrashes.splice(0); },
    debug() { return { medDt, predDt, dts: Array.from(dts.subarray(0, dtCount)).map((x) => +x.toFixed(2)), ring: ring.slice(-10) }; },
    // Hand the game back: unhook everything except the clock guard (removing it would make the
    // game clock jump forward by every stall it absorbed).
    stop() {
      enabled = false;
      clearTimeout(restartTimer);
      releaseDuck();
      if (Object.prototype.hasOwnProperty.call(runner, 'update')) delete runner.update;
      for (const [target, type, fn, options] of listeners) target.removeEventListener(type, fn, options);
      delete window.__dinoAutopilot;
    },
  };
  return window.__dinoAutopilot.status();
})();

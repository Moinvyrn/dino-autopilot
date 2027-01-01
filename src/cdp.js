// A small Chrome DevTools Protocol client over WebSocket (Node 22+ has WebSocket built in).

export class CDP {
  /** Opens a connection. Rejects if Chrome refuses or closes it, or after `timeoutMs` (0 = wait forever). */
  static connect(wsUrl, { timeoutMs = 0 } = {}) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const fail = (code, message) => { clearTimeout(timer); reject(Object.assign(new Error(message), { code })); };
      const timer = timeoutMs ? setTimeout(() => { fail('TIMEOUT', 'timed out connecting to Chrome'); try { ws.close(); } catch {} }, timeoutMs) : null;
      ws.onopen = () => { clearTimeout(timer); resolve(new CDP(ws)); };
      ws.onerror = () => {};   // a close event always follows
      ws.onclose = (e) => fail('CLOSED', `Chrome closed the connection (code ${e.code})`);
    });
  }

  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.closed = false;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      } else {
        for (const fn of this.listeners) fn(msg);
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error('Chrome connection closed'));
      this.pending.clear();
      for (const fn of this.listeners) fn({ method: 'Connection.closed' });
    };
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error('Chrome connection closed'));
    const id = ++this.nextId;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    this.ws.send(JSON.stringify(msg));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }

  /** Subscribes to protocol events; returns an unsubscribe function. */
  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Runs JavaScript in a page and returns its (JSON) value; page errors become exceptions. */
  async evaluate(sessionId, expression, { awaitPromise = true } = {}) {
    const r = await this.send('Runtime.evaluate', {
      expression, awaitPromise, returnByValue: true, allowUnsafeEvalBlockedByCSP: true,
    }, sessionId);
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(d.exception?.description?.split('\n')[0] || d.text);
    }
    return r.result.value;
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

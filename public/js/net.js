// Thin WebSocket transport with auto JSON handling.
export class Net {
  constructor() {
    this.ws = null;
    this.handlers = new Map();
    this.closed = false;
    this.opened = false;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
  }

  connect(url) {
    this.closed = false;
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws;
      try { ws = new WebSocket(url); } catch (e) { reject(e); return; }
      this.ws = ws;
      ws.onopen = () => { this.opened = true; if (!settled) { settled = true; resolve(); } };
      ws.onerror = () => { if (!settled) { settled = true; reject(new Error('WS_ERROR')); } };
      ws.onclose = (e) => {
        this.opened = false;
        if (!settled) { settled = true; reject(new Error('WS_CLOSED:' + e.code)); }
        this.closed = true;
        this.dispatch('close', { code: e.code, reason: e.reason });
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (!msg || typeof msg !== 'object') return;
        this.dispatch(msg.t, msg);
      };
    });
  }

  dispatch(type, msg) {
    const list = this.handlers.get(type);
    if (list) for (const fn of list) fn(msg);
  }

  send(obj) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  close() {
    if (this.ws) { try { this.ws.close(); } catch { /* ignore */ } }
  }
}

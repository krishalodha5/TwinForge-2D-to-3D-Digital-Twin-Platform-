/* Client for the TwinForge server's Claude layout API (server.mjs). Without the server, the app uses the offline analyser. */
(function (g) {
  'use strict';
  const DT = (g.DT = g.DT || {});
  let healthP = null;

  DT.api = {
    base: '',
    /** { ok, ai, model } or null when no server is reachable (file://, static hosting). Cached. */
    health() {
      if (!healthP) {
        healthP = (g.location && /^https?:$/.test(g.location.protocol)
          ? fetch(DT.api.base + '/api/health', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
          : Promise.resolve(null));
      }
      return healthP;
    },
    /**
     * payload: { image?: dataURL, text?, env?, widthM?, wallH? }. Resolves to { layout, project, meta }.
     * onStatus(message) receives progress lines while Claude works.
     */
    async analyze(payload, onStatus) {
      const res = await fetch(DT.api.base + '/api/analyze?stream=1', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      if (!res.ok || !res.body) {
        let msg = 'HTTP ' + res.status;
        try { msg = (await res.json()).error || msg; } catch (e) { /* not JSON */ }
        throw new Error(msg);
      }
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = '', result = null;
      for (;;) {
        const { value, done } = await reader.read();
        if (value) buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          const m = JSON.parse(line);
          if (m.type === 'status' && onStatus) onStatus(m.message);
          else if (m.type === 'error') throw new Error(m.error);
          else if (m.type === 'result') result = m;
        }
        if (done) break;
      }
      if (!result) throw new Error('The server closed the connection before the layout was ready.');
      return result;
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);

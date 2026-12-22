/* Project persistence (localStorage, with in-memory fallback). */
(function (g) {
  'use strict';
  const DT = (g.DT = g.DT || {});
  const KEY = 'dt3d_projects_v1';
  let list = [];
  let persistent = true;

  function load() {
    try { list = JSON.parse(g.localStorage.getItem(KEY) || '[]') || []; } catch (e) { list = []; persistent = false; }
    return list;
  }
  function flush() {
    try { g.localStorage.setItem(KEY, JSON.stringify(list)); persistent = true; return true; }
    catch (e) {
      // quota: drop bulky source images and retry once
      try { list.forEach((p) => { delete p.srcImage; if (p.photo) delete p.photo.url; }); g.localStorage.setItem(KEY, JSON.stringify(list)); return 'trimmed'; }
      catch (e2) { persistent = false; return false; }
    }
  }
  DT.store = {
    load, all: () => list, get: (id) => list.find((p) => p.id === id),
    isPersistent: () => persistent,
    save(p) {
      p.updated = Date.now();
      const clean = JSON.parse(JSON.stringify(p));
      delete clean._seq; delete clean._leak;
      clean._seq = p._seq;
      const i = list.findIndex((q) => q.id === p.id);
      if (i >= 0) list[i] = clean; else list.unshift(clean);
      return flush();
    },
    remove(id) { list = list.filter((p) => p.id !== id); flush(); },
    newId: () => 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
  };
})(typeof window !== 'undefined' ? window : globalThis);

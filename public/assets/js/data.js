// Data layer: loads everything you're allowed to see from Supabase, and saves your
// edits back automatically. The dashboard keeps working on an in-memory copy (exactly
// like the original), and this module compares that copy with the last saved version
// and sends only what changed: new/edited items, deleted items, business profiles,
// your preferences and new activity entries.
window.Store = (function () {
  const sb = SCC.sb;
  const KINDS = ['ideas', 'dev', 'film', 'cal', 'res', 'met', 'aud', 'camp'];
  let get = null, snap = null, timer = null, running = null, again = false, fails = 0, readOnly = false;
  const listeners = [];
  let state = 'ok', lastErr = '';
  const setStatus = (s, e) => { state = s; lastErr = e || ''; listeners.forEach(f => f(s, lastErr)); };

  async function pageAll(build) {
    const out = [], size = 1000;
    for (let from = 0; ; from += size) {
      const { data, error } = await build().range(from, from + size - 1);
      if (error) throw error;
      out.push(...data);
      if (data.length < size) break;
    }
    return out;
  }
  const must = r => { if (r.error) throw r.error; return r.data; };

  async function load() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return null;
    const uid = session.user.id;
    const [profile, clients, items, activity, us, app] = await Promise.all([
      sb.from('profiles').select('id,email,full_name,role').eq('id', uid).maybeSingle().then(must),
      sb.from('clients').select('*').order('sort_order').order('created_at').then(must),
      pageAll(() => sb.from('items').select('id,client_id,kind,data').order('created_at').order('id')),
      sb.from('activity').select('id,client_id,message,created_at').order('created_at', { ascending: false }).limit(300).then(must),
      sb.from('user_settings').select('prefs').eq('user_id', uid).maybeSingle().then(must),
      sb.from('app_settings').select('settings').eq('id', 1).maybeSingle().then(must)
    ]);
    return { user: session.user, profile, clients, items, activity, prefs: (us && us.prefs) || {}, app: (app && app.settings) || {} };
  }

  // ---- change detection ----
  function itemMap(S) {
    const m = new Map();
    KINDS.forEach(k => (S[k] || []).forEach(i => { const { id, c, ...data } = i; m.set(id, { k, c, data, json: JSON.stringify(data) }); }));
    return m;
  }
  function clientMap(S) {
    const m = new Map();
    Object.keys(S.prof || {}).forEach(c => m.set(c, JSON.stringify([S.prof[c], S.find[c], S.rep[c]])));
    return m;
  }
  const prefsJson = () => JSON.stringify(get.prefs());

  function baseline() {
    const S = get.state();
    snap = { items: itemMap(S), clients: clientMap(S), prefs: prefsJson() };
    (S.log || []).forEach(l => { delete l._n; });
  }

  function pending() {
    if (!snap || !get) return false;
    const S = get.state();
    if (prefsJson() !== snap.prefs) return true;
    if ((S.log || []).some(l => l._n)) return true;
    const cur = itemMap(S);
    if (cur.size !== snap.items.size) return true;
    for (const [id, v] of cur) { const o = snap.items.get(id); if (!o || o.json !== v.json || o.c !== v.c) return true; }
    const cm = clientMap(S);
    for (const [c, j] of cm) if (snap.clients.get(c) !== j) return true;
    return false;
  }

  async function sync() {
    const S = get.state(), CL = get.clients();
    // preferences are personal, so even view-only users save them
    const pj = prefsJson();
    if (pj !== snap.prefs) {
      const { data: { session } } = await sb.auth.getSession();
      must(await sb.from('user_settings').upsert({ user_id: session.user.id, prefs: JSON.parse(pj) }));
      snap.prefs = pj;
    }
    if (readOnly) return;

    const cur = itemMap(S), ups = [], dels = [];
    for (const [id, v] of cur) {
      const o = snap.items.get(id);
      if ((!o || o.json !== v.json || o.c !== v.c) && CL[v.c]) ups.push({ id, client_id: CL[v.c].id, kind: v.k, data: v.data });
    }
    for (const id of snap.items.keys()) if (!cur.has(id)) dels.push(id);

    for (let i = 0; i < ups.length; i += 400) {
      const chunk = ups.slice(i, i + 400);
      must(await sb.from('items').upsert(chunk));
      chunk.forEach(r => snap.items.set(r.id, cur.get(r.id)));
    }
    for (let i = 0; i < dels.length; i += 150) {
      const chunk = dels.slice(i, i + 150);
      must(await sb.from('items').delete().in('id', chunk));
      chunk.forEach(id => snap.items.delete(id));
    }

    const cm = clientMap(S);
    for (const [c, j] of cm) {
      if (snap.clients.get(c) === j || !CL[c]) continue;
      must(await sb.from('clients').update({ profile: S.prof[c], findings: S.find[c], report_notes: S.rep[c] }).eq('id', CL[c].id));
      snap.clients.set(c, j);
    }

    const fresh = (S.log || []).filter(l => l._n);
    if (fresh.length) {
      const rows = fresh.filter(l => CL[l.c]).reverse().map(l => ({ client_id: CL[l.c].id, message: String(l.m).slice(0, 500) }));
      if (rows.length) must(await sb.from('activity').insert(rows));
      fresh.forEach(l => { delete l._n; });
    }
  }

  async function run() {
    if (running) { again = true; return running; }
    clearTimeout(timer);
    setStatus('busy');
    running = (async () => {
      try {
        do { again = false; await sync(); } while (again);
        fails = 0; setStatus('ok');
      } catch (e) {
        fails++;
        console.error('Save failed', e);
        setStatus('err', (e && e.message) || 'Could not save');
        clearTimeout(timer);
        timer = setTimeout(run, Math.min(60000, 4000 * 2 ** (fails - 1)));
      } finally { running = null; }
    })();
    return running;
  }

  return {
    KINDS,
    load,
    init(getters, ro) { get = getters; readOnly = !!ro; baseline(); },
    rebase: baseline,
    queue() { if (!snap) return; setStatus('busy'); clearTimeout(timer); timer = setTimeout(run, 500); },
    async flush() { if (!snap) return; if (pending() || running) await run(); if (running) await running; },
    pending: () => pending() || !!running,
    onStatus(f) { listeners.push(f); f(state, lastErr); },
    status: () => state,
    uuid: () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)))
  };
})();

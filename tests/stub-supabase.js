// Test double for the supabase-js v2 UMD bundle. tests/page_check.mjs serves this file in place of the jsdelivr
// script. It reads window.__SCENARIO (set before the page loads), keeps tables in memory, mimics the server's
// answer lock (no answer writes once the batch is submitted), and records every call in window.__calls.
(function () {
  const sc = window.__SCENARIO || {};
  const db = JSON.parse(JSON.stringify(sc.tables || {}));
  for (const t of ["companies", "review_rows", "review_answers", "review_submissions", "check_rows", "check_status"]) db[t] = db[t] || [];
  const calls = (window.__calls = []);
  const session = sc.email ? { user: { email: sc.email }, access_token: "test" } : null;
  const refused = { error: { code: "42501", message: "new row violates row-level security policy" }, data: null };

  function locked(rowId) {
    const r = db.review_rows.find((x) => x.id === rowId);
    return !!r && db.review_submissions.some((s) => s.company_slug === r.company_slug && s.batch === r.batch);
  }

  function run(st) {
    const rec = { table: st.table, op: st.op, filters: st.filters, order: st.order, payload: st.payload, opts: st.opts };
    calls.push(JSON.parse(JSON.stringify(rec)));
    const rows = db[st.table];
    if (st.op === "upsert") {
      const list = Array.isArray(st.payload) ? st.payload : [st.payload];
      if ((sc.refuse || []).includes(st.table)) return refused;
      const offline = { error: { code: "", message: "TypeError: Failed to fetch" }, data: null };
      if (sc.failFirst && sc.failFirst > 0) { sc.failFirst--; return offline; }
      for (const p of list) {   // per-row scripted outcomes, consumed one per write: "offline" | "refused" | "ok"
        const q = (sc.rowScript || {})[p.row_id];
        const next = q && q.length ? q.shift() : null;
        if (next === "offline") return offline;
        if (next === "refused") return refused;
      }   // drops the next N writes
      if (list.some((p) => (sc.failRows || []).includes(p.row_id))) return offline;   // these rows never save
      for (const p of list) {
        if (st.table === "review_answers" && locked(p.row_id)) return refused;
        const key = (st.opts && st.opts.onConflict) || "row_id";
        const i = rows.findIndex((x) => x[key] === p[key]);
        if (i >= 0) rows[i] = { ...rows[i], ...p }; else rows.push({ ...p });
      }
      return { data: null, error: null };
    }
    if (st.op === "update") {   // check page: update(...).eq(...); RLS-style, only the signed-in user's rows
      if ((sc.refuse || []).includes(st.table)) return refused;
      const offline = { error: { code: "", message: "TypeError: Failed to fetch" }, data: null };
      if (sc.failFirst && sc.failFirst > 0) { sc.failFirst--; return offline; }
      if (st.filters.some(([c, v]) => c === "id" && (sc.failRows || []).includes(v))) return offline;
      const me = (sc.email || "").toLowerCase();
      for (const r of rows) if (r.teammate_email === me && st.filters.every(([c, v]) => r[c] === v)) Object.assign(r, st.payload);
      return { data: null, error: null };
    }
    if (st.op === "insert") {
      if ((sc.refuse || []).includes(st.table)) return refused;
      const list = Array.isArray(st.payload) ? st.payload : [st.payload];
      for (const p of list) rows.push({ id: "sub-" + rows.length, submitted_at: new Date().toISOString(), ...p });
      return { data: null, error: null };
    }
    if (!session) return { data: [], error: null };
    let out = rows.filter((r) => st.filters.every(([c, v]) => r[c] === v));
    for (const [c, asc] of [...st.order].reverse()) out = [...out].sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (asc ? 1 : -1));
    if (st.limit != null) out = out.slice(0, st.limit);
    if (st.range) { calls[calls.length - 1].range = st.range; out = out.slice(st.range[0], st.range[1] + 1); }
    out = JSON.parse(JSON.stringify(out));
    if (st.single) return { data: out[0] || null, error: null };
    return { data: out, error: null };
  }

  function from(table) {
    const st = { table, op: "select", filters: [], order: [], limit: null, payload: null, opts: null };
    const b = {
      select() { return b; },
      eq(c, v) { st.filters.push([c, v]); return b; },
      in() { return b; },
      order(c, o) { st.order.push([c, !(o && o.ascending === false)]); return b; },
      limit(n) { st.limit = n; return b; },
      range(a, z) { st.range = [a, z]; return b; },
      update(p) { st.op = "update"; st.payload = p; return b; },
      maybeSingle() { st.single = true; return b; },
      upsert(p, o) { st.op = "upsert"; st.payload = p; st.opts = o || null; return b; },
      insert(p) { st.op = "insert"; st.payload = p; return b; },
      then(res, rej) {
        const delay = sc.latency || 0;
        return new Promise((r) => setTimeout(() => r(run(st)), delay)).then(res, rej);
      },
    };
    return b;
  }

  const auth = {
    async getSession() { calls.push({ auth: "getSession" }); return { data: { session }, error: null }; },
    onAuthStateChange(cb) {
      setTimeout(() => cb("INITIAL_SESSION", session), 0);
      return { data: { subscription: { unsubscribe() {} } } };
    },
    async signInWithOtp(args) {
      calls.push({ auth: "signInWithOtp", args: JSON.parse(JSON.stringify(args)) });
      if (sc.otpError) return { data: null, error: sc.otpError };
      return { data: {}, error: null };
    },
    async signOut() { calls.push({ auth: "signOut" }); return { error: null }; },
  };

  window.supabase = {
    createClient(url, key) { calls.push({ createClient: [url, key] }); return { auth, from }; },
  };
})();

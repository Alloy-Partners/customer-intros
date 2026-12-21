// Page checks for the CEO review page. Run: node tests/page_check.mjs
// Serves the repo on a local port, swaps the pinned supabase-js CDN script for tests/stub-supabase.js (the local
// server drops the integrity attribute, since the stub can't match the real bundle's hash), blocks Google Fonts,
// and fails on any other outside request. Exit code 1 if any check fails.
import { chromium } from "playwright";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.SHOTS || "";
const CDN = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@";
const INTRO = "These are people the Alloy team knows who might want to meet you. Mark Keep for anyone you'd like us to ask, "
  + "Cut for anyone we shouldn't contact (current customers, active deals, people to avoid). Nobody hears from us until you submit.";
const UNKNOWN = "We don't have that email on file for a review. Reply to Mike's email and we'll sort it out.";
const HEADERS = ["Name", "Title", "Organization", "Why we think they're a fit", "Keep / Cut", "Note (optional)"];

// ---------- fixtures ----------
const company = { slug: "acme-health", name: "Acme Health", ceo_name: "Pat Lee" };
const other = { slug: "beta-care", name: "Beta Care", ceo_name: "Sam Roe" };
const row = (id, rank, batch, published_at, extra = {}) => ({ id, company_slug: "acme-health", batch, rank, published_at,
  name: `Person ${id}`, title: `Title ${id}`, org: `Org ${id}`, why: `Why ${id} fits.`, ...extra });
const threeRows = [
  row("r2", 2, "2026-12-18", "2026-12-18T10:00:00Z"),
  row("r1", 1, "2026-12-18", "2026-12-18T10:00:00Z", { why: "Runs <b>rev cycle</b> & ops at a 12-hospital system." }),
  row("r3", 3, "2026-12-18", "2026-12-18T10:00:00Z"),
  row("old1", 1, "2026-11-01", "2026-11-01T10:00:00Z", { name: "Stale Person" }),   // older batch: never shown
];
const base = (over = {}) => ({ email: "ceo@acme.com", tables: { companies: [company], review_rows: threeRows,
  review_answers: [], review_submissions: [] }, ...over });

// ---------- tiny harness ----------
const results = [];
async function check(name, fn) {
  try { await fn(); results.push([true, name]); console.log(`PASS  ${name}`); }
  catch (e) { results.push([false, name]); console.log(`FAIL  ${name}\n      ${String(e && e.message || e).split("\n")[0]}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

// ---------- local server ----------
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".svg": "image/svg+xml", ".css": "text/css" };
let sawIntegrity = false;
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.endsWith("/")) p += "index.html";
  try {
    let body = await readFile(join(ROOT, p));
    if (p.endsWith("index.html")) {
      let html = body.toString();
      if (/<script[^>]+supabase-js@[^>]+integrity="sha384-[^"]+"/.test(html)) sawIntegrity = true;
      html = html.replace(/(<script[^>]+supabase-js@[^>]+?)\s+integrity="[^"]*"/, "$1");
      body = Buffer.from(html);
    }
    res.writeHead(200, { "content-type": TYPES[extname(p)] || "application/octet-stream" });
    res.end(body);
  } catch { res.writeHead(404); res.end("not found"); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const stub = await readFile(join(ROOT, "tests", "stub-supabase.js"), "utf8");

const browser = await chromium.launch();
const outside = [];
async function open(scenario, { path = "/", viewport = { width: 1280, height: 900 } } = {}) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => outside.push(`pageerror: ${e.message}`));
  await page.addInitScript((s) => { window.__SCENARIO = s; }, scenario);
  await page.route("**/*", (route) => {
    const u = route.request().url();
    if (u.startsWith(CDN)) return route.fulfill({ status: 200, contentType: "text/javascript", body: stub });
    if (u.startsWith(ORIGIN)) return route.continue();
    if (/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(u)) return route.abort();
    outside.push(u); return route.abort();
  });
  await page.goto(ORIGIN + path);
  return { page, ctx };
}
const calls = (page) => page.evaluate(() => window.__calls);
const writes = async (page, table, op) => (await calls(page)).filter((c) => c.table === table && c.op === op);
const rowsLoc = (page) => page.locator("[data-row]");
async function signedIn(scenario, opts) {
  const o = await open(scenario, opts);
  await o.page.waitForSelector("[data-row], #confirm:not(.hide), #empty:not(.hide), #chooser:not(.hide)", { timeout: 5000 });
  return o;
}

// ---------- checks ----------
await check("signed out: shows the sign-in form", async () => {
  const { page, ctx } = await open(base({ email: null }));
  await page.waitForSelector("#login:not(.hide)", { timeout: 5000 });
  assert(await page.locator("#login input[type=email]").isVisible(), "email field visible");
  eq((await page.locator("#login button[type=submit]").innerText()).trim(), "Email me a sign-in link", "button copy");
  assert(await page.locator("#app").isHidden(), "app hidden while signed out");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/signin.png`, fullPage: true });
  await ctx.close();
});

await check("sign-in: magic link with shouldCreateUser false and the page URL (no hash) as redirect; slug kept locally", async () => {
  const { page, ctx } = await open(base({ email: null }), { path: "/#acme-health" });
  await page.waitForSelector("#login:not(.hide)");
  await page.fill("#login input[type=email]", "ceo@acme.com");
  await page.click("#login button[type=submit]");
  await page.waitForFunction(() => window.__calls.some((c) => c.auth === "signInWithOtp"));
  const c = (await calls(page)).find((x) => x.auth === "signInWithOtp");
  eq(c.args.email, "ceo@acme.com", "email");
  eq(c.args.options.shouldCreateUser, false, "shouldCreateUser");
  eq(c.args.options.emailRedirectTo, `${ORIGIN}/`, "emailRedirectTo (no hash: Supabase replaces it with the token)");
  eq(await page.evaluate(() => localStorage.getItem("ci_slug")), "acme-health", "slug kept for after sign-in");
  await page.waitForFunction(() => /check your inbox/i.test(document.querySelector("#loginMsg").textContent));
  await ctx.close();
});

const RATE = "We just sent a link. Give it a minute, then check your inbox (and spam) before trying again.";
const GENERIC = "We couldn't send the link. Try again in a minute.";
for (const [label, err, want] of [
  ["422", { status: 422, message: "Signups not allowed for otp" }, UNKNOWN],
  ["code signup_disabled", { status: 400, code: "signup_disabled", message: "x" }, UNKNOWN],
  ["code otp_disabled", { status: 400, code: "otp_disabled", message: "x" }, UNKNOWN],
  ["code user_not_found", { status: 400, code: "user_not_found", message: "x" }, UNKNOWN],
  ["message 'User not found'", { status: 400, message: "User not found" }, UNKNOWN],
  ["429", { status: 429, message: "email rate limit exceeded" }, RATE],
  ["500 smtp failure", { status: 500, message: "Error sending magic link email" }, GENERIC],
  ["network", { message: "Failed to fetch" }, GENERIC],
]) {
  await check(`sign-in error mapping: ${label}`, async () => {
    const { page, ctx } = await open(base({ email: null, otpError: err }));
    await page.waitForSelector("#login:not(.hide)", { timeout: 3000 });
    await page.fill("#login input[type=email]", "someone@x.com");
    await page.click("#login button[type=submit]");
    await page.waitForFunction(() => !/sending/i.test(document.querySelector("#loginMsg").textContent), null, { timeout: 3000 });
    eq((await page.locator("#loginMsg").innerText()).trim(), want, "message");
    await ctx.close();
  });
}

await check("sign-in: unknown email gets the on-file message and reveals no company", async () => {
  const { page, ctx } = await open(base({ email: null, otpError: { status: 422, message: "Signups not allowed for otp" } }));
  await page.waitForSelector("#login:not(.hide)");
  await page.fill("#login input[type=email]", "stranger@x.com");
  await page.click("#login button[type=submit]");
  await page.waitForFunction((t) => document.querySelector("#loginMsg").textContent.trim() === t, UNKNOWN, { timeout: 3000 });
  const text = await page.locator("body").innerText();
  assert(!text.includes("Acme"), "no company name on the page");
  await ctx.close();
});

await check("signed in, 3 rows: renders 3 rows in rank order from the newest batch only", async () => {
  const { page, ctx } = await signedIn(base());
  eq(await rowsLoc(page).count(), 3, "row count");
  const names = await page.locator("[data-row] [data-col=name]").allInnerTexts();
  eq(names.map((s) => s.trim()), ["Person r1", "Person r2", "Person r3"], "rank order");
  assert(!(await page.locator("body").innerText()).includes("Stale Person"), "older batch hidden");
  await ctx.close();
});

await check("signed in: company name, intro line verbatim, exact column headers, people/marked header", async () => {
  const { page, ctx } = await signedIn(base());
  assert((await page.locator("#companyName").innerText()).includes("Acme Health"), "company name");
  eq((await page.locator("#intro").innerText()).trim(), INTRO, "intro line");
  eq((await page.locator("thead th").allTextContents()).map((s) => s.trim()), HEADERS, "headers (DOM text; CSS may uppercase)");
  eq((await page.locator("#glance").innerText()).trim(), "3 people · 0 marked", "glance header");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/review-desktop.png`, fullPage: true });
  await ctx.close();
});

await check("signed in: DB text is escaped, not rendered as HTML", async () => {
  const { page, ctx } = await signedIn(base());
  eq(await page.locator("[data-row] [data-col=why] b").count(), 0, "no injected <b>");
  assert((await page.locator("[data-row]").first().innerText()).includes("<b>rev cycle</b> & ops"), "literal text shown");
  await ctx.close();
});

await check("Submit is disabled until every row has Keep or Cut; each choice upserts the answer", async () => {
  const { page, ctx } = await signedIn(base());
  const submit = page.locator("#submit");
  assert(await submit.isDisabled(), "disabled at 0/3");
  await page.click('[data-row="r1"] [data-choice=keep]');
  await page.click('[data-row="r2"] [data-choice=cut]');
  assert(await submit.isDisabled(), "disabled at 2/3");
  eq((await page.locator("#glance").innerText()).trim(), "3 people · 2 marked", "glance after 2");
  await page.click('[data-row="r3"] [data-choice=keep]');
  await page.waitForFunction(() => !document.querySelector("#submit").disabled, null, { timeout: 3000 });
  await page.waitForFunction(() => window.__calls.filter((c) => c.table === "review_answers" && c.op === "upsert").length >= 3, null, { timeout: 3000 }).catch(() => {});
  const ups = await writes(page, "review_answers", "upsert");
  eq(ups.length, 3, "three upserts");
  eq(ups[0].payload, { row_id: "r1", company_slug: "acme-health", choice: "keep", note: null }, "upsert payload");
  assert(ups.every((u) => !("updated_by" in u.payload)), "never sends updated_by");
  eq(await page.locator('[data-row="r2"] [data-choice=cut]').getAttribute("aria-pressed"), "true", "Cut pressed");
  await ctx.close();
});

await check("note: debounced 600ms into one upsert, 500-char cap with counter", async () => {
  const { page, ctx } = await signedIn(base());
  const note = page.locator('[data-row="r1"] textarea');
  eq(await note.getAttribute("maxlength"), "500", "maxlength");
  await note.pressSequentially("Active deal, skip", { delay: 25 });
  await page.waitForTimeout(250);
  eq((await writes(page, "review_answers", "upsert")).length, 0, "no save while typing");
  await page.waitForTimeout(900);
  const ups = await writes(page, "review_answers", "upsert");
  eq(ups.length, 1, "exactly one save after the pause");
  eq(ups[0].payload, { row_id: "r1", company_slug: "acme-health", choice: null, note: "Active deal, skip" }, "note payload");
  assert((await page.locator('[data-row="r1"] [data-count]').innerText()).includes("17/500"), "counter");
  await ctx.close();
});

await check("saved answers load back into the page", async () => {
  const s = base(); s.tables.review_answers = [{ row_id: "r2", company_slug: "acme-health", choice: "cut", note: "Current customer" }];
  const { page, ctx } = await signedIn(s);
  eq(await page.locator('[data-row="r2"] [data-choice=cut]').getAttribute("aria-pressed"), "true", "cut restored");
  eq(await page.locator('[data-row="r2"] textarea').inputValue(), "Current customer", "note restored");
  eq((await page.locator("#glance").innerText()).trim(), "3 people · 1 marked", "glance");
  await ctx.close();
});

await check("submit: inserts exactly one review_submissions row, then shows confirmation and locks inputs", async () => {
  const { page, ctx } = await signedIn(base());
  for (const [id, c] of [["r1", "keep"], ["r2", "cut"], ["r3", "keep"]]) await page.click(`[data-row="${id}"] [data-choice=${c}]`);
  await page.locator('[data-row="r3"] textarea').pressSequentially("Board member", { delay: 10 });
  await page.waitForFunction(() => !document.querySelector("#submit").disabled);
  await page.click("#submit");
  await page.waitForSelector("#confirm:not(.hide)", { timeout: 3000 });
  const subs = await writes(page, "review_submissions", "insert");
  eq(subs.length, 1, "one insert");
  eq(subs[0].payload, { company_slug: "acme-health", batch: "2026-12-18" }, "submission payload");
  const all = await calls(page), iSub = all.findIndex((c) => c.table === "review_submissions" && c.op === "insert");
  assert(all.findIndex((c) => c.table === "review_answers" && c.payload && c.payload.note === "Board member") < iSub, "pending note flushed before submit");
  assert(/^Thanks, submitted on .+\. We'll take it from here\.$/.test((await page.locator("#confirm").innerText()).trim().split("\n")[0]), "confirmation copy");
  assert(await page.locator('[data-row="r1"] [data-choice=cut]').isDisabled(), "choice buttons disabled");
  assert(await page.locator('[data-row="r1"] textarea').isDisabled(), "notes disabled");
  assert(await page.locator("#submit").isHidden(), "submit gone");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/confirmed.png`, fullPage: true });
  await ctx.close();
});

await check("already submitted: confirmation state on load, inputs disabled", async () => {
  const s = base();
  s.tables.review_answers = ["r1", "r2", "r3"].map((id) => ({ row_id: id, company_slug: "acme-health", choice: "keep", note: null }));
  s.tables.review_submissions = [{ id: "s1", company_slug: "acme-health", batch: "2026-12-18", submitted_at: "2026-12-17T15:00:00Z" }];
  const { page, ctx } = await signedIn(s);
  await page.waitForSelector("#confirm:not(.hide)");
  const t = (await page.locator("#confirm").innerText()).trim();
  assert(t.startsWith("Thanks, submitted on") && t.includes("Dec") && t.includes("We'll take it from here."), `confirmation copy: ${t}`);
  eq(await rowsLoc(page).count(), 3, "rows still visible");
  assert(await page.locator('[data-row="r2"] [data-choice=keep]').isDisabled(), "buttons disabled");
  assert(await page.locator('[data-row="r2"] textarea').isDisabled(), "notes disabled");
  await ctx.close();
});

await check("a submission for an older batch does not lock the newest batch", async () => {
  const s = base();
  s.tables.review_submissions = [{ id: "s0", company_slug: "acme-health", batch: "2026-11-01", submitted_at: "2026-11-02T15:00:00Z" }];
  const { page, ctx } = await signedIn(s);
  assert(await page.locator("#confirm").isHidden(), "no confirmation");
  assert(await page.locator('[data-row="r1"] [data-choice=keep]').isEnabled(), "inputs live");
  await ctx.close();
});

await check("refused update (answers locked server-side): friendly message, choice not kept", async () => {
  const { page, ctx } = await signedIn(base({ refuse: ["review_answers"] }));
  await page.click('[data-row="r1"] [data-choice=keep]');
  await page.waitForFunction(() => /already submitted/i.test(document.querySelector("#toast").textContent), null, { timeout: 3000 });
  eq(await page.locator('[data-row="r1"] [data-choice=keep]').getAttribute("aria-pressed"), "false", "choice rolled back");
  await ctx.close();
});

await check("a dropped save is retried on Submit, then the submission goes through", async () => {
  const { page, ctx } = await signedIn(base({ failFirst: 1 }));
  await page.click('[data-row="r1"] [data-choice=keep]');
  await page.waitForFunction(() => /couldn't save/i.test(document.querySelector("#toast").textContent), null, { timeout: 3000 });
  eq(await page.locator('[data-row="r1"] [data-choice=keep]').getAttribute("aria-pressed"), "true", "choice kept on screen");
  await page.click('[data-row="r2"] [data-choice=cut]');
  await page.click('[data-row="r3"] [data-choice=keep]');
  await page.waitForFunction(() => !document.querySelector("#submit").disabled, null, { timeout: 3000 });
  await page.click("#submit");
  await page.waitForSelector("#confirm:not(.hide)", { timeout: 3000 });
  const r1 = (await writes(page, "review_answers", "upsert")).filter((u) => u.payload.row_id === "r1");
  eq(r1.length, 2, "r1 written twice (failed, then retried)");
  eq((await writes(page, "review_submissions", "insert")).length, 1, "one submission");
  await ctx.close();
});

await check("a save that keeps failing blocks Submit with a clear message, Submit stays enabled", async () => {
  const { page, ctx } = await signedIn(base({ failRows: ["r1"] }));
  for (const [id, c] of [["r1", "keep"], ["r2", "cut"], ["r3", "keep"]]) await page.click(`[data-row="${id}"] [data-choice=${c}]`);
  await page.waitForFunction(() => !document.querySelector("#submit").disabled, null, { timeout: 3000 });
  await page.waitForTimeout(100);
  await page.click("#submit");
  await page.waitForFunction(() => document.querySelector("#toast").textContent === "Some answers didn't save. Check your connection and try again.", null, { timeout: 3000 });
  eq((await writes(page, "review_submissions", "insert")).length, 0, "no submission");
  assert(await page.locator("#submit").isEnabled(), "Submit still enabled");
  assert(await page.locator("#confirm").isHidden(), "no confirmation");
  await ctx.close();
});

await check("Submit retry refused as locked (42501): no submission, locked message shown", async () => {
  const { page, ctx } = await signedIn(base({ rowScript: { r1: ["offline", "refused"] } }));
  for (const [id, c] of [["r1", "keep"], ["r2", "cut"], ["r3", "keep"]]) await page.click(`[data-row="${id}"] [data-choice=${c}]`);
  await page.waitForFunction(() => window.__calls.filter((c) => c.op === "upsert").length >= 3, null, { timeout: 3000 });
  await page.waitForTimeout(100);
  await page.click("#submit");
  await page.waitForFunction(() => /already submitted, so they're locked/.test(document.querySelector("#toast").textContent), null, { timeout: 3000 });
  eq((await writes(page, "review_submissions", "insert")).length, 0, "no submission insert");
  assert(await page.locator("#confirm").isHidden(), "no confirmation");
  eq((await writes(page, "review_answers", "upsert")).filter((u) => u.payload.row_id === "r1").length, 2, "r1 retried once");
  await ctx.close();
});

await check("beforeunload warns while a save has failed", async () => {
  const { page, ctx } = await signedIn(base({ failRows: ["r1"] }));
  await page.click('[data-row="r1"] [data-choice=keep]');
  await page.waitForFunction(() => /couldn't save/i.test(document.querySelector("#toast").textContent), null, { timeout: 3000 });
  await page.waitForTimeout(50);
  const warned = await page.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
  assert(warned, "beforeunload prevented");
  await ctx.close();
});

await check("no unrequested copy: footer is just 'Alloy Partners'; sign-in lede has no extra line", async () => {
  const { page, ctx } = await open(base({ email: null }));
  await page.waitForSelector("#login:not(.hide)");
  eq((await page.locator("footer").innerText()).trim(), "Alloy Partners", "footer");
  assert(!(await page.locator("#login").innerText()).includes("No password needed"), "lede trimmed");
  await ctx.close();
});

await check("no company access: neutral message, nothing revealed", async () => {
  const s = base(); s.tables.companies = [];
  const { page, ctx } = await signedIn(s);
  assert(await page.locator("#empty").isVisible(), "empty state");
  eq(await rowsLoc(page).count(), 0, "no rows");
  await ctx.close();
});

await check("two companies: #slug picks one; no hash shows a chooser", async () => {
  const s = base(); s.tables.companies = [company, other];
  s.tables.review_rows = [...threeRows, { ...row("b1", 1, "2026-12-18", "2026-12-18T10:00:00Z"), company_slug: "beta-care", name: "Beta Person" }];
  let { page, ctx } = await signedIn(s, { path: "/#beta-care" });
  assert((await page.locator("#companyName").innerText()).includes("Beta Care"), "hash picked Beta Care");
  eq(await rowsLoc(page).count(), 1, "Beta rows only");
  await ctx.close();
  ({ page, ctx } = await signedIn(s));
  assert(await page.locator("#chooser").isVisible(), "chooser shown");
  await page.click('#chooser a[href="#acme-health"]');
  await page.waitForFunction(() => document.querySelectorAll("[data-row]").length === 3, null, { timeout: 3000 });
  await ctx.close();
});

await check("mobile (390px): rows render as stacked cards, no horizontal scroll", async () => {
  const { page, ctx } = await signedIn(base(), { viewport: { width: 390, height: 844 } });
  eq(await rowsLoc(page).count(), 3, "3 cards");
  eq(await page.locator("[data-row]").first().evaluate((el) => getComputedStyle(el).display), "block", "row is a block card");
  assert(await page.locator("thead").evaluate((el) => getComputedStyle(el).position === "absolute" || getComputedStyle(el).display === "none"), "header row hidden");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal overflow");
  assert(await page.locator('[data-row="r1"] [data-choice=keep]').isVisible(), "choices visible");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/review-mobile.png`, fullPage: true });
  await ctx.close();
});

// ---------- org cards (connector model) ----------
const card = (id, rank, tier, org_type, extra = {}) => ({ id, company_slug: "acme-health", batch: "2026-12-21", rank,
  published_at: "2026-12-21T10:00:00Z", name: `Org ${id}`, org: `Org ${id}`, title: null, why: null, tier, org_type,
  target: `Pat ${id}, VP Patient Financial Services`, route: `Through Ann ${id} at Org ${id}, via Sam`,
  rationale: `- 412-bed hospital ([example.org](https://example.org/${id}))\n- Took a CMS penalty`,
  caveat: tier === "possible" ? "Title not confirmed publicly." : null,
  email_lines: `Pat - I'm reaching out about Org ${id}. Would you be open to 20 minutes with [Lee Doe](https://example.org/ceo)?`,
  also_via: [], ...extra });
const cardRows = [
  card("c3", 3, "possible", "Health plan"),
  card("c1", 1, "strong", "Hospital", { also_via: ["Bo Synthetic, via Lee"] }),
  card("c2", 2, "good", "Health center", { rationale:
    "- &lt;script&gt;window.__pwned=1&lt;/script&gt; big clinic ([x](javascript:alert(1)))\n- &lt;img src=x onerror=&quot;window.__pwned=2&quot;&gt; and [ok](https://example.org/ok)",
    email_lines: "Hi there - <img src=x onerror=\"window.__pwned=3\"> [bad](javascript:window.__pwned=4)" }),
];
const cards = (over = {}) => base({ tables: { companies: [company], review_rows: cardRows, review_answers: [], review_submissions: [] }, ...over });

await check("cards: tier sections in order with the plain-English labels, org header, glance in organizations", async () => {
  const { page, ctx } = await signedIn(cards());
  eq((await page.locator(".tier-head h2").allInnerTexts()).map((s) => s.trim()), ["Strong fit", "Good fit", "Possible fit"], "sections");
  eq((await page.locator(".tier-head span").allInnerTexts()).map((s) => s.trim().toLowerCase()), ["start here", "worth a conversation", "a looser fit; your call"], "subtitles");
  assert((await page.locator("#companyName").innerText()).includes("Organizations that could be a fit for"), "card heading");
  eq((await page.locator("#glance").innerText()).trim(), "3 organizations · 0 marked", "glance");
  assert(await page.locator("#table").isHidden(), "people table hidden");
  const c1 = page.locator('[data-row="c1"]');
  assert((await c1.innerText()).includes("Pat c1, VP Patient Financial Services"), "target");
  assert((await c1.innerText()).includes("Through Ann c1 at Org c1, via Sam"), "route");
  assert((await c1.innerText()).includes("Also reachable through Bo Synthetic, via Lee"), "also reachable");
  eq(await c1.locator(".why-list a").getAttribute("href"), "https://example.org/c1", "source link");
  eq(await c1.locator(".why-list a").getAttribute("rel"), "noopener noreferrer", "rel");
  assert((await page.locator('[data-row="c3"]').innerText()).includes("Worth knowing: Title not confirmed publicly."), "caveat");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/cards-desktop.png`, fullPage: true });
  await ctx.close();
});

await check("cards: rationale and note markup is inert (script, onerror, javascript: urls)", async () => {
  const { page, ctx } = await signedIn(cards());
  await page.click('[data-row="c2"] details summary');
  await page.waitForTimeout(100);
  eq(await page.evaluate(() => window.__pwned), undefined, "nothing executed");
  const c2 = page.locator('[data-row="c2"]');
  eq(await c2.locator("script, img").count(), 0, "no script or img elements");
  const hrefs = await c2.locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  eq(hrefs, ["https://example.org/ok"], "only the http(s) link survives");
  const t = await c2.innerText();
  assert(t.includes("<script>window.__pwned=1</script> big clinic"), "script shown as text");
  assert(t.includes("onerror="), "onerror shown as text");
  await ctx.close();
});

await check("cards: 'What we'd send' expands; four choices save; submit needs every card", async () => {
  const { page, ctx } = await signedIn(cards());
  const c1 = page.locator('[data-row="c1"]');
  assert(!(await c1.locator("details").evaluate((d) => d.open)), "collapsed by default");
  await c1.locator("details summary").click();
  assert((await c1.locator(".note-body").innerText()).includes("Would you be open to 20 minutes with Lee Doe"), "note text");
  eq((await c1.locator("[data-choice]").allInnerTexts()).map((s) => s.trim()), ["Ask", "Already talking", "Skip", "Don't contact"], "choices");
  await page.click('[data-row="c1"] [data-choice=ask]');
  await page.click('[data-row="c2"] [data-choice=talking]');
  assert(await page.locator("#submit").isDisabled(), "disabled at 2/3");
  await page.click('[data-row="c3"] [data-choice=dont_contact]');
  await page.waitForFunction(() => !document.querySelector("#submit").disabled, null, { timeout: 3000 });
  await page.click('[data-row="c3"] [data-choice=skip]');
  await page.waitForFunction(() => window.__calls.filter((c) => c.table === "review_answers" && c.op === "upsert").length >= 4, null, { timeout: 3000 });
  const ups = await writes(page, "review_answers", "upsert");
  eq(ups.map((u) => u.payload.choice), ["ask", "talking", "dont_contact", "skip"], "choices saved");
  eq(await page.locator('[data-row="c3"]').getAttribute("data-state"), "skip", "state painted");
  await page.click("#submit");
  await page.waitForSelector("#confirm:not(.hide)", { timeout: 3000 });
  eq((await writes(page, "review_submissions", "insert")).length, 1, "submitted");
  assert(await page.locator('[data-row="c1"] [data-choice=skip]').isDisabled(), "locked after submit");
  await ctx.close();
});

await check("cards: customer-type chips filter the list without changing what's required", async () => {
  const { page, ctx } = await signedIn(cards());
  eq((await page.locator("#chips button").allInnerTexts()).map((s) => s.trim()), ["All (3)", "Health center (1)", "Health plan (1)", "Hospital (1)"], "chips");
  await page.click('#chips [data-filter="Hospital"]');
  eq(await page.locator(".card:not(.hide)").count(), 1, "one visible");
  assert(await page.locator('.tier[data-tier="good"]').isHidden(), "empty section hidden");
  await page.click('#chips [data-filter=""]');
  eq(await page.locator(".card:not(.hide)").count(), 3, "all visible again");
  await ctx.close();
});

await check("cards: saved answers (new and old choice values) load back", async () => {
  const s = cards(); s.tables.review_answers = [{ row_id: "c1", company_slug: "acme-health", choice: "talking", note: "In a pilot" }];
  const { page, ctx } = await signedIn(s);
  eq(await page.locator('[data-row="c1"] [data-choice=talking]').getAttribute("aria-pressed"), "true", "restored");
  eq(await page.locator('[data-row="c1"] textarea').inputValue(), "In a pilot", "note restored");
  await ctx.close();
});

await check("cards: mobile (390px) stacks cards, no horizontal scroll, sticky submit visible", async () => {
  const { page, ctx } = await signedIn(cards(), { viewport: { width: 390, height: 844 } });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal overflow");
  assert(await page.locator("#bar").isVisible(), "submit bar visible");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/cards-mobile.png`, fullPage: true });
  await ctx.close();
});

await check("old keep/cut rows still render in the people table when the batch has no tiers", async () => {
  const { page, ctx } = await signedIn(base());
  assert(await page.locator("#cards").isHidden(), "no cards");
  eq(await page.locator("#rows [data-row]").count(), 3, "table rows");
  eq((await page.locator("#intro").innerText()).trim(), INTRO, "people intro kept");
  await ctx.close();
});

await check("page source: no secret key names; publishable key only; pinned CDN with SRI; no other scripts", async () => {
  const files = ["index.html", "config.js"].map((f) => join(ROOT, f));
  const src = (await Promise.all(files.map((f) => readFile(f, "utf8")))).join("\n");
  const SR = "service" + "_role", SS = "sb" + "_secret";   // split so a repo secret grep doesn't flag this file
  assert(!src.includes(SR), "no service role key name");
  assert(!src.includes(SS), "no secret key prefix");
  assert(src.includes("sb_publishable_VYIzNUnkXD38jkmCI8M4Hw_XPtmEnjl"), "publishable key in config.js");
  const scripts = [...src.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
  eq(scripts.filter((s) => /^https?:/.test(s)), ["https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js"], "external scripts");
  assert(sawIntegrity, "CDN script carries a sha384 integrity attribute");
  assert(!/google-analytics|googletagmanager|gtag\(|plausible|segment\.com|hotjar/i.test(src), "no analytics");
  assert(!src.includes("\u2014") && !src.includes("\u2013"), "no em or en dashes");
});

await check("no unexpected outside requests or page errors", async () => { eq(outside, [], "outside requests / errors"); });

await browser.close();
server.close();
const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

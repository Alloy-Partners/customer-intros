// Page checks for the Relationship Check page (check/index.html). Run: node tests/check_page_check.mjs
// Same harness as tests/page_check.mjs: a local server, tests/stub-supabase.js in place of the pinned supabase-js CDN
// script (integrity attribute dropped locally), Google Fonts blocked, any other outside request fails.
// All people here are synthetic. Exit code 1 if any check fails.
import { chromium } from "playwright";
import http from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { extname, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.SHOTS || "";
const CDN = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@";
const ME = "nolan@alloypartners.com";
const HEADERS = ["Person", "Organization", "Connected", "How well you know them", "Note (optional)"];
const RATINGS = ["", "Close", "Know", "Met", "Don't know", "Private"];

// ---------- fixtures ----------
const row = (n, extra = {}) => ({ id: `id${n}`, teammate_email: ME, ref: `R${n}`, rank: n, person_label: `Person ${n}, Title ${n}`,
  org: `Org ${n}`, connected_on: "2024-03-05", rating: null, note: null, ...extra });
const rows3 = [row(2), row(1), row(3)];
const base = (over = {}) => ({ email: ME, tables: {
  check_rows: [...rows3, { ...row(1), id: "other1", teammate_email: "someone@alloypartners.com", person_label: "Not Mine" }],
  check_status: [{ teammate_email: ME, status: "Not started", intro_minutes: 3, due: null }] }, ...over });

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
async function open(scenario, { path = "/check/", viewport = { width: 1280, height: 900 } } = {}) {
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
const updates = async (page, table) => (await calls(page)).filter((c) => c.table === table && c.op === "update");
const rowsLoc = (page) => page.locator("[data-row]");
async function signedIn(scenario, opts) {
  const o = await open(scenario, opts);
  await o.page.waitForSelector("[data-row], #empty:not(.hide)", { timeout: 5000 });
  return o;
}

// ---------- checks ----------
await check("signed out: sign-in form, email prefilled from ?email", async () => {
  const { page, ctx } = await open(base({ email: null }), { path: "/check/?email=nolan%40alloypartners.com" });
  await page.waitForSelector("#login:not(.hide)", { timeout: 5000 });
  eq(await page.locator("#email").inputValue(), ME, "prefilled email");
  eq((await page.locator("#login button[type=submit]").innerText()).trim(), "Email me a sign-in link", "button copy");
  assert(await page.locator("#app").isHidden(), "app hidden while signed out");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/check-signin.png`, fullPage: true });
  await ctx.close();
});

await check("sign-in: magic link, shouldCreateUser false, redirect back to /check/ (no query, no hash)", async () => {
  const { page, ctx } = await open(base({ email: null }), { path: "/check/?email=nolan%40alloypartners.com" });
  await page.waitForSelector("#login:not(.hide)");
  await page.click("#login button[type=submit]");
  await page.waitForFunction(() => window.__calls.some((c) => c.auth === "signInWithOtp"));
  const c = (await calls(page)).find((x) => x.auth === "signInWithOtp");
  eq(c.args.email, ME, "email");
  eq(c.args.options.shouldCreateUser, false, "shouldCreateUser");
  eq(c.args.options.emailRedirectTo, `${ORIGIN}/check/`, "emailRedirectTo");
  await page.waitForFunction(() => /check your inbox/i.test(document.querySelector("#loginMsg").textContent));
  await ctx.close();
});

await check("sign-in: unknown email gets a plain message", async () => {
  const { page, ctx } = await open(base({ email: null, otpError: { status: 422, message: "Signups not allowed for otp" } }));
  await page.waitForSelector("#login:not(.hide)");
  await page.fill("#email", "stranger@x.com");
  await page.click("#login button[type=submit]");
  await page.waitForFunction(() => /don't have a check for that email/.test(document.querySelector("#loginMsg").textContent), null, { timeout: 3000 });
  await ctx.close();
});

await check("signed in: intro in Mike's words with the minutes, scale table, headers, own rows in rank order, ref hidden", async () => {
  const { page, ctx } = await signedIn(base());
  const intro = (await page.locator("#intro").innerText()).trim();
  assert(intro.startsWith("Nolan - quick ask. For each person below, pick how well you know them from the dropdown."), `intro start: ${intro.slice(0, 80)}`);
  assert(intro.includes("It takes about 3 minutes."), "minutes from check_status");
  for (const s of ["Please rate everyone.", "Notes are optional.", "No save button.", "click I'm done", "You'll only see each person once. Thanks!", "Mike"])
    assert(intro.includes(s), `intro has: ${s}`);
  eq((await page.locator("#scale tbody tr").allInnerTexts()).length, 5, "5 scale rows");
  assert((await page.locator("#scale").innerText()).includes("Would take your call this week"), "scale text");
  eq((await page.locator("#list thead th").allTextContents()).map((s) => s.trim()), HEADERS, "headers");
  eq((await page.locator("[data-row] [data-col=person]").allInnerTexts()).map((s) => s.trim()),
    ["Person 1, Title 1", "Person 2, Title 2", "Person 3, Title 3"], "rank order");
  const text = await page.locator("body").innerText();
  assert(!text.includes("Not Mine"), "another teammate's row never shown");
  assert(!/\bR[123]\b/.test(await page.locator("#rows").innerText()), "ref hidden");
  eq(await page.locator("[data-row] select").first().evaluate((s) => [...s.options].map((o) => o.value)), RATINGS, "dropdown options");
  eq(await page.locator("[data-row] select").first().inputValue(), "", "blank by default");
  eq(await page.locator("[data-row] input[type=text]").first().getAttribute("placeholder"), "How you know them (optional)", "note placeholder");
  eq((await page.locator("#count").innerText()).trim(), "0 of 3 rated", "progress");
  assert((await page.locator("#keys").innerText()).includes("j/k move, 1-5 rate, n add a note"), "keyboard hint");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/check-desktop.png`, fullPage: true });
  await ctx.close();
});

await check("due date shows when set", async () => {
  const s = base(); s.tables.check_status[0].due = "Friday, January 9";
  const { page, ctx } = await signedIn(s);
  eq((await page.locator("#due").innerText()).trim(), "Please finish by Friday, January 9.", "due line");
  await ctx.close();
});

await check("picking a rating saves at once, shows Saved, updates progress, moves status to In progress", async () => {
  const { page, ctx } = await signedIn(base());
  await page.selectOption('[data-row="id1"] select', "Close");
  await page.waitForFunction(() => document.querySelector('[data-row="id1"] [data-saved]').textContent === "Saved", null, { timeout: 3000 });
  const u = await updates(page, "check_rows");
  eq(u.length, 1, "one update");
  eq(u[0].payload, { rating: "Close" }, "payload is only the rating");
  eq(u[0].filters, [["id", "id1"]], "by id");
  eq((await page.locator("#count").innerText()).trim(), "1 of 3 rated", "progress");
  await page.waitForFunction(() => window.__calls.some((c) => c.table === "check_status" && c.op === "update"), null, { timeout: 3000 });
  eq((await updates(page, "check_status"))[0].payload, { status: "In progress" }, "status payload");
  await ctx.close();
});

await check("saved ratings and notes load back", async () => {
  const s = base(); s.tables.check_rows[0] = row(2, { rating: "Met", note: "Old team" });
  const { page, ctx } = await signedIn(s);
  eq(await page.locator('[data-row="id2"] select').inputValue(), "Met", "rating restored");
  eq(await page.locator('[data-row="id2"] input[type=text]').inputValue(), "Old team", "note restored");
  eq((await page.locator("#count").innerText()).trim(), "1 of 3 rated", "progress");
  await ctx.close();
});

await check("note: debounced into one save with only the note", async () => {
  const { page, ctx } = await signedIn(base());
  const note = page.locator('[data-row="id1"] input[type=text]');
  eq(await note.getAttribute("maxlength"), "500", "maxlength");
  await note.pressSequentially("Worked together", { delay: 20 });
  await page.waitForTimeout(250);
  eq((await updates(page, "check_rows")).length, 0, "no save while typing");
  await page.waitForTimeout(1000);
  const u = await updates(page, "check_rows");
  eq(u.length, 1, "one save");
  eq(u[0].payload, { note: "Worked together" }, "note payload");
  await ctx.close();
});

await check("a failed save shows a plain retry message; retry saves", async () => {
  const { page, ctx } = await signedIn(base({ failFirst: 1 }));
  await page.selectOption('[data-row="id2"] select', "Know");
  await page.waitForFunction(() => /Didn't save\. Check your connection and try again\./.test(document.querySelector('[data-row="id2"] [data-saved]').textContent), null, { timeout: 3000 });
  eq(await page.locator('[data-row="id2"] select').inputValue(), "Know", "choice kept on screen");
  await page.click('[data-row="id2"] [data-retry]');
  await page.waitForFunction(() => document.querySelector('[data-row="id2"] [data-saved]').textContent === "Saved", null, { timeout: 3000 });
  eq((await updates(page, "check_rows")).filter((c) => c.payload.rating === "Know").length, 2, "written twice");
  await ctx.close();
});

await check("beforeunload warns while a save has failed", async () => {
  const { page, ctx } = await signedIn(base({ failRows: ["id1"] }));
  await page.selectOption('[data-row="id1"] select', "Met");
  await page.waitForSelector('[data-row="id1"] [data-retry]', { timeout: 3000 });
  const warned = await page.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
  assert(warned, "beforeunload prevented");
  await ctx.close();
});

await check("I'm done: sets status Done, thanks message, everything stays editable", async () => {
  const { page, ctx } = await signedIn(base());
  await page.click("#done");
  await page.waitForSelector("#doneMsg:not(.hide)", { timeout: 3000 });
  eq((await updates(page, "check_status")).map((c) => c.payload), [{ status: "Done" }], "status update");
  eq((await updates(page, "check_status"))[0].filters, [["teammate_email", ME]], "own status");
  assert(await page.locator('[data-row="id1"] select').isEnabled(), "still editable");
  await page.selectOption('[data-row="id1"] select', "Private");
  await page.waitForFunction(() => window.__calls.some((c) => c.op === "update" && c.payload.rating === "Private"), null, { timeout: 3000 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/check-done.png`, fullPage: true });
  await ctx.close();
});

await check("already Done on load: thanks message, button shows Marked done", async () => {
  const s = base(); s.tables.check_status[0].status = "Done";
  const { page, ctx } = await signedIn(s);
  assert(await page.locator("#doneMsg").isVisible(), "thanks shown");
  eq((await page.locator("#done").innerText()).trim(), "Marked done", "button");
  await ctx.close();
});

await check("keyboard: j/k move, 1-5 rate, n jumps to the note", async () => {
  const { page, ctx } = await signedIn(base());
  await page.keyboard.press("j");
  await page.keyboard.press("2");
  await page.waitForFunction(() => window.__calls.some((c) => c.op === "update" && c.table === "check_rows"), null, { timeout: 3000 });
  eq((await updates(page, "check_rows"))[0], { table: "check_rows", op: "update", filters: [["id", "id2"]], order: [], payload: { rating: "Know" }, opts: null }, "row 2 rated Know");
  eq(await page.locator('[data-row="id2"] select').inputValue(), "Know", "dropdown shows it");
  await page.keyboard.press("k");
  await page.keyboard.press("n");
  assert(await page.locator('[data-row="id1"] input[type=text]').evaluate((el) => el === document.activeElement), "note focused");
  await page.keyboard.type("5");
  eq(await page.locator('[data-row="id1"] select').inputValue(), "", "typing in a note does not rate");
  await ctx.close();
});

await check("long checks load whole (pages of 1,000)", async () => {
  const many = Array.from({ length: 1050 }, (_, i) => row(i + 1));
  const { page, ctx } = await signedIn(base({ tables: { check_rows: many, check_status: [{ teammate_email: ME, status: "Not started", intro_minutes: 88 }] } }));
  eq(await rowsLoc(page).count(), 1050, "all rows");
  eq((await page.locator("#count").innerText()).trim(), "0 of 1050 rated", "progress");
  eq((await calls(page)).filter((c) => c.table === "check_rows" && c.range).map((c) => c.range), [[0, 999], [1000, 1999]], "two pages");
  await ctx.close();
});

await check("DB text is escaped, not rendered as HTML", async () => {
  const s = base(); s.tables.check_rows[1] = row(1, { person_label: "Pat <b>Bold</b> & Co" });
  const { page, ctx } = await signedIn(s);
  eq(await page.locator("[data-row] [data-col=person] b").count(), 0, "no injected <b>");
  assert((await page.locator('[data-row="id1"]').innerText()).includes("Pat <b>Bold</b> & Co"), "literal text");
  await ctx.close();
});

await check("no rows: neutral message, no list", async () => {
  const { page, ctx } = await signedIn(base({ tables: { check_rows: [], check_status: [] } }));
  assert(await page.locator("#empty").isVisible(), "empty state");
  assert(await page.locator("#bar").isHidden(), "no bar");
  await ctx.close();
});

await check("mobile (390px): stacked cards, no horizontal scroll", async () => {
  const { page, ctx } = await signedIn(base(), { viewport: { width: 390, height: 844 } });
  eq(await page.locator("[data-row]").first().evaluate((el) => getComputedStyle(el).display), "block", "row is a card");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal overflow");
  assert(await page.locator('[data-row="id1"] select').isVisible(), "dropdown visible");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/check-mobile.png`, fullPage: true });
  await ctx.close();
});

await check("email opt-in card: plain words, off by default, toggling saves only the flag on my own status row", async () => {
  const { page, ctx } = await signedIn(base());
  assert(await page.locator("#emailCard").isVisible(), "card shown");
  const card = (await page.locator("#emailCard").innerText()).replace(/\s+/g, " ");
  for (const s of ["Find contacts from your email too?", "We'd look only at who you've emailed and when",
    "(never subjects or message text)", "keep only addresses at healthcare organizations",
    "show you everything before it's used", "You can turn it off anytime."]) assert(card.includes(s), `card has: ${s}`);
  eq(await page.locator("#emailOptin").isChecked(), false, "off by default");
  assert((await page.locator("#emailState").innerText()).includes("Off."), "off state");
  await page.check("#emailOptin");
  await page.waitForFunction(() => /^On\./.test(document.querySelector("#emailState").textContent), null, { timeout: 3000 });
  let u = await updates(page, "check_status");
  eq(u.map((c) => c.payload), [{ email_scan_optin: true }], "only the flag");
  eq(u[0].filters, [["teammate_email", ME]], "own row");
  await page.uncheck("#emailOptin");
  await page.waitForFunction(() => /^Off\./.test(document.querySelector("#emailState").textContent), null, { timeout: 3000 });
  u = await updates(page, "check_status");
  eq(u.map((c) => c.payload), [{ email_scan_optin: true }, { email_scan_optin: false }], "turned off again");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/check-email-card.png`, fullPage: false });
  await ctx.close();
});

await check("email opt-in: loads on when already opted in; a failed save puts the switch back", async () => {
  const s = base({ failFirst: 1 }); s.tables.check_status[0].email_scan_optin = true;
  const { page, ctx } = await signedIn(s);
  eq(await page.locator("#emailOptin").isChecked(), true, "loaded on");
  await page.uncheck("#emailOptin");
  await page.waitForFunction(() => /didn't save/i.test(document.querySelector("#emailState").textContent), null, { timeout: 3000 });
  eq(await page.locator("#emailOptin").isChecked(), true, "switch reverted");
  await ctx.close();
});

await check("email opt-in card hidden when there's no check for me", async () => {
  const { page, ctx } = await signedIn(base({ tables: { check_rows: [], check_status: [] } }));
  assert(await page.locator("#emailCard").isHidden(), "card hidden");
  await ctx.close();
});

await check("email hint and 'From your email' mark show as text under the person; no rating is set", async () => {
  const s = base();
  s.tables.check_rows[1] = row(1, { email_hint: "You've emailed 14 times, last in Oct 2026" });
  s.tables.check_rows[0] = row(2, { from_email: true, person_label: "Cy Synthetic", email_hint: "They've emailed you 2 times <img src=x onerror=alert(1)>" });
  const { page, ctx } = await signedIn(s);
  eq((await page.locator('[data-row="id1"] [data-hint]').innerText()).trim(), "You've emailed 14 times, last in Oct 2026", "hint");
  assert(await page.locator('[data-row="id1"] [data-from-email]').isHidden(), "LinkedIn row has no email mark");
  assert(await page.locator('[data-row="id2"] [data-from-email]').isVisible(), "email row marked");
  eq((await page.locator('[data-row="id2"] [data-from-email]').innerText()).trim().toLowerCase(), "from your email", "mark text");
  eq(await page.locator('[data-row="id2"] img').count(), 0, "hint text never becomes HTML");
  assert((await page.locator('[data-row="id2"] [data-hint]').innerText()).includes("<img src=x"), "literal hint");
  assert(await page.locator('[data-row="id3"] [data-hint]').isHidden(), "no hint, nothing shown");
  eq(await page.locator('[data-row="id1"] select').inputValue(), "", "a hint never sets a rating");
  eq((await page.locator("[data-row] [data-col=person] [data-label]").allInnerTexts()).map((x) => x.trim()),
    ["Person 1, Title 1", "Cy Synthetic", "Person 3, Title 3"], "labels");
  eq((await updates(page, "check_rows")).length, 0, "nothing written");
  await ctx.close();
});

await check("page source: publishable key only, pinned CDN with SRI, no analytics, copy rules", async () => {
  const src = (await Promise.all(["check/index.html", "config.js"].map((f) => readFile(join(ROOT, f), "utf8")))).join("\n");
  const SR = "service" + "_role", SS = "sb" + "_secret";   // split so a repo secret grep doesn't flag this file
  assert(!src.includes(SR) && !src.includes(SS), "no secret key names");
  assert(src.includes("sb_publishable_VYIzNUnkXD38jkmCI8M4Hw_XPtmEnjl"), "publishable key in config.js");
  const scripts = [...src.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
  eq(scripts, ["../config.js", "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js"], "scripts");
  assert(sawIntegrity, "CDN script carries a sha384 integrity attribute");
  assert(!/google-analytics|googletagmanager|gtag\(|plausible|segment\.com|hotjar/i.test(src), "no analytics");
  assert(!src.includes("\u2014") && !src.includes("\u2013"), "no em or en dashes");
  assert(!/startup|portfolio/i.test(await readFile(join(ROOT, "check/index.html"), "utf8")), "never names a startup or portfolio company");
});

await check("no data in the repo: no LinkedIn profiles or personal emails in any file", async () => {
  const files = [];
  async function walk(d) {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p); else files.push(p);
    }
  }
  await walk(ROOT);
  for (const f of files) {
    if (!/\.(html|js|mjs|json|md|csv)$/.test(f)) continue;
    const t = await readFile(f, "utf8");
    assert(!/linkedin\.com\/in\//i.test(t), `LinkedIn profile URL in ${f}`);
    assert(!/@gmail\.com/i.test(t), `personal email in ${f}`);
  }
});

await check("no unexpected outside requests or page errors", async () => { eq(outside, [], "outside requests / errors"); });

await browser.close();
server.close();
const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

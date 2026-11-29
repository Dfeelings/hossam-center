#!/usr/bin/env node
// seo-check.mjs <origin> [--host <Host header>] [--json] [--max <n>]
// Shared SEO/GEO/AEO contract check for any portfolio site (FRONTEND-STANDARD-V1.0, recommended R1).
// Read-only: fetches /robots.txt, /sitemap.xml (and sitemap indexes) and every listed URL.
// Reports per-rule findings; exit 1 when an ERROR-level rule fails. No dependencies (Node >= 20).
//
// Rules (ERROR unless noted):
//   S1 sitemap URLs answer 200 directly (no redirect, no 4xx/5xx)
//   S2 every page has exactly one canonical, absolute with the site's scheme (https), same host as the sitemap URL
//   S3 canonical of a sitemap URL is the URL itself (sitemaps list canonical URLs only)
//   S4 no indexable sitemap URL carries robots noindex (meta or X-Robots-Tag)
//   S5 hreflang alternates are absolute, reciprocal (A->B implies B->A) and include self      [WARN]
//   S6 every JSON-LD block parses as JSON and has @context/@type
//   S7 <title> present and unique across the sitemap; meta description present               [WARN for duplicates]
//   S8 exactly one <h1>; <html lang> present (and dir="rtl" for ar/he/fa/ur)                 [WARN]
//   S9 FAQPage JSON-LD questions appear in visible text (no hidden-only FAQ markup)          [WARN]
//   S10 sitemap lastmod values are valid dates, not in the future                             [WARN]
//   S11 robots.txt reachable and does not Disallow: / for all agents; lists the sitemap      [WARN]
//   S12 no duplicate URLs in the sitemap (after trailing-slash normalization)
const args = process.argv.slice(2);
const origin = args.find((a) => /^https?:\/\//.test(a));
if (!origin) { console.error("usage: seo-check.mjs <origin> [--host H] [--json] [--max N]"); process.exit(2); }
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const HOST = opt("--host", null), MAX = Number(opt("--max", "2000")), JSONOUT = args.includes("--json");
const findings = [];
const add = (rule, level, url, msg) => findings.push({ rule, level, url, msg });
// canonical/hreflang must use the site's scheme. --host simulates production behind TLS (it sends
// X-Forwarded-Proto: https), so the expected scheme is https there even when the origin is a local http port.
const SCHEME = HOST ? "https:" : new URL(origin).protocol;

async function get(pathOrUrl) {
  const u = new URL(pathOrUrl, origin);
  const target = HOST ? new URL(u.pathname + u.search, origin) : u;
  const headers = { "user-agent": "seo-check/1 (read-only)", ...(HOST ? { host: HOST, "x-forwarded-proto": "https", "x-forwarded-host": HOST } : {}) };
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(target, { redirect: "manual", headers, signal: AbortSignal.timeout(30000) });
      return { status: r.status, headers: r.headers, body: r.status === 200 ? await r.text() : "", location: r.headers.get("location") };
    } catch (e) { if (i === 2) return { status: 0, headers: new Headers(), body: "", error: String(e) }; }
  }
}
const all = (re, s) => [...s.matchAll(re)];
const attr = (tag, name) => (tag.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i")) || tag.match(new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, "i")) || [])[1];
const decode = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'");
const norm = (u) => { try { const x = new URL(u); x.hash = ""; return x.href.replace(/\/$/, ""); } catch { return u; } };

export function parsePage(html) {
  const head = html;
  const links = all(/<link\b[^>]*>/gi, head).map((m) => m[0]);
  const canon = links.filter((l) => /rel\s*=\s*["']canonical["']/i.test(l)).map((l) => decode(attr(l, "href") || ""));
  const alts = links.filter((l) => /rel\s*=\s*["']alternate["']/i.test(l) && /hreflang/i.test(l)).map((l) => ({ lang: attr(l, "hreflang") || attr(l, "hrefLang"), href: decode(attr(l, "href") || "") }));
  const metas = all(/<meta\b[^>]*>/gi, head).map((m) => m[0]);
  const robots = metas.filter((m) => /name\s*=\s*["']robots["']/i.test(m)).map((m) => (attr(m, "content") || "").toLowerCase());
  const desc = metas.filter((m) => /name\s*=\s*["']description["']/i.test(m)).map((m) => decode(attr(m, "content") || ""));
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const ld = all(/<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi, html).map((m) => m[1]);
  const h1 = all(/<h1\b[^>]*>/gi, html).length;
  const htmlTag = (html.match(/<html\b[^>]*>/i) || [""])[0];
  const text = decode(html.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
  return { canon, alts, robots, desc, title: title ? decode(title.trim()) : null, ld, h1, lang: attr(htmlTag, "lang"), dir: attr(htmlTag, "dir"), text };
}

async function sitemapUrls(path, depth = 0) {
  const r = await get(path);
  if (r.status !== 200) { add("S1", "ERROR", path, `sitemap answered ${r.status}`); return []; }
  const locs = all(/<loc>\s*([^<\s]+)\s*<\/loc>/gi, r.body).map((m) => decode(m[1]));
  const lastmods = all(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/gi, r.body).map((m) => m[1]);
  for (const lm of lastmods) { const t = Date.parse(lm); if (Number.isNaN(t)) add("S10", "WARN", path, `invalid lastmod ${lm}`); else if (t > Date.now() + 86400e3) add("S10", "WARN", path, `lastmod in the future ${lm}`); }
  if (/<sitemapindex/i.test(r.body) && depth < 2) { const out = []; for (const l of locs) out.push(...(await sitemapUrls(new URL(l).pathname, depth + 1))); return out; }
  return locs;
}

const robots = await get("/robots.txt");
if (robots.status !== 200) add("S11", "WARN", "/robots.txt", `answered ${robots.status}`);
else {
  const groups = robots.body.split(/\n(?=\s*user-agent)/i);
  for (const g of groups) if (/user-agent:\s*\*/i.test(g) && /^\s*disallow:\s*\/\s*$/im.test(g)) add("S11", "WARN", "/robots.txt", "Disallow: / for all agents");
  if (!/^\s*sitemap:/im.test(robots.body)) add("S11", "WARN", "/robots.txt", "no Sitemap: line");
}
const urls = (await sitemapUrls("/sitemap.xml")).slice(0, MAX);
const seen = new Map();
for (const u of urls) { const k = norm(u); if (seen.has(k)) add("S12", "ERROR", u, "duplicate sitemap URL"); seen.set(k, true); }

const pages = new Map();
for (const u of urls) {
  const r = await get(u);
  if (r.status !== 200) { add("S1", "ERROR", u, `answered ${r.status}${r.location ? " -> " + r.location : ""}`); continue; }
  const p = parsePage(r.body); pages.set(norm(u), p);
  if (p.canon.length !== 1) add("S2", "ERROR", u, `${p.canon.length} canonical links`);
  else {
    const c = p.canon[0];
    if (!c.startsWith(SCHEME + "//")) add("S2", "ERROR", u, `canonical not absolute ${SCHEME.slice(0, -1)}: ${c}`);
    else if (new URL(c).host !== new URL(u).host) add("S2", "ERROR", u, `canonical host ${new URL(c).host}`);
    else if (norm(c) !== norm(u) && decodeURI(norm(c)) !== decodeURI(norm(u))) add("S3", "ERROR", u, `canonical points elsewhere: ${c}`);
  }
  const xr = (r.headers.get("x-robots-tag") || "").toLowerCase();
  if (p.robots.some((x) => x.includes("noindex")) || xr.includes("noindex")) add("S4", "ERROR", u, "sitemap URL is noindex");
  for (const b of p.ld) { try { const j = JSON.parse(b); const arr = Array.isArray(j) ? j : [j]; for (const n of arr) if (!n["@context"] && !n["@graph"]) add("S6", "ERROR", u, "JSON-LD without @context"); else if (!n["@type"] && !n["@graph"]) add("S6", "ERROR", u, "JSON-LD without @type");
    const faqs = arr.flatMap((n) => n["@graph"] ?? [n]).filter((n) => n["@type"] === "FAQPage");
    for (const f of faqs) for (const q of f.mainEntity ?? []) { const name = String(q.name ?? "").replace(/\s+/g, " ").trim(); if (name && !p.text.includes(name.slice(0, 40))) add("S9", "WARN", u, `FAQ question not visible: ${name.slice(0, 60)}`); }
  } catch { add("S6", "ERROR", u, "JSON-LD does not parse"); } }
  if (!p.title) add("S7", "ERROR", u, "no <title>");
  if (!p.desc.length || !p.desc[0]) add("S7", "WARN", u, "no meta description");
  if (p.h1 !== 1) add("S8", "WARN", u, `${p.h1} <h1> elements`);
  if (!p.lang) add("S8", "WARN", u, "no <html lang>");
  else if (/^(ar|he|fa|ur)\b/i.test(p.lang) && (p.dir || "").toLowerCase() !== "rtl") add("S8", "WARN", u, `lang=${p.lang} without dir=rtl`);
}
// Cross-page: duplicate titles/descriptions; hreflang reciprocity.
const byTitle = new Map(), byDesc = new Map();
for (const [u, p] of pages) { if (p.title) byTitle.set(p.title, [...(byTitle.get(p.title) ?? []), u]); if (p.desc[0]) byDesc.set(p.desc[0], [...(byDesc.get(p.desc[0]) ?? []), u]); }
for (const [t, us] of byTitle) if (us.length > 1) add("S7", "WARN", us[0], `title shared by ${us.length} URLs: ${t.slice(0, 70)}`);
for (const [, us] of byDesc) if (us.length > 1) add("S7", "WARN", us[0], `description shared by ${us.length} URLs`);
for (const [u, p] of pages) {
  if (!p.alts.length) continue;
  if (!p.alts.some((a) => norm(a.href) === u || decodeURI(norm(a.href)) === decodeURI(u))) add("S5", "WARN", u, "hreflang set does not include self");
  for (const a of p.alts) {
    if (!a.href.startsWith(SCHEME + "//")) { add("S5", "WARN", u, `hreflang ${a.lang} not absolute ${SCHEME.slice(0, -1)}`); continue; }
    const other = pages.get(norm(a.href)) ?? pages.get(norm(encodeURI(decodeURI(a.href))));
    if (other && !other.alts.some((b) => decodeURI(norm(b.href)) === decodeURI(u))) add("S5", "WARN", u, `hreflang ${a.lang} -> ${a.href} not reciprocal`);
  }
}
const errors = findings.filter((f) => f.level === "ERROR").length, warns = findings.length - errors;
if (JSONOUT) console.log(JSON.stringify({ origin, urls: urls.length, checked: pages.size, errors, warns, findings }, null, 1));
else {
  const by = {}; for (const f of findings) (by[`${f.rule} ${f.level}`] ??= []).push(f);
  console.log(`seo-check ${origin}: urls=${urls.length} checked=${pages.size} errors=${errors} warnings=${warns}`);
  for (const [k, fs] of Object.entries(by)) { console.log(`  ${k} x${fs.length}`); for (const f of fs.slice(0, 3)) console.log(`    ${f.url} :: ${f.msg}`); }
}
process.exit(errors ? 1 : 0);

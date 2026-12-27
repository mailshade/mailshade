#!/usr/bin/env node
// seo-publish.mjs — publish the programmatic-SEO static export into the deploy
// payload, then (optionally) deploy. Reusable across products; all per-product
// values come from seo-publish.config.json next to package.json.
//
// This is the PUBLISH stage of the SEO factory — the cross-boundary work the
// per-page content worker is intentionally NOT allowed to do (it is scoped to
// data/seo/ only). Run it after the content catalog is built.
//
// Stages (all idempotent — re-running on unchanged input is a no-op diff):
//   1. build    pnpm build  → <exportDir>            (skip: --no-build)
//   2. stage    copy <exportDir>/<kind> + assetDirs → <siteDir>
//   3. sitemap  <siteDir>/<sitemap.file> from the export sitemap + extraPaths
//   4. robots   <siteDir>/robots.txt with a Sitemap: directive + disallows
//   5. footer   idempotent hub links between markers in <footer.file>
//   6. deploy   run <deploy.cmd>                     (skip: --no-deploy)
//
// Flags: --no-build  --no-deploy  --no-footer  --check (no writes/side effects)
//
// NOTE: search-engine submission (Google Search Console / Yandex Webmaster) is
// account-bound and is NOT done here — it is the agent's job in the PIPELINE
// "Publish" stage (Yandex via the yandex-webmaster MCP once the host is
// verified; GSC manually or via a credentialed API step).

import { readFileSync, writeFileSync, existsSync, rmSync, cpSync, mkdirSync, statSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKSPACE = resolve(__dirname, "..");
const args = new Set(process.argv.slice(2));
const CHECK = args.has("--check");

function die(msg) {
  console.error(`[seo-publish] ERROR: ${msg}`);
  process.exit(1);
}
function log(msg) {
  console.log(`[seo-publish] ${msg}`);
}

// ── config ────────────────────────────────────────────────────────────────
const CONFIG_PATH = join(WORKSPACE, "seo-publish.config.json");
if (!existsSync(CONFIG_PATH)) die(`missing ${CONFIG_PATH} (copy seo-publish.config.example.json and fill it in)`);
const cfg = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));

const baseUrl = (cfg.baseUrl || "").replace(/\/+$/, "");
if (!baseUrl) die("config.baseUrl is required");
const exportDir = resolve(WORKSPACE, cfg.exportDir || "out");
// Two topologies:
//   A) SEO subapp merged into a SEPARATE marketing site (stageIntoSite: true,
//      the default) — stage out/<kind>+assets into siteDir, inject footer links.
//      e.g. mailshade (Next SEO export + hand-written marketing site/).
//   B) the SEO export IS the whole site (stageIntoSite: false) — no staging,
//      no footer injection; robots/sitemap written into the export, which is
//      then deployed as the doc root. e.g. tabwell (out/ → /opt/tabwell/landing).
const stageIntoSite = cfg.stageIntoSite !== false;
const siteDir = resolve(
  WORKSPACE,
  cfg.siteDir || (stageIntoSite ? die("config.siteDir is required when stageIntoSite") : cfg.exportDir || "out"),
);
const kinds = Array.isArray(cfg.kinds) ? cfg.kinds : [];
const assetDirs = Array.isArray(cfg.assetDirs) ? cfg.assetDirs : [];

// ── 1. build ────────────────────────────────────────────────────────────────
if (!args.has("--no-build") && !CHECK) {
  log("build: pnpm build");
  execSync("pnpm build", { cwd: WORKSPACE, stdio: "inherit" });
}
if (!existsSync(exportDir)) die(`export dir not found: ${exportDir} (run a build first, or drop --no-build)`);

// ── 2. stage export subtrees into siteDir ───────────────────────────────────
// Mirror semantics per subtree (remove dest then copy) = rsync --delete for
// that path only. The marketing homepage (siteDir/index.html) is never touched.
function mirror(rel) {
  const src = join(exportDir, rel);
  if (!existsSync(src)) {
    log(`stage: skip ${rel}/ (not in export)`);
    return;
  }
  const dst = join(siteDir, rel);
  const isDir = statSync(src).isDirectory();
  if (CHECK) {
    log(`stage: would copy ${rel}${isDir ? "/" : ""} → ${dst}`);
    return;
  }
  if (isDir) rmSync(dst, { recursive: true, force: true });
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { recursive: true });
  log(`stage: ${rel}${isDir ? "/" : ""} → site`);
}
if (stageIntoSite) {
  for (const k of [...kinds, ...assetDirs]) mirror(k);
} else {
  log("stage: skipped (stageIntoSite:false — the export is the whole site)");
}

// ── 3. sitemap.xml ───────────────────────────────────────────────────────────
const sitemapFile = (cfg.sitemap && cfg.sitemap.file) || "sitemap.xml";
const extraPaths = (cfg.sitemap && cfg.sitemap.extraPaths) || [];
function absUrl(p) {
  return /^https?:\/\//.test(p) ? p : baseUrl + (p.startsWith("/") ? p : "/" + p);
}
let seoLocs = [];
const exportSitemap = join(exportDir, "sitemap.xml");
if (existsSync(exportSitemap)) {
  seoLocs = [...readFileSync(exportSitemap, "utf8").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
} else {
  // fallback: derive from built kind pages + hubs + home
  seoLocs.push(absUrl("/"));
  for (const k of kinds) {
    seoLocs.push(absUrl(`/${k}/`));
    const kdir = join(exportDir, k);
    if (existsSync(kdir)) {
      for (const entry of readdirSafe(kdir)) {
        if (existsSync(join(kdir, entry, "index.html"))) seoLocs.push(absUrl(`/${k}/${entry}/`));
      }
    }
  }
}
const allLocs = [...new Set([...seoLocs, ...extraPaths.map(absUrl)])].sort();
const sitemapXml =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  allLocs.map((u) => `  <url><loc>${u}</loc></url>`).join("\n") +
  "\n</urlset>\n";
if (CHECK) log(`sitemap: would write ${sitemapFile} (${allLocs.length} URLs)`);
else {
  writeFileSync(join(siteDir, sitemapFile), sitemapXml);
  log(`sitemap: ${sitemapFile} (${allLocs.length} URLs)`);
}

function readdirSafe(d) {
  try {
    return readdirSync(d);
  } catch {
    return [];
  }
}

// ── 4. robots.txt ─────────────────────────────────────────────────────────────
const sitemapUrl = (cfg.robots && cfg.robots.sitemapUrl) || absUrl("/" + sitemapFile);
const disallow = (cfg.robots && cfg.robots.disallow) || [];
const robots =
  "User-agent: *\nAllow: /\n" +
  disallow.map((d) => `Disallow: ${d}`).join("\n") +
  (disallow.length ? "\n" : "") +
  `\nSitemap: ${sitemapUrl}\n`;
if (CHECK) log(`robots: would write robots.txt (Sitemap: ${sitemapUrl})`);
else {
  writeFileSync(join(siteDir, "robots.txt"), robots);
  log(`robots: robots.txt → ${sitemapUrl}`);
}

// ── 5. footer hub links (idempotent, between markers) ────────────────────────
const START = "<!-- seo-publish:hubs:start -->";
const END = "<!-- seo-publish:hubs:end -->";
if (stageIntoSite && !args.has("--no-footer") && cfg.footer && cfg.footer.file) {
  const fPath = resolve(WORKSPACE, cfg.footer.file);
  if (!existsSync(fPath)) {
    log(`footer: skip (file not found: ${fPath})`);
  } else {
    const links = (cfg.footer.links || []).map((l) => `      <a href="${l.href}">${l.text}</a>`).join("\n");
    const label = cfg.footer.navLabel || "Resources";
    const block = `${START}\n    <nav aria-label="${label}">\n${links}\n    </nav>\n    ${END}`;
    let html = readFileSync(fPath, "utf8");
    let next;
    const between = new RegExp(`${START}[\\s\\S]*?${END}`);
    if (between.test(html)) {
      next = html.replace(between, block);
    } else {
      const anchor = cfg.footer.anchor || "</footer>";
      const i = html.indexOf(anchor);
      if (i === -1) {
        log(`footer: skip (anchor ${JSON.stringify(anchor)} not found)`);
        next = html;
      } else {
        next = html.slice(0, i) + block + "\n" + html.slice(i);
      }
    }
    if (next === html) log("footer: already current (no change)");
    else if (CHECK) log("footer: would inject hub links");
    else {
      writeFileSync(fPath, next);
      log("footer: hub links injected");
    }
  }
}

// ── 6. deploy ────────────────────────────────────────────────────────────────
if (!args.has("--no-deploy") && !CHECK && cfg.deploy && cfg.deploy.cmd) {
  log(`deploy: ${cfg.deploy.cmd}`);
  execSync(cfg.deploy.cmd, { cwd: WORKSPACE, stdio: "inherit" });
}

log(CHECK ? "--check OK (no writes)." : "done.");
log(`verify: curl -sS -o /dev/null -w '%{http_code}' ${baseUrl}/${sitemapFile}`);

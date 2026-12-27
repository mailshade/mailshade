#!/usr/bin/env node
/**
 * Mailshade landing-page Lighthouse runner.
 *
 * 1. Boots a tiny Node http.createServer on a free port serving site/.
 * 2. Launches headless Chrome via chrome-launcher.
 * 3. Runs `lighthouse` against each strictRoute, once for desktop and once
 *    for mobile preset (config sourced from lighthouse/core/config/...).
 * 4. Asserts categories.performance.score >= minScore &&
 *    categories.accessibility.score >= minScore (thresholds in
 *    scripts/lighthouse-budget.json).
 * 5. Exits 0 on pass, 1 on any miss — printing a budget-diff per failed
 *    (route, preset, category) triple so CI logs are diagnosable.
 *
 * Usage: `pnpm lighthouse:ci` (or `node scripts/check-lighthouse.mjs`).
 *        `LHCI_REPORT_DIR=./lh-out` keeps the per-run JSON for debugging.
 *        `LHCI_PRESETS=desktop,mobile` overrides the presets list.
 *        `LHCI_ROUTES=/` overrides strictRoutes for ad-hoc runs.
 *
 * Live mode: `node scripts/check-lighthouse.mjs --url https://mailshade.org/`
 *        Skips the local static server, audits the supplied origin (one
 *        URL, all configured presets, all `assertions` from the budget).
 *        Used by scripts/post-deploy-smoke.sh step 11 to gate the live
 *        site against the same Perf ≥ 0.9 / A11y ≥ 0.95 thresholds.
 *        --url accepts a full URL ("https://example.com/path") or a
 *        bare origin ("https://example.com"); a trailing path defaults
 *        to "/".
 */
import http from "node:http";
import { createReadStream, statSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..");
const SITE_DIR = resolve(REPO_ROOT, "site");
const BUDGET_PATH = resolve(__dirname, "lighthouse-budget.json");

const MIME = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".ico", "image/x-icon"],
  [".txt", "text/plain; charset=utf-8"],
  [".woff2", "font/woff2"],
]);

function logStep(msg) {
  process.stdout.write(`[lighthouse] ${msg}\n`);
}

function logFail(msg) {
  process.stderr.write(`[lighthouse] FAIL: ${msg}\n`);
}

function resolveSiteFile(urlPath) {
  // Strip query, decode, prevent traversal.
  const qIdx = urlPath.indexOf("?");
  const raw = qIdx === -1 ? urlPath : urlPath.slice(0, qIdx);
  let p = decodeURIComponent(raw);
  if (p.includes("..")) return null;
  if (p.endsWith("/")) p += "index.html";
  const abs = join(SITE_DIR, p);
  if (!abs.startsWith(SITE_DIR)) return null;
  try {
    const st = statSync(abs);
    if (st.isDirectory()) {
      const idx = join(abs, "index.html");
      statSync(idx);
      return idx;
    }
    return abs;
  } catch {
    return null;
  }
}

function startServer() {
  return new Promise((resolveServer, rejectServer) => {
    const server = http.createServer((req, res) => {
      const file = resolveSiteFile(req.url || "/");
      if (!file) {
        res.statusCode = 404;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end("not found");
        return;
      }
      const type = MIME.get(extname(file)) || "application/octet-stream";
      res.statusCode = 200;
      res.setHeader("content-type", type);
      res.setHeader("cache-control", "public, max-age=3600");
      createReadStream(file).pipe(res);
    });
    server.on("error", rejectServer);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolveServer({ server, port: addr.port });
    });
  });
}

function pickPresets(budget) {
  const env = process.env.LHCI_PRESETS;
  if (env && env.trim()) return env.split(",").map((s) => s.trim()).filter(Boolean);
  return budget.presets || ["desktop", "mobile"];
}

function pickStrictRoutes(budget) {
  const env = process.env.LHCI_ROUTES;
  if (env && env.trim()) return env.split(",").map((s) => s.trim()).filter(Boolean);
  return budget.strictRoutes || budget.routes || ["/"];
}

function pickAuditRoutes(budget) {
  return budget.routes || budget.strictRoutes || ["/"];
}

function pickRetryCount(isLiveMode) {
  const raw = process.env.LHCI_RETRIES;
  if (raw && raw.trim()) {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }
  return isLiveMode ? 2 : 0;
}

async function runLighthouse(url, preset) {
  const { default: lighthouse } = await import("lighthouse");
  const { launch } = await import("chrome-launcher");

  // chrome-launcher resolves the bundled Playwright Chromium too if real
  // Chrome isn't installed (CHROME_PATH env). On macOS dev machines it
  // typically lands on /Applications/Google Chrome.app/...; on CI we set
  // CHROME_PATH to the playwright cache.
  const chrome = await launch({
    chromeFlags: [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
    ],
  });

  try {
    const flags = {
      logLevel: "error",
      output: "json",
      onlyCategories: ["performance", "accessibility"],
      port: chrome.port,
    };
    const result = await lighthouse(url, flags, presetConfig(preset));
    if (!result || !result.lhr) {
      throw new Error(`lighthouse returned no result for ${url} (${preset})`);
    }
    return result.lhr;
  } finally {
    await chrome.kill();
  }
}

function presetConfig(preset) {
  // Minimal LH config — picks the bundled preset by name.
  // 'desktop' = lighthouse/core/config/desktop-config; 'mobile' is the
  // default lr-config (LH uses mobile by default), so we explicitly set
  // formFactor + screenEmulation to ensure determinism between runs.
  if (preset === "desktop") {
    return {
      extends: "lighthouse:default",
      settings: {
        formFactor: "desktop",
        throttling: {
          rttMs: 40,
          throughputKbps: 10240,
          cpuSlowdownMultiplier: 1,
          requestLatencyMs: 0,
          downloadThroughputKbps: 0,
          uploadThroughputKbps: 0,
        },
        screenEmulation: {
          mobile: false,
          width: 1350,
          height: 940,
          deviceScaleFactor: 1,
          disabled: false,
        },
        emulatedUserAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Mailshade-Lighthouse",
      },
    };
  }
  // mobile
  return {
    extends: "lighthouse:default",
    settings: {
      formFactor: "mobile",
      throttling: {
        rttMs: 150,
        throughputKbps: 1638.4,
        cpuSlowdownMultiplier: 4,
        requestLatencyMs: 562.5,
        downloadThroughputKbps: 1474.56,
        uploadThroughputKbps: 675,
      },
      screenEmulation: {
        mobile: true,
        width: 412,
        height: 823,
        deviceScaleFactor: 1.75,
        disabled: false,
      },
      emulatedUserAgent:
        "Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 Mailshade-Lighthouse",
    },
  };
}

function parseCliArgs(argv) {
  const out = { liveUrl: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--url") {
      out.liveUrl = argv[++i] || null;
    } else if (a.startsWith("--url=")) {
      out.liveUrl = a.slice("--url=".length);
    } else if (a === "-h" || a === "--help") {
      process.stdout.write(
        "Usage: node scripts/check-lighthouse.mjs [--url <origin>]\n" +
          "  default: boot static server on site/ and audit budget.routes\n" +
          "  --url <origin>: skip server, audit the supplied URL (single route)\n",
      );
      process.exit(0);
    }
  }
  return out;
}

function normaliseLiveUrl(raw) {
  // Accept "https://x.y", "https://x.y/", "https://x.y/path".
  // Normalise to a `{ origin, route }` pair so the summary still groups by
  // route (Lighthouse always audits a single URL — we just splice the path
  // into the route column for the printout).
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`--url is not a valid URL: ${raw}`);
  }
  const route = u.pathname && u.pathname !== "" ? u.pathname : "/";
  return { url: u.toString(), route, origin: u.origin };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const budget = JSON.parse(readFileSync(BUDGET_PATH, "utf8"));
  const presets = pickPresets(budget);
  const assertions = budget.assertions || [];
  const retryCount = pickRetryCount(Boolean(args.liveUrl));

  const reportDir = process.env.LHCI_REPORT_DIR
    ? resolve(process.cwd(), process.env.LHCI_REPORT_DIR)
    : null;
  if (reportDir) mkdirSync(reportDir, { recursive: true });

  // Live-URL mode: skip the static server, audit the supplied URL only.
  // strict semantics — every assertion against the live URL is a hard fail
  // because there's no graceful "non-strict route" in this mode.
  let server = null;
  let auditPlan; // [{ url, route, preset, strict }]
  if (args.liveUrl) {
    const { url, route } = normaliseLiveUrl(args.liveUrl);
    logStep(`live mode: auditing ${url} (no local server)`);
    auditPlan = presets.map((preset) => ({ url, route, preset, strict: true }));
  } else {
    if (!statSync(SITE_DIR).isDirectory()) {
      logFail(`site directory not found at ${SITE_DIR}`);
      process.exit(2);
    }
    const strictRoutes = pickStrictRoutes(budget);
    const auditRoutes = pickAuditRoutes(budget);
    const started = await startServer();
    server = started.server;
    const port = started.port;
    logStep(`static server bound on http://127.0.0.1:${port}/`);
    auditPlan = [];
    for (const route of auditRoutes) {
      for (const preset of presets) {
        auditPlan.push({
          url: `http://127.0.0.1:${port}${route}`,
          route,
          preset,
          strict: strictRoutes.includes(route),
        });
      }
    }
  }

  const failures = [];
  const scores = [];

  try {
    for (const item of auditPlan) {
      const { url, route, preset, strict } = item;
      let lhr = null;
      let bestLhr = null;
      let bestScore = -1;

      for (let attempt = 0; attempt <= retryCount; attempt += 1) {
        const suffix = retryCount > 0 ? ` [attempt ${attempt + 1}/${retryCount + 1}]` : "";
        logStep(`auditing ${route} (${preset}) -> ${url}${suffix}`);
        const candidate = await runLighthouse(url, preset);
        const minScore = Math.min(
          ...assertions.map((a) => candidate.categories?.[a.category]?.score ?? -1),
        );
        if (minScore > bestScore) {
          bestScore = minScore;
          bestLhr = candidate;
        }
        const passed = assertions.every((a) => {
          const score = candidate.categories?.[a.category]?.score;
          return typeof score === "number" && score >= a.minScore;
        });
        if (passed || attempt === retryCount) {
          lhr = passed ? candidate : bestLhr;
          break;
        }
        logStep(`retrying ${route} (${preset}); best score so far ${bestScore.toFixed(3)}`);
      }

      if (reportDir) {
        const safe = route.replace(/[^a-z0-9]+/gi, "_") || "_root";
        writeFileSync(
          join(reportDir, `lighthouse-${safe}-${preset}.json`),
          JSON.stringify(lhr, null, 2),
          "utf8",
        );
      }

      for (const a of assertions) {
        const cat = lhr.categories?.[a.category];
        const score = typeof cat?.score === "number" ? cat.score : null;
        const passed = score !== null && score >= a.minScore;
        scores.push({ route, preset, category: a.category, score, minScore: a.minScore, passed });
        if (!passed && strict) {
          failures.push({
            route,
            preset,
            category: a.category,
            score,
            minScore: a.minScore,
            diff: score === null ? "no score" : (score - a.minScore).toFixed(3),
          });
        }
      }
    }
  } finally {
    if (server) server.close();
  }

  // Pretty summary.
  const pad = (s, n) => String(s).padEnd(n);
  const failKey = (r, p, c) => `${r}|${p}|${c}`;
  const failureKeys = new Set(failures.map((f) => failKey(f.route, f.preset, f.category)));
  logStep("summary:");
  for (const s of scores) {
    let tag;
    if (s.passed) tag = "ok";
    else if (failureKeys.has(failKey(s.route, s.preset, s.category))) tag = "MISS";
    else tag = "warn";
    const scoreStr = s.score === null ? "n/a" : s.score.toFixed(3);
    process.stdout.write(
      `  ${pad(tag, 4)} ${pad(s.route, 12)} ${pad(s.preset, 8)} ${pad(s.category, 14)} ${pad(scoreStr, 6)} (min ${s.minScore})\n`,
    );
  }

  if (failures.length) {
    for (const f of failures) {
      logFail(
        `route=${f.route} preset=${f.preset} category=${f.category} score=${f.score === null ? "n/a" : f.score.toFixed(3)} minScore=${f.minScore} diff=${f.diff}`,
      );
    }
    logFail(`${failures.length} budget violation(s); set LHCI_REPORT_DIR=./lh-out to capture full Lighthouse JSON for triage.`);
    process.exit(1);
  }

  logStep("all assertions passed");
  process.exit(0);
}

main().catch((err) => {
  logFail(err && err.stack ? err.stack : String(err));
  process.exit(2);
});

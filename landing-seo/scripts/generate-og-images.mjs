#!/usr/bin/env node
// Generate per-slug Open Graph images at build time.
// Pipeline: JSX → satori → SVG → @resvg/resvg-js → PNG.
// Output: public/og/<kind>/<slug>.png (1200×630).
//
// Cached by hash(kind+slug+h1) in public/og/.cache.json — only changed pages
// are re-rendered.
//
// Sources:
//   - data/seo/<kind>/*.json — generated pages (read JSON directly).
//   - src/lib/<kind>-pages.ts — hand-written, parsed via regex (slug + h1).

import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const DATA_DIR = join(ROOT, "data", "seo");
const LIB_DIR = join(ROOT, "src", "lib");
const PUBLIC_OG = join(ROOT, "public", "og");
// Not a monorepo — deps resolve from this package's own node_modules.
const NODE_MODULES = join(ROOT, "node_modules");
const FONT_REGULAR = join(NODE_MODULES, "@expo-google-fonts", "inter", "400Regular", "Inter_400Regular.ttf");
const FONT_BOLD = join(NODE_MODULES, "@expo-google-fonts", "inter", "700Bold", "Inter_700Bold.ttf");
const FONT_EXTRABOLD = join(NODE_MODULES, "@expo-google-fonts", "inter", "800ExtraBold", "Inter_800ExtraBold.ttf");
const CACHE_PATH = join(PUBLIC_OG, ".cache.json");

const KINDS = ["compare", "guide", "platform"];

const KIND_BADGE = {
  compare: "MAILSHADE VS ALTERNATIVES",
  guide: "MAILSHADE GUIDE",
  platform: "MAILSHADE FOR <PLATFORM>",
};
// Mailshade brand-aligned gradients (accent green #4ad295, dark bg #0f1115).
const KIND_GRADIENT = {
  compare: ["#4ad295", "#30b87a"], // accent green → deeper green
  guide: ["#0d9488", "#4ad295"], // teal → accent green
  platform: ["#7c3aed", "#4ad295"], // violet → accent green
};

function el(type, props, ...children) {
  return { type, props: { ...props, children: children.flat() } };
}

function template({ kind, h1 }) {
  const [from, to] = KIND_GRADIENT[kind];
  const badge = kind === "platform"
    ? `MAILSHADE FOR ${h1.replace(/^mailshade for /i, "").toUpperCase()}`
    : KIND_BADGE[kind];

  return el(
    "div",
    {
      style: {
        width: 1200,
        height: 630,
        display: "flex",
        flexDirection: "column",
        background: `linear-gradient(135deg, ${from} 0%, ${to} 100%)`,
        padding: "70px 80px",
        fontFamily: "Inter",
        color: "white",
        position: "relative",
      },
    },
    el(
      "div",
      { style: { display: "flex", alignItems: "center", gap: 18 } },
      el(
        "div",
        {
          style: {
            width: 56,
            height: 56,
            borderRadius: 14,
            background: "rgba(0,0,0,0.25)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 30,
            fontWeight: 800,
            color: "white",
          },
        },
        "M",
      ),
      el(
        "div",
        { style: { fontSize: 32, fontWeight: 700, color: "white", display: "flex" } },
        "Mailshade",
      ),
    ),
    el("div", { style: { flex: 1, display: "flex" } }),
    el(
      "div",
      {
        style: {
          fontSize: h1.length > 60 ? 56 : h1.length > 40 ? 64 : 72,
          fontWeight: 800,
          lineHeight: 1.1,
          color: "white",
          marginBottom: 36,
          display: "flex",
          letterSpacing: "-0.02em",
        },
      },
      h1,
    ),
    el(
      "div",
      {
        style: {
          display: "flex",
          alignItems: "center",
          gap: 12,
          fontSize: 22,
          fontWeight: 600,
          letterSpacing: "0.05em",
          color: "rgba(255,255,255,0.92)",
          textTransform: "uppercase",
        },
      },
      el("div", {
        style: { width: 12, height: 12, borderRadius: 6, background: "white", display: "flex" },
      }),
      badge,
    ),
  );
}

async function loadGenerated(kind) {
  const dir = join(DATA_DIR, kind);
  if (!existsSync(dir)) return [];
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  const pages = [];
  for (const f of files) {
    const raw = JSON.parse(await readFile(join(dir, f), "utf8"));
    if (raw.hidden) continue;
    pages.push({ slug: raw.slug, h1: raw.h1, kind });
  }
  return pages;
}

async function loadHandWritten(kind) {
  const file = join(LIB_DIR, `${kind}-pages.ts`);
  if (!existsSync(file)) return [];
  const src = await readFile(file, "utf8");
  const pages = [];
  const slugRe = /^\s*slug:\s*['"]([a-z0-9-]+)['"]\s*,/gm;
  const h1Re = /^\s*h1:\s*['"]((?:\\.|[^'"\\])*)['"]\s*,/gm;
  let m;
  const slugMatches = [];
  while ((m = slugRe.exec(src)) !== null) slugMatches.push({ slug: m[1], pos: m.index });
  for (const { slug, pos } of slugMatches) {
    if (slug === "__placeholder") continue;
    h1Re.lastIndex = pos;
    const h1m = h1Re.exec(src);
    if (h1m) {
      const h1 = h1m[1].replace(/\\'/g, "'").replace(/\\"/g, '"');
      pages.push({ slug, h1, kind });
    }
  }
  return pages;
}

async function renderOne(page, fonts) {
  const svg = await satori(template(page), { width: 1200, height: 630, fonts });
  return new Resvg(svg, { fitTo: { mode: "width", value: 1200 } }).render().asPng();
}

function pageHash({ slug, h1, kind }) {
  return createHash("sha1").update(`${kind}|${slug}|${h1}`).digest("hex").slice(0, 16);
}

async function main() {
  const [regularTtf, boldTtf, extraBoldTtf] = await Promise.all([
    readFile(FONT_REGULAR),
    readFile(FONT_BOLD),
    readFile(FONT_EXTRABOLD),
  ]);
  const fonts = [
    { name: "Inter", data: regularTtf, weight: 400, style: "normal" },
    { name: "Inter", data: boldTtf, weight: 700, style: "normal" },
    { name: "Inter", data: extraBoldTtf, weight: 800, style: "normal" },
  ];

  const all = [];
  for (const kind of KINDS) {
    all.push(...(await loadHandWritten(kind)));
    all.push(...(await loadGenerated(kind)));
  }

  console.log(`[og] total pages: ${all.length}`);

  let cache = {};
  if (existsSync(CACHE_PATH)) {
    try {
      cache = JSON.parse(await readFile(CACHE_PATH, "utf8"));
    } catch {
      cache = {};
    }
  }

  for (const kind of KINDS) {
    await mkdir(join(PUBLIC_OG, kind), { recursive: true });
  }

  let rendered = 0;
  let skipped = 0;
  const newCache = {};

  for (const page of all) {
    const key = `${page.kind}/${page.slug}`;
    const hash = pageHash(page);
    const outPath = join(PUBLIC_OG, page.kind, `${page.slug}.png`);
    newCache[key] = hash;

    if (cache[key] === hash && existsSync(outPath)) {
      skipped++;
      continue;
    }

    try {
      const png = await renderOne(page, fonts);
      await writeFile(outPath, png);
      rendered++;
    } catch (e) {
      console.error(`[og] FAIL ${key}: ${e.message}`);
    }
  }

  await writeFile(CACHE_PATH, JSON.stringify(newCache, null, 2));
  console.log(`[og] rendered: ${rendered}, skipped (cached): ${skipped}, total: ${all.length}`);
}

main().catch((e) => {
  console.error("[og] FATAL:", e);
  process.exit(1);
});

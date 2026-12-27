#!/usr/bin/env node
// Generate site/changelog/index.html from CHANGELOG.md.
//
// Pure node, no markdown dependency. The CHANGELOG.md format is constrained
// by scripts/build-changelog.mjs so a tiny regex pass is enough:
//
//   ^# Changelog                 -> drop (intro)
//   ^## \[v(.+)\] - (YYYY-MM-DD)  -> version block boundary
//   ^### (.+)                    -> subtype heading inside a version
//   ^- (.+)                      -> bullet inside the current section
//   blank lines                  -> close the current bullet list
//
// Anything else (prose paragraphs between the # Changelog header and the
// first ## block, or the prose line that lives between a ## heading and
// the first ### subtype) is rendered as a plain paragraph attached to
// the current version block.
//
// Output is wrapped in a layout mirroring site/index.html: same <head>
// (favicon, OG tags, viewport, theme-color) plus site/assets/style.css
// and site/assets/changelog.css. nginx serves /changelog/ via the
// existing index.html + autoindex-off setup; no nginx changes required.
//
// Usage:
//   node scripts/build-changelog-html.mjs              # write site/changelog/index.html
//   node scripts/build-changelog-html.mjs --stdout     # print to stdout (dry-run)

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');
const CHANGELOG_PATH = resolve(ROOT, 'CHANGELOG.md');
const OUT_PATH = resolve(ROOT, 'site/changelog/index.html');

function parseArgs(argv) {
  const out = { stdout: false };
  for (const a of argv.slice(2)) {
    if (a === '--stdout' || a === '-') out.stdout = true;
    else if (a === '-h' || a === '--help') {
      process.stdout.write(
        'Usage: node scripts/build-changelog-html.mjs [--stdout]\n' +
          '  Default writes site/changelog/index.html from CHANGELOG.md.\n' +
          '  --stdout prints the rendered HTML to stdout instead.\n',
      );
      process.exit(0);
    } else {
      console.error(`build-changelog-html: unknown arg "${a}"`);
      process.exit(2);
    }
  }
  return out;
}

// HTML-escape: minimal but covers the four chars that can land inside our
// CHANGELOG.md bullets (subjects sometimes contain `<` from version
// notation, `&` from "&mdash;", and quotes from commit messages).
const ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ESCAPE[c]);
}

// Render *bold* and **bold** + `code` + simple link [text](url). Conservative
// pass; we own the input format so we don't need a full markdown parser.
function renderInline(s) {
  let out = esc(s);
  // [text](url) — keep this BEFORE bold/code so the URL escapes survive.
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, url) => {
    const safeUrl = url.replace(/"/g, '%22');
    return `<a href="${safeUrl}" rel="noopener">${text}</a>`;
  });
  // **bold** (greedy non-greedy)
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // `code`
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  return out;
}

function parseChangelog(src) {
  const lines = src.split('\n');
  const versions = []; // [{version, date, sections: [{name, bullets:[], prose:[]}], intro:[]}]
  let current = null;
  let currentSection = null;
  // We treat the top-level "# Changelog" intro as discardable; the page
  // gets its own intro copy in the layout shell.
  let inIntro = true;

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');

    const versionMatch = line.match(/^## \[v([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/);
    if (versionMatch) {
      inIntro = false;
      current = { version: versionMatch[1], date: versionMatch[2], sections: [], prelude: [] };
      currentSection = null;
      versions.push(current);
      continue;
    }

    if (!current) {
      // still in the intro paragraphs at the top of CHANGELOG.md — drop.
      continue;
    }

    const sectionMatch = line.match(/^### (.+)$/);
    if (sectionMatch) {
      currentSection = { name: sectionMatch[1], bullets: [] };
      current.sections.push(currentSection);
      continue;
    }

    const bulletMatch = line.match(/^- (.+)$/);
    if (bulletMatch) {
      if (!currentSection) {
        // Bullet before any ### — synthesise an "Other" section so we
        // don't lose content. (build-changelog.mjs never emits this
        // shape, but a hand-authored entry might.)
        currentSection = { name: 'Other', bullets: [] };
        current.sections.push(currentSection);
      }
      currentSection.bullets.push(bulletMatch[1]);
      continue;
    }

    if (line.trim() === '') continue;

    // Non-empty, non-bullet line inside a version block: prose paragraph
    // (e.g. the "Initial pre-launch snapshot" line under v0.1.0).
    if (!currentSection) {
      current.prelude.push(line);
    } else {
      // Prose lines after the first ### are unusual; render as continuation
      // text attached to the last bullet to preserve information.
      const last = currentSection.bullets[currentSection.bullets.length - 1];
      if (last !== undefined) {
        currentSection.bullets[currentSection.bullets.length - 1] = `${last} ${line.trim()}`;
      }
    }
  }
  void inIntro;
  return versions;
}

// HTML id constraint (html-validate's valid-id rule): letters, digits,
// dash, underscore only. Semver dots become dashes.
function versionId(version) {
  return `v-${version.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

function renderVersionBlock(v) {
  const id = versionId(v.version);
  const out = [];
  out.push(`<section class="changelog-version" aria-labelledby="${id}">`);
  out.push(
    `  <h2 id="${id}">v${esc(v.version)} <span class="changelog-date">— ${esc(v.date)}</span></h2>`,
  );
  for (const p of v.prelude) {
    out.push(`  <p>${renderInline(p)}</p>`);
  }
  for (const s of v.sections) {
    out.push(`  <h3>${esc(s.name)}</h3>`);
    out.push('  <ul>');
    for (const b of s.bullets) {
      out.push(`    <li>${renderInline(b)}</li>`);
    }
    out.push('  </ul>');
  }
  out.push('</section>');
  return out.join('\n');
}

function renderShell(body, latestVersion) {
  const title = latestVersion ? `Changelog — Mailshade ${latestVersion}` : 'Changelog — Mailshade';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="Mailshade release notes — version history, features, fixes and security updates.">
<meta name="theme-color" content="#0f1115">
<link rel="canonical" href="https://mailshade.org/changelog/">
<link rel="icon" type="image/png" sizes="128x128" href="/assets/icon-128.png">
<link rel="apple-touch-icon" sizes="180x180" href="/assets/apple-touch-icon.png">
<meta property="og:site_name" content="Mailshade">
<meta property="og:title" content="Mailshade changelog">
<meta property="og:description" content="Release notes and version history for the Mailshade email-tracker blocker.">
<meta property="og:type" content="article">
<meta property="og:url" content="https://mailshade.org/changelog/">
<meta property="og:image" content="https://mailshade.org/assets/icon-512.png">
<meta property="og:image:width" content="512">
<meta property="og:image:height" content="512">
<meta name="twitter:card" content="summary">
<meta name="twitter:image" content="https://mailshade.org/assets/icon-512.png">
<link rel="stylesheet" href="/assets/style.css">
<link rel="stylesheet" href="/assets/changelog.css">
</head>
<body>

<a class="skip-link" href="#main">Skip to content</a>

<header class="site-header">
  <div class="inner">
    <a class="logo" href="/" aria-label="Mailshade home">Mailshade</a>
    <nav aria-label="Primary">
      <a href="/">Home</a>
      <a href="/#pricing">Pricing</a>
      <a href="/changelog/" aria-current="page">Changelog</a>
      <a href="/source/">Source</a>
    </nav>
  </div>
</header>

<main id="main">
<article class="changelog">

<h1>Changelog</h1>
<p class="meta">Auto-generated from the <a href="/source/">versioned corresponding-source archive</a> on every deploy. Format follows <a href="https://keepachangelog.com/en/1.1.0/" rel="noopener">Keep a Changelog</a>; Mailshade adheres to <a href="https://semver.org/spec/v2.0.0.html" rel="noopener">Semantic Versioning</a>.</p>

${body}

</article>
</main>

<footer class="site-footer">
  <div class="inner">
    <div>© Mailshade — open-source, AGPL-3.0.</div>
    <nav aria-label="Footer">
      <a href="/privacy/">Privacy</a>
      <a href="/terms/">Terms</a>
      <a href="/refund/">Refund</a>
      <a href="/source/">Source</a>
    </nav>
  </div>
</footer>

</body>
</html>
`;
}

function main() {
  const args = parseArgs(process.argv);
  if (!existsSync(CHANGELOG_PATH)) {
    console.error(`build-changelog-html: ${CHANGELOG_PATH} not found`);
    process.exit(3);
  }
  const src = readFileSync(CHANGELOG_PATH, 'utf8');
  const versions = parseChangelog(src);
  if (versions.length === 0) {
    console.error('build-changelog-html: no version blocks found in CHANGELOG.md');
    process.exit(4);
  }
  const body = versions.map(renderVersionBlock).join('\n\n');
  const html = renderShell(body, `v${versions[0].version}`);

  if (args.stdout) {
    process.stdout.write(html);
    return;
  }

  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, html, 'utf8');
  console.log(
    `build-changelog-html: wrote ${OUT_PATH} (${versions.length} version block${versions.length === 1 ? '' : 's'}, latest v${versions[0].version})`,
  );
}

main();

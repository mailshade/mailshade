// Flat config for ESLint v9. Mirrors the rules previously held in
// .eslintrc.cjs so behaviour is unchanged; this file only exists to
// satisfy ESLint v9's requirement that configuration ship as a flat
// config (legacy `.eslintrc.*` is no longer auto-discovered).

import js from '@eslint/js';
import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import reactPlugin from 'eslint-plugin-react';
import reactHooksPlugin from 'eslint-plugin-react-hooks';
import prettierConfig from 'eslint-config-prettier';

export default [
  {
    // landing-seo/ is a separate pnpm workspace (its own Next app + tooling) and
    // site/ is the hand-written static marketing site plus generated _next assets;
    // neither should be governed by the extension's eslint rules (browser globals,
    // i18n-strict react/jsx-no-literals). They are linted/checked by their own builds.
    ignores: [
      '.output/**',
      '.wxt/**',
      '**/dist/**',
      'node_modules/**',
      '**/*.config.{js,ts,mjs,cjs}',
      'landing-seo/**',
      'site/**',
      // Content-addressed holdout runners vendor their exact Playwright runtime.
      // Third-party bytes and pre-seal research inputs are verified by the
      // holdout manifest/self-tests, not by the extension's source linter.
      'benchmarks/**/vendor/**',
      'benchmarks/**/.research/**',
      // This finalized holdout is byte-locked by SEALED-MANIFEST.json and has
      // its own strict schema, syntax, runtime, and 843-check verification.
      // Linting it here would require changing the already published seal.
      'benchmarks/email-tracker-blockers/holdout/2026-08-16-v2.2/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
      globals: {
        // browser
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        location: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        queueMicrotask: 'readonly',
        Promise: 'readonly',
        Map: 'readonly',
        Set: 'readonly',
        Symbol: 'readonly',
        Proxy: 'readonly',
        Reflect: 'readonly',
        JSON: 'readonly',
        Math: 'readonly',
        Date: 'readonly',
        Error: 'readonly',
        TypeError: 'readonly',
        RangeError: 'readonly',
        Object: 'readonly',
        Array: 'readonly',
        String: 'readonly',
        Number: 'readonly',
        Boolean: 'readonly',
        RegExp: 'readonly',
        Intl: 'readonly',
        TextDecoder: 'readonly',
        TextEncoder: 'readonly',
        atob: 'readonly',
        btoa: 'readonly',
        crypto: 'readonly',
        structuredClone: 'readonly',
        // webextensions
        chrome: 'readonly',
        browser: 'readonly',
        // node
        process: 'readonly',
        Buffer: 'readonly',
        globalThis: 'readonly',
        global: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        module: 'readonly',
        require: 'readonly',
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
      react: reactPlugin,
      'react-hooks': reactHooksPlugin,
    },
    settings: { react: { version: 'detect' } },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      ...reactPlugin.configs.recommended.rules,
      ...reactPlugin.configs['jsx-runtime'].rules,
      ...reactHooksPlugin.configs.recommended.rules,
      ...prettierConfig.rules,
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
      'react/prop-types': 'off',
      'no-console': ['warn', { allow: ['warn', 'error', 'info'] }],
      // Disable base no-unused-vars in favor of the TS-aware variant above.
      'no-unused-vars': 'off',
      // TypeScript's own checker resolves identifiers; ESLint's no-undef
      // cannot see TS types (HTMLElement, etc.) or WXT auto-imports
      // (defineBackground). typescript-eslint recommends turning it off.
      'no-undef': 'off',
      // Permit defensive over-escaping inside regex character classes —
      // some engines treat `\[` differently and we want byte-identical
      // behaviour across V8/JSC/Gecko.
      'no-useless-escape': 'off',
      // i18n guard — no hardcoded user-visible text children in JSX. UI strings
      // go through useT(). We only police text *children* (the actual visible
      // copy); HTML attributes like `type="button"`, `className="…"`, or aria
      // labels are out of scope here (they're either layout/semantic or driven
      // through useT() at the call site). Pure decorative icon glyphs are
      // allowlisted so we don't have to wrap them with t() each time.
      'react/jsx-no-literals': [
        'error',
        {
          noStrings: false,
          ignoreProps: true,
          noAttributeStrings: false,
          allowedStrings: [
            '—',
            '·',
            '✓',
            '✕',
            '→',
            '←',
            '↑',
            '↓',
            '↻',
            '⚙',
            '⌘',
            '⌥',
            '⇧',
            '•',
            '●',
          ],
        },
      ],
    },
  },
  {
    // Test files are not user-visible — they intentionally render JSX
    // fixtures with literal English strings (button labels, dummy
    // content) to exercise components. Disabling jsx-no-literals here
    // keeps the i18n gate strict on real UI without forcing every test
    // string through useT().
    files: ['**/__tests__/**/*.{ts,tsx}', '**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'react/jsx-no-literals': 'off',
    },
  },
  {
    // Node CLI scripts under scripts/ and docs/metrics/ — provide Node +
    // minimal Web globals.
    // ESLint v9 flat config silently ignores the legacy `--ext .ts,.tsx`
    // CLI flag, so these .mjs files were being linted under
    // js.configs.recommended with no globals defined, producing 64 spurious
    // `no-undef` errors. See .dev-profile/common-issues/eslint-9-vitest-toolchain.md
    // (section "ESLint v9 silently ignores `--ext`") for the playbook.
    files: [
      'scripts/**/*.{mjs,js}',
      'docs/metrics/**/*.{mjs,js}',
      'benchmarks/email-tracker-blockers/**/*.{mjs,js}',
      'setup-drivers/**/*.{mjs,js}',
    ],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        // node
        process: 'readonly',
        Buffer: 'readonly',
        console: 'readonly',
        globalThis: 'readonly',
        global: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        module: 'readonly',
        require: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        queueMicrotask: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        TextDecoder: 'readonly',
        TextEncoder: 'readonly',
        structuredClone: 'readonly',
        fetch: 'readonly',
        AbortSignal: 'readonly',
        WebSocket: 'readonly',
        // Web globals available inside Playwright `page.evaluate` /
        // `addInitScript` callbacks. Their source lives in these Node
        // scripts but executes in a browser page context at runtime.
        window: 'readonly',
        document: 'readonly',
        indexedDB: 'readonly',
        chrome: 'readonly',
      },
    },
    linterOptions: {
      // Pre-existing `// eslint-disable-next-line no-console` comments in
      // qa-matrix-checklist.mjs become unused now that this block disables
      // no-console for CLI scripts. Silence the unused-directive warning
      // rather than asking a forbidden-paths scripts/** edit to remove
      // them — the directives are harmless and removing them is out of
      // scope for this lint-config fix.
      reportUnusedDisableDirectives: 'off',
    },
    rules: {
      // CLI scripts emit progress with console.log by design.
      'no-console': 'off',
      // Match the TS block's tolerance: ignore underscore-prefixed args
      // and unused catch-clause variables (e.g. `catch (e) { /* best-effort */ }`).
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      // Older phase1-w2 scripts (check-bundle-size, check-i18n, check-rules,
      // install-git-hooks) carry defensive `/* global console, process */`
      // comments that now collide with the globals declared in this block.
      // The redeclare is a no-op; suppress the rule rather than ask a
      // forbidden-paths scripts/** edit to strip the comments.
      'no-redeclare': 'off',
      // Sealed benchmark runners contain best-effort browser cleanup and
      // byte-stable regular expressions. Configure their execution context
      // here so immutable holdout files do not need lint-only edits after
      // their content-addressed manifest has been published.
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-regex-spaces': 'off',
    },
  },
];

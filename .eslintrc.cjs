/** @type {import('eslint').Linter.Config} */
module.exports = {
  root: true,
  env: {
    browser: true,
    es2022: true,
    webextensions: true,
    node: true,
  },
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
  },
  plugins: ['@typescript-eslint', 'react', 'react-hooks'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'plugin:react/recommended',
    'plugin:react/jsx-runtime',
    'plugin:react-hooks/recommended',
    'prettier',
  ],
  settings: {
    react: { version: 'detect' },
  },
  rules: {
    '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    '@typescript-eslint/no-explicit-any': 'warn',
    'react/prop-types': 'off',
    'no-console': ['warn', { allow: ['warn', 'error', 'info'] }],
    // i18n guard — никаких hardcoded JSX strings.
    // Все UI-строки идут через useT() из src/utils/i18n.ts.
    // См. EXTENSIONS_PLAYBOOK.md §7 и docs/07-roadmap-4weeks.md День 2.
    'react/jsx-no-literals': [
      'warn',
      {
        noStrings: true,
        ignoreProps: false,
        noAttributeStrings: false,
        allowedStrings: ['—', '·', '✓', '✕', '→', '←', '↑', '↓', '↻', '⚙', '⌘', '⌥', '⇧', '•'],
      },
    ],
  },
  ignorePatterns: ['.output', '.wxt', 'dist', 'node_modules', '*.config.{js,ts}'],
};

/**
 * Theme-token contracts that are easy to regress without a real CSS engine.
 * The contrast checks exercise the exact colours shipped in global.css,
 * including the 10% semantic tint used by toast surfaces.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import tailwindConfig from '../../../tailwind.config';

type Rgb = readonly [number, number, number];

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const GLOBAL_CSS = readFileSync(join(ROOT, 'src/ui/styles/global.css'), 'utf8');

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = GLOBAL_CSS.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!match?.[1]) throw new Error(`Missing CSS rule: ${selector}`);
  return match[1];
}

function rgbToken(body: string, name: string): Rgb {
  const match = body.match(new RegExp(`--${name}-rgb:\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)`));
  if (!match) throw new Error(`Missing RGB token: --${name}-rgb`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function hexToken(body: string, name: string): Rgb {
  const match = body.match(new RegExp(`--${name}:\\s*#([0-9a-fA-F]{6})`));
  if (!match?.[1]) throw new Error(`Missing hex token: --${name}`);
  return [0, 2, 4].map((index) => Number.parseInt(match[1]!.slice(index, index + 2), 16)) as [
    number,
    number,
    number,
  ];
}

function blend(foreground: Rgb, background: Rgb, alpha: number): Rgb {
  return foreground.map((channel, index) =>
    Math.round(channel * alpha + background[index]! * (1 - alpha)),
  ) as [number, number, number];
}

function luminance(rgb: Rgb): number {
  const channels = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function contrast(first: Rgb, second: Rgb): number {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
}

function sourceTsxFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : sourceTsxFiles(path);
    }
    return entry.isFile() && entry.name.endsWith('.tsx') ? [path] : [];
  });
}

describe('theme style contracts', () => {
  const themes = [
    { name: 'light', body: ruleBody(':root') },
    { name: 'dark', body: ruleBody(":root[data-theme='dark']") },
  ];

  it.each(themes)('$name toast text and dismiss controls meet WCAG AA', ({ body }) => {
    const base = hexToken(body, 'bg-elevated');
    const dismiss = hexToken(body, 'text-secondary');

    expect(contrast(hexToken(body, 'text-primary'), base)).toBeGreaterThanOrEqual(4.5);
    for (const token of ['danger', 'success', 'warn']) {
      const foreground = rgbToken(body, token);
      const tintedSurface = blend(foreground, base, 0.1);
      expect(contrast(foreground, tintedSurface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dismiss, tintedSurface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(themes)('$name accent surfaces use their readable foreground token', ({ body }) => {
    const foreground = hexToken(body, 'text-on-accent');
    expect(contrast(foreground, hexToken(body, 'accent'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(foreground, hexToken(body, 'accent-hover'))).toBeGreaterThanOrEqual(4.5);
  });

  it('maps semantic alpha colours and the all-clear surface into Tailwind', () => {
    const colors = tailwindConfig.theme.extend.colors as Record<string, unknown>;
    expect(colors.danger).toBe('rgb(var(--danger-rgb) / <alpha-value>)');
    expect(colors.success).toBe('rgb(var(--success-rgb) / <alpha-value>)');
    expect(colors.warn).toBe('rgb(var(--warn-rgb) / <alpha-value>)');
    expect((colors.bg as Record<string, string>)['empty-good']).toBe('var(--bg-empty-good)');

    expect(GLOBAL_CSS.match(/--danger:\s*rgb\(var\(--danger-rgb\)\)/g)).toHaveLength(3);
    expect(GLOBAL_CSS.match(/--success:\s*rgb\(var\(--success-rgb\)\)/g)).toHaveLength(3);
    expect(GLOBAL_CSS.match(/--warn:\s*rgb\(var\(--warn-rgb\)\)/g)).toHaveLength(3);
  });

  it('keeps white text only on the independently accessible destructive rose CTA', () => {
    const uses = sourceTsxFiles(join(ROOT, 'src')).flatMap((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => line.includes('text-white')),
    );

    expect(uses).toHaveLength(1);
    expect(uses[0]).toContain('bg-rose-600');
    expect(uses[0]).not.toContain('bg-accent');
  });

  it('honours OS reduced-motion and keeps the constrained popup scrollable', () => {
    expect(GLOBAL_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(GLOBAL_CSS).toMatch(/\.popup-root\s*\{[^}]*max-height:\s*540px;/s);
    expect(GLOBAL_CSS).toMatch(/\.popup-root\s*\{[^}]*overflow-y:\s*auto;/s);
    expect(GLOBAL_CSS).toMatch(/\.popup-root\s*\{[^}]*overscroll-behavior:\s*contain;/s);
  });
});

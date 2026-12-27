import { describe, expect, it } from 'vitest';

import pixelRules from '../../public/rules/pixels.json';
import vendors from '../../public/trackers/vendors.json';
import trackerCatalog from './fixtures/tracker-rules.v2.json';
import { buildDynamicPixelRules } from '../blockEngine';
import { isTrackerRedirect, PATTERNS, unwrapUrl } from '../linkUnwrapper';
import { DEFAULT_SETTINGS } from '../settings';

import {
  LINK_BENIGN_NEGATIVES,
  PIXEL_BENIGN_NEGATIVES,
  PIXEL_SOURCE_DERIVED_POSITIVES,
} from './fixtures/tracker-quality-corpus';

interface PixelRuleFixture {
  readonly id: number;
  readonly condition: {
    readonly urlFilter: string;
    readonly isUrlFilterCaseSensitive: boolean;
  };
}

interface VendorFixture {
  readonly domain: string;
  readonly pathPrefix?: string;
  readonly pathBoundary?: boolean;
  readonly vendor: string;
}

const RULES = pixelRules as readonly PixelRuleFixture[];
const VENDORS = vendors as readonly VendorFixture[];

/**
 * Matcher for the deliberately small DNR subset used by pixels.json:
 * domain-anchored host filters with an optional literal path prefix.
 * Keeping the grammar narrow makes unexpected broad/wildcard changes fail the
 * quality gate instead of silently changing its interpretation.
 */
function matchesPixelFilter(filter: string, input: string): boolean {
  const match = filter.match(/^\|\|([a-z0-9.-]+)(.*)$/i);
  if (!match) throw new Error(`unsupported pixel urlFilter in quality gate: ${filter}`);

  const [, ruleHost = '', rawSuffix = ''] = match;
  const url = new URL(input);
  const host = url.hostname.toLowerCase();
  if (host !== ruleHost && !host.endsWith(`.${ruleHost}`)) return false;
  if (rawSuffix === '^') return true;
  const boundary = rawSuffix.endsWith('^');
  const suffix = boundary ? rawSuffix.slice(0, -1) : rawSuffix;
  if (!suffix.startsWith('/')) {
    throw new Error(`unsupported pixel urlFilter in quality gate: ${filter}`);
  }
  const path = `${url.pathname}${url.search}`;
  if (!path.startsWith(suffix)) return false;
  if (!boundary) return true;
  const next = path.charAt(suffix.length);
  return next === '' || /[^A-Za-z0-9_.%-]/.test(next);
}

function matchingRuleIds(url: string): number[] {
  return RULES.filter((rule) => matchesPixelFilter(rule.condition.urlFilter, url)).map(
    (rule) => rule.id,
  );
}

function lookupFixtureVendor(url: string): string | undefined {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const path = `${parsed.pathname}${parsed.search}`;
  return VENDORS.filter(
    (entry) => host === entry.domain || host.endsWith(`.${entry.domain.toLowerCase()}`),
  )
    .sort((a, b) => (b.pathPrefix?.length ?? 0) - (a.pathPrefix?.length ?? 0))
    .find((entry) => {
      if (!entry.pathPrefix) return true;
      if (!path.startsWith(entry.pathPrefix)) return false;
      if (!entry.pathBoundary) return true;
      const next = path.charAt(entry.pathPrefix.length);
      return next === '' || /[^A-Za-z0-9_.%-]/.test(next);
    })?.vendor;
}

describe('pixel-rule precision/recall corpus', () => {
  it('keeps every externally sourced synthetic probe covered by its DNR rule', () => {
    for (const sample of PIXEL_SOURCE_DERIVED_POSITIVES) {
      expect(matchingRuleIds(sample.url), `missed sourced probe: ${sample.id}`).toContain(
        sample.ruleId,
      );
    }
  });

  it('does not block benign images on audited multipurpose hosts', () => {
    for (const sample of PIXEL_BENIGN_NEGATIVES) {
      expect(matchingRuleIds(sample.url), `false positive: ${sample.id}`).toEqual([]);
    }
  });

  it('attributes source-derived probes only when a precise vendor mapping exists', () => {
    for (const sample of PIXEL_SOURCE_DERIVED_POSITIVES) {
      if (!sample.vendor) continue;
      expect(lookupFixtureVendor(sample.url), `missing vendor: ${sample.id}`).toBe(sample.vendor);
    }
  });

  it('does not classify benign multipurpose-host images as known vendors', () => {
    for (const sample of PIXEL_BENIGN_NEGATIVES) {
      expect(
        lookupFixtureVendor(sample.url),
        `false vendor attribution: ${sample.id}`,
      ).toBeUndefined();
    }
  });

  it('covers the exact published HubSpot Sidekick host without widening its route or host', () => {
    const publishedEndpoint = 'https://t.sidekickopen69.com/e1t/o/5/benchmark-recipient-token';
    const rule = trackerCatalog.rules.find(
      (item) => item.host === 't.sidekickopen69.com' && item.pathPrefix === '/e1t/o/5/',
    );

    expect(rule, 'missing exact HubSpot Sidekick rule').toBeDefined();
    expect(matchingRuleIds(publishedEndpoint)).toEqual([rule?.id]);
    expect(lookupFixtureVendor(publishedEndpoint)).toBe('HubSpot Sales');
    expect(matchingRuleIds('https://t.sidekickopen69.com/e1t/o/50/logo.png')).toEqual([]);
    expect(matchingRuleIds('https://t.sidekickopen69.com/E1T/O/5/logo.png')).toEqual([]);
    expect(
      matchingRuleIds(
        'https://t.sidekickopen69.com.evil.example/e1t/o/5/benchmark-recipient-token',
      ),
    ).toEqual([]);
  });

  it('audits every packaged rule through the supported deterministic matcher', () => {
    expect(RULES).toHaveLength(trackerCatalog.rules.length);
    for (const rule of RULES) {
      expect(() =>
        matchesPixelFilter(rule.condition.urlFilter, 'https://example.test/pixel.gif'),
      ).not.toThrow();
      expect(rule.condition.isUrlFilterCaseSensitive).toBe(true);
    }
  });

  it('has a sourced positive for every packaged rule', () => {
    for (const rule of RULES) {
      const samples = PIXEL_SOURCE_DERIVED_POSITIVES.filter((sample) => sample.ruleId === rule.id);
      expect(samples, `rule ${rule.id} has no positive`).toHaveLength(1);
      expect(samples[0]?.sources?.length, `rule ${rule.id} has no provenance`).toBeGreaterThan(0);
    }
  });

  it('allows whole-host blocking only for reviewed dedicated tracker infrastructure', () => {
    for (const item of trackerCatalog.rules) {
      if (item.pathPrefix) continue;
      expect(item.dedicatedTrackerHost, `broad multipurpose rule: ${item.urlFilter}`).toBe(true);
    }
  });

  it('preserves all audited filters when blockEngine scopes them to Gmail', () => {
    const dynamic = buildDynamicPixelRules(
      pixelRules as unknown as Parameters<typeof buildDynamicPixelRules>[0],
      {
        ...DEFAULT_SETTINGS,
        clients: { ...DEFAULT_SETTINGS.clients, gmail: true },
      },
    );

    const direct = dynamic.filter((rule) => rule.condition.urlFilter);
    const gmailProxy = dynamic.filter((rule) => rule.condition.regexFilter);

    expect(dynamic).toHaveLength(RULES.length * 2);
    expect(direct.map((rule) => rule.condition.urlFilter)).toEqual(
      RULES.map((rule) => rule.condition.urlFilter),
    );
    expect(
      dynamic.every((rule) => rule.condition.initiatorDomains.join() === 'mail.google.com'),
    ).toBe(true);
    expect(dynamic.every((rule) => rule.condition.isUrlFilterCaseSensitive === true)).toBe(true);

    expect(gmailProxy).toHaveLength(RULES.length);
    for (const sample of PIXEL_SOURCE_DERIVED_POSITIVES) {
      const rule = gmailProxy.find((candidate) => candidate.id === 15_000 + sample.ruleId!);
      expect(rule, `missing Gmail proxy rule: ${sample.id}`).toBeDefined();
      const proxyUrl = `https://ci5.googleusercontent.com/proxy/cache=s0-d-e1-ft#${sample.url}`;
      expect(
        new RegExp(rule?.condition.regexFilter ?? '').test(proxyUrl),
        `Gmail proxy miss: ${sample.id}`,
      ).toBe(true);
    }

    for (const sample of PIXEL_BENIGN_NEGATIVES) {
      const proxyUrl = `https://ci5.googleusercontent.com/proxy/cache=s0-d-e1-ft#${sample.url}`;
      expect(
        gmailProxy.some((rule) => new RegExp(rule.condition.regexFilter ?? '').test(proxyUrl)),
        `Gmail proxy false positive: ${sample.id}`,
      ).toBe(false);
    }
  });

  it('covers every imported Apache-2.0 Trocker rule in the provenance gate', () => {
    const imported = trackerCatalog.rules.filter((rule) =>
      rule.sources.includes('trocker-apache-2.0'),
    );
    expect(imported.length).toBeGreaterThan(50);
    for (const rule of imported) {
      expect(
        PIXEL_SOURCE_DERIVED_POSITIVES.some(
          (sample) => sample.ruleId === rule.id && sample.sources?.includes('trocker-apache-2.0'),
        ),
      ).toBe(true);
    }
  });
});

describe('link-recognition precision corpus', () => {
  it('does not treat generic shorteners or AMP viewer URLs as email trackers', () => {
    for (const sample of LINK_BENIGN_NEGATIVES) {
      expect(isTrackerRedirect(sample.url), `false link classification: ${sample.id}`).toBe(false);
    }
  });

  it('does not reintroduce generic redirectors as vendor tracker patterns', () => {
    const ids = new Set(PATTERNS.map((pattern) => pattern.id));
    expect(ids).not.toContain('t-co');
    expect(ids).not.toContain('bitly');
    expect(ids).not.toContain('tinyurl');
    expect(ids).not.toContain('rebrandly');
    expect(ids).not.toContain('google-amp');
  });

  it('keeps MailerSend recognition inside the documented one-token route shape', () => {
    expect(
      isTrackerRedirect('https://unique-subdomain.click.mailersend.net/unique-id-for-unique-link'),
    ).toBe(true);
    expect(
      isTrackerRedirect(
        'https://unique-subdomain.click.mailersend.net/holdout/benign-direct-article',
      ),
    ).toBe(false);
    expect(isTrackerRedirect('https://unique-subdomain.click.mailersend.net/pricing')).toBe(false);
    expect(
      isTrackerRedirect(
        'https://unique-subdomain.click.mailersend.net.evil.example/unique-id-for-unique-link',
      ),
    ).toBe(false);
    expect(
      isTrackerRedirect('https://unique-subdomain.click.mailersend.net./Unique-ID-for-Unique-Link'),
    ).toBe(true);

    const credentialWrapper =
      'https://alice:secret@unique-subdomain.click.mailersend.net/unique-id-for-unique-link';
    expect(isTrackerRedirect(credentialWrapper)).toBe(true);
    expect(unwrapUrl(credentialWrapper)).toMatchObject({
      original: credentialWrapper,
      real: credentialWrapper,
      vendor: 'MailerSend',
      pattern: 'mailersend-click',
      mode: 'pass-through',
      recognition: 'known',
    });
  });

  it('keeps SparkPost /q/ blocking path- and case-scoped', () => {
    const rule = trackerCatalog.rules.find(
      (item) => item.host === 'spgo.io' && item.pathPrefix === '/q/',
    );

    expect(rule?.id).toBe(87);
    expect(matchingRuleIds('https://spgo.io/q/opaque-token')).toEqual([87]);
    expect(matchingRuleIds('https://eu.spgo.io/q/opaque-token')).toEqual([87]);
    expect(matchingRuleIds('https://spgo.io/assets/product-regression-brand.svg')).toEqual([]);
    expect(matchingRuleIds('https://spgo.io/Q/opaque-token')).toEqual([]);
    expect(matchingRuleIds('https://spgo.io/q-sibling/opaque-token')).toEqual([]);
    expect(matchingRuleIds('https://spgo.io.evil.example/q/opaque-token')).toEqual([]);
  });
});

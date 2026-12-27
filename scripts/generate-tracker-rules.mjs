#!/usr/bin/env node
/* global console, process */
/**
 * Generate the packaged pixel rules, path-aware vendor map and auditable
 * quality catalog from one provenance-bearing source of truth.
 *
 * The catalog deliberately prefers a smaller precise rule over a broad
 * corporate-domain block. `dedicatedTrackerHost` is required before a whole
 * host may be blocked; every multipurpose host needs a literal path prefix and
 * a same-host benign control.
 */

import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { writeFileSync } from 'node:fs';

export const REVIEWED_AT = '2026-08-16';

export const SOURCE_DEFINITIONS = Object.freeze({
  'trocker-apache-2.0': {
    label: 'Trocker 3.4.1 open-tracker list',
    url: 'https://github.com/trockerapp/trocker/blob/c68d9f56f22155aaf4bf5b3114f8f23aca50d994/chrome/lists.js',
    revision: 'c68d9f56f22155aaf4bf5b3114f8f23aca50d994',
    license: 'Apache-2.0',
  },
  'easyprivacy-email-trackers': {
    label: 'EasyPrivacy email-tracker list',
    url: 'https://github.com/easylist/easylist/blob/02ddf9f47b8df5873ad3680d7f7fa5bd71f95446/easyprivacy/easyprivacy_general_emailtrackers.txt',
    revision: '02ddf9f47b8df5873ad3680d7f7fa5bd71f95446',
    license: 'CC-BY-SA-3.0-or-later',
  },
  'disconnect-services': {
    label: 'Disconnect Tracking Protection services',
    url: 'https://github.com/disconnectme/disconnect-tracking-protection/blob/22c7d6166b6e30f7629ee1b49386855bb9b64a50/services.json',
    revision: '22c7d6166b6e30f7629ee1b49386855bb9b64a50',
    license: 'source-list attribution only; no list data bundled',
  },
  'hubspot-support-docs': {
    label: 'HubSpot Sales tracking-pixel troubleshooting example',
    url: 'https://knowledge.hubspot.com/connected-email/troubleshooting-the-hubspot-sales-chrome-extension',
    revision: REVIEWED_AT,
    license: 'documentation citation',
  },
  'gmass-tracking-pixel-docs': {
    label: 'GMass tracking-pixel endpoint example',
    url: 'https://www.gmass.co/blog/tracking-pixel-blockers/',
    revision: REVIEWED_AT,
    license: 'documentation citation',
  },
  'customer-io-docs': {
    label: 'Customer.io default tracking hosts',
    url: 'https://docs.customer.io/messaging/channels/email/deliverability/link-tracking-custom-domain/',
    revision: REVIEWED_AT,
    license: 'documentation citation',
  },
  'sparkpost-tracking-domain-docs': {
    label: 'SparkPost engagement-tracking domains',
    url: 'https://developers.sparkpost.com/api/tracking-domains/',
    revision: REVIEWED_AT,
    license: 'documentation citation',
  },
  'sparkpost-open-path-docs': {
    label: 'SparkPost firsthand open-path log example',
    url: 'https://support.sparkpost.com/docs/tech-resources/deep-links-self-serve',
    revision: REVIEWED_AT,
    license: 'documentation citation',
  },
});

const SIDEKICK_HOSTS = [
  'track.getsidekick.com',
  't.sigopn01.com',
  't.sigopn02.com',
  't.sigopn04.com',
  't.sigopn05.com',
  't.senaluno.com',
  't.senaldos.com',
  't.senaltres.com',
  't.senalquatro.com',
  't.senalcinco.com',
  't.signauxun.com',
  't.signauxdeux.com',
  't.signauxtrois.com',
  't.signauxquatre.com',
  't.signauxcinq.com',
  't.signauxsix.com',
  't.signauxsept.com',
  't.signauxhuit.com',
  't.signauxneuf.com',
  't.signauxdix.com',
  't.signaleuna.com',
  't.signaledue.com',
  't.signaletre.com',
  't.signalequattro.com',
  't.signalecinque.com',
  't.strk01.email',
  't.strk02.email',
  't.strk03.email',
  't.strk04.email',
  't.strk05.email',
  't.strk06.email',
  't.strk07.email',
  't.strk08.email',
  't.strk09.email',
  't.strk10.email',
  't.strk11.email',
  't.strk12.email',
  't.strk13.email',
  't.sidekickopen01.com',
  't.sidekickopen02.com',
  't.sidekickopen03.com',
  't.sidekickopen04.com',
  't.sidekickopen05.com',
  't.sidekickopen06.com',
  't.sidekickopen07.com',
  't.sidekickopen08.com',
  't.sidekickopen09.com',
  't.sidekickopen10.com',
  't.sidekickopen11.com',
  't.sidekickopen12.com',
];

function entry({
  host,
  pathPrefix,
  vendor,
  category,
  sources,
  positivePath,
  positiveHost,
  benignPath,
  dedicatedTrackerHost = false,
  pathBoundary = false,
  evidenceNote,
}) {
  if (!pathPrefix && !dedicatedTrackerHost) {
    throw new Error(`broad rule must declare a dedicated tracker host: ${host}`);
  }
  if (pathPrefix && !pathPrefix.startsWith('/')) {
    throw new Error(`pathPrefix must start with /: ${host}${pathPrefix}`);
  }
  if (pathPrefix && !pathPrefix.endsWith('/') && !pathPrefix.endsWith('?') && !pathBoundary) {
    throw new Error(`pathPrefix needs a separator boundary: ${host}${pathPrefix}`);
  }
  if (!dedicatedTrackerHost && !benignPath) {
    throw new Error(`multipurpose host needs a same-host benign control: ${host}`);
  }
  const actualPositiveHost = positiveHost ?? host;
  return {
    host,
    ...(pathPrefix ? { pathPrefix } : {}),
    vendor,
    category,
    sources,
    reviewedAt: REVIEWED_AT,
    dedicatedTrackerHost,
    ...(pathBoundary
      ? {
          pathBoundary: true,
          boundaryBenignUrl: `https://${actualPositiveHost}${pathPrefix}x`,
        }
      : {}),
    positiveUrl: `https://${actualPositiveHost}${positivePath}`,
    ...(benignPath ? { benignUrl: `https://${actualPositiveHost}${benignPath}` } : {}),
    ...(pathPrefix
      ? { caseBenignUrl: `https://${actualPositiveHost}${pathPrefix.toUpperCase()}` }
      : {}),
    ...(evidenceNote ? { evidenceNote } : {}),
  };
}

const TROCKER = ['trocker-apache-2.0'];
const SIDEKICK_SOURCES = ['trocker-apache-2.0', 'hubspot-support-docs'];
const EASY = ['easyprivacy-email-trackers'];

const BASE_ENTRIES = [
  entry({
    host: 'list-manage.com',
    pathPrefix: '/track/open.php',
    vendor: 'Mailchimp',
    category: 'marketing',
    sources: ['trocker-apache-2.0', 'disconnect-services', 'easyprivacy-email-trackers'],
    positiveHost: 'us15.list-manage.com',
    positivePath: '/track/open.php?u=account&id=campaign&e=recipient',
    benignPath: '/assets/newsletter-hero.jpg',
    pathBoundary: true,
  }),
  entry({
    host: 'list-manage1.com',
    pathPrefix: '/track/open.php',
    vendor: 'Mailchimp',
    category: 'marketing',
    sources: TROCKER,
    positiveHost: 'news.list-manage1.com',
    positivePath: '/track/open.php?u=account&id=campaign',
    benignPath: '/assets/newsletter-hero.jpg',
    pathBoundary: true,
  }),
  ...SIDEKICK_HOSTS.map((host) =>
    entry({
      host,
      vendor: 'HubSpot Sales',
      category: 'sales',
      sources: SIDEKICK_SOURCES,
      positivePath: '/e1t/o/5/opaque-recipient-token',
      dedicatedTrackerHost: true,
      evidenceNote:
        'Current Trocker tracker host with a resolving DNS record; HubSpot documents the shared /e1t/o/5/ pixel family.',
    }),
  ),
  entry({
    host: 'constantcontact.com',
    pathPrefix: '/images/p1x1.gif',
    vendor: 'Constant Contact',
    category: 'marketing',
    sources: ['trocker-apache-2.0', 'disconnect-services'],
    positiveHost: 'img.constantcontact.com',
    positivePath: '/images/p1x1.gif?recipient=opaque-token',
    benignPath: '/images/newsletter-hero.jpg',
    pathBoundary: true,
  }),
  entry({
    host: 'rs6.net',
    pathPrefix: '/on.jsp',
    vendor: 'Constant Contact',
    category: 'marketing',
    sources: ['trocker-apache-2.0', 'disconnect-services'],
    positiveHost: 'r20.rs6.net',
    positivePath: '/on.jsp?id=opaque-token',
    benignPath: '/images/newsletter-hero.jpg',
    pathBoundary: true,
  }),
  entry({
    host: 't.yesware.com',
    pathPrefix: '/t/',
    vendor: 'Yesware',
    category: 'sales',
    sources: ['trocker-apache-2.0', 'disconnect-services'],
    positivePath: '/t/recipient/message/spacer.gif',
    benignPath: '/assets/benign-control.png',
  }),
  entry({
    host: 'mailtrack.io',
    pathPrefix: '/trace/',
    vendor: 'Mailtrack by Mailsuite',
    category: 'sales',
    sources: ['trocker-apache-2.0', 'disconnect-services'],
    positivePath: '/trace/mail/opaque-recipient-token.png',
    benignPath: '/en/assets/logo.png',
  }),
  entry({
    host: 'mandrillapp.com',
    pathPrefix: '/track/open.php',
    vendor: 'Mandrill',
    category: 'other',
    sources: ['trocker-apache-2.0', 'disconnect-services'],
    positivePath: '/track/open.php?u=account&id=message',
    benignPath: '/assets/newsletter-hero.jpg',
    pathBoundary: true,
  }),
  entry({
    host: 'sendgrid.net',
    pathPrefix: '/wf/open',
    vendor: 'SendGrid',
    category: 'other',
    sources: ['trocker-apache-2.0', 'disconnect-services', 'easyprivacy-email-trackers'],
    positiveHost: 'u123.ct.sendgrid.net',
    positivePath: '/wf/open?upn=opaque-recipient-token',
    benignPath: '/assets/newsletter-hero.jpg',
    pathBoundary: true,
  }),
  entry({
    host: 'icptrack.com',
    pathPrefix: '/icp/track.php',
    vendor: 'iContact',
    category: 'marketing',
    sources: TROCKER,
    positiveHost: 'click.icptrack.com',
    positivePath: '/icp/track.php?msgid=opaque-token',
    benignPath: '/assets/newsletter-hero.jpg',
    pathBoundary: true,
  }),
  entry({
    host: 's.bl-1.com',
    vendor: 'Staffbase Employee Email (Bananatag)',
    category: 'sales',
    sources: TROCKER,
    positivePath: '/opaque-recipient-token.gif',
    dedicatedTrackerHost: true,
  }),
  entry({
    host: 'app.mixmax.com',
    pathPrefix: '/api/track',
    vendor: 'Mixmax',
    category: 'sales',
    sources: TROCKER,
    positivePath: '/api/track/open/opaque-token',
    benignPath: '/assets/product-hero.png',
    pathBoundary: true,
  }),
  entry({
    host: 'google-analytics.com',
    pathPrefix: '/collect',
    vendor: 'Google Analytics',
    category: 'analytics',
    sources: TROCKER,
    positiveHost: 'www.google-analytics.com',
    positivePath: '/collect?v=1&t=event&cid=opaque-recipient-token',
    benignPath: '/assets/benign-control.png',
    pathBoundary: true,
  }),
  entry({
    host: 'mkt4477.com',
    pathPrefix: '/open/',
    vendor: 'Acoustic Campaign',
    category: 'marketing',
    sources: ['trocker-apache-2.0', 'disconnect-services'],
    positiveHost: 'open.mkt4477.com',
    positivePath: '/open/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'mixpanel.com',
    pathPrefix: '/track',
    vendor: 'Mixpanel',
    category: 'analytics',
    sources: TROCKER,
    positiveHost: 'api.mixpanel.com',
    positivePath: '/track?data=opaque-recipient-token',
    benignPath: '/assets/benign-control.png',
    pathBoundary: true,
  }),
  entry({
    host: 'ec2-52-26-194-35.us-west-2.compute.amazonaws.com',
    pathPrefix: '/x/o',
    vendor: 'GMass',
    category: 'sales',
    sources: ['trocker-apache-2.0', 'gmass-tracking-pixel-docs'],
    positivePath: '/x/o?u=opaque-recipient-token',
    benignPath: '/assets/benign-control.png',
    pathBoundary: true,
  }),
  entry({
    host: 'e.customeriomail.com',
    pathPrefix: '/e/o/',
    vendor: 'Customer.io',
    category: 'crm',
    sources: ['easyprivacy-email-trackers', 'disconnect-services', 'customer-io-docs'],
    positivePath: '/e/o/opaque-recipient-token.gif',
    benignPath: '/deliveries/benign-control.png',
  }),
  entry({
    host: 'pstmrk.it',
    pathPrefix: '/open',
    vendor: 'Postmark',
    category: 'other',
    sources: ['disconnect-services', 'easyprivacy-email-trackers'],
    positivePath: '/open/opaque-recipient-token.png',
    benignPath: '/assets/benign-control.png',
    pathBoundary: true,
  }),
  entry({
    host: 'sp1-brevo.net',
    pathPrefix: '/mk/op/',
    vendor: 'Brevo',
    category: 'marketing',
    sources: EASY,
    positivePath: '/mk/op/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'sparkpostmail.com',
    pathPrefix: '/q/',
    vendor: 'SparkPost',
    category: 'other',
    sources: EASY,
    positivePath: '/q/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'mjt.lu',
    pathPrefix: '/oo/',
    vendor: 'Mailjet',
    category: 'other',
    sources: EASY,
    positiveHost: 'os8n.mjt.lu',
    positivePath: '/oo/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'cmail19.com',
    pathPrefix: '/t/',
    vendor: 'Campaign Monitor',
    category: 'marketing',
    sources: EASY,
    positiveHost: 'track.cmail19.com',
    positivePath: '/t/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'cmail19.com',
    pathPrefix: '/ti/',
    vendor: 'Campaign Monitor',
    category: 'marketing',
    sources: EASY,
    positiveHost: 'track.cmail19.com',
    positivePath: '/ti/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'cmail20.com',
    pathPrefix: '/t/',
    vendor: 'Campaign Monitor',
    category: 'marketing',
    sources: EASY,
    positiveHost: 'track.cmail20.com',
    positivePath: '/t/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'crsend.com',
    pathPrefix: '/stats/',
    vendor: 'CleverReach',
    category: 'marketing',
    sources: EASY,
    positiveHost: 'stats-eu2.crsend.com',
    positivePath: '/stats/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'substack.com',
    pathPrefix: '/o/',
    vendor: 'Substack',
    category: 'marketing',
    sources: EASY,
    positiveHost: 'open.substack.com',
    positivePath: '/o/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-cover.jpg',
  }),
  entry({
    host: 'substackcdn.com',
    pathPrefix: '/open?',
    vendor: 'Substack',
    category: 'marketing',
    sources: EASY,
    positivePath: '/open?token=opaque-recipient-token',
    benignPath: '/image/fetch/w_1200/newsletter-cover.jpg',
  }),
  entry({
    host: 'intercom-mail.com',
    pathPrefix: '/q/',
    vendor: 'Intercom',
    category: 'crm',
    sources: EASY,
    positivePath: '/q/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'intercom-mail.com',
    pathPrefix: '/via/',
    vendor: 'Intercom',
    category: 'crm',
    sources: EASY,
    positivePath: '/via/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'mailbutler.io',
    pathPrefix: '/tracking/',
    vendor: 'Mailbutler',
    category: 'sales',
    sources: EASY,
    positivePath: '/tracking/opaque-recipient-token.gif',
    benignPath: '/assets/product-screenshot.png',
  }),
  entry({
    host: 'getblueshift.com',
    pathPrefix: '/q/',
    vendor: 'Blueshift',
    category: 'marketing',
    sources: EASY,
    positiveHost: 'links.getblueshift.com',
    positivePath: '/q/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'sendcloud.net',
    pathPrefix: '/track/',
    vendor: 'SendCloud',
    category: 'other',
    sources: EASY,
    positivePath: '/track/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'smtp.net',
    pathPrefix: '/o/',
    vendor: 'SMTP.com',
    category: 'other',
    sources: EASY,
    positiveHost: 'email.smtp.net',
    positivePath: '/o/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'travelperk.com',
    pathPrefix: '/e/o/',
    vendor: 'TravelPerk',
    category: 'other',
    sources: EASY,
    positiveHost: 'email.travelperk.com',
    positivePath: '/e/o/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'nordvpn.com',
    pathPrefix: '/q/',
    vendor: 'NordVPN',
    category: 'other',
    sources: EASY,
    positiveHost: 'mail.nordvpn.com',
    positivePath: '/q/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 'webex.com',
    pathPrefix: '/q/',
    vendor: 'Webex',
    category: 'other',
    sources: EASY,
    positivePath: '/q/opaque-recipient-token.gif',
    benignPath: '/assets/newsletter-hero.jpg',
  }),
  entry({
    host: 't.sidekickopen69.com',
    pathPrefix: '/e1t/o/5/',
    vendor: 'HubSpot Sales',
    category: 'sales',
    sources: ['hubspot-support-docs'],
    positivePath: '/e1t/o/5/opaque-recipient-token',
    benignPath: '/e1t/o/50/benign-control.png',
    dedicatedTrackerHost: true,
    evidenceNote:
      'HubSpot publishes a hidden 1 by 1 image on this exact dedicated host and /e1t/o/5/ route; the rule remains route-scoped and is checked against same-host sibling and case-variant controls.',
  }),
  entry({
    host: 'spgo.io',
    pathPrefix: '/q/',
    vendor: 'SparkPost',
    category: 'other',
    sources: ['sparkpost-tracking-domain-docs', 'sparkpost-open-path-docs'],
    positivePath: '/q/product-regression-a1b2c3/opaque-recipient-token',
    benignPath: '/assets/product-regression-brand.svg',
    evidenceNote:
      'SparkPost documents spgo.io as its default US engagement-tracking domain; its firsthand support example identifies /q/ as the open-pixel path. The rule stays path-scoped so /e/ clicks and ordinary same-host assets remain untouched.',
  }),
];

export const TRACKER_RULE_CATALOG = Object.freeze(
  BASE_ENTRIES.map((item, index) => ({
    id: index + 1,
    urlFilter: `||${item.host}${item.pathPrefix ?? ''}${item.pathBoundary || !item.pathPrefix ? '^' : ''}`,
    ...item,
  })),
);

export function generatedPixelRules() {
  return TRACKER_RULE_CATALOG.map(({ id, urlFilter }) => ({
    id,
    priority: 1,
    action: { type: 'block' },
    condition: {
      urlFilter,
      isUrlFilterCaseSensitive: true,
      resourceTypes: ['image', 'ping'],
    },
  }));
}

export function generatedVendorMap() {
  const seen = new Set();
  return TRACKER_RULE_CATALOG.flatMap(({ host, pathPrefix, pathBoundary, vendor, category }) => {
    const key = JSON.stringify([host, pathPrefix ?? '', pathBoundary ?? false, vendor, category]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [
      {
        domain: host,
        ...(pathPrefix ? { pathPrefix } : {}),
        ...(pathBoundary ? { pathBoundary: true } : {}),
        vendor,
        category,
      },
    ];
  });
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

const SCRIPT_PATH = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === resolve(SCRIPT_PATH)) {
  const root = resolve(dirname(SCRIPT_PATH), '..');
  writeJson(join(root, 'src', 'core', '__tests__', 'fixtures', 'tracker-rules.v2.json'), {
    version: 2,
    reviewedAt: REVIEWED_AT,
    probeSemantics: 'source-derived-synthetic; intercepted locally; not a captured mailbox sample',
    sources: SOURCE_DEFINITIONS,
    rules: TRACKER_RULE_CATALOG,
  });
  writeJson(join(root, 'src', 'public', 'rules', 'pixels.json'), generatedPixelRules());
  writeJson(join(root, 'src', 'public', 'trackers', 'vendors.json'), generatedVendorMap());
  console.log(
    `generated ${TRACKER_RULE_CATALOG.length} precise pixel rules and ${generatedVendorMap().length} vendor mappings`,
  );
}

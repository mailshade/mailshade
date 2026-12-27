#!/usr/bin/env node
/* global console, process */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_EXTENSION_ROOT = join(ROOT, '.output', 'chrome-mv3');
const PROVENANCE_PATH = 'rules/inbox-ads.provenance.json';

const CLIENT_INITIATOR_DOMAINS = Object.freeze({
  gmail: ['mail.google.com'],
  outlook: ['outlook.live.com'],
  office365: ['outlook.office.com', 'outlook.office365.com'],
  superhuman: ['mail.superhuman.com'],
  yahoo: ['mail.yahoo.com'],
  protonmail: ['mail.proton.me'],
});

const RESOURCE_TYPES = Object.freeze([
  'font',
  'image',
  'media',
  'object',
  'other',
  'ping',
  'script',
  'stylesheet',
  'sub_frame',
  'websocket',
  'xmlhttprequest',
]);

const CLIENTS = Object.keys(CLIENT_INITIATOR_DOMAINS);

function sameJson(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function readJson(path, label) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(`cannot read ${label}: ${error.message}`);
  }
  try {
    return { raw, value: JSON.parse(raw) };
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`);
  }
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function expectedRuleset(client) {
  return {
    id: `inbox-ads-${client}`,
    enabled: false,
    path: `rules/inbox-ads-${client}.json`,
  };
}

function assertExactKeys(value, expected, label) {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (!sameJson(actual, wanted)) {
    throw new Error(`${label} keys must be ${wanted.join(', ')}; found ${actual.join(', ')}`);
  }
}

function validateManifest(manifest) {
  const resources = manifest?.declarative_net_request?.rule_resources;
  if (!Array.isArray(resources)) {
    throw new Error('manifest declarative_net_request.rule_resources must be an array');
  }

  const shieldResources = resources.filter(
    (entry) =>
      typeof entry?.id === 'string' &&
      (entry.id.startsWith('inbox-ads-') ||
        String(entry.path ?? '').startsWith('rules/inbox-ads-')),
  );
  if (shieldResources.length !== CLIENTS.length) {
    throw new Error(
      `manifest must contain exactly ${CLIENTS.length} inbox-ads rulesets; found ${shieldResources.length}`,
    );
  }

  const expected = CLIENTS.map(expectedRuleset);
  for (const wanted of expected) {
    const matches = shieldResources.filter((entry) => entry.id === wanted.id);
    if (matches.length !== 1) {
      throw new Error(`manifest must contain ${wanted.id} exactly once; found ${matches.length}`);
    }
    const entry = matches[0];
    assertExactKeys(entry, ['id', 'enabled', 'path'], `manifest ruleset ${wanted.id}`);
    if (!sameJson(entry, wanted)) {
      throw new Error(`manifest ruleset ${wanted.id} must be disabled and use path ${wanted.path}`);
    }
    if (isAbsolute(entry.path) || entry.path.split('/').includes('..')) {
      throw new Error(`manifest ruleset ${wanted.id} path must stay inside the extension`);
    }
  }

  return expected;
}

function validateProvenance(provenance) {
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) {
    throw new Error(`${PROVENANCE_PATH} must be an object`);
  }
  if (!sameJson(provenance.clients, CLIENT_INITIATOR_DOMAINS)) {
    throw new Error(`${PROVENANCE_PATH} client scopes do not match the six supported inboxes`);
  }
  if (provenance.ruleSemantics?.action !== 'block') {
    throw new Error(`${PROVENANCE_PATH} must declare block-only semantics`);
  }
  if (provenance.ruleSemantics?.mainFrameExcluded !== true) {
    throw new Error(`${PROVENANCE_PATH} must declare main-frame exclusion`);
  }
  if (!sameJson(provenance.ruleSemantics?.resourceTypes, RESOURCE_TYPES)) {
    throw new Error(`${PROVENANCE_PATH} resource types do not match the reviewed contract`);
  }
  if (
    !Number.isSafeInteger(provenance.ruleSemantics?.domainCount) ||
    provenance.ruleSemantics.domainCount <= 0
  ) {
    throw new Error(`${PROVENANCE_PATH} must declare a positive integer domain count`);
  }
  if (!sameJson(Object.keys(provenance.rulesetSha256 ?? {}).sort(), [...CLIENTS].sort())) {
    throw new Error(`${PROVENANCE_PATH} must contain exactly six per-client ruleset hashes`);
  }
  for (const client of CLIENTS) {
    if (!/^[a-f0-9]{64}$/.test(provenance.rulesetSha256[client] ?? '')) {
      throw new Error(`${PROVENANCE_PATH} has an invalid ${client} ruleset hash`);
    }
  }
}

function validateRules(client, rules, domainCount) {
  const label = `rules/inbox-ads-${client}.json`;
  if (!Array.isArray(rules)) throw new Error(`${label} must be an array`);
  if (rules.length !== domainCount) {
    throw new Error(`${label} has ${rules.length} rules; provenance declares ${domainCount}`);
  }

  const expectedInitiators = CLIENT_INITIATOR_DOMAINS[client];
  const domains = [];
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index];
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      throw new Error(`${label} entry #${index} must be an object`);
    }
    assertExactKeys(rule, ['id', 'priority', 'action', 'condition'], `${label} rule #${index}`);
    if (rule.id !== index + 1 || rule.priority !== 1) {
      throw new Error(
        `${label} rule #${index} must have sequential id=${index + 1} and priority=1`,
      );
    }
    if (!sameJson(rule.action, { type: 'block' })) {
      throw new Error(`${label} rule id=${rule.id} must use only action.type=block`);
    }
    if (!rule.condition || typeof rule.condition !== 'object' || Array.isArray(rule.condition)) {
      throw new Error(`${label} rule id=${rule.id} must have an object condition`);
    }
    assertExactKeys(
      rule.condition,
      ['requestDomains', 'initiatorDomains', 'resourceTypes'],
      `${label} rule id=${rule.id} condition`,
    );
    if (!sameJson(rule.condition.initiatorDomains, expectedInitiators)) {
      throw new Error(`${label} rule id=${rule.id} has an unexpected initiator scope`);
    }
    if (!sameJson(rule.condition.resourceTypes, RESOURCE_TYPES)) {
      throw new Error(`${label} rule id=${rule.id} has unexpected resource types`);
    }
    if (rule.condition.resourceTypes.includes('main_frame')) {
      throw new Error(`${label} rule id=${rule.id} may not block main-frame navigation`);
    }
    const requestDomains = rule.condition.requestDomains;
    if (
      !Array.isArray(requestDomains) ||
      requestDomains.length !== 1 ||
      !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(
        requestDomains[0] ?? '',
      )
    ) {
      throw new Error(`${label} rule id=${rule.id} must target exactly one normalized domain`);
    }
    domains.push(requestDomains[0]);
  }

  if (new Set(domains).size !== domains.length) {
    throw new Error(`${label} contains duplicate request domains`);
  }
  return domains;
}

export function checkInboxAdRules(extensionRoot = DEFAULT_EXTENSION_ROOT) {
  const resolvedRoot = resolve(extensionRoot);
  if (!existsSync(resolvedRoot)) {
    throw new Error(
      `extension root does not exist: ${relative(ROOT, resolvedRoot) || resolvedRoot}`,
    );
  }

  const { value: manifest } = readJson(join(resolvedRoot, 'manifest.json'), 'manifest.json');
  const expected = validateManifest(manifest);
  const { value: provenance } = readJson(join(resolvedRoot, PROVENANCE_PATH), PROVENANCE_PATH);
  validateProvenance(provenance);

  let canonicalDomains = null;
  for (const { id, path } of expected) {
    const client = id.slice('inbox-ads-'.length);
    const { raw, value: rules } = readJson(join(resolvedRoot, path), path);
    const expectedHash = provenance.rulesetSha256[client];
    const actualHash = sha256(raw);
    if (actualHash !== expectedHash) {
      throw new Error(`${path} SHA-256 does not match ${PROVENANCE_PATH}`);
    }
    const domains = validateRules(client, rules, provenance.ruleSemantics.domainCount);
    if (canonicalDomains && !sameJson(domains, canonicalDomains)) {
      throw new Error(`${path} domain sequence differs from the other inbox rulesets`);
    }
    canonicalDomains = domains;
  }

  return {
    rulesetCount: expected.length,
    rulesPerRuleset: provenance.ruleSemantics.domainCount,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const extensionRoot = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_EXTENSION_ROOT;
  try {
    const result = checkInboxAdRules(extensionRoot);
    console.log(
      `check:packed-inbox-ads OK — ${result.rulesetCount} disabled, client-scoped rulesets × ${result.rulesPerRuleset} non-main-frame domain rules`,
    );
  } catch (error) {
    console.error(`check:packed-inbox-ads FAIL — ${error.message}`);
    process.exitCode = 1;
  }
}

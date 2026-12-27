import path from 'node:path';
import { readJson } from './canonical.mjs';

export async function loadCorpus(packageRoot) {
  const { parsed: corpus } = await readJson(path.join(packageRoot, 'corpus', 'corpus.json'));
  validateCorpus(corpus);
  return corpus;
}

export function validateCorpus(corpus) {
  if (corpus?.schema_version !== 'mailshade.email-tracker-holdout.v2.2') throw new Error('unexpected corpus schema');
  if (!Array.isArray(corpus.families) || corpus.families.length !== corpus.matrix?.expected_family_count) {
    throw new Error('corpus family count mismatch');
  }
  if (!Array.isArray(corpus.clients) || corpus.clients.length !== corpus.matrix?.expected_client_count) {
    throw new Error('corpus client count mismatch');
  }
  if (!Array.isArray(corpus.setup_origins) || corpus.setup_origins.length !== corpus.matrix?.expected_setup_origin_count) {
    throw new Error('corpus setup-origin count mismatch');
  }
  const familyIds = new Set();
  const responseIds = new Set();
  let macroWeight = 0;
  for (const family of corpus.families) {
    if (!family.id || familyIds.has(family.id)) throw new Error('corpus family IDs must be unique');
    familyIds.add(family.id);
    if (family.macro_weight !== 0.25) throw new Error(`family macro weight must be exactly 0.25 for ${family.id}`);
    macroWeight += family.macro_weight;
    for (const kind of ['tracker', 'benign']) {
      const resource = family[kind];
      if (!resource || resource.expected !== (kind === 'tracker' ? 'block' : 'allow')) throw new Error(`invalid ${kind} resource for ${family.id}`);
      const url = new URL(resource.url);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error(`unsafe corpus URL for ${family.id}/${kind}`);
      if (responseIds.has(resource.response_id)) throw new Error(`duplicate response ID: ${resource.response_id}`);
      responseIds.add(resource.response_id);
      if (kind === 'tracker') {
        if (resource.stable_host !== url.hostname || !url.pathname.startsWith(resource.stable_path_prefix)) {
          throw new Error(`stable semantics mismatch for ${family.id}`);
        }
      }
    }
  }
  if (Math.abs(macroWeight - 1) > 1e-12) throw new Error('family macro weights do not sum to one');

  const clientIds = new Set();
  let clientWeight = 0;
  for (const client of corpus.clients) {
    if (!client.id || clientIds.has(client.id)) throw new Error('corpus client IDs must be unique');
    clientIds.add(client.id);
    const origin = new URL(client.origin);
    const navigation = new URL(client.navigation_url);
    if (origin.protocol !== 'https:' || origin.origin !== client.origin || navigation.origin !== client.origin) {
      throw new Error(`invalid client origin/navigation for ${client.id}`);
    }
    if (client.weight_within_family_class !== 1 / 6) throw new Error(`client weight must be exactly 1/6 for ${client.id}`);
    clientWeight += client.weight_within_family_class;
  }
  if (Math.abs(clientWeight - 1) > 1e-12) throw new Error('client weights do not sum to one');
  const setupOriginIds = new Set();
  const setupOriginValues = new Set();
  const primaryByClient = new Map(corpus.clients.map((client) => [client.id, []]));
  for (const setupOrigin of corpus.setup_origins) {
    if (!setupOrigin?.id || setupOriginIds.has(setupOrigin.id)) throw new Error('setup-origin IDs must be unique');
    setupOriginIds.add(setupOrigin.id);
    if (!clientIds.has(setupOrigin.scored_client_id)) throw new Error(`unknown setup-origin scored client: ${setupOrigin.scored_client_id}`);
    if (!['primary', 'companion'].includes(setupOrigin.role)) throw new Error(`invalid setup-origin role: ${setupOrigin.id}`);
    const parsed = new URL(setupOrigin.origin);
    if (parsed.protocol !== 'https:' || parsed.origin !== setupOrigin.origin || parsed.username || parsed.password || parsed.port || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new Error(`invalid canonical setup origin: ${setupOrigin.id}`);
    }
    if (setupOriginValues.has(setupOrigin.origin)) throw new Error(`duplicate setup origin: ${setupOrigin.origin}`);
    setupOriginValues.add(setupOrigin.origin);
    if (setupOrigin.role === 'primary') primaryByClient.get(setupOrigin.scored_client_id).push(setupOrigin.origin);
  }
  for (const client of corpus.clients) {
    const primaryOrigins = primaryByClient.get(client.id);
    if (primaryOrigins.length !== 1 || primaryOrigins[0] !== client.origin) throw new Error(`setup origins must contain exactly the scored primary origin for ${client.id}`);
  }
  if (corpus.families.length * corpus.clients.length * 2 !== corpus.matrix.expected_scored_rows) {
    throw new Error('expected scored row count mismatch');
  }
  return corpus;
}

export function lockedSetupOrigins(corpus) {
  validateCorpus(corpus);
  return corpus.setup_origins.map(({ id, scored_client_id, role, origin }) => ({ id, scored_client_id, role, origin }));
}

export function expectedRows(corpus) {
  const rows = [];
  for (const family of corpus.families) {
    for (const client of corpus.clients) {
      for (const kind of ['tracker', 'benign']) {
        const resource = family[kind];
        rows.push({
          row_id: `${family.id}::${client.id}::${kind}`,
          family_id: family.id,
          client_id: client.id,
          kind,
          expected: resource.expected,
          url: resource.url,
          response_id: resource.response_id
        });
      }
    }
  }
  return rows;
}

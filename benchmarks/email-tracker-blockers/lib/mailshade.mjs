/* global Buffer, URL */
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { arch, platform, release } from 'node:os';
import { relative, resolve } from 'node:path';
import ts from 'typescript';
import { matrixKeys, REPOSITORY_ROOT, sha256 } from './common.mjs';

const SOURCE_PATHS = {
  package: 'package.json',
  pixels: 'src/public/rules/pixels.json',
  vendors: 'src/public/trackers/vendors.json',
  blockEngine: 'src/core/blockEngine.ts',
  clientScope: 'src/core/clientScope.ts',
  links: 'src/core/linkUnwrapper.ts',
};

const BENCHMARK_TO_PRODUCT_CLIENT = {
  gmail: 'gmail',
  outlook: 'outlook',
  microsoft365: 'office365',
  superhuman: 'superhuman',
  yahoo: 'yahoo',
  protonmail: 'protonmail',
};

export async function createMailshadeSourceObservation({
  corpusInfo,
  methodologyInfo,
  recordedAt = new Date().toISOString(),
} = {}) {
  if (!corpusInfo || !methodologyInfo)
    throw new Error('corpusInfo and methodologyInfo are required');
  const sources = await loadSources();
  const packageJson = JSON.parse(sources.get(SOURCE_PATHS.package).raw.toString('utf8'));
  const pixelTemplates = JSON.parse(sources.get(SOURCE_PATHS.pixels).raw.toString('utf8'));
  const initiatorDomainsByClient = parseProductionInitiatorDomains(
    sources.get(SOURCE_PATHS.clientScope).raw.toString('utf8'),
  );
  assertProductionClientScopeWiring(sources.get(SOURCE_PATHS.blockEngine).raw.toString('utf8'));
  const allInitiatorDomains = [...initiatorDomainsByClient.values()].flat();
  const pixelRules = materializeProductionPixelRules(pixelTemplates, allInitiatorDomains);
  const { unwrapUrl } = await loadProductionLinkUnwrapper(
    sources.get(SOURCE_PATHS.links).raw.toString('utf8'),
  );
  const sourceBundleSha256 = hashSourceBundle(sources);
  const git = gitMetadata();

  const observations = matrixKeys(corpusInfo.corpus).map(({ testCase, client }) => {
    const productClientId = BENCHMARK_TO_PRODUCT_CLIENT[client.id];
    const clientInitiators = initiatorDomainsByClient.get(productClientId) ?? [];
    const clientSupported =
      productClientId !== undefined &&
      client.origins.every((origin) =>
        clientInitiators.includes(new URL(origin).hostname.toLowerCase()),
      );
    if (!clientSupported) {
      return {
        caseId: testCase.id,
        clientId: client.id,
        supported: false,
        evidence: {
          staticSource: {
            sourceFiles: sourceDescriptors(sources, [
              SOURCE_PATHS.pixels,
              SOURCE_PATHS.blockEngine,
              SOURCE_PATHS.clientScope,
            ]),
            result: { kind: 'support-scope', supported: false },
          },
          artifacts: [],
        },
      };
    }

    if (testCase.kind !== 'link') {
      const origins = client.origins.map((origin) => {
        const originHostname = new URL(origin).hostname.toLowerCase();
        const matched = pixelRules.filter((rule) =>
          matchesPixelRule(rule, testCase.url, testCase.resourceType, originHostname),
        );
        return { origin, matched: matched.length > 0, ruleIds: matched.map((rule) => rule.id) };
      });
      return {
        caseId: testCase.id,
        clientId: client.id,
        supported: true,
        evidence: {
          staticSource: {
            sourceFiles: sourceDescriptors(sources, [
              SOURCE_PATHS.pixels,
              SOURCE_PATHS.blockEngine,
              SOURCE_PATHS.clientScope,
              SOURCE_PATHS.vendors,
            ]),
            result: {
              kind: 'dnr-pixel-rule',
              matchedAllOrigins: origins.every((origin) => origin.matched),
              origins,
            },
          },
          artifacts: [],
        },
      };
    }

    const linkResult = unwrapUrl(testCase.url);
    return {
      caseId: testCase.id,
      clientId: client.id,
      supported: true,
      evidence: {
        staticSource: {
          sourceFiles: sourceDescriptors(sources, [SOURCE_PATHS.links]),
          result: {
            kind: 'link-unwrapper',
            recognition: linkResult.recognition,
            pattern: linkResult.pattern ?? null,
            vendor: linkResult.vendor ?? null,
            mode: linkResult.mode,
            original: linkResult.original,
            real: linkResult.real,
          },
        },
        artifacts: [],
      },
    };
  });

  return {
    $schema: '../schema/observation.schema.json',
    schemaVersion: '1.0.0',
    runId: `mailshade-static-${recordedAt.slice(0, 10)}-${sourceBundleSha256.slice(0, 12)}`,
    recordedAt,
    executionMode: 'static-production-source',
    corpus: { id: corpusInfo.corpus.corpusId, sha256: corpusInfo.sha256 },
    methodology: {
      id: methodologyInfo.methodology.methodologyId,
      sha256: methodologyInfo.sha256,
    },
    setup: {
      profile: 'source-only',
      activationMode: 'source-only',
      accessTier: 'not-applicable',
      qualifiers: [
        'Production DNR templates were materialized with every production client enabled',
        'Production DNR and link-unwrapper sources were evaluated without a browser run',
      ],
      readinessProof:
        'Exact source file SHA-256 values, strict parsing and wiring checks for production CLIENT_INITIATOR_DOMAINS, and in-memory execution of unwrapUrl',
    },
    extension: {
      name: 'Mailshade',
      version: packageJson.version,
      extensionId: 'opdjbaphkkfkngiaafcdaommanebfamn',
      packageSha256: null,
      sourceRevision: git.revision,
      sourceBundleSha256,
      sourceDirty: git.dirty,
      acquisition: 'local repository production sources',
    },
    environment: environmentMetadata(),
    observations,
  };
}

async function loadSources() {
  const entries = await Promise.all(
    Object.values(SOURCE_PATHS).map(async (path) => {
      const absolutePath = resolve(REPOSITORY_ROOT, path);
      const raw = await readFile(absolutePath);
      return [path, { absolutePath, raw, sha256: sha256(raw) }];
    }),
  );
  return new Map(entries);
}

async function loadProductionLinkUnwrapper(source) {
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
    },
    fileName: SOURCE_PATHS.links,
    reportDiagnostics: true,
  });
  const errors = (transpiled.diagnostics ?? []).filter(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length > 0) {
    throw new Error(
      `Unable to transpile production link unwrapper: ${errors
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
        .join('; ')}`,
    );
  }
  const encoded = Buffer.from(transpiled.outputText).toString('base64');
  const module = await import(`data:text/javascript;base64,${encoded}`);
  if (typeof module.unwrapUrl !== 'function') {
    throw new Error('Production link unwrapper did not export unwrapUrl');
  }
  return module;
}

function matchesPixelRule(rule, requestUrl, resourceType, initiatorDomain) {
  if (rule?.action?.type !== 'block') return false;
  const condition = rule.condition;
  if (!condition || typeof condition.urlFilter !== 'string') return false;
  if (!Array.isArray(condition.resourceTypes) || !condition.resourceTypes.includes(resourceType)) {
    return false;
  }
  if (
    !Array.isArray(condition.initiatorDomains) ||
    !condition.initiatorDomains.map((value) => value.toLowerCase()).includes(initiatorDomain)
  ) {
    return false;
  }
  const match = condition.urlFilter.match(/^\|\|([a-z0-9.-]+)(.*)$/i);
  if (!match)
    throw new Error(`Unsupported production DNR filter in source audit: ${condition.urlFilter}`);
  const parsedRequest = new URL(requestUrl);
  const caseSensitive = condition.isUrlFilterCaseSensitive === true;
  const normalize = (value) => (caseSensitive ? value : value.toLowerCase());
  const requestHostname = normalize(parsedRequest.hostname);
  const filterDomain = normalize(match[1]);
  if (requestHostname !== filterDomain && !requestHostname.endsWith(`.${filterDomain}`))
    return false;
  const suffix = normalize(match[2] ?? '');
  if (suffix === '') return true;
  const requestPath = normalize(`${parsedRequest.pathname}${parsedRequest.search}`);
  if (suffix === '^') return true;
  if (suffix.endsWith('^')) {
    const literal = suffix.slice(0, -1);
    if (!requestPath.startsWith(literal)) return false;
    const next = requestPath.slice(literal.length, literal.length + 1);
    return next === '' || !/[a-z0-9_.%-]/i.test(next);
  }
  return requestPath.startsWith(suffix);
}

function materializeProductionPixelRules(templates, initiatorDomains) {
  if (!Array.isArray(templates)) throw new Error('Production pixel templates must be an array');
  if (!Array.isArray(initiatorDomains) || initiatorDomains.length === 0) {
    throw new Error('Production initiator domains must be non-empty');
  }
  return templates
    .filter(
      (rule) =>
        Number.isInteger(rule?.id) &&
        rule.id > 0 &&
        rule.action?.type === 'block' &&
        typeof rule.condition?.urlFilter === 'string',
    )
    .map((rule) => ({
      ...rule,
      action: { type: 'block' },
      condition: {
        ...rule.condition,
        isUrlFilterCaseSensitive: rule.condition.isUrlFilterCaseSensitive ?? false,
        resourceTypes: rule.condition.resourceTypes?.length
          ? [...rule.condition.resourceTypes]
          : ['image', 'ping'],
        initiatorDomains: [...initiatorDomains],
      },
    }));
}

function parseProductionInitiatorDomains(source) {
  const declaration = source.match(
    /export const CLIENT_INITIATOR_DOMAINS:\s*Readonly<Record<ClientId, readonly string\[]>>\s*=\s*\{([\s\S]*?)\n\};/,
  );
  if (!declaration) {
    throw new Error('Unable to locate production CLIENT_INITIATOR_DOMAINS declaration');
  }
  const result = new Map();
  const bodyLines = declaration[1]
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of bodyLines) {
    const entry = line.match(/^([a-z][a-z0-9]*):\s*\[((?:'[^']+'(?:,\s*)?)*)\],$/);
    if (!entry) throw new Error(`Unsupported production CLIENT_INITIATOR_DOMAINS entry: ${line}`);
    const clientId = entry[1];
    if (result.has(clientId)) throw new Error(`Duplicate production client ${clientId}`);
    const domains = [...entry[2].matchAll(/'([^']+)'/g)].map((match) => match[1].toLowerCase());
    const serialized = domains.map((domain) => `'${domain}'`).join(', ');
    if (domains.length === 0 || serialized !== entry[2].replace(/,\s*$/, '')) {
      throw new Error(`Unsupported production initiator list for ${clientId}`);
    }
    for (const domain of domains) {
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) {
        throw new Error(`Invalid production initiator domain ${domain}`);
      }
    }
    result.set(clientId, domains);
  }
  const expectedClients = new Set(Object.values(BENCHMARK_TO_PRODUCT_CLIENT));
  if (
    result.size !== expectedClients.size ||
    [...expectedClients].some((clientId) => !result.has(clientId))
  ) {
    throw new Error('Production client roster drifted from the locked benchmark mapping');
  }
  return result;
}

function assertProductionClientScopeWiring(source) {
  const importsClientScope =
    source.includes("from './clientScope';") &&
    source.includes('enabledInitiatorDomains') &&
    source.includes('scopeClientsToGrantedHosts');
  const usesClientScope =
    source.includes('enabledInitiatorDomains(settings)') &&
    source.includes('scopeClientsToGrantedHosts(settings)');
  if (!importsClientScope || !usesClientScope) {
    throw new Error('Production block engine is not wired to the canonical client scope');
  }
}

function sourceDescriptors(sources, paths) {
  return paths.map((path) => ({ path, sha256: sources.get(path).sha256 }));
}

function hashSourceBundle(sources) {
  const chunks = [];
  for (const path of Object.values(SOURCE_PATHS).sort()) {
    chunks.push(Buffer.from(path), Buffer.from([0]), sources.get(path).raw, Buffer.from([0]));
  }
  return sha256(Buffer.concat(chunks));
}

function gitMetadata() {
  try {
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
    }).trim();
    const trackedPaths = Object.values(SOURCE_PATHS);
    const status = execFileSync('git', ['status', '--porcelain', '--', ...trackedPaths], {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
    }).trim();
    return { revision, dirty: status !== '' };
  } catch {
    return { revision: null, dirty: null };
  }
}

function environmentMetadata() {
  return {
    chromeVersion: detectChromeVersion(),
    osName: platform() === 'darwin' ? 'macOS' : platform(),
    osVersion: detectOsVersion(),
    architecture: arch(),
  };
}

function detectChromeVersion() {
  const candidates =
    platform() === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  for (const executable of candidates) {
    try {
      const output = execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim();
      const version = output.match(/\d+(?:\.\d+){1,3}/)?.[0];
      if (version) return version;
    } catch {
      // Continue to the next known executable. A static audit may have no Chrome installed.
    }
  }
  return null;
}

function detectOsVersion() {
  if (platform() === 'darwin') {
    try {
      return execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim();
    } catch {
      // Fall back to the kernel release below.
    }
  }
  return release();
}

export function repositoryRelativePath(path) {
  return relative(REPOSITORY_ROOT, path);
}

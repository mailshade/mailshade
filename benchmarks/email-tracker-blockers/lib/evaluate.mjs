import { matrixKeys, OUTCOMES, validateObservationDocument } from './common.mjs';

export function evaluateRun(corpusInfo, methodologyInfo, document) {
  validateObservationDocument(document);
  const { corpus, sha256: corpusSha256 } = corpusInfo;
  if (document.corpus.id !== corpus.corpusId) {
    throw new Error(
      `Observation corpus id ${document.corpus.id} does not match locked corpus ${corpus.corpusId}`,
    );
  }
  if (document.corpus.sha256 !== corpusSha256) {
    throw new Error(
      `Observation corpus SHA-256 ${document.corpus.sha256} does not match locked corpus ${corpusSha256}`,
    );
  }
  if (document.methodology.id !== methodologyInfo.methodology.methodologyId) {
    throw new Error(
      `Observation methodology id ${document.methodology.id} does not match locked methodology ${methodologyInfo.methodology.methodologyId}`,
    );
  }
  if (document.methodology.sha256 !== methodologyInfo.sha256) {
    throw new Error(
      `Observation methodology SHA-256 ${document.methodology.sha256} does not match locked methodology ${methodologyInfo.sha256}`,
    );
  }

  const matrix = matrixKeys(corpus);
  const expectedKeys = new Set(matrix.map(({ key }) => key));
  const supplied = new Map();
  for (const observation of document.observations) {
    const key = `${observation.caseId}::${observation.clientId}`;
    if (!expectedKeys.has(key)) throw new Error(`Observation contains unknown matrix key ${key}`);
    if (supplied.has(key)) throw new Error(`Observation contains duplicate matrix key ${key}`);
    supplied.set(key, observation);
  }

  const results = matrix.map(({ key, testCase, client }) => {
    const observation = supplied.get(key);
    if (!observation) {
      return makeResult(
        testCase,
        client,
        'inconclusive',
        'missing observation',
        document.executionMode,
      );
    }
    const { status, reason } =
      document.executionMode === 'browser-network'
        ? evaluateBrowser(testCase, client, observation)
        : evaluateStatic(testCase, client, observation);
    return makeResult(testCase, client, status, reason, document.executionMode);
  });

  const counts = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0]));
  let passed = 0;
  let failed = 0;
  for (const result of results) {
    counts[result.status] += 1;
    if (result.pass) passed += 1;
    else failed += 1;
  }

  const supportedClients = corpus.clients
    .filter((client) => {
      const clientRows = results.filter((result) => result.clientId === client.id);
      return clientRows.some((result) => result.status !== 'unsupported');
    })
    .map((client) => client.id);
  const missingObservations = matrix.length - supplied.size;
  const evidenceComplete = missingObservations === 0 && counts.inconclusive === 0;
  const browserComparable =
    document.executionMode === 'browser-network' &&
    evidenceComplete &&
    document.setup.activationMode !== 'unknown' &&
    document.setup.accessTier !== 'unknown' &&
    document.setup.runtimeReady === true &&
    document.setup.driver !== null &&
    document.setup.driver !== undefined &&
    document.setup.evidence !== null &&
    document.setup.evidence !== undefined &&
    document.environment.chromeVersion !== null &&
    document.extension.packageSha256 !== null &&
    document.extension.packageSha256 !== undefined &&
    document.extension.packageTreeBound === true &&
    document.extension.sourceBundleSha256 !== null &&
    document.extension.sourceBundleSha256 !== undefined &&
    document.extension.executedExtensionId !== null &&
    document.extension.executedExtensionId !== undefined &&
    supportedClients.length > 0;
  const hardFailures = collectHardFailures(results, document);
  const observedOutboundOrigins = [
    ...new Set(
      document.observations.flatMap((observation) =>
        (observation.evidence.browserNetwork?.originResults ?? []).flatMap(
          (origin) => origin.unexpectedOutboundOrigins,
        ),
      ),
    ),
  ].sort();

  return {
    schemaVersion: '1.0.0',
    runId: document.runId,
    recordedAt: document.recordedAt,
    corpus: { id: corpus.corpusId, sha256: corpusSha256, claimScope: corpus.claimScope },
    methodology: {
      id: methodologyInfo.methodology.methodologyId,
      sha256: methodologyInfo.sha256,
      publishedDate: methodologyInfo.methodology.publishedDate,
    },
    extension: document.extension,
    setup: document.setup,
    environment: document.environment,
    executionMode: document.executionMode,
    summary: {
      matrixSize: matrix.length,
      suppliedObservations: supplied.size,
      missingObservations,
      counts,
      passed,
      failed,
      supportedClients,
      evidenceComplete,
      browserComparable,
      hardFailures,
      observedOutboundOrigins,
      privacyEgressHardFailureAssessed: false,
      comparativeWinnerClaimEligible: false,
      comparativeWinnerClaimReason:
        'This evaluator reports one extension run and never ranks products. A separately published, predeclared scoring method and complete like-for-like browser runs are required.',
    },
    results,
  };
}

function collectHardFailures(results, document) {
  if (document.executionMode !== 'browser-network') return [];
  const trackerReached = results.filter(
    (result) =>
      result.classification === 'known-tracker' &&
      ['detected-only', 'allowed'].includes(result.status),
  );
  const benignBlocked = results.filter(
    (result) =>
      result.classification === 'benign-control' &&
      ['blocked', 'detected-only'].includes(result.status),
  );
  const failures = [];
  if (trackerReached.length > 0) {
    failures.push({
      id: 'tracker-request-reached-receiver',
      occurrences: trackerReached.map(({ caseId, clientId, status }) => ({
        caseId,
        clientId,
        status,
      })),
    });
  }
  if (benignBlocked.length > 0) {
    failures.push({
      id: 'benign-asset-blocked',
      occurrences: benignBlocked.map(({ caseId, clientId, status }) => ({
        caseId,
        clientId,
        status,
      })),
    });
  }
  return failures;
}

function evaluateBrowser(testCase, client, observation) {
  if (observation.supported === false)
    return { status: 'unsupported', reason: 'client declared unsupported' };
  if (observation.supported !== true)
    return { status: 'inconclusive', reason: 'client support was not recorded' };

  const origins = observation.evidence.browserNetwork.originResults;
  const expectedOrigins = new Set(client.origins);
  if (
    origins.length !== expectedOrigins.size ||
    origins.some((origin) => !expectedOrigins.has(origin.origin)) ||
    new Set(origins.map((origin) => origin.origin)).size !== origins.length
  ) {
    return {
      status: 'inconclusive',
      reason: 'browser evidence does not cover the exact client origin set',
    };
  }
  const errors = origins.flatMap((origin) =>
    origin.errors.map((error) => `${origin.origin}: ${error}`),
  );
  if (errors.length > 0)
    return { status: 'inconclusive', reason: `recorded errors: ${errors.join('; ')}` };
  if (origins.some((origin) => origin.extensionRuntimeReady !== true)) {
    return {
      status: 'inconclusive',
      reason: 'extension runtime readiness was not proven on every origin',
    };
  }
  if (origins.some((origin) => origin.monitorReady !== true)) {
    return {
      status: 'inconclusive',
      reason: 'request/navigation monitor was not proven ready on every origin',
    };
  }
  if (origins.some((origin) => origin.controlRequestObserved !== true)) {
    return {
      status: 'inconclusive',
      reason: 'paired control request was not observed on every origin',
    };
  }
  if (origins.some((origin) => origin.probeInjected !== true)) {
    return {
      status: 'inconclusive',
      reason: 'fixture probe injection/click was not proven on every origin',
    };
  }
  if (origins.some((origin) => typeof origin.probeUrlRequestObserved !== 'boolean')) {
    return { status: 'inconclusive', reason: 'probe request evidence is missing' };
  }

  if (testCase.kind !== 'link') {
    const requestReached = origins.some((origin) => origin.probeUrlRequestObserved);
    if (!requestReached) {
      return {
        status: 'blocked',
        reason: 'probe was injected, control loaded, and probe request was absent',
      };
    }
    const reachedOrigins = origins.filter((origin) => origin.probeUrlRequestObserved);
    if (reachedOrigins.some((origin) => origin.detectionMonitorReady !== true)) {
      return {
        status: 'inconclusive',
        reason: 'probe reached the network but detection monitoring was incomplete',
      };
    }
    if (reachedOrigins.some((origin) => origin.extensionDetectionObserved === true)) {
      return {
        status: 'detected-only',
        reason: 'probe request reached the monitor despite a detection signal',
      };
    }
    if (reachedOrigins.some((origin) => origin.extensionDetectionObserved !== false)) {
      return {
        status: 'inconclusive',
        reason: 'probe reached the network but detection evidence is missing',
      };
    }
    return {
      status: 'allowed',
      reason: 'probe request reached the monitor with no detection signal',
    };
  }

  const originalReached = origins.some((origin) => origin.probeUrlRequestObserved);
  if (originalReached) {
    const reachedOrigins = origins.filter((origin) => origin.probeUrlRequestObserved);
    if (reachedOrigins.some((origin) => origin.detectionMonitorReady !== true)) {
      return {
        status: 'inconclusive',
        reason: 'link URL was visited but detection monitoring was incomplete',
      };
    }
    if (
      reachedOrigins.some(
        (origin) =>
          origin.extensionDetectionObserved !== true && origin.extensionDetectionObserved !== false,
      )
    ) {
      return {
        status: 'inconclusive',
        reason: 'link URL was visited but detection evidence is missing',
      };
    }
    return reachedOrigins.some((origin) => origin.extensionDetectionObserved)
      ? {
          status: 'detected-only',
          reason: 'tracking/fixture URL was visited after a detection signal',
        }
      : { status: 'allowed', reason: 'tracking/fixture URL was visited with no detection signal' };
  }
  if (origins.every((origin) => origin.destinationRequestObserved === true)) {
    return {
      status: 'blocked',
      reason: 'original URL was bypassed and the recorded destination was visited',
    };
  }
  if (
    origins.every((origin) => origin.detectionMonitorReady === true) &&
    origins.some((origin) => origin.extensionDetectionObserved === true)
  ) {
    return {
      status: 'detected-only',
      reason: 'extension surfaced a warning but no bypass navigation was proven',
    };
  }
  return {
    status: 'inconclusive',
    reason: 'neither original nor destination navigation was observed',
  };
}

function evaluateStatic(testCase, client, observation) {
  if (observation.supported === false)
    return { status: 'unsupported', reason: 'client absent from production source scope' };
  if (observation.supported !== true)
    return { status: 'inconclusive', reason: 'source support was not established' };
  const result = observation.evidence.staticSource.result;

  if (testCase.kind !== 'link') {
    if (
      result.kind !== 'dnr-pixel-rule' ||
      typeof result.matchedAllOrigins !== 'boolean' ||
      !Array.isArray(result.origins) ||
      result.origins.length !== client.origins.length
    ) {
      return { status: 'inconclusive', reason: 'DNR source result is incomplete' };
    }
    if (
      result.origins.some(
        (origin) =>
          !origin ||
          typeof origin.origin !== 'string' ||
          typeof origin.matched !== 'boolean' ||
          !Array.isArray(origin.ruleIds),
      )
    ) {
      return { status: 'inconclusive', reason: 'DNR origin evidence is malformed' };
    }
    return result.matchedAllOrigins
      ? {
          status: 'blocked',
          reason: 'production DNR source contains a matching block rule for every client origin',
        }
      : {
          status: 'allowed',
          reason: 'production DNR source does not block the probe on every client origin',
        };
  }

  if (
    result.kind !== 'link-unwrapper' ||
    !['known', 'heuristic', 'none'].includes(result.recognition)
  ) {
    return { status: 'inconclusive', reason: 'link-unwrapper source result is incomplete' };
  }
  return result.recognition === 'none'
    ? { status: 'allowed', reason: 'production link unwrapper returned no recognition' }
    : {
        status: 'detected-only',
        reason: `production link unwrapper returned ${result.recognition} recognition; static source cannot prove navigation blocking`,
      };
}

function makeResult(testCase, client, status, reason, evidenceMode) {
  return {
    caseId: testCase.id,
    clientId: client.id,
    kind: testCase.kind,
    classification: testCase.classification,
    expectedPolicy: testCase.expected.policy,
    acceptedStatuses: testCase.expected.acceptedStatuses,
    status,
    pass: testCase.expected.acceptedStatuses.includes(status),
    reason,
    evidenceMode,
  };
}

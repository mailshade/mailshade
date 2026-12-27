/**
 * One-time disclosure for the 1.2.2 local-history recovery grace change.
 *
 * Only existing profiles upgraded from 1.2.0 or earlier are marked. Fresh
 * installs receive the same disclosure in onboarding before any inbox grant,
 * while later versions must not resurrect an acknowledgement.
 */

export const HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY =
  'mailshade.disclosure.historyRetentionGrace.v1';

export interface HistoryRetentionDisclosureState {
  pending: boolean;
  requiredAt?: number;
  acknowledgedAt?: number;
}

const DISCLOSURE_CUTOFF = [1, 2, 0] as const;

function localStorage(): chrome.storage.StorageArea | undefined {
  if (typeof chrome === 'undefined') return undefined;
  return chrome.storage?.local;
}

export function requiresHistoryRetentionDisclosure(previousVersion: string | undefined): boolean {
  const parsed = parseVersion(previousVersion);
  if (!parsed) return false;
  for (let index = 0; index < DISCLOSURE_CUTOFF.length; index += 1) {
    const part = parsed[index] ?? 0;
    const cutoff = DISCLOSURE_CUTOFF[index] ?? 0;
    if (part < cutoff) return true;
    if (part > cutoff) return false;
  }
  return true;
}

export async function markHistoryRetentionDisclosureRequired(
  previousVersion: string | undefined,
  now: number = Date.now(),
): Promise<boolean> {
  if (!requiresHistoryRetentionDisclosure(previousVersion)) return false;
  const storage = localStorage();
  if (!storage) return false;
  const current = await readState(storage);
  if (current.acknowledgedAt) return false;
  await storage.set({
    [HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY]: {
      pending: true,
      requiredAt: current.requiredAt ?? now,
    } satisfies HistoryRetentionDisclosureState,
  });
  return true;
}

export async function isHistoryRetentionDisclosurePending(): Promise<boolean> {
  const storage = localStorage();
  if (!storage) return false;
  return (await readState(storage)).pending;
}

export async function acknowledgeHistoryRetentionDisclosure(
  now: number = Date.now(),
): Promise<void> {
  const storage = localStorage();
  if (!storage) throw new Error('local-storage-unavailable');
  const current = await readState(storage);
  await storage.set({
    [HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY]: {
      pending: false,
      ...(current.requiredAt ? { requiredAt: current.requiredAt } : {}),
      acknowledgedAt: now,
    } satisfies HistoryRetentionDisclosureState,
  });
}

async function readState(
  storage: chrome.storage.StorageArea,
): Promise<HistoryRetentionDisclosureState> {
  const result = await storage.get(HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY);
  const candidate = result?.[HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY] as
    | Partial<HistoryRetentionDisclosureState>
    | undefined;
  return {
    pending: candidate?.pending === true,
    ...(typeof candidate?.requiredAt === 'number' ? { requiredAt: candidate.requiredAt } : {}),
    ...(typeof candidate?.acknowledgedAt === 'number'
      ? { acknowledgedAt: candidate.acknowledgedAt }
      : {}),
  };
}

function parseVersion(version: string | undefined): [number, number, number] | undefined {
  if (!version) return undefined;
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

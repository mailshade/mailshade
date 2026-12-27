import type { ClientId } from './types';

/** Private background-to-content probe. It never carries page data. */
export const CONTENT_HEALTH_PROBE_TYPE = 'content:health-probe' as const;

/** Exact acknowledgement expected from the requested content runtime. */
export const CONTENT_HEALTH_READY_TYPE = 'content:health-ready' as const;

export interface ContentHealthProbe {
  type: typeof CONTENT_HEALTH_PROBE_TYPE;
  runtimeId: string;
}

export interface ContentHealthReady {
  type: typeof CONTENT_HEALTH_READY_TYPE;
  runtimeId: string;
}

/**
 * Sanitized popup-facing result. URLs, titles, page text, and browser errors
 * deliberately never cross this boundary.
 */
export type ActiveTabHealth =
  | { state: 'unsupported' }
  | {
      state: 'disabled' | 'permission-required' | 'ready' | 'repaired';
      client: ClientId;
    }
  | { state: 'unavailable'; client?: ClientId };

const CLIENT_IDS = new Set<ClientId>([
  'gmail',
  'outlook',
  'office365',
  'superhuman',
  'yahoo',
  'protonmail',
]);

/** Reject malformed or over-disclosing background responses at the UI boundary. */
export function isActiveTabHealth(value: unknown): value is ActiveTabHealth {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as { state?: unknown; client?: unknown };
  const keys = Object.keys(candidate);
  if (keys.some((key) => key !== 'state' && key !== 'client')) return false;
  if (candidate.state === 'unsupported') return keys.length === 1;
  if (candidate.state === 'unavailable') {
    return (
      candidate.client === undefined ||
      (typeof candidate.client === 'string' && CLIENT_IDS.has(candidate.client as ClientId))
    );
  }
  if (
    candidate.state !== 'disabled' &&
    candidate.state !== 'permission-required' &&
    candidate.state !== 'ready' &&
    candidate.state !== 'repaired'
  ) {
    return false;
  }
  return typeof candidate.client === 'string' && CLIENT_IDS.has(candidate.client as ClientId);
}

export function isContentHealthProbe(value: unknown): value is ContentHealthProbe {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { type?: unknown; runtimeId?: unknown };
  return (
    candidate.type === CONTENT_HEALTH_PROBE_TYPE &&
    typeof candidate.runtimeId === 'string' &&
    candidate.runtimeId.length > 0
  );
}

export function isContentHealthReady(
  value: unknown,
  expectedRuntimeId: string,
): value is ContentHealthReady {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { type?: unknown; runtimeId?: unknown };
  return candidate.type === CONTENT_HEALTH_READY_TYPE && candidate.runtimeId === expectedRuntimeId;
}

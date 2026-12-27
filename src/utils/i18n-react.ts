/**
 * React bridge for the runtime i18n engine.
 *
 * Kept separate so the vanilla popup and content-script bundles never import
 * React merely to call t().
 */

import { useMemo, useSyncExternalStore } from 'react';
import { getI18nRevision, subscribeI18n, t } from './i18n';

export type Translate = typeof t;

export function useT(): Translate {
  const revision = useSyncExternalStore(subscribeI18n, getI18nRevision, getI18nRevision);
  return useMemo<Translate>(() => {
    // Reading the revision here intentionally gives the returned translator a
    // new identity. Components with useMemo/useCallback dependencies on `t`
    // must recompute their translated copy after a locale switch.
    void revision;
    return (key, substitutions) => t(key, substitutions);
  }, [revision]);
}

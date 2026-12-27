/**
 * Options page — full settings shell.
 * Spec: docs/02-screens-ui.md §5 / phase1-w3-t5.
 *
 * Layout: sidebar navigation + active-section panel
 * (SettingsLayout in src/ui/components/SettingsSection.tsx).
 *
 * Sections (9): General, Clients, Blocking, Senders (Pro), Domains,
 * Reports, Privacy, Upgrade, About.
 *
 * Section selection is driven by location.hash so #upgrade deep-links
 * from TrialBanner work. Settings + license state hydrate from
 * chrome.storage.sync / chrome.storage.local on mount; every mutation
 * flushes through the background settings writer → chrome.storage.sync,
 * so reload-survival is automatic.
 *
 * Performance:
 *   - The Upgrade section pulls in 4 pricing cards + license-key input.
 *     React.lazy + Suspense keeps it out of the initial chunk so the
 *     options page first paint stays well under 280KB (the bundle cap).
 */

import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useT } from '../../utils/i18n-react';
import { activateLocale } from '../../utils/i18n';
import { SettingsLayout, type SectionDescriptor } from '../../ui/components/SettingsSection';
import { ToastProvider } from '../../ui/Toast';
import {
  applySettingsListMutation,
  DEFAULT_SETTINGS,
  getSettings,
  mergeSettings,
  requestSettingsListMutation,
  requestSettingsUpdate,
  SETTINGS_STORAGE_KEY,
} from '../../core/settings';
import { isPro } from '../../core/featureGate';
import type {
  LicenseState,
  MailshadeDataExport,
  RuntimeNotification,
  Settings,
  SettingsListMutation,
  SettingsPatch,
} from '../../core/types';
import { downloadJson } from '../../utils/csv';
import { fetchLicense as fetchLicenseRpc } from '../../utils/popupBridge';
import { applyAppearance } from '../../utils/appearance';
import { useEntitlementClock } from '../../utils/useEntitlementClock';
import { HistoryRetentionDisclosure } from '../../ui/components/HistoryRetentionDisclosure';
import GeneralSection from './sections/General';
import ClientsSection from './sections/Clients';
import BlockingSection from './sections/Blocking';
import SendersSection from './sections/Senders';
import DomainsSection from './sections/Domains';
import ReportsSection from './sections/Reports';
import PrivacySection from './sections/Privacy';
import AboutSection from './sections/About';

const UpgradeSection = lazy(() => import('./sections/Upgrade'));

const SECTION_IDS = [
  'general',
  'clients',
  'blocking',
  'senders',
  'domains',
  'reports',
  'privacy',
  'upgrade',
  'about',
] as const;
type SectionId = (typeof SECTION_IDS)[number];

function readHashSection(): SectionId | undefined {
  const raw =
    typeof window !== 'undefined' && window.location?.hash
      ? window.location.hash.replace(/^#/, '')
      : '';
  return (SECTION_IDS as readonly string[]).includes(raw) ? (raw as SectionId) : undefined;
}

export default function App() {
  const t = useT();
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const { theme, reduceMotion } = settings;
  const settingsRef = useRef<Settings>(DEFAULT_SETTINGS);
  const patchRevisionRef = useRef(0);
  const pendingPatchesRef = useRef(0);
  const storageRefreshQueuedRef = useRef(false);
  const storageRevisionRef = useRef(0);
  const licenseRevisionRef = useRef(0);
  const [license, setLicenseState] = useState<LicenseState | null>(null);
  const entitlementRevision = useEntitlementClock(license);
  const [activeId, setActiveId] = useState<SectionId>(readHashSection() ?? 'general');
  const [loaded, setLoaded] = useState(false);

  const replaceSettings = useCallback((next: Settings) => {
    settingsRef.current = next;
    setSettings(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const storageRevisionAtStart = storageRevisionRef.current;
    const patchRevisionAtStart = patchRevisionRef.current;
    const licenseRevisionAtStart = licenseRevisionRef.current;
    void Promise.all([getSettings(), fetchLicenseRpc()])
      .then(async ([s, l]) => {
        if (cancelled) return;
        if (
          storageRevisionRef.current === storageRevisionAtStart &&
          patchRevisionRef.current === patchRevisionAtStart &&
          pendingPatchesRef.current === 0
        ) {
          // main.tsx finishes its first catalog read before React mounts.
          // Reconcile the App's own settings snapshot as part of the listener
          // handoff so a locale change in that narrow window is not missed.
          await activateLocale(s.locale).catch((error: unknown) => {
            console.error('[options] Failed to reconcile hydrated locale', error);
          });
          if (
            !cancelled &&
            storageRevisionRef.current === storageRevisionAtStart &&
            patchRevisionRef.current === patchRevisionAtStart &&
            pendingPatchesRef.current === 0
          ) {
            replaceSettings(s);
          }
        }
        if (cancelled) return;
        if (!cancelled && l && licenseRevisionRef.current === licenseRevisionAtStart) {
          setLicenseState(l);
        }
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [replaceSettings]);

  useEffect(() => {
    const onMessage = (message: unknown): undefined => {
      const notification = message as Partial<RuntimeNotification>;
      if (notification?.type === 'license:changed') {
        licenseRevisionRef.current += 1;
        setLicenseState(notification.license ?? null);
      }
      return undefined;
    };
    try {
      browser.runtime.onMessage.addListener(onMessage);
    } catch {
      return;
    }
    return () => {
      try {
        browser.runtime.onMessage.removeListener(onMessage);
      } catch {
        // background/test harness may already be gone
      }
    };
  }, []);

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'sync' || !changes[SETTINGS_STORAGE_KEY]) return;
      const storageRevision = ++storageRevisionRef.current;
      if (pendingPatchesRef.current > 0) {
        storageRefreshQueuedRef.current = true;
        return;
      }
      void getSettings().then(async (next) => {
        if (storageRevision !== storageRevisionRef.current) return;
        if (pendingPatchesRef.current > 0) {
          storageRefreshQueuedRef.current = true;
          return;
        }
        await activateLocale(next.locale).catch((error: unknown) => {
          console.error('[options] Failed to apply externally changed locale', error);
        });
        if (storageRevision !== storageRevisionRef.current) return;
        if (pendingPatchesRef.current > 0) {
          storageRefreshQueuedRef.current = true;
          return;
        }
        replaceSettings(next);
        setLoaded(true);
      });
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, [replaceSettings]);

  useLayoutEffect(() => {
    // main.tsx has already applied persisted appearance before React mounts.
    // Do not overwrite it with DEFAULT_SETTINGS while this component's own
    // asynchronous settings hydration is still pending.
    if (!loaded) return;
    applyAppearance({ theme, reduceMotion });
  }, [loaded, theme, reduceMotion]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handler = () => {
      const next = readHashSection();
      if (next) setActiveId(next);
    };
    window.addEventListener('hashchange', handler);
    return () => window.removeEventListener('hashchange', handler);
  }, []);

  const handleSelect = useCallback((id: string) => {
    if ((SECTION_IDS as readonly string[]).includes(id)) {
      setActiveId(id as SectionId);
      if (typeof window !== 'undefined') {
        const nextHash = `#${id}`;
        if (window.location.hash !== nextHash) {
          window.location.hash = nextHash;
        }
      }
    }
  }, []);

  const handlePatch = useCallback(
    async (patch: SettingsPatch): Promise<boolean> => {
      const revision = ++patchRevisionRef.current;
      pendingPatchesRef.current += 1;
      const previous = settingsRef.current;
      replaceSettings(mergeSettings(previous, patch));

      try {
        // Start both operations immediately. The background keeps storage
        // writes in click order, while activateLocale independently rejects
        // stale catalog fetches so the latest visual choice wins.
        const persistence = requestSettingsUpdate(patch);
        const localeActivation = patch.locale
          ? activateLocale(patch.locale)
          : Promise.resolve(undefined);
        const [persisted] = await Promise.all([persistence, localeActivation]);
        // A slower, older write must never repaint over a newer UI choice.
        if (revision === patchRevisionRef.current) {
          replaceSettings(persisted);
          if (patch.locale && persisted.locale !== patch.locale) {
            await activateLocale(persisted.locale);
          }
        }
        return true;
      } catch (error) {
        console.error('[options] Failed to save settings', error);
        if (revision === patchRevisionRef.current) {
          const persisted = await getSettings().catch(() => previous);
          if (revision === patchRevisionRef.current) {
            replaceSettings(persisted);
            await activateLocale(persisted.locale).catch(() => {});
          }
        }
        return false;
      } finally {
        pendingPatchesRef.current -= 1;
        if (pendingPatchesRef.current === 0 && storageRefreshQueuedRef.current) {
          storageRefreshQueuedRef.current = false;
          const patchRevision = patchRevisionRef.current;
          const storageRevision = storageRevisionRef.current;
          const persisted = await getSettings().catch(() => null);
          if (
            persisted &&
            pendingPatchesRef.current === 0 &&
            patchRevision === patchRevisionRef.current &&
            storageRevision === storageRevisionRef.current
          ) {
            await activateLocale(persisted.locale).catch((error: unknown) => {
              console.error('[options] Failed to apply refreshed locale', error);
            });
            if (
              pendingPatchesRef.current === 0 &&
              patchRevision === patchRevisionRef.current &&
              storageRevision === storageRevisionRef.current
            ) {
              replaceSettings(persisted);
            }
          }
        }
      }
    },
    [replaceSettings],
  );

  const handleListMutation = useCallback(
    async (mutation: SettingsListMutation): Promise<boolean> => {
      const revision = ++patchRevisionRef.current;
      pendingPatchesRef.current += 1;
      const previous = settingsRef.current;
      replaceSettings(applySettingsListMutation(previous, mutation));

      try {
        const persisted = await requestSettingsListMutation(mutation);
        if (revision === patchRevisionRef.current) {
          replaceSettings(persisted);
        }
        return true;
      } catch (error) {
        console.error('[options] Failed to mutate settings list', error);
        if (revision === patchRevisionRef.current) {
          const persisted = await getSettings().catch(() => previous);
          if (revision === patchRevisionRef.current) {
            replaceSettings(persisted);
          }
        }
        return false;
      } finally {
        pendingPatchesRef.current -= 1;
        if (pendingPatchesRef.current === 0 && storageRefreshQueuedRef.current) {
          storageRefreshQueuedRef.current = false;
          const patchRevision = patchRevisionRef.current;
          const storageRevision = storageRevisionRef.current;
          const persisted = await getSettings().catch(() => null);
          if (
            persisted &&
            pendingPatchesRef.current === 0 &&
            patchRevision === patchRevisionRef.current &&
            storageRevision === storageRevisionRef.current
          ) {
            await activateLocale(persisted.locale).catch((error: unknown) => {
              console.error('[options] Failed to apply refreshed locale', error);
            });
            if (
              pendingPatchesRef.current === 0 &&
              patchRevision === patchRevisionRef.current &&
              storageRevision === storageRevisionRef.current
            ) {
              replaceSettings(persisted);
            }
          }
        }
      }
    },
    [replaceSettings],
  );

  const handleExport = useCallback(async () => {
    const result = (await browser.runtime.sendMessage({
      type: 'data:export',
    })) as MailshadeDataExport | { error?: string } | undefined;
    if (!result || 'error' in result || !('mailshade' in result)) {
      throw new Error(result && 'error' in result ? result.error : 'export-failed');
    }
    downloadJson(result, `mailshade-data-${new Date().toISOString().slice(0, 10)}.json`);
  }, []);

  const handleClearHistory = useCallback(async () => {
    const result = (await browser.runtime.sendMessage({ type: 'data:clear-history' })) as
      | { ok?: boolean; error?: string }
      | undefined;
    if (!result?.ok) throw new Error(result?.error ?? 'clear-history-failed');
  }, []);

  const handleClearAll = useCallback(async () => {
    const result = (await browser.runtime.sendMessage({ type: 'data:clear-all' })) as
      | { ok?: boolean; settings?: Settings; error?: string }
      | undefined;
    if (!result?.ok) throw new Error(result?.error ?? 'clear-all-failed');
    const next = result.settings ?? DEFAULT_SETTINGS;
    licenseRevisionRef.current += 1;
    setLicenseState(null);
    replaceSettings(next);
    await activateLocale(next.locale).catch(() => {});
  }, [replaceSettings]);

  const handleLicenseActivated = useCallback((next: LicenseState) => {
    licenseRevisionRef.current += 1;
    setLicenseState(next);
  }, []);

  // The hook's revision is the render trigger; entitlement itself remains a
  // pure calculation against the current wall clock.
  void entitlementRevision;
  const pro = isPro(license ?? undefined, Date.now());

  const sections: ReadonlyArray<SectionDescriptor> = useMemo(
    () => [
      { id: 'general', label: t('section_general') },
      { id: 'clients', label: t('section_clients') },
      { id: 'blocking', label: t('section_blocking') },
      { id: 'senders', label: t('section_senders'), pro: true },
      { id: 'domains', label: t('section_domains') },
      { id: 'reports', label: t('section_reports') },
      { id: 'privacy', label: t('section_privacy') },
      { id: 'upgrade', label: t('section_upgrade') },
      { id: 'about', label: t('section_about') },
    ],
    [t],
  );

  const goUpgrade = useCallback(() => handleSelect('upgrade'), [handleSelect]);

  return (
    <ToastProvider
      defaultCloseLabel={t('toast_dismiss_label')}
      regionLabel={t('toast_region_label')}
      enabled={settings.showToasts}
    >
      <div className="min-h-screen bg-bg-primary text-text-primary" data-testid="options-root">
        <SettingsLayout
          sections={sections}
          activeId={activeId}
          onSelect={handleSelect}
          title={t('settings_title')}
          subtitle={t('settings_subtitle')}
          proLabel={t('pro_badge_label')}
        >
          <HistoryRetentionDisclosure />
          {!loaded ? (
            <p className="text-sm text-text-secondary" data-testid="options-loading">
              {t('loading')}
            </p>
          ) : (
            <>
              {activeId === 'general' ? (
                <GeneralSection settings={settings} onPatch={handlePatch} />
              ) : null}
              {activeId === 'clients' ? (
                <ClientsSection settings={settings} onPatch={handlePatch} />
              ) : null}
              {activeId === 'blocking' ? (
                <BlockingSection settings={settings} onPatch={handlePatch} />
              ) : null}
              {activeId === 'senders' ? (
                <SendersSection
                  settings={settings}
                  isPro={pro}
                  onListMutation={handleListMutation}
                  onUpgradeClick={goUpgrade}
                />
              ) : null}
              {activeId === 'domains' ? (
                <DomainsSection settings={settings} onListMutation={handleListMutation} />
              ) : null}
              {activeId === 'reports' ? (
                <ReportsSection settings={settings} isPro={pro} onPatch={handlePatch} />
              ) : null}
              {activeId === 'privacy' ? (
                <PrivacySection
                  settings={settings}
                  onPatch={handlePatch}
                  onExport={handleExport}
                  onClearHistory={handleClearHistory}
                  onClearAll={handleClearAll}
                />
              ) : null}
              {activeId === 'upgrade' ? (
                <Suspense
                  fallback={
                    <p className="text-sm text-text-secondary" data-testid="upgrade-loading">
                      {t('loading')}
                    </p>
                  }
                >
                  <UpgradeSection license={license} onActivated={handleLicenseActivated} />
                </Suspense>
              ) : null}
              {activeId === 'about' ? <AboutSection /> : null}
            </>
          )}
        </SettingsLayout>
      </div>
    </ToastProvider>
  );
}

/**
 * Onboarding root — 4-step flow.
 * Spec — docs/02-screens-ui.md §6 / phase1-w3-t4.
 *
 * 1. Welcome
 * 2. Choose mail clients (chrome.permissions.request per checked client)
 * 3. Trial activated
 * 4. First action — "Open inbox" / "View dashboard"
 *
 * On step 4 completion we:
 *   • ask the background to atomically persist onboarding + seed the trial
 *   • chrome.tabs.create({ url: <selected inbox or report> })
 */

import { useCallback, useRef, useState } from 'react';
import { useT } from '../../utils/i18n-react';
import type { ClientId } from '../../core/types';
import { requestOnboardingCompletion } from '../../core/onboarding';
import { StepIndicator } from '../../ui/components/StepIndicator';
import { ToastProvider, useToast } from '../../ui/Toast';
import Welcome from './steps/Welcome';
import ClientsPicker from './steps/ClientsPicker';
import TrialActivated from './steps/TrialActivated';
import FirstAction, { type FirstActionChoice } from './steps/FirstAction';

export const TOTAL_STEPS = 4;

const REPORT_URL = '/report.html';
const CLIENT_INBOX_URLS: Record<ClientId, string> = {
  gmail: 'https://mail.google.com/',
  outlook: 'https://outlook.live.com/mail/',
  office365: 'https://outlook.office.com/mail/',
  superhuman: 'https://mail.superhuman.com/',
  yahoo: 'https://mail.yahoo.com/',
  protonmail: 'https://mail.proton.me/u/0/inbox',
};

interface TabsLike {
  create: (opts: { url: string }) => unknown;
}

interface RuntimeLike {
  getURL?: (path: string) => string;
}

function openTab(url: string): void {
  const tabs =
    typeof chrome !== 'undefined' ? (chrome as unknown as { tabs?: TabsLike }).tabs : undefined;
  if (!tabs) return;
  try {
    void tabs.create({ url });
  } catch {
    // test harness / non-Chromium — ignore
  }
}

function resolveExtensionUrl(path: string): string {
  const runtime =
    typeof chrome !== 'undefined'
      ? (chrome as unknown as { runtime?: RuntimeLike }).runtime
      : undefined;
  if (!runtime?.getURL) return path;
  try {
    return runtime.getURL(path);
  } catch {
    return path;
  }
}

function OnboardingShell() {
  const t = useT();
  const toast = useToast();
  const [step, setStep] = useState(0);
  const [grantedClients, setGrantedClients] = useState<ClientId[]>([]);
  const finishingRef = useRef(false);
  const [finishing, setFinishing] = useState(false);

  const goNext = useCallback(() => {
    setStep((s) => Math.min(s + 1, TOTAL_STEPS - 1));
  }, []);
  const goBack = useCallback(() => {
    if (finishingRef.current) return;
    setStep((s) => Math.max(s - 1, 0));
  }, []);

  const handleClientsContinue = useCallback(
    (granted: ClientId[]) => {
      setGrantedClients(granted);
      if (granted.length > 0) {
        toast.show({
          variant: 'whitelisted',
          message: t('toast_onboarding_clients_enabled', [String(granted.length)]),
        });
      }
      setStep(2);
    },
    [toast, t],
  );

  const handleFinish = useCallback(
    async (choice: FirstActionChoice) => {
      // Completion is one-shot. The ref closes the same-task double-click and
      // Back-button race before React can paint the disabled state.
      if (finishingRef.current) return;
      finishingRef.current = true;
      setFinishing(true);

      // Side effects first — finish bookkeeping before we hand the tab away.
      try {
        await requestOnboardingCompletion(grantedClients);
      } catch {
        finishingRef.current = false;
        setFinishing(false);
        toast.show({ variant: 'error', message: t('toast_onboarding_finish_error') });
        return;
      }

      if (choice === 'open-inbox') {
        const targetClient = grantedClients[0];
        openTab(targetClient ? CLIENT_INBOX_URLS[targetClient] : resolveExtensionUrl(REPORT_URL));
      } else {
        openTab(resolveExtensionUrl(REPORT_URL));
      }
    },
    [grantedClients, toast, t],
  );

  return (
    <div
      data-testid="onboarding-root"
      data-step={String(step)}
      className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center gap-10 p-12 text-text-primary"
    >
      <header className="w-full">
        <StepIndicator current={step} total={TOTAL_STEPS} label={t('onboarding_progress_label')} />
      </header>

      <main className="w-full">
        {step === 0 ? <Welcome onContinue={goNext} /> : null}
        {step === 1 ? <ClientsPicker onBack={goBack} onContinue={handleClientsContinue} /> : null}
        {step === 2 ? <TrialActivated onBack={goBack} onContinue={goNext} /> : null}
        {step === 3 ? (
          <FirstAction
            primaryClient={grantedClients[0]}
            finishing={finishing}
            onBack={goBack}
            onChooseClients={() => {
              if (!finishingRef.current) setStep(1);
            }}
            onFinish={handleFinish}
          />
        ) : null}
      </main>
    </div>
  );
}

export default function App() {
  const t = useT();

  return (
    <ToastProvider
      defaultCloseLabel={t('toast_dismiss_label')}
      regionLabel={t('toast_region_label')}
    >
      <OnboardingShell />
    </ToastProvider>
  );
}

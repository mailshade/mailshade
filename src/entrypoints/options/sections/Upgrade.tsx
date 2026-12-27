/**
 * Upgrade section — 4 pricing cards + license-key input.
 *
 * Pricing tiers (docs/03-pricing-tiers.md):
 *   - Founders Lifetime — $19, lifetime, founder badge
 *   - Lifetime          — $59, lifetime
 *   - Annual            — $29/yr
 *   - Monthly           — $3.99/mo
 *
 * Checkout goes through auth.mailshade.org so the extension can bind each
 * payment to a local one-shot activation token. The success page only gets
 * `checkout_id`; the license key is returned to the installed extension.
 *
 * The license-key input rides on top of the cards. On a successful
 * activate it fires onActivated(license), which the parent uses to
 * refresh license state and toast "Pro features unlocked".
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getLocale } from '../../../utils/i18n';
import { useT } from '../../../utils/i18n-react';
import { SectionShell } from '../../../ui/components/SettingsSection';
import { UpgradePricingCard } from '../../../ui/components/UpgradePricingCard';
import { LicenseKeyInput } from '../../../ui/components/LicenseKeyInput';
import type { LicenseState } from '../../../core/types';
import {
  CHECKOUT_ATTEMPTS_STORAGE_KEY,
  getIssuedCheckoutIds,
  type CheckoutPlanId,
  type CheckoutResume,
} from '../../../core/checkoutActivation';
import {
  BILLING_COUNTRIES,
  formatCheckoutPrice,
  readCheckoutPrices,
  type CheckoutPrice,
  type CheckoutPricing,
} from '../../../core/billingCheckout';
import { requestPaidPermissions } from '../../../core/paidPermissions';

export interface UpgradeSectionProps {
  license: LicenseState | null;
  onActivated?: (license: LicenseState) => void;
}

type BillingPortalState = 'idle' | 'loading' | 'opened' | 'fallback';
type CheckoutBusy = CheckoutPlanId | null;
type CheckoutError = CheckoutPlanId | null;
const USD_PRICES: Record<CheckoutPlanId, number> = {
  founders: 1900,
  lifetime: 5900,
  annual: 2900,
  monthly: 399,
};

interface BillingPortalResponse {
  ok?: boolean;
  usedFallback?: boolean;
}

interface CheckoutResponse {
  ok?: boolean;
  error?: string;
  checkoutId?: string;
  tabStatus?: 'opened' | 'focused' | 'choose';
  tabId?: number;
}

function sendRuntimeMessage<T>(msg: unknown): Promise<T> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return Promise.reject(new Error('chrome.runtime unavailable'));
  }
  return new Promise((resolve, reject) => {
    try {
      const ret = (
        chrome.runtime.sendMessage as (
          msg: unknown,
          cb?: (response: T) => void,
        ) => Promise<T> | undefined
      )(msg, (response: T) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message ?? 'sendMessage failed'));
          return;
        }
        resolve(response);
      });
      if (ret && typeof ret.then === 'function') ret.then(resolve, reject);
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

async function openBillingPortal(): Promise<BillingPortalResponse> {
  if (!(await requestPaidPermissions('portal'))) {
    throw new Error('billing permission denied');
  }
  return sendRuntimeMessage<BillingPortalResponse>({ type: 'billing:portal' });
}

async function openCheckout(
  plan: CheckoutPlanId,
  price?: CheckoutPrice,
  resume?: CheckoutResume,
): Promise<CheckoutResponse> {
  if (!(await requestPaidPermissions('checkout'))) {
    throw new Error('checkout permission denied');
  }
  return sendRuntimeMessage<CheckoutResponse>({
    type: 'billing:checkout',
    plan,
    ...(price ? { price } : {}),
    ...(resume ? { resume } : {}),
  });
}

export default function UpgradeSection({ license, onActivated }: UpgradeSectionProps) {
  const t = useT();
  const browserLocale = navigator.language || 'en-US';
  const displayLocale = getLocale();
  const [billingCountry, setBillingCountry] = useState(() => {
    try {
      const country = new Intl.Locale(browserLocale).region ?? '';
      return BILLING_COUNTRIES.includes(country) ? country : '';
    } catch {
      return '';
    }
  });
  const billingCountries = useMemo(() => {
    const names = new Intl.DisplayNames(displayLocale, { type: 'region' });
    const collator = new Intl.Collator(displayLocale);
    return BILLING_COUNTRIES.map((code) => ({ code, label: names.of(code) ?? code })).sort((a, b) =>
      collator.compare(a.label, b.label),
    );
  }, [displayLocale]);
  const [pricing, setPricing] = useState<CheckoutPricing | null>(null);
  const [pricingRequest, setPricingRequest] = useState(0);
  const [portalState, setPortalState] = useState<BillingPortalState>('idle');
  const [checkoutBusy, setCheckoutBusy] = useState<CheckoutBusy>(null);
  const [checkoutError, setCheckoutError] = useState<CheckoutError>(null);
  const [issuedCheckouts, setIssuedCheckouts] = useState<Partial<Record<CheckoutPlanId, string>>>(
    {},
  );
  const hasIssuedCheckout = Object.keys(issuedCheckouts).length > 0;
  const [usdConfirmation, setUsdConfirmation] = useState<{
    plan: CheckoutPlanId;
    price: CheckoutPrice;
    regionalUnavailable: boolean;
    priceChanged: boolean;
  } | null>(null);
  const [checkoutChoice, setCheckoutChoice] = useState<{
    plan: CheckoutPlanId;
    checkoutId: string;
    tabId: number;
  } | null>(null);
  const billingCountrySelect = useRef<HTMLSelectElement>(null);
  const firstCheckoutChoice = useRef<HTMLButtonElement>(null);
  const usdFallbackButton = useRef<HTMLButtonElement>(null);
  const checkoutErrorMessage = useRef<HTMLParagraphElement>(null);
  const checkoutFocusPlan = useRef<CheckoutPlanId | null>(null);
  const hasActiveLicense = Boolean(license?.licenseKey && !license.licenseRevoked);

  useEffect(() => {
    if (hasActiveLicense) return;
    let active = true;
    void readCheckoutPrices(billingCountry).then((result) => {
      if (active) setPricing(result);
    });
    return () => {
      active = false;
    };
  }, [billingCountry, hasActiveLicense, pricingRequest]);

  useEffect(() => {
    if (hasActiveLicense) return;
    let active = true;
    const refresh = () => {
      void getIssuedCheckoutIds()
        .then((ids) => {
          if (active) setIssuedCheckouts(ids);
        })
        .catch(() => undefined);
    };
    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area === 'local' && changes[CHECKOUT_ATTEMPTS_STORAGE_KEY]) refresh();
    };
    chrome.storage.onChanged?.addListener(onStorageChange);
    refresh();
    return () => {
      active = false;
      chrome.storage.onChanged?.removeListener(onStorageChange);
    };
  }, [hasActiveLicense]);

  useEffect(() => {
    if (checkoutChoice) {
      firstCheckoutChoice.current?.focus();
    } else if (usdConfirmation) {
      usdFallbackButton.current?.focus();
    } else if (!checkoutBusy && checkoutFocusPlan.current) {
      const action = document.querySelector<HTMLButtonElement>(
        `#mailshade-upgrade-checkout-${checkoutFocusPlan.current}`,
      );
      if (action && !action.disabled) action.focus();
      else checkoutErrorMessage.current?.focus();
      checkoutFocusPlan.current = null;
    }
  }, [checkoutBusy, checkoutChoice, usdConfirmation]);

  const featuresPro = [
    t('upgrade_feature_unlimited_history'),
    t('upgrade_feature_full_sender_list'),
    t('upgrade_feature_link_unwrap'),
    t('upgrade_feature_custom_domains'),
  ];

  const handleManagePurchase = useCallback(async () => {
    setPortalState('loading');
    try {
      const result = await openBillingPortal();
      setPortalState(result.usedFallback ? 'fallback' : 'opened');
    } catch {
      setPortalState('fallback');
    }
  }, []);

  const refreshPricing = useCallback(() => {
    setPricing(null);
    setPricingRequest((request) => request + 1);
  }, []);

  const handleCheckout = useCallback(
    async (plan: CheckoutPlanId, price?: CheckoutPrice, resume?: CheckoutResume) => {
      if (checkoutBusy || (!price && !resume && pricing?.status !== 'lemon')) return;
      checkoutFocusPlan.current = plan;
      setCheckoutBusy(plan);
      setCheckoutError(null);
      setCheckoutChoice(null);
      setUsdConfirmation(null);
      try {
        const result = await openCheckout(plan, price, resume);
        if (!result?.ok) {
          if (result?.error === 'checkout-already-issued' && result.checkoutId) {
            setIssuedCheckouts((ids) => ({ ...ids, [plan]: result.checkoutId }));
            return;
          }
          if (!price && !resume && result?.error === 'checkout-price-unavailable') {
            refreshPricing();
          }
          if (
            price &&
            (result?.error === 'checkout-price-unavailable' ||
              result?.error === 'checkout-price-changed')
          ) {
            const usdPricing = await readCheckoutPrices('US');
            const usd = usdPricing.status === 'polar' ? usdPricing.prices[plan] : undefined;
            if (usd?.currency === 'usd') {
              const regionalUnavailable =
                price.currency !== 'usd' ||
                (usdConfirmation?.plan === plan && usdConfirmation.regionalUnavailable);
              setUsdConfirmation({
                plan,
                price: usd,
                regionalUnavailable,
                priceChanged: result.error === 'checkout-price-changed',
              });
              return;
            }
          }
          setCheckoutError(plan);
        } else if (
          result.tabStatus === 'choose' &&
          result.checkoutId &&
          typeof result.tabId === 'number'
        ) {
          setCheckoutChoice({ plan, checkoutId: result.checkoutId, tabId: result.tabId });
        }
      } catch {
        setCheckoutError(plan);
      } finally {
        setCheckoutBusy(null);
      }
    },
    [checkoutBusy, pricing, refreshPricing, usdConfirmation],
  );

  const ctaLabel = useCallback(
    (plan: CheckoutPlanId) =>
      checkoutBusy === plan ? t('pricing_cta_loading') : t('pricing_cta_buy'),
    [checkoutBusy, t],
  );

  const prices = pricing?.status === 'polar' ? pricing.prices : {};
  const priceLabel = (plan: CheckoutPlanId) => {
    if (issuedCheckouts[plan]) return '—';
    const price = prices[plan];
    if (price) return formatCheckoutPrice(price, browserLocale);
    return pricing?.status === 'lemon' ? `$${USD_PRICES[plan] / 100}` : '—';
  };
  const checkoutDisabled = (plan: CheckoutPlanId) =>
    checkoutBusy !== null || (pricing?.status !== 'lemon' && !prices[plan]);
  const quotedPlans = Object.keys(prices) as CheckoutPlanId[];
  const hasSelectablePrice = quotedPlans.some((plan) => !issuedCheckouts[plan]);
  const missingPrice =
    pricing?.status === 'unavailable' ||
    (pricing?.status === 'polar' && quotedPlans.length < Object.keys(USD_PRICES).length);
  const checkoutPriceChangedMessage = usdConfirmation?.priceChanged
    ? t('pricing_checkout_price_changed', [
        formatCheckoutPrice(usdConfirmation.price, browserLocale),
      ])
    : '';

  const checkoutFeedback = (plan: CheckoutPlanId) => {
    if (usdConfirmation?.plan === plan) {
      const usd = formatCheckoutPrice(usdConfirmation.price, browserLocale);
      return (
        <div className="space-y-2 text-xs">
          <p
            role={usdConfirmation.priceChanged ? undefined : 'status'}
            className="text-text-secondary"
          >
            {checkoutPriceChangedMessage ||
              t(
                usdConfirmation.regionalUnavailable
                  ? 'pricing_checkout_local_unavailable'
                  : 'pricing_checkout_error',
              )}
          </p>
          <button
            type="button"
            ref={usdFallbackButton}
            data-testid="checkout-use-usd"
            className="rounded px-2 py-1.5 text-accent underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() => void handleCheckout(plan, usdConfirmation.price)}
          >
            {t('pricing_checkout_use_usd', [usd])}
          </button>
        </div>
      );
    }

    return checkoutError === plan ? (
      <p
        role="alert"
        tabIndex={-1}
        ref={checkoutErrorMessage}
        className="text-xs text-danger"
        data-testid={`pricing-checkout-error-${plan}`}
      >
        {t('pricing_checkout_error')}
      </p>
    ) : null;
  };

  const checkoutActions = (plan: CheckoutPlanId) => {
    if (checkoutChoice?.plan !== plan) {
      const checkoutId = issuedCheckouts[plan];
      if (!checkoutId) return null;
      const priceHelpId = `mailshade-resume-price-${plan}`;
      return (
        <div className="space-y-2">
          <p id={priceHelpId} className="text-xs text-text-secondary">
            {t('pricing_checkout_resume_price')}
          </p>
          <button
            type="button"
            id={`mailshade-upgrade-checkout-${plan}`}
            data-testid={`checkout-resume-${plan}`}
            aria-describedby={priceHelpId}
            disabled={checkoutBusy !== null}
            className="rounded px-2 py-1.5 text-sm text-accent underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60"
            onClick={() => void handleCheckout(plan, undefined, { checkoutId })}
          >
            {checkoutBusy === plan ? t('pricing_cta_loading') : t('pricing_checkout_open_new_tab')}
          </button>
        </div>
      );
    }
    const { checkoutId, tabId } = checkoutChoice;
    return (
      <div className="space-y-2 text-xs">
        <p role="status" className="text-text-secondary">
          {t('pricing_checkout_tab_choice')}
        </p>
        <div className="flex flex-wrap gap-x-3 gap-y-2">
          <button
            type="button"
            data-testid="checkout-tab-focus"
            ref={firstCheckoutChoice}
            disabled={checkoutBusy !== null}
            className="rounded px-2 py-1.5 text-accent underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() =>
              void handleCheckout(plan, undefined, { checkoutId, tabId, action: 'focus' })
            }
          >
            {t('pricing_checkout_use_original_tab')}
          </button>
          <button
            type="button"
            data-testid="checkout-tab-reopen"
            disabled={checkoutBusy !== null}
            className="rounded px-2 py-1.5 text-accent underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() =>
              void handleCheckout(plan, undefined, { checkoutId, tabId, action: 'reopen' })
            }
          >
            {t('pricing_checkout_open_new_tab')}
          </button>
        </div>
      </div>
    );
  };

  return (
    <SectionShell id="upgrade" title={t('section_upgrade')} description={t('upgrade_intro')}>
      {hasActiveLicense ? (
        <div
          data-testid="upgrade-active-panel"
          className="space-y-4 rounded-md border border-success/40 bg-success/10 p-4 text-sm text-text-primary"
        >
          <div>
            <p className="font-semibold">{t('upgrade_already_pro')}</p>
            <p className="mt-1 text-text-secondary">{t('upgrade_paid_account_note')}</p>
          </div>
          <button
            type="button"
            data-testid="billing-manage-btn"
            disabled={portalState === 'loading'}
            onClick={() => {
              void handleManagePurchase();
            }}
            className="rounded bg-accent px-4 py-2 text-sm font-semibold text-[var(--text-on-accent)] hover:bg-accent-hover disabled:opacity-60"
          >
            {portalState === 'loading' ? t('billing_manage_loading') : t('billing_manage_button')}
          </button>
          {portalState === 'opened' || portalState === 'fallback' ? (
            <p
              data-testid="billing-portal-status"
              data-state={portalState}
              className={portalState === 'opened' ? 'text-success' : 'text-text-secondary'}
            >
              {portalState === 'opened'
                ? t('billing_manage_success')
                : t('billing_manage_fallback')}
            </p>
          ) : null}
          <div className="rounded border border-border-subtle bg-bg-primary/60 p-3">
            <h3 className="text-sm font-semibold text-text-primary">
              {t('upgrade_restore_title')}
            </h3>
            <p className="mt-1 text-xs text-text-secondary">{t('upgrade_restore_body')}</p>
          </div>
        </div>
      ) : null}
      {hasActiveLicense ? null : (
        <>
          <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
            {checkoutPriceChangedMessage}
          </p>
          <div
            data-testid="upgrade-restore-copy"
            className="rounded-md border border-border-subtle bg-bg-elevated p-4 text-sm text-text-secondary"
          >
            <p className="font-semibold text-text-primary">{t('upgrade_restore_title')}</p>
            <p className="mt-1">{t('upgrade_restore_body')}</p>
          </div>
          {pricing?.status !== 'lemon' ? (
            <div className="flex flex-col items-start gap-2">
              <label htmlFor="mailshade-billing-country" className="text-sm font-medium">
                {t('pricing_billing_country')}
              </label>
              <select
                id="mailshade-billing-country"
                ref={billingCountrySelect}
                value={billingCountry}
                disabled={checkoutBusy !== null}
                aria-describedby={hasIssuedCheckout ? 'mailshade-country-resume' : undefined}
                className="w-full max-w-sm rounded-md border border-border-subtle bg-bg-elevated px-3 py-2 text-sm text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60"
                onChange={(event) => {
                  setBillingCountry(event.currentTarget.value);
                  setPricing(null);
                  setCheckoutError(null);
                  setCheckoutChoice(null);
                  setUsdConfirmation(null);
                }}
              >
                <option value="">{t('pricing_billing_country_other')}</option>
                {billingCountries.map(({ code, label }) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
              {hasIssuedCheckout ? (
                <p id="mailshade-country-resume" className="text-xs text-text-secondary">
                  {t('pricing_billing_country_resume')}
                </p>
              ) : null}
            </div>
          ) : null}
          {pricing === null ? (
            <p role="status" className="text-sm text-text-secondary">
              {t('loading')}
            </p>
          ) : missingPrice ? (
            <div className="flex items-center gap-2 text-sm text-text-secondary">
              <p role="status">
                {t(
                  hasSelectablePrice
                    ? 'pricing_checkout_partial_unavailable'
                    : 'pricing_checkout_local_unavailable',
                )}
              </p>
              <button
                type="button"
                disabled={checkoutBusy !== null}
                className="rounded px-2 py-1 text-accent underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60"
                onClick={() => {
                  billingCountrySelect.current?.focus();
                  refreshPricing();
                }}
              >
                {t('tab_health_retry')}
              </button>
            </div>
          ) : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <UpgradePricingCard
              id="founders"
              title={t('pricing_founders_title')}
              priceLabel={priceLabel('founders')}
              features={featuresPro}
              onCheckout={() => void handleCheckout('founders', prices.founders)}
              checkoutActions={checkoutActions('founders')}
              busy={checkoutDisabled('founders')}
              ctaLabel={ctaLabel('founders')}
              comingSoonLabel={t('pricing_coming_soon')}
              badge={t('pricing_badge_founder')}
              featured
            >
              {checkoutFeedback('founders')}
            </UpgradePricingCard>
            <UpgradePricingCard
              id="lifetime"
              title={t('pricing_lifetime_title')}
              priceLabel={priceLabel('lifetime')}
              features={featuresPro}
              onCheckout={() => void handleCheckout('lifetime', prices.lifetime)}
              checkoutActions={checkoutActions('lifetime')}
              busy={checkoutDisabled('lifetime')}
              ctaLabel={ctaLabel('lifetime')}
              comingSoonLabel={t('pricing_coming_soon')}
            >
              {checkoutFeedback('lifetime')}
            </UpgradePricingCard>
            <UpgradePricingCard
              id="annual"
              title={t('pricing_annual_title')}
              priceLabel={priceLabel('annual')}
              features={featuresPro}
              onCheckout={() => void handleCheckout('annual', prices.annual)}
              checkoutActions={checkoutActions('annual')}
              busy={checkoutDisabled('annual')}
              ctaLabel={ctaLabel('annual')}
              comingSoonLabel={t('pricing_coming_soon')}
            >
              {checkoutFeedback('annual')}
            </UpgradePricingCard>
            <UpgradePricingCard
              id="monthly"
              title={t('pricing_monthly_title')}
              priceLabel={priceLabel('monthly')}
              features={featuresPro}
              onCheckout={() => void handleCheckout('monthly', prices.monthly)}
              checkoutActions={checkoutActions('monthly')}
              busy={checkoutDisabled('monthly')}
              ctaLabel={ctaLabel('monthly')}
              comingSoonLabel={t('pricing_coming_soon')}
            >
              {checkoutFeedback('monthly')}
            </UpgradePricingCard>
          </div>
          <div className="mt-6 rounded-md border border-border-subtle bg-bg-elevated p-4">
            <LicenseKeyInput
              placeholder={t('license_key_placeholder')}
              activateLabel={t('license_activate_button')}
              helperLabel={t('license_key_helper')}
              sellerLabel={t('license_seller_label')}
              sellerPlaceholder={t('license_seller_placeholder')}
              messages={{
                loading: t('license_state_loading'),
                valid: t('license_state_valid'),
                invalid: t('license_state_invalid'),
                revoked: t('license_state_revoked'),
                networkError: t('license_state_network_error'),
              }}
              onActivated={onActivated}
            />
          </div>
        </>
      )}
    </SectionShell>
  );
}

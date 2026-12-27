/** Detection sensitivity, supported link unwrapping, and in-page UI. */

import { useT } from '../../../utils/i18n-react';
import { SectionShell } from '../../../ui/components/SettingsSection';
import type { Settings, SettingsPatch } from '../../../core/types';

const LEVELS: ReadonlyArray<{ id: Settings['aggressiveness']; key: string }> = [
  { id: 'strict', key: 'settings_agg_strict' },
  { id: 'balanced', key: 'settings_agg_balanced' },
  { id: 'permissive', key: 'settings_agg_permissive' },
];

export interface BlockingSectionProps {
  settings: Settings;
  onPatch: (patch: SettingsPatch) => void;
}

export default function BlockingSection({ settings, onPatch }: BlockingSectionProps) {
  const t = useT();
  return (
    <SectionShell id="blocking" title={t('section_blocking')} description={t('blocking_intro')}>
      <div
        className="space-y-4 rounded-md border border-border-subtle bg-bg-elevated p-4"
        data-testid="tracker-protection-card"
      >
        <div>
          <h3 className="text-base font-semibold text-text-primary">{t('shield_tracker_title')}</h3>
          <p className="mt-1 text-sm text-text-secondary">{t('shield_tracker_description')}</p>
        </div>
        <fieldset>
          <legend className="text-sm font-medium text-text-primary">
            {t('settings_aggressiveness')}
          </legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {LEVELS.map((lvl) => (
              <label
                key={lvl.id}
                className={
                  'flex cursor-pointer items-center gap-2 rounded border px-3 py-1.5 text-sm ' +
                  (settings.aggressiveness === lvl.id
                    ? 'border-accent bg-accent/10 text-accent'
                    : 'border-border-subtle text-text-primary')
                }
              >
                <input
                  type="radio"
                  name="aggressiveness"
                  value={lvl.id}
                  checked={settings.aggressiveness === lvl.id}
                  onChange={() => onPatch({ aggressiveness: lvl.id })}
                  data-testid={`agg-${lvl.id}`}
                />
                {t(lvl.key)}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex items-center gap-2 text-sm text-text-primary">
          <input
            type="checkbox"
            data-testid="link-trackers-toggle"
            checked={settings.blockLinkTrackers}
            onChange={(e) => onPatch({ blockLinkTrackers: e.target.checked })}
          />
          {t('settings_block_link_trackers')}
        </label>
        <label className="flex items-center gap-2 text-sm text-text-primary">
          <input
            type="checkbox"
            data-testid="indicator-toggle"
            checked={settings.showInPageIndicator}
            onChange={(e) => onPatch({ showInPageIndicator: e.target.checked })}
          />
          {t('settings_show_indicator')}
        </label>
        <label className="flex items-center gap-2 text-sm text-text-primary">
          <input
            type="checkbox"
            data-testid="link-warning-toggle"
            checked={settings.showLinkWarning}
            onChange={(e) => onPatch({ showLinkWarning: e.target.checked })}
          />
          {t('settings_show_link_warning')}
        </label>
      </div>
      <fieldset
        className="space-y-3 rounded-md border border-border-subtle bg-bg-elevated p-4"
        data-testid="unknown-pixel-action-card"
      >
        <legend className="px-1 text-base font-semibold text-text-primary">
          {t('shield_unknown_pixel_action_title')}
        </legend>
        <p className="text-sm text-text-secondary">
          {t('shield_unknown_pixel_action_description')}
        </p>
        <label
          className={
            'flex cursor-pointer items-start gap-3 rounded border p-3 text-sm ' +
            (settings.unknownPixelAction === 'detect-only'
              ? 'border-accent bg-accent/10'
              : 'border-border-subtle')
          }
        >
          <input
            type="radio"
            name="unknown-pixel-action"
            value="detect-only"
            checked={settings.unknownPixelAction === 'detect-only'}
            onChange={() => onPatch({ unknownPixelAction: 'detect-only' })}
            data-testid="unknown-pixel-detect-only"
          />
          <span>
            <span className="block font-medium text-text-primary">
              {t('shield_unknown_pixel_detect_only')}
            </span>
            <span className="mt-0.5 block text-text-secondary">
              {t('shield_unknown_pixel_detect_only_description')}
            </span>
          </span>
        </label>
        <label
          className={
            'flex cursor-pointer items-start gap-3 rounded border p-3 text-sm ' +
            (settings.unknownPixelAction === 'neutralize-high-confidence'
              ? 'border-accent bg-accent/10'
              : 'border-border-subtle')
          }
        >
          <input
            type="radio"
            name="unknown-pixel-action"
            value="neutralize-high-confidence"
            checked={settings.unknownPixelAction === 'neutralize-high-confidence'}
            onChange={() => onPatch({ unknownPixelAction: 'neutralize-high-confidence' })}
            data-testid="unknown-pixel-neutralize"
          />
          <span>
            <span className="block font-medium text-text-primary">
              {t('shield_unknown_pixel_neutralize')}
            </span>
            <span className="mt-0.5 block text-text-secondary">
              {t('shield_unknown_pixel_neutralize_description')}
            </span>
          </span>
        </label>
        <p className="text-xs text-text-secondary">{t('shield_unknown_pixel_limitations')}</p>
      </fieldset>
      <fieldset
        className="space-y-3 rounded-md border border-border-subtle bg-bg-elevated p-4"
        data-testid="ad-blocking-card"
      >
        <legend className="px-1 text-base font-semibold text-text-primary">
          {t('popup_shield_title')} · {t('shield_ad_blocking_title')}
        </legend>
        <p className="text-sm text-text-secondary">{t('shield_ad_blocking_description')}</p>
        <label
          className={
            'flex cursor-pointer items-start gap-3 rounded border p-3 text-sm ' +
            (settings.adBlockingMode === 'off'
              ? 'border-accent bg-accent/10'
              : 'border-border-subtle')
          }
        >
          <input
            type="radio"
            name="ad-blocking-mode"
            value="off"
            checked={settings.adBlockingMode === 'off'}
            onChange={() => onPatch({ adBlockingMode: 'off' })}
            data-testid="ad-blocking-off"
          />
          <span>
            <span className="block font-medium text-text-primary">
              {t('shield_ad_blocking_off')}
            </span>
            <span className="mt-0.5 block text-text-secondary">
              {t('shield_ad_blocking_off_description')}
            </span>
          </span>
        </label>
        <label
          className={
            'flex cursor-pointer items-start gap-3 rounded border p-3 text-sm ' +
            (settings.adBlockingMode === 'webmail'
              ? 'border-accent bg-accent/10'
              : 'border-border-subtle')
          }
        >
          <input
            type="radio"
            name="ad-blocking-mode"
            value="webmail"
            checked={settings.adBlockingMode === 'webmail'}
            onChange={() => onPatch({ adBlockingMode: 'webmail' })}
            data-testid="ad-blocking-webmail"
          />
          <span>
            <span className="block font-medium text-text-primary">
              {t('shield_ad_blocking_webmail')}
            </span>
            <span className="mt-0.5 block text-text-secondary">
              {t('shield_ad_blocking_webmail_description')}
            </span>
          </span>
        </label>
        <p className="text-xs text-text-secondary">{t('shield_ad_blocking_independent')}</p>
      </fieldset>
    </SectionShell>
  );
}

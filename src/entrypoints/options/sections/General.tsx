/**
 * General section — theme + locale + reduce-motion + toast preferences.
 */

import { useT } from '../../../utils/i18n-react';
import { formatLocaleDisplayName, localeToLanguageTag } from '../../../utils/i18n';
import { SectionShell } from '../../../ui/components/SettingsSection';
import type { Settings, SettingsPatch } from '../../../core/types';
import { SUPPORTED_LOCALES, type LocalePreference } from '../../../core/locales';

export interface GeneralSectionProps {
  settings: Settings;
  onPatch: (patch: SettingsPatch) => void;
}

export default function GeneralSection({ settings, onPatch }: GeneralSectionProps) {
  const t = useT();
  const themes: ReadonlyArray<{ id: Settings['theme']; label: string }> = [
    { id: 'auto', label: t('theme_auto') },
    { id: 'light', label: t('theme_light') },
    { id: 'dark', label: t('theme_dark') },
  ];
  const locales: ReadonlyArray<{ id: LocalePreference; label: string; lang?: string }> = [
    { id: 'auto', label: t('language_auto') },
    ...SUPPORTED_LOCALES.map((locale) => ({
      id: locale,
      label: formatLocaleDisplayName(locale),
      lang: localeToLanguageTag(locale),
    })),
  ];
  return (
    <SectionShell
      id="general"
      title={t('section_general')}
      description={t('section_general_intro')}
    >
      <div className="rounded-md border border-border-subtle bg-bg-elevated p-4">
        <fieldset>
          <legend className="text-sm font-medium text-text-primary">{t('settings_theme')}</legend>
          <div className="mt-2 flex flex-wrap gap-2" data-testid="theme-select">
            {themes.map((theme) => (
              <label
                key={theme.id}
                className={
                  'flex cursor-pointer items-center gap-2 rounded border px-3 py-1.5 text-sm ' +
                  (settings.theme === theme.id
                    ? 'border-accent bg-accent/10 text-accent'
                    : 'border-border-subtle text-text-primary')
                }
              >
                <input
                  type="radio"
                  name="theme"
                  value={theme.id}
                  checked={settings.theme === theme.id}
                  onChange={() => onPatch({ theme: theme.id })}
                  data-testid={`theme-${theme.id}`}
                />
                <span>{theme.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <div className="rounded-md border border-border-subtle bg-bg-elevated p-4">
        <fieldset aria-describedby="settings-language-description">
          <legend className="text-sm font-medium text-text-primary">
            {t('settings_language')}
          </legend>
          <p id="settings-language-description" className="mt-1 text-xs text-text-secondary">
            {t('settings_language_description')}
          </p>
          <div
            className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
            data-testid="locale-select"
          >
            {locales.map((locale) => (
              <label
                key={locale.id}
                className={
                  'flex cursor-pointer items-center gap-2 rounded border px-3 py-2 text-sm ' +
                  (settings.locale === locale.id
                    ? 'border-accent bg-accent/10 text-accent'
                    : 'border-border-subtle text-text-primary')
                }
                lang={locale.lang}
                dir={locale.id === 'auto' ? undefined : 'ltr'}
                translate={locale.id === 'auto' ? undefined : 'no'}
              >
                <input
                  type="radio"
                  name="locale"
                  value={locale.id}
                  checked={settings.locale === locale.id}
                  onChange={() => onPatch({ locale: locale.id })}
                  data-testid={`locale-${locale.id}`}
                />
                <bdi className={locale.id === 'auto' ? undefined : 'notranslate'}>
                  {locale.label}
                </bdi>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <div className="rounded-md border border-border-subtle bg-bg-elevated p-4">
        <label className="flex items-center gap-2 text-sm text-text-primary">
          <input
            type="checkbox"
            data-testid="reduce-motion-toggle"
            checked={settings.reduceMotion}
            onChange={(e) => onPatch({ reduceMotion: e.target.checked })}
          />
          {t('settings_reduce_motion')}
        </label>
        <label className="mt-3 flex items-center gap-2 text-sm text-text-primary">
          <input
            type="checkbox"
            data-testid="toasts-toggle"
            checked={settings.showToasts}
            onChange={(e) => onPatch({ showToasts: e.target.checked })}
          />
          {t('settings_show_toasts')}
        </label>
      </div>
    </SectionShell>
  );
}

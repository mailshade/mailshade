import { getLocaleAttributes } from '../../utils/i18n';

/**
 * Mark extension-owned copy embedded in a mail provider page.
 *
 * The attributes both expose the active catalog language to assistive
 * technology and keep page translators from translating Mailshade's already
 * localized text a second time. This runs for every widget construction so a
 * locale-triggered rebuild receives the new runtime language.
 */
export function applyWidgetLocale(host: HTMLElement): void {
  const { lang, dir } = getLocaleAttributes();
  host.lang = lang;
  host.dir = dir;
  host.setAttribute('translate', 'no');
  host.classList.add('notranslate');
}

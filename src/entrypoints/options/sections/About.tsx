/**
 * About section — extension version, build SHA, links to support /
 * privacy / changelog. Static content.
 */

import { useT } from '../../../utils/i18n-react';
import { SectionShell } from '../../../ui/components/SettingsSection';

function getExtVersion(): string {
  try {
    const m = chrome.runtime.getManifest();
    return m.version ?? 'dev';
  } catch {
    return 'dev';
  }
}

export default function AboutSection() {
  const t = useT();
  return (
    <SectionShell id="about" title={t('section_about')} description={t('about_intro')}>
      <div className="rounded-md border border-border-subtle bg-bg-elevated p-4 space-y-2 text-sm text-text-primary">
        <p>
          <span className="text-text-secondary">{t('about_version_label')} </span>
          <span data-testid="ext-version" className="font-mono">
            {getExtVersion()}
          </span>
        </p>
        <p>
          <span className="text-text-secondary">{t('about_storage_label')} </span>
          <span>{t('about_local_only')}</span>
        </p>
      </div>
    </SectionShell>
  );
}

/**
 * Canonical mail-client brand names.
 *
 * Product names are intentionally sourced through Chrome i18n so every
 * surface has one catalogue, but the rendered brand itself is excluded from
 * page translation. Machine translators otherwise treat names such as
 * "Superhuman" as ordinary words and produce a mixed-language list.
 */

import type { ClientId } from '../../core/types';
import { useT } from '../../utils/i18n-react';

export const MAIL_CLIENT_IDS = [
  'gmail',
  'outlook',
  'office365',
  'superhuman',
  'yahoo',
  'protonmail',
] as const satisfies readonly ClientId[];

const CLIENT_LABEL_KEYS = {
  gmail: 'client_gmail',
  outlook: 'client_outlook',
  office365: 'client_office365',
  superhuman: 'client_superhuman',
  yahoo: 'client_yahoo',
  protonmail: 'client_protonmail',
} as const satisfies Record<ClientId, string>;

export interface ClientNameProps {
  client: ClientId;
  className?: string;
}

export function ClientName({ client, className }: ClientNameProps) {
  const t = useT();
  const classes = className ? `notranslate ${className}` : 'notranslate';

  return (
    <bdi
      className={classes}
      data-testid={`client-name-${client}`}
      dir="ltr"
      lang="en"
      translate="no"
    >
      {t(CLIENT_LABEL_KEYS[client])}
    </bdi>
  );
}

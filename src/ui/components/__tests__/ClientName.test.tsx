import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ClientName, MAIL_CLIENT_IDS } from '../ClientName';

const CLIENT_MESSAGES = {
  client_gmail: 'Gmail',
  client_outlook: 'Outlook',
  client_office365: 'Microsoft 365',
  client_superhuman: 'Superhuman Mail',
  client_yahoo: 'Yahoo Mail',
  client_protonmail: 'Proton Mail',
} as const;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('chrome', {
    i18n: {
      getMessage: (key: keyof typeof CLIENT_MESSAGES) => CLIENT_MESSAGES[key] ?? '',
      getUILanguage: () => 'en',
    },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('ClientName', () => {
  it('renders every canonical brand with stable translation and bidi metadata', () => {
    act(() => {
      root = createRoot(container);
      root.render(
        <>
          {MAIL_CLIENT_IDS.map((client) => (
            <ClientName client={client} key={client} />
          ))}
        </>,
      );
    });

    const expected = Object.values(CLIENT_MESSAGES);
    const names = MAIL_CLIENT_IDS.map((client) =>
      container.querySelector<HTMLElement>(`[data-testid="client-name-${client}"]`),
    );

    expect(names.map((name) => name?.textContent)).toEqual(expected);
    for (const name of names) {
      expect(name?.tagName).toBe('BDI');
      expect(name?.getAttribute('translate')).toBe('no');
      expect(name?.getAttribute('lang')).toBe('en');
      expect(name?.getAttribute('dir')).toBe('ltr');
      expect(name?.classList.contains('notranslate')).toBe(true);
    }
  });
});

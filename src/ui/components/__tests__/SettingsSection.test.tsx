/**
 * SettingsLayout + SectionShell + UpsellNotice — React render.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import {
  SectionShell,
  SettingsLayout,
  UpsellNotice,
  type SectionDescriptor,
} from '../SettingsSection';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(node: React.ReactNode) {
  act(() => {
    root = createRoot(container);
    root.render(node);
  });
}

const SECTIONS: SectionDescriptor[] = [
  { id: 'general', label: 'General' },
  { id: 'clients', label: 'Clients' },
  { id: 'senders', label: 'Senders', pro: true },
  { id: 'upgrade', label: 'Upgrade' },
];

describe('SettingsLayout', () => {
  it('renders one button per non-hidden section', () => {
    render(
      <SettingsLayout
        sections={SECTIONS}
        activeId="general"
        onSelect={() => {}}
        title="Settings"
        subtitle="Subtitle"
        proLabel="PRO"
      >
        <div />
      </SettingsLayout>,
    );
    // Filter out the PRO badge testids which also match the prefix.
    const buttons = Array.from(container.querySelectorAll('[data-testid^="nav-"]')).filter(
      (el) => !el.getAttribute('data-testid')!.startsWith('nav-pro-'),
    );
    expect(buttons.length).toBe(4);
  });

  it('marks the active section with data-active=true and the others false', () => {
    render(
      <SettingsLayout
        sections={SECTIONS}
        activeId="senders"
        onSelect={() => {}}
        title="Settings"
        subtitle=""
        proLabel="PRO"
      >
        <div />
      </SettingsLayout>,
    );
    const general = container.querySelector('[data-testid="nav-general"]') as HTMLButtonElement;
    const senders = container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement;
    expect(general.getAttribute('data-active')).toBe('false');
    expect(senders.getAttribute('data-active')).toBe('true');
  });

  it('shows a PRO badge on pro-gated entries', () => {
    render(
      <SettingsLayout
        sections={SECTIONS}
        activeId="general"
        onSelect={() => {}}
        title="Settings"
        subtitle=""
        proLabel="PRO"
      >
        <div />
      </SettingsLayout>,
    );
    expect(container.querySelector('[data-testid="nav-pro-senders"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="nav-pro-general"]')).toBeNull();
  });

  it('fires onSelect with the id when a button is clicked', () => {
    const onSelect = vi.fn();
    render(
      <SettingsLayout
        sections={SECTIONS}
        activeId="general"
        onSelect={onSelect}
        title="Settings"
        subtitle=""
        proLabel="PRO"
      >
        <div />
      </SettingsLayout>,
    );
    const btn = container.querySelector('[data-testid="nav-clients"]') as HTMLButtonElement;
    act(() => btn.click());
    expect(onSelect).toHaveBeenCalledWith('clients');
  });

  it('marks ordinary navigation with aria-current and renders the active panel id', () => {
    render(
      <SettingsLayout
        sections={SECTIONS}
        activeId="upgrade"
        onSelect={() => {}}
        title="Settings"
        subtitle=""
        proLabel="PRO"
      >
        <p data-testid="payload">{'hi'}</p>
      </SettingsLayout>,
    );
    const panel = container.querySelector('[data-testid="settings-panel"]');
    expect(panel?.id).toBe('section-upgrade');
    expect(
      container.querySelector('[data-testid="nav-upgrade"]')?.getAttribute('aria-current'),
    ).toBe('page');
    expect(panel?.getAttribute('role')).toBeNull();
    expect(container.querySelector('[data-testid="payload"]')).not.toBeNull();
  });

  it('skips hidden sections from the sidebar', () => {
    const sections: SectionDescriptor[] = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B', hidden: true },
    ];
    render(
      <SettingsLayout
        sections={sections}
        activeId="a"
        onSelect={() => {}}
        title="t"
        subtitle=""
        proLabel="PRO"
      >
        <div />
      </SettingsLayout>,
    );
    expect(container.querySelector('[data-testid="nav-a"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="nav-b"]')).toBeNull();
  });
});

describe('SectionShell', () => {
  it('renders the title + description + children with a deterministic test-id', () => {
    render(
      <SectionShell id="blocking" title="Blocking" description="Strip pixels.">
        <span data-testid="payload" />
      </SectionShell>,
    );
    const sec = container.querySelector('[data-testid="section-blocking"]');
    expect(sec).not.toBeNull();
    expect(sec!.textContent).toContain('Blocking');
    expect(sec!.textContent).toContain('Strip pixels.');
    expect(container.querySelector('[data-testid="payload"]')).not.toBeNull();
  });

  it('omits the description paragraph when description is not provided', () => {
    render(
      <SectionShell id="bare" title="Bare">
        <p>{'body'}</p>
      </SectionShell>,
    );
    const headerParagraph = container.querySelector('[data-testid="section-bare"] header p');
    expect(headerParagraph).toBeNull();
  });
});

describe('UpsellNotice', () => {
  it('fires onCta when the upgrade button is clicked', () => {
    const onCta = vi.fn();
    render(<UpsellNotice message="Pro unlocks…" ctaLabel="Upgrade" onCta={onCta} />);
    const btn = container.querySelector('[data-testid="upsell-cta"]') as HTMLButtonElement;
    expect(btn.textContent).toBe('Upgrade');
    act(() => btn.click());
    expect(onCta).toHaveBeenCalled();
  });
});

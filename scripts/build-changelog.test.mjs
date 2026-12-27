import { describe, expect, it } from 'vitest';

import { mergeReleaseBlock } from './build-changelog.mjs';

const HEADER =
  '# Changelog\n\nAll notable changes to Mailshade are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).\n\n';
const GENERATED = '## [v1.2.0] - 2026-08-24\n\n### Features\n\n- generated summary (abc1234)\n';

describe('mergeReleaseBlock', () => {
  it('promotes curated Unreleased notes exactly once and resets the section', () => {
    const existing =
      `${HEADER}## [Unreleased]\n\n### Features\n\n- curated Shield detail\n\n` +
      '### Quality\n\n- curated release proof\n\n## [v1.1.0] - 2026-08-17\n\n- prior\n';

    const merged = mergeReleaseBlock(existing, GENERATED);

    expect(merged).toContain(
      '## [Unreleased]\n\n## [v1.2.0] - 2026-08-24\n\n### Features\n\n- curated Shield detail',
    );
    expect(merged).toContain('### Quality\n\n- curated release proof');
    expect(merged).toContain('## [v1.1.0] - 2026-08-17');
    expect(merged).not.toContain('generated summary');
    expect(merged.match(/curated Shield detail/g)).toHaveLength(1);
  });

  it('uses the generated commit summary when Unreleased is empty', () => {
    const merged = mergeReleaseBlock(
      `${HEADER}## [Unreleased]\n\n## [v1.1.0] - 2026-08-17\n`,
      GENERATED,
    );

    expect(merged).toContain(
      '## [Unreleased]\n\n## [v1.2.0] - 2026-08-24\n\n### Features\n\n- generated summary (abc1234)',
    );
  });

  it('prepends the generated block when no Unreleased section exists', () => {
    const merged = mergeReleaseBlock(`${HEADER}## [v1.1.0] - 2026-08-17\n\n- prior\n`, GENERATED);

    expect(merged.indexOf('## [v1.2.0]')).toBeLessThan(merged.indexOf('## [v1.1.0]'));
  });

  it('refuses to create a duplicate release section', () => {
    expect(() =>
      mergeReleaseBlock(`${HEADER}## [Unreleased]\n\n## [v1.2.0] - 2026-08-24\n`, GENERATED),
    ).toThrow('## [v1.2.0] already exists');
  });
});

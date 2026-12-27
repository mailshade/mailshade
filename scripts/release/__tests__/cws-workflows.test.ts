import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const releaseWorkflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
const publishWorkflow = fs.readFileSync(
  path.join(root, '.github/workflows/cws-publish.yml'),
  'utf8',
);

describe('CWS workflow split', () => {
  it('keeps the tag workflow upload-only', () => {
    expect(releaseWorkflow).toContain('group: mailshade-production-release');
    expect(releaseWorkflow).toContain('--upload-only');
    expect(releaseWorkflow).not.toContain('--publish-only');
    expect(releaseWorkflow).not.toMatch(/^\s+cws_publish:/m);
  });

  it('requires an explicit manual publish bound to one release run', () => {
    expect(publishWorkflow).toContain('workflow_dispatch:');
    expect(publishWorkflow).toContain('confirmation:');
    expect(publishWorkflow).toContain('SUBMIT_EXISTING_CWS_ITEM');
    expect(publishWorkflow).toContain('environment: production');
    expect(publishWorkflow).toContain('group: mailshade-production-release');
    expect(publishWorkflow).toContain('actions/runs/$RELEASE_RUN_ID');
    expect(publishWorkflow).toContain('actions/runs/$RELEASE_RUN_ID/artifacts');
    expect(publishWorkflow.match(/run-id: \$\{\{ inputs\.release_run_id \}\}/g)).toHaveLength(2);
    expect(publishWorkflow.match(/github-token: \$\{\{ github\.token \}\}/g)).toHaveLength(2);
    expect(publishWorkflow).toContain('--publish-only');
  });
});

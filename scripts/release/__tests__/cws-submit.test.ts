import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertCwsPublishAllowed,
  assertCwsUploadAllowed,
  MAILSHADE_CWS_ITEM_ID,
  parseArgv,
  readAndValidateUploadReceipt,
  type PreflightReport,
} from '../cws-submit';

const tempRoots: string[] = [];

function report(): PreflightReport {
  return {
    release: {
      tag: 'v1.0.3',
      tag_commit: 'a'.repeat(40),
      version: '1.0.3',
      zip_sha256: 'b'.repeat(64),
      provenance: {
        candidate_content_sha256: 'c'.repeat(64),
      },
    },
  } as unknown as PreflightReport;
}

function writeReceipt(overrides: Record<string, unknown> = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mailshade-cws-receipt-test-'));
  tempRoots.push(root);
  const receiptPath = path.join(root, 'receipt.json');
  fs.writeFileSync(
    receiptPath,
    JSON.stringify({
      schema_version: 2,
      item_id: MAILSHADE_CWS_ITEM_ID,
      tag: 'v1.0.3',
      commit: 'a'.repeat(40),
      version: '1.0.3',
      zip_sha256: 'b'.repeat(64),
      zip_content_sha256: 'c'.repeat(64),
      upload_state: 'SUCCEEDED',
      crx_version: '1.0.3',
      upload_verification: 'synchronous-response',
      server_crx_version: '1.0.3',
      uploaded_at: new Date().toISOString(),
      ...overrides,
    }),
  );
  return receiptPath;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('CWS phased submission CLI', () => {
  it('requires exactly one explicit phase', () => {
    expect(() => parseArgv([])).toThrow('choose exactly one phase');
    expect(() => parseArgv(['--upload-only', '--publish-only'])).toThrow(
      'choose exactly one phase',
    );
  });

  it('parses upload and publish receipt paths', () => {
    expect(
      parseArgv(['--upload-only', '--receipt', '.output/receipt.json', 'release.zip']),
    ).toMatchObject({
      uploadOnly: true,
      publishOnly: false,
      receiptPath: '.output/receipt.json',
      zipPath: 'release.zip',
    });
    expect(parseArgv(['--publish-only', '--receipt=.output/receipt.json'])).toMatchObject({
      uploadOnly: false,
      publishOnly: true,
      receiptPath: '.output/receipt.json',
    });
  });

  it('accepts only a receipt bound to the exact immutable release', () => {
    const receipt = readAndValidateUploadReceipt(writeReceipt(), report());
    expect(receipt.item_id).toBe(MAILSHADE_CWS_ITEM_ID);
    expect(receipt.version).toBe('1.0.3');

    expect(() =>
      readAndValidateUploadReceipt(writeReceipt({ zip_sha256: 'd'.repeat(64) }), report()),
    ).toThrow('upload receipt does not match this immutable release');
  });

  it('blocks uploads that could overwrite an active release or repeat a published version', () => {
    expect(() =>
      assertCwsUploadAllowed(
        {
          submittedItemRevisionStatus: {
            state: 'PENDING_REVIEW',
            distributionChannels: [{ crxVersion: '1.0.2' }],
          },
        },
        '1.0.3',
      ),
    ).toThrow('active PENDING_REVIEW submission');

    expect(() =>
      assertCwsUploadAllowed(
        {
          publishedItemRevisionStatus: {
            state: 'PUBLISHED',
            distributionChannels: [{ crxVersion: '1.0.3' }],
          },
        },
        '1.0.3',
      ),
    ).toThrow('already published');
  });

  it('blocks publish unless the remote upload and policy state are safe', () => {
    expect(() =>
      assertCwsPublishAllowed(
        { lastAsyncUploadState: 'SUCCEEDED' },
        '1.0.3',
        'asynchronous-status',
      ),
    ).not.toThrow();
    expect(() =>
      assertCwsPublishAllowed(
        { lastAsyncUploadState: 'IN_PROGRESS' },
        '1.0.3',
        'asynchronous-status',
      ),
    ).toThrow('still in progress');
    expect(() =>
      assertCwsPublishAllowed(
        { lastAsyncUploadState: 'SUCCEEDED', warned: true },
        '1.0.3',
        'asynchronous-status',
      ),
    ).toThrow('policy warning');
  });

  it('accepts synchronous success without async status and recovers a matching submission', () => {
    expect(assertCwsPublishAllowed({}, '1.0.3', 'synchronous-response')).toBeNull();
    expect(
      assertCwsPublishAllowed({ lastAsyncUploadState: 'FAILED' }, '1.0.3', 'synchronous-response'),
    ).toBeNull();
    expect(
      assertCwsPublishAllowed(
        { lastAsyncUploadState: 'NOT_FOUND' },
        '1.0.3',
        'synchronous-response',
      ),
    ).toBeNull();
    expect(() =>
      assertCwsPublishAllowed({ lastAsyncUploadState: 'FAILED' }, '1.0.3', 'asynchronous-status'),
    ).toThrow('state=FAILED');
    expect(
      assertCwsPublishAllowed(
        {
          submittedItemRevisionStatus: {
            state: 'PENDING_REVIEW',
            distributionChannels: [{ crxVersion: '1.0.3' }],
          },
        },
        '1.0.3',
        'synchronous-response',
      ),
    ).toBe('PENDING_REVIEW');
    expect(() =>
      assertCwsPublishAllowed(
        {
          submittedItemRevisionStatus: {
            state: 'STAGED',
            distributionChannels: [{ crxVersion: '1.0.3' }],
          },
        },
        '1.0.3',
        'synchronous-response',
      ),
    ).toThrow('requires an explicit STAGED_PUBLISH decision');
    expect(() =>
      assertCwsPublishAllowed(
        {
          submittedItemRevisionStatus: {
            state: 'PENDING_REVIEW',
            distributionChannels: [{ crxVersion: '1.0.4' }],
          },
        },
        '1.0.3',
        'synchronous-response',
      ),
    ).toThrow('expected 1.0.3');
  });
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webcrypto } from 'node:crypto';
import worker from './worker.js';

test('Drive scans resume in bounded pages and reconcile only when complete', async () => {
  const originalFetch = globalThis.fetch;

  const pair = await webcrypto.subtle.generateKey({
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 1024,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  }, true, ['sign', 'verify']);
  const privateKey = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
  const pem = `-----BEGIN PRIVATE KEY-----\n${privateKey}\n-----END PRIVATE KEY-----`;
  const folderMime = 'application/vnd.google-apps.folder';
  const courseFolders = Array.from({ length: 13 }, (_, index) => ({
    id: `course-${index}`,
    name: `Course ${index}`,
    mimeType: folderMime,
  }));
  const filesByParent = new Map([
    ['root', [{ id: 'semester-6', name: 'Semester 6', mimeType: folderMime }]],
    ['root-page-2', [{ id: 'semester-5', name: 'Semester 5', mimeType: folderMime }]],
    ['semester-6', courseFolders],
    ['course-12', [{ id: 'new-report-file-id', name: 'New_Report.pdf', mimeType: 'application/pdf' }]],
  ]);
  let latestData = {
    semesters: {
      6: [{
        id: 'old-resource',
        title: 'Old resource',
        src: 'https://drive.google.com/file/d/old-resource-id/preview',
        driveFileId: 'old-resource-id',
        driveManaged: true,
      }],
    },
  };
  const kv = new Map();
  const fetchCalls = [];
  let githubWrites = 0;
  const encodeGithubContent = value => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    fetchCalls.push({ url, method: init.method || 'GET' });

    if (url.hostname === 'oauth2.googleapis.com') {
      return Response.json({ access_token: 'test-token', expires_in: 3600 });
    }

    if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files') {
      const parentMatch = String(url.searchParams.get('q')).match(/^'([^']+)'/);
      const parent = parentMatch && parentMatch[1];
      if (parent === 'root' && !url.searchParams.has('pageToken')) {
        return Response.json({ files: filesByParent.get(parent) || [], nextPageToken: 'root-page-2' });
      }
      if (parent === 'root' && url.searchParams.get('pageToken') === 'root-page-2') {
        return Response.json({ files: filesByParent.get('root-page-2') || [] });
      }
      return Response.json({ files: filesByParent.get(parent) || [] });
    }

    if (url.hostname === 'www.googleapis.com' && url.searchParams.get('fields') === 'permissions(id,type,role)') {
      return Response.json({ permissions: [{ id: 'anyone', type: 'anyone', role: 'reader' }] });
    }

    if (url.hostname === 'api.github.com' && url.pathname.endsWith('/contents/civil_data.json')) {
      if (init.method === 'PUT') {
        const body = JSON.parse(init.body);
        latestData = JSON.parse(Buffer.from(body.content, 'base64').toString('utf8'));
        githubWrites++;
        return Response.json({ content: { sha: 'updated-sha' } });
      }
      return Response.json({ content: encodeGithubContent(latestData), sha: 'current-sha' });
    }

    throw new Error(`Unexpected mocked request: ${init.method || 'GET'} ${url.href}`);
  };

  const env = {
    DRIVE_ROOT_FOLDER_ID: 'root',
    GOOGLE_SERVICE_ACCOUNT_EMAIL: 'worker@example.test',
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: pem,
    GITHUB_TOKEN: 'test-github-token',
    DRIVE_SYNC_STATE: {
      async get(key) { return kv.has(key) ? kv.get(key) : null; },
      async put(key, value) { kv.set(key, String(value)); },
      async delete(key) { kv.delete(key); },
    },
  };
  const runScheduled = async () => {
    const pending = [];
    worker.scheduled({ cron: '* * * * *', scheduledTime: Date.now() }, env, {
      waitUntil(promise) { pending.push(promise); },
    });
    await Promise.all(pending);
  };

  try {
    await runScheduled();
    assert.equal(githubWrites, 0, 'a partial scan must not reconcile/delete site records');
    assert.ok(kv.has('semester-resources-scan-v1'), 'the scan cursor should be persisted');
    assert.ok(fetchCalls.length <= 15, 'the first scheduled run should stay within its request budget');
    assert.ok(fetchCalls.some(call => call.url.searchParams.get('pageToken') === 'root-page-2'));

    fetchCalls.length = 0;
    await runScheduled();
    assert.equal(githubWrites, 1, 'a complete scan should reconcile exactly once');
    assert.equal(latestData.semesters[6].length, 1);
    assert.equal(latestData.semesters[6][0].title, 'New_Report');
    assert.equal(latestData.semesters[6][0].driveSourceFileId, undefined, 'ordinary Drive files are not shortcuts');
    assert.ok(kv.has('semester-resources-public-queue-v1'), 'new direct Drive files should enter the bounded public-access queue');
    assert.ok(fetchCalls.length <= 8, 'the completing run should stay within its request budget');

    fetchCalls.length = 0;
    await runScheduled();
    assert.equal(fetchCalls.filter(call => call.url.hostname === 'www.googleapis.com').length, 1);
    assert.ok(fetchCalls.length <= 2, 'public-access repair should process only a small queued batch');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

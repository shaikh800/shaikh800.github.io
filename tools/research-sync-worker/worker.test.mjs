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
  const kv = new Map([['semester4-selected-source-folder-v1', 'source-root']]);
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

test('Semester 4 source folders are mirrored and existing shortcuts move into them', async () => {
  const originalFetch = globalThis.fetch;
  const folderMime = 'application/vnd.google-apps.folder';
  const shortcutMime = 'application/vnd.google-apps.shortcut';
  const files = new Map([
    ['root', { id: 'root', name: 'Resources', mimeType: folderMime, parents: [] }],
    ['semester-4', { id: 'semester-4', name: 'Semester 4', mimeType: folderMime, parents: ['root'] }],
    ['source-root', { id: 'source-root', name: 'FEC_CIVIL_11', mimeType: folderMime, parents: [] }],
    ['source-year', { id: 'source-year', name: '2nd Year', mimeType: folderMime, parents: ['source-root'] }],
    ['source-semester', { id: 'source-semester', name: '2nd Semester 2Y_2S', mimeType: folderMime, parents: ['source-year'] }],
    ['source-course', { id: 'source-course', name: 'CE_401-[Computer Programming Sessional]', mimeType: folderMime, parents: ['source-semester'] }],
    ['source-file', { id: 'source-file', name: 'Programming_Notes.pdf', mimeType: 'application/pdf', parents: ['source-course'] }],
    ['source-slide', { id: 'source-slide', name: 'Lecture_Slides.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', parents: ['source-course'] }],
    ['source-code', { id: 'source-code', name: 'Program_Source.c', mimeType: 'text/x-csrc', parents: ['source-semester'] }],
    ['source-image', { id: 'source-image', name: 'Solid - 2.jpg', mimeType: 'image/jpeg', parents: ['source-semester'] }],
    ['source-dwg', { id: 'source-dwg', name: 'duplex.dwg', mimeType: 'image/vnd.dwg', parents: ['source-semester'] }],
    ['source-folder-shortcut', {
      id: 'source-folder-shortcut',
      name: 'Previous year Question',
      mimeType: shortcutMime,
      parents: ['source-semester'],
      shortcutDetails: { targetId: 'source-folder-target', targetMimeType: folderMime },
    }],
    ['source-folder-target', { id: 'source-folder-target', name: 'Previous year Question', mimeType: folderMime, parents: ['shared-parent'] }],
    ['source-prior-file', { id: 'source-prior-file', name: 'Prior_Year.pdf', mimeType: 'application/pdf', parents: ['source-folder-target'] }],
    ['source-shortcut', {
      id: 'source-shortcut',
      name: 'Question_Bank.pdf',
      mimeType: shortcutMime,
      parents: ['source-semester'],
      shortcutDetails: { targetId: 'shared-file', targetMimeType: 'application/pdf' },
    }],
    ['shared-file', { id: 'shared-file', name: 'Question_Bank.pdf', mimeType: 'application/pdf', parents: ['shared-parent'] }],
    ['legacy-year', { id: 'legacy-year', name: '2nd Year', mimeType: folderMime, parents: ['semester-4'] }],
    ['legacy-folder', { id: 'legacy-folder', name: '2nd Semester 2Y_2S', mimeType: folderMime, parents: ['legacy-year'] }],
    ['shortcut-old', {
      id: 'shortcut-old',
      name: 'Programming_Notes.pdf',
      mimeType: shortcutMime,
      parents: ['semester-4'],
      appProperties: {
        semester4SourceFileId: 'source-file',
        semester4SourceRoot: 'source-root',
        semester4Flat: 'true',
      },
      shortcutDetails: { targetId: 'source-file', targetMimeType: 'application/pdf' },
    }],
    ['shortcut-wrapped-old', {
      id: 'shortcut-wrapped-old',
      name: 'Question_Bank.pdf',
      mimeType: shortcutMime,
      parents: ['legacy-folder'],
      appProperties: {
        semester4SourceFileId: 'shared-file',
        semester4SourceRoot: 'source-root',
        semester4Flat: 'true',
      },
      shortcutDetails: { targetId: 'shared-file', targetMimeType: 'application/pdf' },
    }],
    ['shortcut-duplicate', {
      id: 'shortcut-duplicate',
      name: 'Programming_Notes.pdf',
      mimeType: shortcutMime,
      parents: ['legacy-folder'],
      appProperties: {
        semester4SourceFileId: 'source-file',
        semester4SourceRoot: 'source-root',
        semester4Flat: 'true',
        semester4Nested: 'true',
      },
      shortcutDetails: { targetId: 'source-file', targetMimeType: 'application/pdf' },
    }],
    ['shortcut-stale', {
      id: 'shortcut-stale',
      name: 'Old_Source_Only.pdf',
      mimeType: shortcutMime,
      parents: ['semester-4'],
      appProperties: {
        semester4SourceFileId: 'old-source-file',
        semester4SourceRoot: 'old-source-root',
        semester4Nested: 'true',
      },
      shortcutDetails: { targetId: 'old-source-file', targetMimeType: 'application/pdf' },
    }],
  ]);
  let latestData = {
    semesters: {
      4: [{
        id: 'drv_shortcut-old',
        title: 'Programming_Notes',
        type: 'pdf',
        src: 'https://drive.google.com/file/d/source-file/preview?usp=sharing',
        folder: 'Semester 4',
        driveFileId: 'shortcut-old',
        driveFolderId: 'semester-4',
        driveSourceFileId: 'source-file',
        driveManaged: true,
      }, {
        id: 'drv_shortcut-wrapped-old',
        title: 'Question_Bank',
        type: 'pdf',
        src: 'https://drive.google.com/file/d/shared-file/preview?usp=sharing',
        folder: 'Semester 4/2nd Year/2nd Semester 2Y_2S',
        driveFileId: 'shortcut-wrapped-old',
        driveFolderId: 'legacy-folder',
        driveSourceFileId: 'shared-file',
        driveManaged: true,
      }, {
        id: 'drv_shortcut-stale',
        title: 'Old_Source_Only',
        type: 'pdf',
        src: 'https://drive.google.com/file/d/old-source-file/preview?usp=sharing',
        folder: 'Semester 4',
        driveFileId: 'shortcut-stale',
        driveFolderId: 'semester-4',
        driveSourceFileId: 'old-source-file',
        driveManaged: true,
      }],
    },
  };
  const kv = new Map([['semester4-selected-source-folder-v1', 'source-root']]);
  let githubWrites = 0;
  const progressReports = [];
  let createdShortcutId = 0;
  const originalLog = console.log;
  const encodeGithubContent = value => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    const method = init.method || 'GET';

    if (url.hostname === 'oauth2.googleapis.com') {
      return Response.json({ access_token: 'test-token', expires_in: 3600 });
    }

    if (url.hostname === 'www.googleapis.com' && url.pathname === '/drive/v3/files') {
      if (method === 'POST') {
        const body = JSON.parse(init.body);
        const id = body.mimeType === folderMime
          ? body.appProperties && body.appProperties.semester4SourceFolderId === 'source-folder-shortcut'
            ? 'semester4-previous-year'
            : 'semester4-course'
          : `shortcut-new-${++createdShortcutId}`;
        const created = { ...body, id, parents: body.parents || [] };
        if (body.mimeType === shortcutMime) {
          const target = files.get(body.shortcutDetails.targetId);
          created.shortcutDetails = { ...body.shortcutDetails, targetMimeType: target && target.mimeType };
        }
        files.set(id, created);
        return Response.json(created);
      }

      const q = url.searchParams.get('q') || '';
      const sourceFileMatch = q.match(/key='semester4SourceFileId' and value='([^']+)'/);
      if (sourceFileMatch) {
        const matches = Array.from(files.values()).filter(file =>
          !file.trashed && file.appProperties && file.appProperties.semester4SourceFileId === sourceFileMatch[1]
        );
        return Response.json({ files: matches.map(file => ({ ...file })) });
      }
      const sourceFolderMatch = q.match(/key='semester4SourceFolderId' and value='([^']+)'/);
      if (sourceFolderMatch) {
        const match = Array.from(files.values()).find(file => !file.trashed && file.appProperties && file.appProperties.semester4SourceFolderId === sourceFolderMatch[1]);
        return Response.json({ files: match ? [{ ...match }] : [] });
      }

      const nameMatch = q.match(/^name='([^']+)'/);
      const parentMatch = q.match(/'([^']+)' in parents/);
      if (nameMatch && parentMatch) {
        const match = Array.from(files.values()).find(file =>
          !file.trashed && file.name === nameMatch[1] && file.mimeType === folderMime && (file.parents || []).includes(parentMatch[1])
        );
        return Response.json({ files: match ? [{ ...match }] : [] });
      }

      const parent = parentMatch && parentMatch[1];
      return Response.json({
        files: Array.from(files.values()).filter(file => !file.trashed && (file.parents || []).includes(parent)),
      });
    }

    const fileMatch = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
    if (url.hostname === 'www.googleapis.com' && fileMatch && method === 'GET') {
      return Response.json(files.get(decodeURIComponent(fileMatch[1])));
    }
    if (url.hostname === 'www.googleapis.com' && fileMatch && method === 'PATCH') {
      const file = files.get(decodeURIComponent(fileMatch[1]));
      const query = url.searchParams;
      const removeParents = (query.get('removeParents') || '').split(',').filter(Boolean);
      file.parents = (file.parents || []).filter(parent => !removeParents.includes(parent));
      if (query.has('addParents')) file.parents.push(query.get('addParents'));
      const body = JSON.parse(init.body);
      Object.assign(file, body);
      file.appProperties = { ...(file.appProperties || {}), ...(body.appProperties || {}) };
      return Response.json(file);
    }

    if (url.hostname === 'api.github.com' && url.pathname.endsWith('/contents/civil_data.json')) {
      if (method === 'PUT') {
        const body = JSON.parse(init.body);
        latestData = JSON.parse(Buffer.from(body.content, 'base64').toString('utf8'));
        githubWrites++;
        return Response.json({ content: { sha: 'updated-sha' } });
      }
      return Response.json({ content: encodeGithubContent(latestData), sha: 'current-sha' });
    }

    throw new Error(`Unexpected mocked request: ${method} ${url.href}`);
  };

  const env = {
    DRIVE_ROOT_FOLDER_ID: 'root',
    SEMESTER_4_SOURCE_FOLDER_ID: 'source-semester',
    SEMESTER_4_SOURCE_PATH: '',
    GOOGLE_SERVICE_ACCOUNT_EMAIL: 'worker@example.test',
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: 'unused-after-token-cache',
    GITHUB_TOKEN: 'test-github-token',
    DRIVE_SYNC_STATE: {
      async get(key) { return kv.has(key) ? kv.get(key) : null; },
      async put(key, value) { kv.set(key, String(value)); },
      async delete(key) { kv.delete(key); },
    },
  };
  const runScheduled = async () => {
    const pending = [];
    console.log = (...args) => {
      if (args[0] === 'Drive mirror progress:') progressReports.push(JSON.parse(args[1]));
    };
    try {
      worker.scheduled({ cron: '* * * * *', scheduledTime: Date.now() }, env, {
        waitUntil(promise) { pending.push(promise); },
      });
      await Promise.all(pending);
    } finally {
      console.log = originalLog;
    }
  };

  try {
    await runScheduled();
    assert.equal(progressReports[0].semester4.sourcePath, '');
    assert.equal(progressReports[0].semester4.processed, 6, 'scheduled logs should expose source traversal progress');
    assert.ok(files.has('semester4-course'), 'a source folder should be mirrored below Semester 4');
    assert.deepEqual(files.get('shortcut-old').parents, ['semester-4'], 'the existing shortcut remains visible until its source folder is processed');
    await runScheduled();
    assert.deepEqual(files.get('shortcut-old').parents, ['semester4-course']);
    assert.equal(files.get('shortcut-old').appProperties.semester4Nested, 'true');
    assert.deepEqual(files.get('shortcut-wrapped-old').parents, ['semester-4']);
    assert.equal(files.get('shortcut-wrapped-old').appProperties.semester4SourceFileId, 'source-shortcut');
    assert.equal(files.get('shortcut-duplicate').trashed, true, 'duplicate imported shortcuts should be removed without touching the source file');
    assert.deepEqual(files.get('source-file').parents, ['source-course'], 'the source file itself must not be moved');
    assert.deepEqual(files.get('shared-file').parents, ['shared-parent'], 'a source shortcut target must not be moved');
    for (let i = 0; i < 8; i++) await runScheduled();
    assert.equal(latestData.semesters[4].find(item => item.driveFileId === 'shortcut-old').folder, 'Semester 4/CE_401-[Computer Programming Sessional]');
    assert.equal(latestData.semesters[4].find(item => item.driveFileId === 'shortcut-wrapped-old').folder, 'Semester 4');
    const previousYear = latestData.semesters[4].find(item => item.title === 'Prior_Year');
    const slideItem = latestData.semesters[4].find(item => item.driveSourceFileId === 'source-slide');
    const sourceItem = latestData.semesters[4].find(item => item.driveSourceFileId === 'source-code');
    const imageItem = latestData.semesters[4].find(item => item.driveSourceFileId === 'source-image');
    const dwgItem = latestData.semesters[4].find(item => item.driveSourceFileId === 'source-dwg');
    assert.ok(files.has('semester4-previous-year'), 'a source folder shortcut should create a mirrored folder');
    assert.ok(previousYear, 'files below a folder shortcut should be reconciled to the site');
    assert.equal(previousYear.folder, 'Semester 4/Previous year Question', 'files below a folder shortcut should retain its displayed path');
    assert.ok(slideItem, 'non-PDF binary files should be imported');
    assert.equal(slideItem.type, 'drive');
    assert.equal(slideItem.title, 'Lecture_Slides.pptx');
    assert.equal(slideItem.driveMimeType, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    assert.equal(slideItem.src, 'https://drive.google.com/file/d/source-slide/view?usp=sharing');
    assert.ok(sourceItem, 'source-code files should be imported');
    assert.equal(sourceItem.type, 'drive');
    assert.ok(imageItem, 'raster image files should be imported');
    assert.equal(imageItem.type, 'image');
    assert.equal(imageItem.src, 'https://drive.google.com/uc?export=view&id=source-image');
    assert.ok(dwgItem, 'DWG files reported under image MIME types should be imported as Drive links');
    assert.equal(dwgItem.type, 'drive');
    assert.equal(dwgItem.title, 'duplex.dwg');
    assert.equal(dwgItem.src, 'https://drive.google.com/file/d/source-dwg/view?usp=sharing');
    assert.equal(files.get('shortcut-stale').trashed, true, 'only stale Worker-managed destination shortcuts are trashed');
    assert.ok(!latestData.semesters[4].some(item => item.driveFileId === 'shortcut-stale'), 'old-source entries should be replaced on the site');
    assert.equal(kv.get('semester4-selected-source-folder-v2'), 'source-semester', 'the configured source folder should override the old cached selection');
    assert.deepEqual(files.get('source-folder-target').parents, ['shared-parent'], 'the source folder target must not be moved');
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
  }
});

# research-sync-worker

Lets a signed-in **member's** browser save their own profile, upload record,
or access request to `research_data.json` — without ever holding a GitHub
token itself. Only the admin's browser does that today (the token pasted
into Drive & Access); this Worker is the missing write path for everyone
else. See the comment at the top of `worker.js` for the full design.

## One-time setup

1. **Create a dedicated GitHub token** (don't reuse your admin browser token):
   GitHub → Settings → Developer settings → Personal access tokens →
   **Fine-grained tokens** → Generate new token.
   - Repository access: **Only select repositories** → `shaikh800.github.io`
   - Permissions: **Contents → Read and write**. Nothing else.
   - Copy the token — you'll paste it once in step 3 and never need the raw
     value again after that.

2. **Log in to Cloudflare** (one time per machine):
   ```
   npx wrangler login
   ```
   This opens a browser tab to approve access, then returns here.

3. **Deploy and set the two secrets**, from this folder:
   ```
   cd tools/research-sync-worker
   npx wrangler deploy
   npx wrangler secret put GITHUB_TOKEN     # paste the token from step 1
   npx wrangler secret put CLIENT_KEY       # paste: M-eYQsJn_Gsu5m-DYh3S2ZjjSWl_Hy-r
   ```
   `wrangler deploy` prints the Worker's URL, something like
   `https://research-sync-worker.<your-subdomain>.workers.dev`.

4. **Wire the URL into the site**: open `research.html`, find
   `SYNC_WORKER_URL` near the top of its `<script>` block, and replace the
   placeholder with the URL from step 3. Commit and push.

That's it — from then on, a member's "My Account" save, their own uploads,
and their access requests all reach `research_data.json` on their own,
with no need for you to be signed in anywhere for it to happen.

## Redeploying after a code change

```
cd tools/research-sync-worker
npx wrangler deploy
```

Secrets persist across redeploys — no need to set them again unless you're
rotating the token.

## Semester Resources Drive mirror (one-time setup)

The Civil resources screen can mirror the shared `Semester Resources` Drive
folder after the Worker has the following three **secrets**. Run these from the
same `tools/research-sync-worker` folder; paste values only into the terminal
prompt — never into source code or GitHub:

```
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_EMAIL
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY
npx wrangler secret put DRIVE_ROOT_FOLDER_ID
npx wrangler deploy
```

- `GOOGLE_SERVICE_ACCOUNT_EMAIL`: the service-account email address.
- `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`: the full `private_key` value in its
  downloaded JSON key, including the `BEGIN PRIVATE KEY` and `END PRIVATE KEY`
  lines.
- `DRIVE_ROOT_FOLDER_ID`: open the `Semester Resources` folder in Drive and
  copy the text after `/folders/` in its URL.

The folder must be shared with that service account as **Editor**. Once the
site's admin clicks **Organize & Sync Drive**, existing Drive-linked resources
are arranged below `Semester Resources/Semester N/...`. The scheduled Worker
checks the Drive tree every minute and resumes large scans across multiple
runs, reconciling site data only after a complete scan. Public-access checks
are also processed in small batches to stay within Cloudflare's per-invocation
subrequest limit. Additions, moves and deletes from the site are applied to
Drive immediately; Drive-originated changes appear on the site after the next
complete scan.

### Semester 4 public-source mirror

The configured public source is mirrored as Drive **shortcuts** below
`Semester Resources/Semester 4`, with its folder hierarchy preserved. The Civil
page uses that hierarchy for its Semester 4 folder navigation. Shortcuts use no
service-account storage quota, retain the source's latest content, and allow
the Worker to discover new source files safely in bounded scheduled batches.
The Worker mirrors every non-folder file from this folder; PDFs keep their
embedded preview, browser-supported images use direct Drive image URLs, and
other files open from Drive. Source-side files are never modified or deleted.
Scheduled `Drive mirror progress` logs include
the current source path, batch offset, pending-folder count, and any item
errors; the source import is complete when `semester4.finished` is `true`.
Source folder shortcuts are traversed using their displayed names without
moving or modifying the source folders. Previously mirrored items from a
different configured source are excluded from Semester 4 site data.

## Private Research Files in the site

Research Files can appear inside `mdshaikh.me` without triggering the
unverified Google Drive OAuth popup. Reuse the same service account above:

1. Share the **Research Papers** root folder with the service-account email as
   **Viewer** (or **Editor** if the worker will later manage files).
2. Add its folder ID as a Worker secret:
   ```
   npx wrangler secret put RESEARCH_DRIVE_ROOT_FOLDER_ID
   ```
3. Redeploy the Worker:
   ```
   npx wrangler deploy
   ```

The Worker lists only folders and files below this root, and checks each
visitor's Google identity against the approved Research member list before
returning anything. Drive itself remains `Restricted`; direct file access is
still enforced by Google Drive.

## Admin saves without a GitHub token (adminRead / adminWrite)

The same Worker also lets the **logged-in admin** save Civil resources, notices,
exams, 3D works and research data, so no GitHub token has to be pasted on any
device. The browser sends the admin session token it got from the Google Apps
Script login; the Worker checks it with the script (`adminVerify`) before
touching anything. It can only write `civil_data.json`, `modeling_data.json` and
`research_data.json`, and refuses a save that would delete more than one item of
a list at once.

After pulling this change, **redeploy once** (the secrets stay as they are):

```
cd tools/research-sync-worker
npx wrangler deploy
```

`wrangler.toml` now carries `GAS_URL` (the public admin-login script URL, the
same as `SITE_GAS_URL` in `assets/site-auth.js`). If you ever redeploy the Apps
Script under a new URL, update it in both places.

Until the Worker is redeployed, a device that still has a GitHub token saved
keeps working through the old path; a device without one shows
"the sync service needs a one-time update".

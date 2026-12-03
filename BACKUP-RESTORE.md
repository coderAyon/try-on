# Restore this project

This repository contains the source, original eyewear assets, local AI weights,
model licenses, dependency lockfile and build tools. A separate encrypted device
snapshot preserves the exact local files, including the Windows dependencies,
built app/extension, private `.env` and saved local data. Git metadata is excluded
from the snapshot; clone the repository when Git history is needed.

## Save the recovery key first

The recovery key JSON is stored **outside the project folder** and is not in
GitHub. Save it somewhere independent, such as your password manager or a private
cloud drive, before deleting the device copy. It must match the snapshot's
`backupId`. **Without this key, the encrypted device backup cannot be restored.**
Never commit the key or your real `.env` to GitHub.

## Start from the source repository

Install Node.js **22.12 or newer**; the device used Node.js 24.18.0. Then:

```powershell
git clone https://github.com/coderAyon/try-on.git
cd try-on
npm ci
Copy-Item .env.example .env
npm run build
npm run build:extension
npm run dev
```

Keep the checked-in `.npmrc`: its dependency compatibility setting is needed by
`npm ci`. Open `http://localhost:3000`. The API normally uses port 5000.

The local optical weights are included directly in this repository and do not
require Git LFS or an inference account. If any are deliberately removed later,
`npm run prepare:optical-model` downloads pinned replacements; this fallback needs
internet access and the upstream files to remain available. The extension build
checks the weight files against their recorded SHA-256 hashes.

For the browser extension, open `chrome://extensions` or `edge://extensions`,
enable Developer mode, and load the `extension` folder after building. After
rebuilding, reload the extension and refresh the shopping page.

The local runtime store is excluded from the public source copy. On a fresh
checkout the server automatically initializes it from `seedData`. Optional hosted
image-processing features need your own private credentials; fill the relevant
blank keys in `.env`. The local camera/AR and bundled segmentation do not need
those tokens. The encrypted device snapshot preserves the previous private
configuration and saved data if you need the exact earlier state.

## Restore the complete device copy

Download or clone the repository, including all files under
`backup/device-snapshot/`. Install Node.js and ensure `tar` is available; modern
Windows provides `tar.exe`. No `npm install` is needed to run the restore tool.

From the downloaded repository, run:

```powershell
node scripts/restore-device-backup.mjs --key-file "E:\Private\try-on-recovery-key.json" --output "D:\Projects\try-on-restored"
```

Replace both paths with your own. The output must be new or empty and outside the
downloaded Git checkout. Omitting `--output` creates a sibling directory named
`<checkout>-restored-YYYYMMDD`.

The restore tool checks each encrypted part's hash, authenticates AES-256-GCM,
checks the complete archive hash, validates archive paths/types, extracts the
archive, and checks every restored file against the authenticated file inventory.
It prints success only after those checks pass. An error leaves any partially
extracted output available for inspection; use a new empty folder to retry.

The restored folder includes private `.env`, saved local data, build outputs and
the original Windows `node_modules`. On a compatible Windows device, try
`npm run dev` there. On another OS, architecture or incompatible Node version,
reinstall dependencies with `npm ci` and rebuild; native dependency binaries are
platform-specific. The downloaded checkout keeps the Git history independently.

## Verify an existing restored folder

```powershell
node scripts/restore-device-backup.mjs --key-file "E:\Private\try-on-recovery-key.json" --verify "D:\Projects\try-on-restored"
```

This checks all inventoried file sizes and hashes against the decrypted,
authenticated inventory without extracting or changing the folder. Files you
edit or regenerate after restoring will correctly cause a mismatch. Verification
requires the recovery key and the encrypted inventory; normal restoration also
requires every encrypted part listed in `manifest.json`.

Keep the original device folder until the GitHub upload is verified, your recovery
key is saved independently, and a fresh download has passed restoration checks.

#!/usr/bin/env node
// Restore an authenticated, encrypted device snapshot without npm packages.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createDecipheriv, createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';

const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const help = `Restore a complete Lumen device backup, including private local files.

Usage:
  node scripts/restore-device-backup.mjs --key-file PATH [--output EMPTY_DIR]
  node scripts/restore-device-backup.mjs --key-file PATH --verify RESTORED_DIR
  node scripts/restore-device-backup.mjs --key-file PATH --verify-only --output RESTORED_DIR

Options:
  --backup-dir DIR   Snapshot directory (default: backup/device-snapshot).
  --key-file PATH    External JSON recovery key. Its contents are never printed.
  --output DIR      New or empty folder outside this Git checkout.
  --verify DIR      Check all restored files against the encrypted inventory.
  --verify-only     Alias for --verify, using the supplied --output folder.
  --help            Show these instructions.

Default output: a sibling folder named <checkout>-restored-YYYYMMDD.
Requires Node.js and tar (Windows includes tar.exe); no npm install is needed.
`;

function options(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--help' || flag === '-h') result.help = true;
    else if (flag === '--verify-only') result.verifyOnly = true;
    else {
      const names = { '--key-file': 'keyFile', '--output': 'output', '--verify': 'verify', '--backup-dir': 'backupDir' };
      const name = names[flag];
      if (!name || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Unknown or incomplete option: ${flag}`);
      if (result[name]) throw new Error(`Duplicate option: ${flag}`);
      result[name] = argv[++i];
    }
  }
  if (result.help) return result;
  if (!result.keyFile) throw new Error('--key-file is required. Keep the recovery key outside the project.');
  if (result.verifyOnly) {
    if (!result.output || result.verify) throw new Error('--verify-only requires --output DIR and cannot be combined with --verify.');
    result.verify = result.output;
  } else if (result.verify && result.output) throw new Error('Use either --verify DIR or --output DIR.');
  return result;
}

function relativeName(value, allowRoot = false) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f\\:]/.test(value) || value.startsWith('/')) throw new Error('Unsafe file path in backup.');
  let name = value;
  while (name.startsWith('./')) name = name.slice(2);
  name = name.replace(/\/+$/, '');
  if (!name || name === '.') {
    if (allowRoot) return '';
    throw new Error('Empty file path in backup.');
  }
  const segments = name.split('/');
  if (segments.some(s => !s || s === '.' || s === '..' || s.toLowerCase() === '.git')) throw new Error('Unsafe file path in backup.');
  return segments.join('/');
}

function hex(value, bytes, label) {
  if (typeof value !== 'string' || !new RegExp(`^[a-fA-F0-9]{${bytes * 2}}$`).test(value)) throw new Error(`Invalid ${label} in backup metadata.`);
  return Buffer.from(value, 'hex');
}

function digest(value, label) {
  return hex(value, 32, label).toString('hex');
}

function count(value, label, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`Invalid ${label} in backup metadata.`);
  return value;
}

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

async function metadata(backupDir, keyFile) {
  const manifest = JSON.parse(await fsp.readFile(path.join(backupDir, 'manifest.json'), 'utf8'));
  if (manifest.version !== 1 || manifest.cipher !== 'aes-256-gcm' || manifest.archiveFormat !== 'tar.gz'
      || typeof manifest.backupId !== 'string' || !manifest.backupId) throw new Error('Unsupported or incomplete backup manifest.');
  const recovery = JSON.parse(await fsp.readFile(keyFile, 'utf8'));
  if (recovery.backupId !== manifest.backupId) throw new Error('The recovery key belongs to a different backup.');
  const key = hex(recovery.key, 32, 'recovery key');
  manifest.iv = hex(manifest.iv, 12, 'archive IV');
  manifest.authTag = hex(manifest.authTag, 16, 'archive authentication tag');
  manifest.archiveSha256 = digest(manifest.archiveSha256, 'archive checksum');
  count(manifest.archiveBytes, 'archive size', 1);
  count(manifest.fileCount, 'file count');
  count(manifest.totalBytes, 'total file size');
  if (!Array.isArray(manifest.parts) || !manifest.parts.length) throw new Error('Backup has no encrypted parts.');
  const seenParts = new Set();
  let encryptedBytes = 0;
  for (const part of manifest.parts) {
    if (!/^(?:part-\d{4,}\.bin|archive\.part-\d{5,}\.enc)$/.test(part.file) || seenParts.has(part.file)) throw new Error('Invalid or duplicate backup part.');
    seenParts.add(part.file);
    count(part.bytes, 'part size', 1);
    part.sha256 = digest(part.sha256, 'part checksum');
    encryptedBytes += part.bytes;
  }
  if (encryptedBytes !== manifest.archiveBytes) throw new Error('Encrypted parts do not match the recorded archive size.');
  const spec = manifest.inventory;
  const inventoryFile = spec?.path ?? spec?.file;
  if (!spec || relativeName(inventoryFile) !== inventoryFile) throw new Error('Invalid inventory path.');
  const encrypted = await fsp.readFile(path.join(backupDir, inventoryFile));
  if (createHash('sha256').update(encrypted).digest('hex') !== digest(spec.sha256, 'inventory checksum')) throw new Error('Encrypted inventory checksum mismatch.');
  const decipher = createDecipheriv('aes-256-gcm', key, hex(spec.iv, 12, 'inventory IV'));
  decipher.setAuthTag(hex(spec.authTag, 16, 'inventory authentication tag'));
  const inventory = JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8'));
  if (inventory.version !== 1 || !Array.isArray(inventory.files)) throw new Error('Unsupported file inventory.');
  if (inventory.backupId && inventory.backupId !== manifest.backupId) throw new Error('Inventory belongs to a different backup.');
  if (inventory.directories !== undefined && !Array.isArray(inventory.directories)) throw new Error('Invalid directory inventory.');
  for (const directory of inventory.directories || []) directory.path = relativeName(directory.path, true);
  const names = new Set();
  let totalBytes = 0;
  for (const file of inventory.files) {
    file.path = relativeName(file.path);
    const identity = process.platform === 'win32' ? file.path.toLowerCase() : file.path;
    if (names.has(identity)) throw new Error('Duplicate path in backup inventory.');
    names.add(identity);
    count(file.bytes, 'inventory file size');
    file.sha256 = digest(file.sha256, 'inventory file checksum');
    totalBytes += file.bytes;
  }
  if (inventory.files.length !== manifest.fileCount || totalBytes !== manifest.totalBytes) throw new Error('Inventory totals do not match the manifest.');
  return { manifest, inventory, key };
}

async function decryptArchive(backupDir, manifest, key, target) {
  const input = Readable.from((async function* () {
    for (let i = 0; i < manifest.parts.length; i++) {
      const part = manifest.parts[i], file = path.join(backupDir, part.file);
      const stat = await fsp.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== part.bytes) throw new Error(`Missing or incomplete encrypted part: ${part.file}`);
      const hash = createHash('sha256');
      for await (const chunk of fs.createReadStream(file)) { hash.update(chunk); yield chunk; }
      if (hash.digest('hex') !== part.sha256) throw new Error(`Encrypted part checksum mismatch: ${part.file}`);
      console.log(`Verified encrypted part ${i + 1}/${manifest.parts.length}`);
    }
  })());
  const decipher = createDecipheriv('aes-256-gcm', key, manifest.iv);
  decipher.setAuthTag(manifest.authTag);
  const hash = createHash('sha256');
  let bytes = 0;
  const audit = new Transform({ transform(chunk, _encoding, done) { bytes += chunk.length; hash.update(chunk); done(null, chunk); } });
  // Authentication must finish successfully before tar reads any decrypted data.
  await pipeline(input, decipher, audit, fs.createWriteStream(target, { flags: 'wx', mode: 0o600 }));
  if (bytes !== manifest.archiveBytes || hash.digest('hex') !== manifest.archiveSha256) throw new Error('Decrypted archive checksum or size mismatch.');
}

function runTar(args, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.platform === 'win32' ? 'tar.exe' : 'tar', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '', stderr = '', failed;
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (failed) return;
      buffer += chunk;
      let end;
      try {
        while ((end = buffer.indexOf('\n')) !== -1) {
          onLine?.(buffer.slice(0, end).replace(/\r$/, '')); buffer = buffer.slice(end + 1);
        }
        if (buffer.length > 1024 * 1024) throw new Error('Unexpectedly long tar member name.');
      } catch (error) { failed = error; child.kill(); }
    });
    child.stderr.on('data', chunk => { if (stderr.length < 4000) stderr += chunk; });
    child.on('error', error => reject(new Error(`Cannot run tar: ${error.message}`)));
    child.on('close', code => {
      if (failed) return reject(failed);
      if (code !== 0) return reject(new Error(`tar exited with code ${code}: ${stderr.trim()}`));
      try { if (buffer) onLine?.(buffer.replace(/\r$/, '')); resolve(); } catch (error) { reject(error); }
    });
  });
}

async function validateArchive(archive, inventory) {
  const expected = new Set(inventory.files.map(f => f.path));
  const directories = new Set(['', ...(inventory.directories || []).map(d => d.path)]);
  for (const file of expected) {
    let dir = path.posix.dirname(file);
    while (dir !== '.') { directories.add(dir); dir = path.posix.dirname(dir); }
  }
  const seen = new Set();
  await runTar(['-tf', archive], member => {
    if (!member) return;
    const name = relativeName(member, true);
    if (expected.has(name)) {
      if (seen.has(name)) throw new Error('Duplicate archive file member.');
      seen.add(name);
    } else if (!directories.has(name)) throw new Error(`Archive contains an unlisted member: ${name}`);
  });
  if (seen.size !== expected.size) throw new Error('Archive is missing inventory members.');
  // Both Windows BSD tar and GNU tar prefix verbose entries with their type.
  // Links/devices are not required for this regular-file Windows snapshot.
  await runTar(['-tvf', archive], member => {
    if (member && member[0] !== '-' && member[0] !== 'd') throw new Error('Archive contains a link or unsupported member type.');
  });
}

async function verifyFiles(output, inventory) {
  let verified = 0;
  for (const file of inventory.files) {
    const target = path.join(output, ...file.path.split('/'));
    const stat = await fsp.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== file.bytes || await hashFile(target) !== file.sha256) throw new Error(`Restored file verification failed: ${file.path}`);
    if (++verified % 2500 === 0) console.log(`Verified ${verified}/${inventory.files.length} restored files`);
  }
  console.log(`Verified all ${verified} files (${inventory.files.reduce((sum, f) => sum + f.bytes, 0)} bytes).`);
}

async function main() {
  const opts = options(process.argv.slice(2));
  if (opts.help) { console.log(help); return; }
  const backupDir = path.resolve(opts.backupDir || path.join(checkout, 'backup/device-snapshot'));
  const { manifest, inventory, key } = await metadata(backupDir, path.resolve(opts.keyFile));
  let temporary;
  try {
    if (opts.verify) {
      await verifyFiles(path.resolve(opts.verify), inventory);
      console.log('Existing device copy matches the authenticated backup inventory.');
      return;
    }
    const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const output = path.resolve(opts.output || path.join(path.dirname(checkout), `${path.basename(checkout)}-restored-${date}`));
    const relative = path.relative(checkout, output);
    if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) throw new Error('Restore output must be outside this Git checkout.');
    // Resolve existing ancestors so a junction cannot point output into checkout.
    let ancestor = output;
    while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
    const resolvedAncestor = await fsp.realpath(ancestor), resolvedCheckout = await fsp.realpath(checkout);
    const ancestorRelative = path.relative(resolvedCheckout, resolvedAncestor);
    if (!ancestorRelative || (!ancestorRelative.startsWith(`..${path.sep}`) && ancestorRelative !== '..' && !path.isAbsolute(ancestorRelative))) throw new Error('Restore output resolves inside this Git checkout.');
    if (fs.existsSync(output)) {
      const stat = await fsp.lstat(output);
      if (!stat.isDirectory() || stat.isSymbolicLink() || (await fsp.readdir(output)).length) throw new Error('Restore output must be a new or empty directory.');
    }
    temporary = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-device-restore-'));
    const archive = path.join(temporary, 'snapshot.tar.gz');
    await decryptArchive(backupDir, manifest, key, archive);
    console.log('Archive checksum and AES-GCM authentication verified.');
    await validateArchive(archive, inventory);
    await fsp.mkdir(output, { recursive: true });
    await runTar(['-xpf', archive, '-C', output]);
    await verifyFiles(output, inventory);
    console.log(`Device copy restored successfully to: ${output}`);
    console.log('The copy contains private configuration. Keep it private. Git metadata is intentionally excluded.');
  } finally {
    key.fill(0);
    if (temporary) await fsp.rm(temporary, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(`Restore failed: ${error.message}`); process.exitCode = 1; });

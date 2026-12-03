#!/usr/bin/env node
// Complete, encrypted device snapshot. The key is deliberately stored outside
// the repository; neither credentials nor plaintext file inventories are logged.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, createCipheriv, randomBytes } from 'node:crypto';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { TarArchive } from 'archiver';

const PART_BYTES = 40 * 1024 * 1024;
const slash = value => value.split(path.sep).join('/');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const inside = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
};

function argumentsFor(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: node scripts/create-device-backup.mjs [--root PROJECT] [--output PROJECT/backup/device-snapshot] [--key-file OUTSIDE_PROJECT.json]');
    console.log('Includes every regular local file except .git and backup/device-snapshot. Output and key files must not already exist.');
    process.exit(0);
  }
  const values = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--root', '--output', '--key-file'].includes(argv[i]) || !argv[i + 1] || argv[i + 1].startsWith('--')) {
      throw new Error(`Invalid argument: ${argv[i] || '(missing)'}. Use --help.`);
    }
    if (values[argv[i]]) throw new Error(`Duplicate argument: ${argv[i]}`);
    values[argv[i]] = argv[i + 1];
  }
  const root = path.resolve(values['--root'] || process.cwd());
  return {
    root,
    output: path.resolve(values['--output'] || path.join(root, 'backup/device-snapshot')),
    keyFile: path.resolve(values['--key-file'] || path.join(os.homedir(), 'Documents/Lumen-Backup-Keys', `try-on-${new Date().toISOString().slice(0, 10)}.json`)),
  };
}

async function absent(target, label) {
  try {
    await fsp.lstat(target);
    throw new Error(`${label} already exists; refusing to overwrite: ${target}`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// Check existing ancestors too: a non-existing target behind a junction must
// never redirect an output or key into an unintended directory.
async function checkedAncestors(target) {
  const absolute = path.resolve(target), volume = path.parse(absolute).root;
  let current = volume;
  for (const part of path.relative(volume, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      const stat = await fsp.lstat(current);
      if (stat.isSymbolicLink()) throw new Error(`Symlink or junction is not allowed in backup paths: ${current}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      break;
    }
  }
}

function unchanged(before, after) {
  return before.isFile() && after.isFile() && !after.isSymbolicLink()
    && before.size === after.size && before.mtimeMs === after.mtimeMs
    && before.ctimeMs === after.ctimeMs && before.ino === after.ino;
}

async function hashFile(file, expected) {
  const digest = createHash('sha256');
  let count = 0;
  for await (const chunk of fs.createReadStream(file)) { digest.update(chunk); count += chunk.length; }
  const after = await fsp.lstat(file);
  if (!unchanged(expected, after) || count !== expected.size) throw new Error(`File changed during inventory: ${file}`);
  return digest.digest('hex');
}

async function inventory(root, excluded, backupId, createdAt) {
  const files = [], directories = [], records = new Map();
  let totalBytes = 0, lastProgress = Date.now();
  async function walk(directory) {
    const entries = await fsp.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (excluded.some(exclude => inside(exclude, absolute))) continue;
      const relative = slash(path.relative(root, absolute));
      const stat = await fsp.lstat(absolute);
      if (entry.isSymbolicLink() || stat.isSymbolicLink()) throw new Error(`Symlink or reparse entry cannot be snapshotted safely: ${relative}`);
      if (stat.isDirectory()) {
        directories.push({ path: relative, mtimeMs: stat.mtimeMs, mode: stat.mode & 0o777 });
        await walk(absolute);
      } else if (stat.isFile()) {
        const hash = await hashFile(absolute, stat);
        files.push({ path: relative, bytes: stat.size, sha256: hash, mtimeMs: stat.mtimeMs, mode: stat.mode & 0o777 });
        records.set(relative, stat);
        totalBytes += stat.size;
        if (Date.now() - lastProgress >= 10000) {
          console.error(`Inventory: ${files.length} files, ${totalBytes} bytes checked.`);
          lastProgress = Date.now();
        }
      } else throw new Error(`Non-regular entry cannot be snapshotted safely: ${relative}`);
    }
  }
  await walk(root);
  return { value: { version: 1, backupId, createdAt, rootName: path.basename(root), files, directories }, records, totalBytes };
}

async function createArchive(root, state, destination) {
  const archive = new TarArchive({ gzip: true, gzipOptions: { level: 6 } });
  const digest = createHash('sha256');
  let bytes = 0, filesRead = 0, lastProgress = Date.now();
  const measure = new Transform({ transform(chunk, _encoding, done) { digest.update(chunk); bytes += chunk.length; done(null, chunk); } });
  const output = fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 });
  const pending = pipeline(archive, measure, output);
  // Attach immediately so a warning/error cannot become an unhandled rejection
  // while entries are being queued.
  pending.catch(() => {});
  archive.on('warning', error => archive.destroy(error));
  for (const directory of state.value.directories) {
    archive.append(Buffer.alloc(0), { name: `${directory.path}/`, type: 'directory', date: new Date(directory.mtimeMs), mode: directory.mode });
  }
  for (const file of state.value.files) {
    const absolute = path.join(root, ...file.path.split('/'));
    const expected = state.records.get(file.path);
    const source = Readable.from((async function* () {
      const before = await fsp.lstat(absolute);
      if (!unchanged(expected, before)) throw new Error(`File changed before archiving: ${file.path}`);
      const fileHash = createHash('sha256');
      let read = 0;
      for await (const chunk of fs.createReadStream(absolute)) {
        fileHash.update(chunk); read += chunk.length; yield chunk;
      }
      const after = await fsp.lstat(absolute);
      if (!unchanged(expected, after) || read !== file.bytes || fileHash.digest('hex') !== file.sha256) {
        throw new Error(`File changed during archiving: ${file.path}`);
      }
      filesRead++;
      if (Date.now() - lastProgress >= 10000) {
        console.error(`Archive: ${filesRead}/${state.value.files.length} files checked.`);
        lastProgress = Date.now();
      }
    })(), { objectMode: false });
    source.on('error', error => archive.destroy(error));
    // Supplying fs.Stats makes archiver stream the entry without buffering the
    // whole file. The archive source opens lazily, keeping descriptor use bounded.
    archive.append(source, { name: file.path, stats: expected, date: expected.mtime, mode: file.mode });
  }
  try {
    const finalizing = archive.finalize();
    await Promise.all([pending, finalizing]);
    if (filesRead !== state.value.files.length) throw new Error('Archive did not consume every inventoried file.');
    return { archiveSha256: digest.digest('hex'), archiveBytes: bytes };
  } catch (error) {
    archive.destroy(error); output.destroy();
    await pending.catch(() => {});
    throw error;
  }
}

class PartWriter extends Writable {
  constructor(directory) {
    super(); this.directory = directory; this.handle = null; this.current = null; this.parts = [];
  }
  async finishPart() {
    if (!this.handle) return;
    await this.handle.close(); this.handle = null;
    this.parts.push({ file: this.current.file, bytes: this.current.bytes, sha256: this.current.hash.digest('hex') });
    this.current = null;
  }
  async writeBytes(chunk) {
    let offset = 0;
    while (offset < chunk.length) {
      if (!this.handle) {
        const file = `archive.part-${String(this.parts.length + 1).padStart(5, '0')}.enc`;
        this.handle = await fsp.open(path.join(this.directory, file), 'wx', 0o600);
        this.current = { file, bytes: 0, hash: createHash('sha256') };
      }
      const portion = chunk.subarray(offset, offset + Math.min(PART_BYTES - this.current.bytes, chunk.length - offset));
      let written = 0;
      while (written < portion.length) {
        const result = await this.handle.write(portion, written, portion.length - written);
        if (!result.bytesWritten) throw new Error('Could not write encrypted backup part.');
        written += result.bytesWritten;
      }
      this.current.hash.update(portion); this.current.bytes += portion.length; offset += portion.length;
      if (this.current.bytes === PART_BYTES) await this.finishPart();
    }
  }
  _write(chunk, _encoding, callback) { this.writeBytes(chunk).then(() => callback(), callback); }
  _final(callback) { this.finishPart().then(() => callback(), callback); }
  _destroy(error, callback) {
    const handle = this.handle; this.handle = null;
    if (handle) handle.close().then(() => callback(error), closeError => callback(error || closeError));
    else callback(error);
  }
}

async function main() {
  const options = argumentsFor(process.argv.slice(2));
  await checkedAncestors(options.root); await checkedAncestors(options.output); await checkedAncestors(options.keyFile);
  const root = await fsp.realpath(options.root);
  const rootStat = await fsp.lstat(root);
  if (!rootStat.isDirectory()) throw new Error('Project root must be a directory.');
  const backupRoot = path.join(root, 'backup/device-snapshot');
  if (!inside(backupRoot, options.output)) throw new Error('Backup output must be inside PROJECT/backup/device-snapshot.');
  if (inside(root, options.keyFile)) throw new Error('The encryption key must be stored outside the project and Git repository.');
  if (options.keyFile === options.output || inside(options.output, options.keyFile)) throw new Error('The encryption key cannot be inside the backup output.');
  await absent(options.output, 'Backup output'); await absent(options.keyFile, 'Encryption key file');
  const createdAt = new Date().toISOString();
  const backupId = `try-on-${createdAt.slice(0, 10)}-${randomBytes(6).toString('hex')}`;
  const state = await inventory(root, [path.join(root, '.git'), backupRoot], backupId, createdAt);
  console.error(`Inventory complete: ${state.value.files.length} files, ${state.totalBytes} bytes.`);
  const temporary = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-device-backup-'));
  const stagedArchive = path.join(temporary, 'snapshot.tar.gz');
  const key = randomBytes(32);
  let keyWritten = false;
  try {
    const compressed = await createArchive(root, state, stagedArchive);
    await fsp.mkdir(path.dirname(options.output), { recursive: true });
    await fsp.mkdir(options.output);
    await fsp.mkdir(path.dirname(options.keyFile), { recursive: true, mode: 0o700 });
    await fsp.writeFile(options.keyFile, JSON.stringify({ backupId, key: key.toString('hex') }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    keyWritten = true;
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
    const writer = new PartWriter(options.output);
    await pipeline(fs.createReadStream(stagedArchive), cipher, writer);
    const inventoryIv = randomBytes(12), inventoryCipher = createCipheriv('aes-256-gcm', key, inventoryIv);
    const inventoryPlaintext = Buffer.from(JSON.stringify(state.value));
    const inventoryCiphertext = Buffer.concat([inventoryCipher.update(inventoryPlaintext), inventoryCipher.final()]);
    inventoryPlaintext.fill(0);
    const inventoryFile = 'files.json.enc';
    await fsp.writeFile(path.join(options.output, inventoryFile), inventoryCiphertext, { flag: 'wx', mode: 0o600 });
    const manifest = {
      version: 1, backupId, createdAt, cipher: 'aes-256-gcm', iv: iv.toString('hex'), authTag: cipher.getAuthTag().toString('hex'),
      archiveFormat: 'tar.gz', ...compressed,
      inventory: { file: inventoryFile, iv: inventoryIv.toString('hex'), authTag: inventoryCipher.getAuthTag().toString('hex'), sha256: sha256(inventoryCiphertext) },
      parts: writer.parts, fileCount: state.value.files.length, totalBytes: state.totalBytes,
    };
    if (manifest.parts.reduce((sum, part) => sum + part.bytes, 0) !== manifest.archiveBytes) throw new Error('Encrypted archive length mismatch.');
    await fsp.writeFile(path.join(options.output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ backupId, fileCount: manifest.fileCount, totalBytes: manifest.totalBytes,
      archiveBytes: manifest.archiveBytes, parts: manifest.parts.length, output: options.output,
      keyFile: options.keyFile, manifest: path.join(options.output, 'manifest.json') }, null, 2));
  } catch (error) {
    if (keyWritten) console.error(`Incomplete backup; encryption key retained at: ${options.keyFile}`);
    throw error;
  } finally {
    key.fill(0);
    // Only remove the private staging directory created by this invocation.
    if (inside(os.tmpdir(), temporary) && path.basename(temporary).startsWith('lumen-device-backup-')) {
      await fsp.rm(temporary, { recursive: true, force: true });
    }
  }
}

main().catch(error => { console.error(`Device backup failed: ${error.message}`); process.exitCode = 1; });

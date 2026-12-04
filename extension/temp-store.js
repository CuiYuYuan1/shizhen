// Large exports spill to the extension's origin private file system (OPFS), so a long video or a big
// attachment does not have to fit in memory. Each job owns a scope that removes its files when it ends.
const FOLDER = 'shizhen-temp';
const KIB = 1024, MIB = 1024 ** 2, GIB = 1024 ** 3;
export const SPILL_AT = 64 * MIB;
export const DISK_LIMIT = 4 * GIB;
// Another extension page may still be saving, so only files idle this long count as abandoned.
export const TEMP_MAX_AGE = 6 * 60 * 60 * 1000;
// Every OPFS write is a round trip to the browser process. Coalesce small network chunks.
const BATCH = 4 * MIB;
// A margin, so a spill never fills the disk to the last byte.
const RESERVE = 64 * MIB;

let folder;

export function sizeText(bytes) {
  if (bytes >= GIB) return Math.ceil(bytes / GIB * 10) / 10 + ' GiB';
  if (bytes >= MIB) return Math.ceil(bytes / MIB) + ' MiB';
  return Math.ceil(bytes / KIB) + ' KiB';
}

function spaceError(bytes) {
  return new Error('磁盘空间不足' + (bytes > 0 ? '，暂存这个文件约需 ' + sizeText(bytes) : '') + '。请清理磁盘后重试。');
}

const released = () => new DOMException('临时文件已释放。', 'AbortError');

// Resolves to null where OPFS is missing or blocked, as in Node. Callers then keep data in memory.
function tempFolder() {
  folder ??= (async () => {
    try {
      if (!globalThis.navigator?.storage?.getDirectory || !globalThis.FileSystemFileHandle?.prototype.createWritable) return null;
      return await (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, {create:true});
    } catch { return null; }
  })();
  return folder;
}

export async function tempAvailable() {
  return Boolean(await tempFolder());
}

// With unlimitedStorage the quota follows free disk space, so quota minus usage is what is left.
export async function checkSpace(bytes) {
  let estimate;
  try { estimate = await navigator.storage.estimate(); } catch { return; }
  const {quota, usage = 0} = estimate;
  if (Number.isFinite(quota) && quota - usage < bytes + RESERVE) throw spaceError(bytes);
}

class TempFile {
  #folder; #handle; #writable; #onRemove; #batch = []; #batched = 0; #closing; #removing;

  constructor(folder, name, handle, writable, onRemove) {
    this.name = name;
    this.#folder = folder;
    this.#handle = handle;
    this.#writable = writable;
    this.#onRemove = onRemove;
  }

  async #send(data) {
    if (this.#removing) throw released();
    try { await this.#writable.write(data); }
    catch (error) { throw error?.name === 'QuotaExceededError' ? spaceError() : error; }
  }

  async #flush() {
    if (!this.#batched) return;
    let data = this.#batch[0];
    if (this.#batch.length > 1) {
      data = new Uint8Array(this.#batched);
      let offset = 0;
      for (const part of this.#batch) { data.set(part, offset); offset += part.byteLength; }
    }
    this.#batch = [];
    this.#batched = 0;
    await this.#send(data);
  }

  // Appends at the end. The caller hands the bytes over and must not modify them afterwards.
  async write(data) {
    if (this.#removing) throw released();
    this.#batch.push(data);
    this.#batched += data.byteLength;
    if (this.#batched >= BATCH) await this.#flush();
  }

  // Writing past the end fills the gap with zeros.
  async writeAt(position, data) {
    await this.#flush();
    await this.#send({type:'write', position, data});
  }

  // Returns a disk-backed snapshot. Chrome stops reading a snapshot once its file changes, so a closed file stays closed.
  close() {
    this.#closing ??= (async () => {
      await this.#flush();
      try { await this.#writable.close(); }
      catch (error) { throw error?.name === 'QuotaExceededError' ? spaceError() : error; }
      return this.#handle.getFile();
    })();
    return this.#closing;
  }

  // An open writer locks the file, so it has to finish or abort before the entry can go.
  remove() {
    this.#removing ??= (async () => {
      this.#batch = [];
      this.#batched = 0;
      if (this.#closing) await this.#closing.catch(() => {});
      else await this.#writable.abort().catch(() => {});
      await this.#folder.removeEntry(this.name).catch(() => {});
      this.#onRemove?.(this);
    })();
    return this.#removing;
  }
}

// Creates an empty temporary file once at least `expected` bytes of disk space are free.
export async function createTempFile(expected = 0, onRemove) {
  const dir = await tempFolder();
  if (!dir) throw new Error('当前环境无法使用本地临时空间。');
  await checkSpace(expected);
  const name = Date.now() + '-' + crypto.randomUUID() + '.tmp';
  const handle = await dir.getFileHandle(name, {create:true});
  try {
    return new TempFile(dir, name, handle, await handle.createWritable(), onRemove);
  } catch (error) {
    await dir.removeEntry(name).catch(() => {});
    throw error;
  }
}

// One scope per job. dispose() removes every file the job created, including files still being created.
export function tempScope() {
  const files = new Set(), pending = new Set();
  let disposed = false;
  return {
    async create(expected) {
      if (disposed) throw released();
      const task = createTempFile(expected, file => files.delete(file)).then(file => (files.add(file), file));
      pending.add(task);
      try {
        const file = await task;
        if (disposed) throw released();
        return file;
      } finally { pending.delete(task); }
    },
    async dispose() {
      disposed = true;
      await Promise.allSettled(pending);
      await Promise.all([...files].map(file => file.remove()));
    },
  };
}

// Clears files left by a page or offscreen document that closed mid-job. A file that another page is
// still writing stays locked, and recent files are skipped, so a save running elsewhere keeps its data.
export async function sweepTemp(maxAge = TEMP_MAX_AGE) {
  const dir = await tempFolder();
  if (!dir) return 0;
  const entries = [];
  try {
    for await (const entry of dir.entries()) if (entry[1].kind === 'file') entries.push(entry);
  } catch { return 0; }
  const now = Date.now();
  let removed = 0;
  for (const [name, handle] of entries) {
    try {
      const created = Number(/^(\d+)-/.exec(name)?.[1]) || 0;
      if (now - Math.max(created, (await handle.getFile()).lastModified) <= maxAge) continue;
      await dir.removeEntry(name);
      removed++;
    } catch { /* Locked by a writer elsewhere, or already removed. */ }
  }
  return removed;
}

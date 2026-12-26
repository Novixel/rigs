// Just enough of the zip format to read the regulators' downloads (AER's ST37 spreadsheet zip, the
// spreadsheet inside it, and the ST102 shapefile zip) with no new packages: the central directory,
// then one entry at a time, whole or as a stream. Stored and deflated entries; zip64 sizes and offsets.
import { inflateRawSync, createInflateRaw } from 'node:zlib';
import { Readable } from 'node:stream';

/** A reader over a Buffer, or over an open file (fs/promises FileHandle) for files too big to hold. */
export const bufferReader = (buf) => ({ size: buf.length, read: async (at, len) => buf.subarray(at, at + len) });
export async function fileReader(fh) {
  const { size } = await fh.stat();
  return { size, read: async (at, len) => { const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, at); return b.subarray(0, bytesRead); } };
}

/** Every entry: { name, method, csize, usize, offset } (offset: its local header). */
export async function zipEntries(r) {
  const tailLen = Math.min(r.size, 65_557);
  const tail = await r.read(r.size - tailLen, tailLen);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('not a zip file (no end record)');
  let count = tail.readUInt16LE(e + 10), dirSize = tail.readUInt32LE(e + 12), dirAt = tail.readUInt32LE(e + 16);
  if (dirAt === 0xffffffff || count === 0xffff) {   // zip64: the real numbers are in the zip64 end record
    const loc = e - 20;
    if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) throw new Error('zip64 locator missing');
    const z = await r.read(Number(tail.readBigUInt64LE(loc + 8)), 56);
    count = Number(z.readBigUInt64LE(32)); dirSize = Number(z.readBigUInt64LE(40)); dirAt = Number(z.readBigUInt64LE(48));
  }
  const dir = await r.read(dirAt, dirSize), out = [];
  for (let p = 0, n = 0; n < count && p + 46 <= dir.length; n++) {
    if (dir.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const nameLen = dir.readUInt16LE(p + 28), extraLen = dir.readUInt16LE(p + 30), commentLen = dir.readUInt16LE(p + 32);
    let csize = dir.readUInt32LE(p + 20), usize = dir.readUInt32LE(p + 24), offset = dir.readUInt32LE(p + 42);
    const name = dir.toString('utf8', p + 46, p + 46 + nameLen);
    if (csize === 0xffffffff || usize === 0xffffffff || offset === 0xffffffff) {
      for (let x = p + 46 + nameLen, end = x + extraLen; x + 4 <= end;) {
        const id = dir.readUInt16LE(x), len = dir.readUInt16LE(x + 2);
        if (id === 1) {
          let q = x + 4;
          if (usize === 0xffffffff) { usize = Number(dir.readBigUInt64LE(q)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(dir.readBigUInt64LE(q)); q += 8; }
          if (offset === 0xffffffff) offset = Number(dir.readBigUInt64LE(q));
        }
        x += 4 + len;
      }
    }
    out.push({ name, method: dir.readUInt16LE(p + 10), csize, usize, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function rawData(r, e) {
  const h = await r.read(e.offset, 30);
  if (h.readUInt32LE(0) !== 0x04034b50) throw new Error(`bad zip entry ${e.name}`);
  return r.read(e.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28), e.csize);
}

/** One entry's bytes. */
export async function entryBuffer(r, e) {
  const raw = await rawData(r, e);
  if (e.method === 0) return Buffer.from(raw);
  if (e.method === 8) return inflateRawSync(raw);
  throw new Error(`zip method ${e.method} not supported (${e.name})`);
}

/** One entry as a text stream (for a 250 MB spreadsheet sheet: never all in memory at once). */
export async function entryTextStream(r, e) {
  const raw = await rawData(r, e);
  const s = e.method === 8 ? Readable.from([raw]).pipe(createInflateRaw()) : e.method === 0 ? Readable.from([raw]) : null;
  if (!s) throw new Error(`zip method ${e.method} not supported (${e.name})`);
  s.setEncoding('utf8');
  return s;
}

export const findEntry = (entries, test) => entries.find((e) => (typeof test === 'string' ? e.name === test : test.test(e.name)));

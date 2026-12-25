// Reading and writing .zip files in the browser (ARCHITECTURE.md §15.1): an encrypted project is
// downloaded as one, and an ordinary project is read from its archive to encrypt it.

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// [{path, bytes}] -> the .zip, without compression.
export function writeZip(files, date = new Date()) {
  const encoder = new TextEncoder();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((Math.max(date.getFullYear(), 1980) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts = [];
  const directory = [];
  let offset = 0;
  const add = (list, size, fill) => {
    const buf = new Uint8Array(size);
    fill(new DataView(buf.buffer));
    list.push(buf);
    return size;
  };
  for (const { path, bytes } of files) {
    const name = encoder.encode(path);
    const crc = crc32(bytes);
    const common = (v, at) => {
      v.setUint16(at, 20, true);
      v.setUint16(at + 2, 0x0800, true); // names in UTF-8
      v.setUint16(at + 6, time, true);
      v.setUint16(at + 8, day, true);
      v.setUint32(at + 10, crc, true);
      v.setUint32(at + 14, bytes.length, true);
      v.setUint32(at + 18, bytes.length, true);
      v.setUint16(at + 22, name.length, true);
    };
    const start = offset;
    offset += add(parts, 30, (v) => { v.setUint32(0, 0x04034b50, true); common(v, 4); });
    parts.push(name, bytes);
    offset += name.length + bytes.length;
    add(directory, 46, (v) => {
      v.setUint32(0, 0x02014b50, true);
      v.setUint16(4, 20, true);
      common(v, 6);
      v.setUint32(42, start, true);
    });
    directory.push(name);
  }
  const size = directory.reduce((n, d) => n + d.length, 0);
  add(directory, 22, (v) => {
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(8, files.length, true);
    v.setUint16(10, files.length, true);
    v.setUint32(12, size, true);
    v.setUint32(16, offset, true);
  });
  return new Blob([...parts, ...directory], { type: "application/zip" });
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// The .zip's files as [{path, bytes}]. Every one is checked against its checksum.
export async function readZip(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = data.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip file");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (count === 0xffff || at === 0xffffffff) throw new Error("the zip file is too large");
  const out = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("the zip file is damaged");
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const packed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const path = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (path.endsWith("/")) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = data.slice(start, start + packed);
    if (method !== 0 && method !== 8) throw new Error("the zip file uses an unknown compression");
    const bytes = method === 8 ? await inflate(raw) : raw;
    if (crc32(bytes) !== crc) throw new Error("the zip file is damaged");
    out.push({ path, bytes });
  }
  return out;
}

const asciiDecoder = new TextDecoder('latin1');
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const textEncoder = new TextEncoder();

export const C2PA_JUMBF_UUID = 'd8fec3d6-1b0e-483c-9297-5828877ec481';
export const ADOBE_XMP_UUID = 'be7acfcb-97a9-42e8-9c71-999491e3afac';

export const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function readUint16BE(buf: Uint8Array, offset: number): number {
  if (offset + 2 > buf.length) return 0;
  return ((buf[offset]! << 8) | buf[offset + 1]!) >>> 0;
}

export function readUint16LE(buf: Uint8Array, offset: number): number {
  if (offset + 2 > buf.length) return 0;
  return (buf[offset]! | (buf[offset + 1]! << 8)) >>> 0;
}

export function readUint32BE(buf: Uint8Array, offset: number): number {
  if (offset + 4 > buf.length) return 0;
  return (
    ((buf[offset]! << 24) |
      (buf[offset + 1]! << 16) |
      (buf[offset + 2]! << 8) |
      buf[offset + 3]!) >>>
    0
  );
}

export function readUint32LE(buf: Uint8Array, offset: number): number {
  if (offset + 4 > buf.length) return 0;
  return (
    (buf[offset]! |
      (buf[offset + 1]! << 8) |
      (buf[offset + 2]! << 16) |
      (buf[offset + 3]! << 24)) >>>
    0
  );
}

export function readUint64BE(buf: Uint8Array, offset: number): bigint {
  if (offset + 8 > buf.length) return 0n;
  const high = BigInt(readUint32BE(buf, offset));
  const low = BigInt(readUint32BE(buf, offset + 4));
  return (high << 32n) | low;
}

export function writeUint32BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

export function writeUint32LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

export function writeUint64BE(buf: Uint8Array, offset: number, value: bigint): void {
  const high = Number((value >> 32n) & 0xffffffffn);
  const low = Number(value & 0xffffffffn);
  writeUint32BE(buf, offset, high);
  writeUint32BE(buf, offset + 4, low);
}

export function decodeAscii(buf: Uint8Array, start = 0, end = buf.length): string {
  const clampedStart = Math.max(0, Math.min(start, buf.length));
  const clampedEnd = Math.max(clampedStart, Math.min(end, buf.length));
  return asciiDecoder.decode(buf.subarray(clampedStart, clampedEnd));
}

export function decodeUtf8(buf: Uint8Array, start = 0, end = buf.length): string {
  const clampedStart = Math.max(0, Math.min(start, buf.length));
  const clampedEnd = Math.max(clampedStart, Math.min(end, buf.length));
  return utf8Decoder.decode(buf.subarray(clampedStart, clampedEnd));
}

export function encodeUtf8(value: string): Uint8Array {
  return textEncoder.encode(value);
}

export function matchesBytes(buf: Uint8Array, offset: number, pattern: Uint8Array): boolean {
  if (offset < 0 || offset + pattern.length > buf.length) return false;
  for (let i = 0; i < pattern.length; i++) {
    if (buf[offset + i] !== pattern[i]) return false;
  }
  return true;
}

export function matchesAscii(buf: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > buf.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (buf[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

export function indexOfAscii(
  buf: Uint8Array,
  needle: string,
  fromIndex = 0,
  maxEnd = buf.length
): number {
  const end = Math.min(maxEnd, buf.length) - needle.length;
  if (needle.length === 0 || fromIndex > end) return -1;
  const firstCode = needle.charCodeAt(0);
  for (let i = Math.max(0, fromIndex); i <= end; i++) {
    if (buf[i] === firstCode) {
      let matched = true;
      for (let j = 1; j < needle.length; j++) {
        if (buf[i + j] !== needle.charCodeAt(j)) {
          matched = false;
          break;
        }
      }
      if (matched) return i;
    }
  }
  return -1;
}

export function formatUuid(bytes: Uint8Array, offset = 0): string {
  if (offset + 16 > bytes.length) return '00000000-0000-0000-0000-000000000000';
  const hex: string[] = [];
  for (let i = 0; i < 16; i++) {
    hex.push(bytes[offset + i]!.toString(16).padStart(2, '0'));
  }
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex
    .slice(6, 8)
    .join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
}

export function uuidToBytes(uuid: string): Uint8Array {
  const clean = uuid.replace(/-/g, '').toLowerCase();
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

export function concatUint8Arrays(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.length;
  }
  const result = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    result.set(part, cursor);
    cursor += part.length;
  }
  return result;
}

export function toHexPreview(buf: Uint8Array, maxBytes = 64): string {
  const slice = buf.subarray(0, Math.min(buf.length, maxBytes));
  const hex = Array.from(slice, (b) => b.toString(16).padStart(2, '0')).join(' ');
  return buf.length > maxBytes ? `${hex} ... (+${buf.length - maxBytes} bytes)` : hex;
}

export function toPrintablePreview(buf: Uint8Array, maxChars = 420): string {
  const sample = buf.subarray(0, Math.min(buf.length, maxChars * 2));
  const decoded = decodeUtf8(sample);
  const cleaned = decoded
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 4) {
    return toHexPreview(buf, 48);
  }
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

export function formatOffsetHex(offset: number): string {
  return `0x${offset.toString(16).toUpperCase().padStart(4, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const sign = bytes < 0 ? '-' : '';
  const abs = Math.abs(bytes);
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(Math.floor(Math.log(abs) / Math.log(1024)), units.length - 1);
  const value = abs / Math.pow(1024, idx);
  return `${sign}${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

const crc32Table = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = crc32Table[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface CleanFileNameOptions {
  overrideExt?: string;
  addSuffix?: boolean;
  suffix?: string;
}

export function buildCleanFileName(
  originalName: string,
  options: CleanFileNameOptions = {}
): string {
  const { overrideExt, addSuffix = false, suffix = '_clean' } = options;
  const appliedSuffix = addSuffix ? suffix : '';
  const dotIdx = originalName.lastIndexOf('.');

  if (dotIdx <= 0) {
    return overrideExt
      ? `${originalName}${appliedSuffix}.${overrideExt}`
      : `${originalName}${appliedSuffix}`;
  }

  const base = originalName.slice(0, dotIdx);
  const ext = overrideExt ?? originalName.slice(dotIdx + 1);
  return `${base}${appliedSuffix}.${ext}`;
}

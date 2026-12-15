import type {
  CleanEngine,
  CleanOptions,
  CleanResult,
  FFmpegRunner,
} from '../types/media';
import {
  buildCleanFileName,
  concatUint8Arrays,
  decodeAscii,
  readUint32BE,
  readUint64BE,
  writeUint32BE,
  writeUint64BE,
} from './binary-utils';
import { diffScanReports, scanMediaBuffer } from './c2pa-scanner';

interface IsoBoxInfo {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
}

const STRIP_TOP_LEVEL_BOXES = new Set([
  'uuid',
  'jumb',
  'jumd',
  'c2pa',
  'meta',
  'udta',
  'XMP_',
  'free',
  'skip',
]);

const STRIP_NESTED_BOXES = new Set([
  'uuid',
  'jumb',
  'jumd',
  'c2pa',
  'meta',
  'udta',
  'XMP_',
  'free',
  'skip',
]);

const REBUILD_CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'edts']);

function parseBoxesInRange(bytes: Uint8Array, start: number, end: number): IsoBoxInfo[] | null {
  const boxes: IsoBoxInfo[] = [];
  let offset = start;

  while (offset < end) {
    if (offset + 8 > end) return null;
    const size32 = readUint32BE(bytes, offset);
    const type = decodeAscii(bytes, offset + 4, offset + 8);
    let headerSize = 8;
    let size = size32;

    if (size32 === 1) {
      if (offset + 16 > end) return null;
      const size64 = readUint64BE(bytes, offset + 8);
      if (size64 > BigInt(end - offset) || size64 > BigInt(Number.MAX_SAFE_INTEGER)) {
        return null;
      }
      size = Number(size64);
      headerSize = 16;
    } else if (size32 === 0) {
      size = end - offset;
    }

    if (size < headerSize || offset + size > end) {
      return null;
    }

    boxes.push({ type, offset, size, headerSize });
    offset += size;
  }

  return boxes;
}

function wrapBox(type: string, payload: Uint8Array): Uint8Array {
  const totalSize = 8 + payload.length;
  if (totalSize <= 0xffffffff) {
    const out = new Uint8Array(totalSize);
    writeUint32BE(out, 0, totalSize);
    for (let i = 0; i < 4; i++) {
      out[4 + i] = type.charCodeAt(i);
    }
    out.set(payload, 8);
    return out;
  }
  const out = new Uint8Array(16 + payload.length);
  writeUint32BE(out, 0, 1);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  writeUint64BE(out, 8, BigInt(16 + payload.length));
  out.set(payload, 16);
  return out;
}

function rebuildContainerBox(
  bytes: Uint8Array,
  box: IsoBoxInfo,
  flags: { fragmented: boolean }
): Uint8Array | null {
  const children = parseBoxesInRange(bytes, box.offset + box.headerSize, box.offset + box.size);
  if (!children) return null;

  const keptParts: Uint8Array[] = [];

  for (const child of children) {
    if (child.type === 'mvex' || child.type === 'moof') {
      flags.fragmented = true;
      return null;
    }
    if (STRIP_NESTED_BOXES.has(child.type)) {
      continue;
    }
    if (REBUILD_CONTAINERS.has(child.type)) {
      const rebuilt = rebuildContainerBox(bytes, child, flags);
      if (!rebuilt) return null;
      keptParts.push(rebuilt);
    } else {
      keptParts.push(bytes.slice(child.offset, child.offset + child.size));
    }
  }

  return wrapBox(box.type, concatUint8Arrays(keptParts));
}

function patchChunkOffsetsInMoov(
  moovBytes: Uint8Array,
  delta: number
): boolean {
  if (delta === 0) return true;

  const patchRange = (start: number, end: number): boolean => {
    const boxes = parseBoxesInRange(moovBytes, start, end);
    if (!boxes) return false;

    for (const box of boxes) {
      const payloadStart = box.offset + box.headerSize;
      const boxEnd = box.offset + box.size;

      if (box.type === 'stco') {
        if (payloadStart + 8 > boxEnd) return false;
        const entryCount = readUint32BE(moovBytes, payloadStart + 4);
        if (payloadStart + 8 + entryCount * 4 > boxEnd) return false;
        for (let i = 0; i < entryCount; i++) {
          const entryPos = payloadStart + 8 + i * 4;
          const oldOffset = readUint32BE(moovBytes, entryPos);
          const nextOffset = oldOffset + delta;
          if (nextOffset < 0 || nextOffset > 0xffffffff) {
            return false;
          }
          writeUint32BE(moovBytes, entryPos, nextOffset);
        }
      } else if (box.type === 'co64') {
        if (payloadStart + 8 > boxEnd) return false;
        const entryCount = readUint32BE(moovBytes, payloadStart + 4);
        if (payloadStart + 8 + entryCount * 8 > boxEnd) return false;
        const bigDelta = BigInt(delta);
        for (let i = 0; i < entryCount; i++) {
          const entryPos = payloadStart + 8 + i * 8;
          const oldOffset = readUint64BE(moovBytes, entryPos);
          const nextOffset = oldOffset + bigDelta;
          if (nextOffset < 0n) {
            return false;
          }
          writeUint64BE(moovBytes, entryPos, nextOffset);
        }
      } else if (
        box.type === 'moov' ||
        box.type === 'trak' ||
        box.type === 'mdia' ||
        box.type === 'minf' ||
        box.type === 'stbl'
      ) {
        if (!patchRange(payloadStart, boxEnd)) return false;
      }
    }
    return true;
  };

  return patchRange(0, moovBytes.length);
}

export interface IsoStripAttempt {
  ok: boolean;
  bytes?: Uint8Array;
  reason?: string;
}

/**
 * Pure TypeScript lossless ISO BMFF (MP4/MOV) metadata stripper.
 * Removes uuid/C2PA/JUMBF/XMP/udta/meta boxes and adjusts stco/co64 chunk offsets
 * without decoding or recompressing video/audio frames.
 */
export function stripIsoBmffLossless(bytes: Uint8Array): IsoStripAttempt {
  const topBoxes = parseBoxesInRange(bytes, 0, bytes.length);
  if (!topBoxes || topBoxes.length === 0) {
    return { ok: false, reason: 'Estrutura de boxes ISO BMFF inválida ou truncada.' };
  }

  let mdatCount = 0;
  let oldMdatOffset = -1;
  let hasMoov = false;

  for (const box of topBoxes) {
    if (box.type === 'moof' || box.type === 'sidx') {
      return { ok: false, reason: 'MP4 fragmentado detectado (requer remux via FFmpeg.wasm).' };
    }
    if (box.type === 'mdat') {
      mdatCount += 1;
      oldMdatOffset = box.offset;
    }
    if (box.type === 'moov') {
      hasMoov = true;
    }
  }

  if (!hasMoov || mdatCount !== 1) {
    return {
      ok: false,
      reason: 'Layout MP4 não padrão (múltiplos mdat ou moov ausente); encaminhando para FFmpeg.wasm.',
    };
  }

  const rebuiltBoxes: Array<{ type: string; data: Uint8Array }> = [];
  const flags = { fragmented: false };

  for (const box of topBoxes) {
    if (STRIP_TOP_LEVEL_BOXES.has(box.type)) {
      continue;
    }

    if (box.type === 'moov') {
      const rebuiltMoov = rebuildContainerBox(bytes, box, flags);
      if (!rebuiltMoov || flags.fragmented) {
        return {
          ok: false,
          reason: flags.fragmented
            ? 'MP4 fragmentado (mvex) detectado; encaminhando para FFmpeg.wasm.'
            : 'Falha ao reconstruir box moov; encaminhando para FFmpeg.wasm.',
        };
      }
      rebuiltBoxes.push({ type: 'moov', data: rebuiltMoov });
    } else {
      rebuiltBoxes.push({
        type: box.type,
        data: bytes.subarray(box.offset, box.offset + box.size),
      });
    }
  }

  // Locate new mdat offset and patch stco/co64 inside rebuilt moov
  let cursor = 0;
  let newMdatOffset = -1;
  let moovEntry: { type: string; data: Uint8Array } | null = null;

  for (const entry of rebuiltBoxes) {
    if (entry.type === 'mdat') {
      newMdatOffset = cursor;
    } else if (entry.type === 'moov') {
      moovEntry = entry;
    }
    cursor += entry.data.length;
  }

  if (!moovEntry || newMdatOffset < 0) {
    return { ok: false, reason: 'Falha ao localizar moov/mdat após limpeza.' };
  }

  const delta = newMdatOffset - oldMdatOffset;
  if (!patchChunkOffsetsInMoov(moovEntry.data, delta)) {
    return {
      ok: false,
      reason: 'Não foi possível ajustar stco/co64 com segurança; encaminhando para FFmpeg.wasm.',
    };
  }

  return {
    ok: true,
    bytes: concatUint8Arrays(rebuiltBoxes.map((b) => b.data)),
  };
}

export function buildFfmpegCopyArgs(
  inputName: string,
  outputName: string,
  format: string
): string[] {
  const isMp4Like = format === 'mp4' || format === 'mov';
  return [
    '-i',
    inputName,
    '-map',
    '0:v?',
    '-map',
    '0:a?',
    '-map',
    '0:s?',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-fflags',
    '+bitexact',
    '-flags:v',
    '+bitexact',
    '-flags:a',
    '+bitexact',
    '-c',
    'copy',
    ...(isMp4Like ? ['-movflags', '+faststart'] : []),
    outputName,
  ];
}

function resolveVideoExtension(format: string, fileName: string): string {
  if (format === 'mp4') return 'mp4';
  if (format === 'mov') return 'mov';
  if (format === 'webm') return 'webm';
  if (format === 'mkv') return 'mkv';
  const extMatch = fileName.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return extMatch?.[1] ?? 'mp4';
}

export async function cleanVideoBuffer(
  bytes: Uint8Array,
  fileName: string,
  mimeType: string,
  options: CleanOptions,
  ffmpegRunner: FFmpegRunner
): Promise<CleanResult> {
  const startTime = performance.now();
  const notes: string[] = [];

  options.onProgress?.({
    stage: 'scanning',
    percent: 10,
    message: 'Inspecionando contêiner de vídeo…',
  });

  const beforeReport = scanMediaBuffer(bytes, mimeType, fileName);
  const outputMime = beforeReport.mimeType || mimeType || 'video/mp4';
  const ext = resolveVideoExtension(beforeReport.format, fileName);
  const cleanFileName = buildCleanFileName(fileName, { overrideExt: ext });

  let cleanedBytes: Uint8Array | null = null;
  let engine: CleanEngine = 'mp4-bmff-lossless';

  // Tier 1: Fast lossless ISO BMFF binary stripper for standard MP4/MOV
  if (
    options.preferFastVideoStrip &&
    (beforeReport.format === 'mp4' || beforeReport.format === 'mov')
  ) {
    options.onProgress?.({
      stage: 'cleaning',
      percent: 45,
      message: 'Removendo boxes C2PA/UUID/metadados sem recompressão (parser ISO BMFF)…',
    });

    const attempt = stripIsoBmffLossless(bytes);
    if (attempt.ok && attempt.bytes) {
      const checkReport = scanMediaBuffer(attempt.bytes, outputMime, cleanFileName);
      if (checkReport.findings.length === 0) {
        cleanedBytes = attempt.bytes;
        engine = 'mp4-bmff-lossless';
        notes.push(
          'Limpeza binária ISO BMFF instantânea sem recompressão e sem necessidade de baixar o FFmpeg.wasm.'
        );
      } else {
        notes.push(
          'Parser binário encontrou metadados residuais; executando remux completo via FFmpeg.wasm (-c copy).'
        );
      }
    } else if (attempt.reason) {
      notes.push(attempt.reason);
    }
  }

  // Tier 2: FFmpeg.wasm single-thread stream copy (-c copy, zero video/audio recompression)
  if (!cleanedBytes) {
    options.onProgress?.({
      stage: 'loading-ffmpeg',
      percent: 30,
      message: 'Preparando FFmpeg.wasm single-thread (sem recompressão)…',
    });

    const inputName = `input.${ext}`;
    const outputName = `output.${ext}`;
    const args = buildFfmpegCopyArgs(inputName, outputName, beforeReport.format);

    let remuxed = await ffmpegRunner.remux({
      inputBytes: bytes,
      inputExt: ext,
      outputExt: ext,
      args,
      onProgress: (p) => {
        options.onProgress?.({
          stage: 'cleaning',
          percent: Math.min(88, 35 + Math.round(p * 0.5)),
          message: `Remuxando faixas de vídeo/áudio (-c copy)… ${Math.round(p)}%`,
        });
      },
    });

    // Optional ISO BMFF polish pass to strip any residual udta/meta atom written by the muxer
    if (beforeReport.format === 'mp4' || beforeReport.format === 'mov') {
      const postCheck = scanMediaBuffer(remuxed, outputMime, cleanFileName);
      if (postCheck.findings.length > 0) {
        const polished = stripIsoBmffLossless(remuxed);
        if (polished.ok && polished.bytes) {
          remuxed = polished.bytes;
        }
      }
    }

    cleanedBytes = remuxed;
    engine = 'ffmpeg-wasm-copy';
    notes.push(
      'Remuxado com FFmpeg.wasm single-thread (-c copy -map_metadata -1) sem recompressão de vídeo/áudio e sem exigir headers COOP/COEP.'
    );
  }

  options.onProgress?.({
    stage: 'verifying',
    percent: 94,
    message: 'Re-escaneando vídeo limpo…',
  });

  const afterReport = scanMediaBuffer(cleanedBytes, outputMime, cleanFileName);
  const { removedFindings, remainingFindings } = diffScanReports(beforeReport, afterReport);

  options.onProgress?.({
    stage: 'done',
    percent: 100,
    message: 'Vídeo limpo com sucesso.',
  });

  const blob = new Blob(
    [cleanedBytes.buffer.slice(cleanedBytes.byteOffset, cleanedBytes.byteOffset + cleanedBytes.byteLength) as ArrayBuffer],
    { type: outputMime }
  );

  return {
    bytes: cleanedBytes,
    blob,
    fileName: cleanFileName,
    mimeType: outputMime,
    engine,
    beforeReport,
    afterReport,
    removedFindings,
    remainingFindings,
    bytesSaved: Math.max(0, bytes.length - cleanedBytes.length),
    durationMs: Math.round(performance.now() - startTime),
    notes,
  };
}

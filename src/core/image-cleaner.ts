import type { CleanEngine, CleanOptions, CleanResult } from '../types/media';
import {
  PNG_SIGNATURE,
  buildCleanFileName,
  concatUint8Arrays,
  decodeAscii,
  matchesAscii,
  matchesBytes,
  readUint16BE,
  readUint32BE,
  readUint32LE,
  writeUint32LE,
} from './binary-utils';
import { diffScanReports, scanMediaBuffer } from './c2pa-scanner';

export function stripJpegLossless(
  bytes: Uint8Array,
  preserveColorProfile = true
): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('Arquivo JPEG inválido (marcador SOI ausente).');
  }

  const outputParts: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];
  let offset = 2;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }

    const markerStart = offset;
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) break;

    const marker = bytes[offset]!;
    offset += 1;

    // EOI: write and stop immediately (strips trailing data after EOI)
    if (marker === 0xd9) {
      outputParts.push(new Uint8Array([0xff, 0xd9]));
      return concatUint8Arrays(outputParts);
    }

    // Standalone markers without length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      outputParts.push(new Uint8Array([0xff, marker]));
      continue;
    }

    if (offset + 2 > bytes.length) {
      break;
    }

    const segLength = readUint16BE(bytes, offset);
    if (segLength < 2 || offset + segLength > bytes.length) {
      throw new Error(`Segmento JPEG 0xFF${marker.toString(16).toUpperCase()} truncado.`);
    }

    const payloadStart = offset + 2;
    const segEnd = offset + segLength;

    // SOS (Start of Scan): copy SOS header + entropy-coded scan data until next non-stuffed marker
    if (marker === 0xda) {
      const sosHeaderAndMarker = bytes.subarray(markerStart, segEnd);
      outputParts.push(sosHeaderAndMarker);

      let scanPos = segEnd;
      let nextMarkerPos = bytes.length;

      while (scanPos + 1 < bytes.length) {
        if (bytes[scanPos] === 0xff) {
          const nextByte = bytes[scanPos + 1]!;
          if (nextByte === 0x00) {
            // Byte-stuffed 0xFF literal inside scan stream
            scanPos += 2;
            continue;
          }
          if (nextByte === 0xff) {
            // Fill byte
            scanPos += 1;
            continue;
          }
          if (nextByte >= 0xd0 && nextByte <= 0xd7) {
            // Restart marker inside scan stream
            scanPos += 2;
            continue;
          }
          // Found real marker terminating this scan (e.g. EOI or next DHT/SOS in progressive JPEG)
          nextMarkerPos = scanPos;
          break;
        }
        scanPos += 1;
      }

      outputParts.push(bytes.subarray(segEnd, nextMarkerPos));
      offset = nextMarkerPos;
      continue;
    }

    const payload = bytes.subarray(payloadStart, segEnd);
    let keepSegment = true;

    if (marker === 0xfe) {
      // COM comment
      keepSegment = false;
    } else if (marker === 0xe0) {
      // APP0 (JFIF) — keep for maximum decoder compatibility
      keepSegment = true;
    } else if (marker === 0xe2) {
      // APP2 — keep ONLY ICC_PROFILE when requested
      keepSegment = preserveColorProfile && matchesAscii(payload, 0, 'ICC_PROFILE\0');
    } else if (marker === 0xee) {
      // APP14 — Adobe color transform (important for CMYK/YCCK color accuracy)
      keepSegment = preserveColorProfile && matchesAscii(payload, 0, 'Adobe');
    } else if (marker >= 0xe1 && marker <= 0xef) {
      // Strip APP1 (EXIF/XMP), APP11 (JUMBF/C2PA), APP12, APP13 (IPTC), APP3..10, APP15
      keepSegment = false;
    }

    if (keepSegment) {
      outputParts.push(new Uint8Array([0xff, marker]), bytes.subarray(offset, segEnd));
    }

    offset = segEnd;
  }

  // Ensure JPEG ends with EOI if input lacked one
  outputParts.push(new Uint8Array([0xff, 0xd9]));
  return concatUint8Arrays(outputParts);
}

const PNG_CRITICAL_AND_VISUAL_CHUNKS = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'pHYs',
  'bKGD',
  'acTL',
  'fcTL',
  'fdAT',
]);

const PNG_COLOR_PROFILE_CHUNKS = new Set([
  'iCCP',
  'sRGB',
  'gAMA',
  'cHRM',
  'cICP',
  'mDCv',
  'cLLi',
]);

export function stripPngLossless(
  bytes: Uint8Array,
  preserveColorProfile = true
): Uint8Array {
  if (bytes.length < 8 || !matchesBytes(bytes, 0, PNG_SIGNATURE)) {
    throw new Error('Arquivo PNG inválido (assinatura ausente).');
  }

  const outputParts: Uint8Array[] = [PNG_SIGNATURE];
  let offset = 8;

  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = decodeAscii(bytes, offset + 4, offset + 8);
    const chunkEnd = offset + 12 + length;

    if (chunkEnd > bytes.length) {
      throw new Error(`Chunk PNG "${type}" truncado.`);
    }

    const keep =
      PNG_CRITICAL_AND_VISUAL_CHUNKS.has(type) ||
      (preserveColorProfile && PNG_COLOR_PROFILE_CHUNKS.has(type));

    if (keep) {
      outputParts.push(bytes.subarray(offset, chunkEnd));
    }

    if (type === 'IEND') {
      // Stop immediately so any bytes appended after IEND are removed
      break;
    }

    offset = chunkEnd;
  }

  return concatUint8Arrays(outputParts);
}

const WEBP_VISUAL_CHUNKS = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF']);

export function stripWebpLossless(
  bytes: Uint8Array,
  preserveColorProfile = true
): Uint8Array {
  if (
    bytes.length < 12 ||
    !matchesAscii(bytes, 0, 'RIFF') ||
    !matchesAscii(bytes, 8, 'WEBP')
  ) {
    throw new Error('Arquivo WebP inválido (cabeçalho RIFF/WEBP ausente).');
  }

  const keptChunks: Uint8Array[] = [];
  let offset = 12;

  while (offset + 8 <= bytes.length) {
    const fourCC = decodeAscii(bytes, offset, offset + 4);
    const size = readUint32LE(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    const padSize = size % 2;
    const paddedEnd = dataEnd + padSize;

    if (dataEnd > bytes.length) {
      throw new Error(`Chunk WebP "${fourCC}" truncado.`);
    }

    const keep =
      WEBP_VISUAL_CHUNKS.has(fourCC) || (preserveColorProfile && fourCC === 'ICCP');

    if (keep) {
      const chunkLen = 8 + size + padSize;
      const chunkCopy = new Uint8Array(chunkLen);
      chunkCopy.set(bytes.subarray(offset, Math.min(paddedEnd, bytes.length)));

      // Update VP8X header flags so decoders do not expect removed EXIF/XMP/ICC chunks
      if (fourCC === 'VP8X' && size >= 10) {
        let flags = chunkCopy[8]!;
        flags &= ~0x08; // Clear EXIF flag (bit 3)
        flags &= ~0x04; // Clear XMP flag (bit 2)
        if (!preserveColorProfile) {
          flags &= ~0x20; // Clear ICC flag (bit 5)
        }
        chunkCopy[8] = flags;
      }

      keptChunks.push(chunkCopy);
    }

    if (paddedEnd <= offset) break;
    offset = paddedEnd;
  }

  const payloadLength = keptChunks.reduce((sum, c) => sum + c.length, 0);
  const header = new Uint8Array(12);
  header.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  writeUint32LE(header, 4, 4 + payloadLength); // 'WEBP' + chunks
  header.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP

  return concatUint8Arrays([header, ...keptChunks]);
}

async function reencodeImageViaCanvas(
  bytes: Uint8Array,
  sourceMime: string
): Promise<{ bytes: Uint8Array; mimeType: string; ext: string }> {
  if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') {
    throw new Error('Re-codificação via Canvas disponível apenas em ambiente de navegador.');
  }

  const targetMime =
    sourceMime === 'image/jpeg'
      ? 'image/jpeg'
      : sourceMime === 'image/webp'
        ? 'image/webp'
        : 'image/png';
  const ext = targetMime === 'image/jpeg' ? 'jpg' : targetMime === 'image/webp' ? 'webp' : 'png';

  const sourceBlob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: sourceMime || 'application/octet-stream',
  });

  if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas !== 'undefined') {
    const bitmap = await createImageBitmap(sourceBlob);
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Falha ao obter contexto 2D no OffscreenCanvas.');
      ctx.drawImage(bitmap, 0, 0);
      const outBlob = await canvas.convertToBlob({
        type: targetMime,
        quality: targetMime === 'image/png' ? undefined : 0.95,
      });
      return {
        bytes: new Uint8Array(await outBlob.arrayBuffer()),
        mimeType: outBlob.type || targetMime,
        ext,
      };
    } finally {
      bitmap.close();
    }
  }

  // Fallback for browsers without OffscreenCanvas
  const objectUrl = URL.createObjectURL(sourceBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('O navegador não conseguiu decodificar esta imagem.'));
      el.src = objectUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Falha ao obter contexto 2D do Canvas.');
    ctx.drawImage(img, 0, 0);

    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Falha ao exportar imagem pelo Canvas.'))),
        targetMime,
        targetMime === 'image/png' ? undefined : 0.95
      );
    });

    return {
      bytes: new Uint8Array(await outBlob.arrayBuffer()),
      mimeType: outBlob.type || targetMime,
      ext,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function cleanImageBuffer(
  bytes: Uint8Array,
  fileName: string,
  mimeType: string,
  options: CleanOptions
): Promise<CleanResult> {
  const startTime = performance.now();
  const notes: string[] = [];

  options.onProgress?.({
    stage: 'scanning',
    percent: 15,
    message: 'Inspecionando estrutura binária da imagem…',
  });

  const beforeReport = scanMediaBuffer(bytes, mimeType, fileName);

  options.onProgress?.({
    stage: 'cleaning',
    percent: 55,
    message: 'Removendo metadados e assinaturas…',
  });

  let cleanedBytes: Uint8Array;
  let outputMime = beforeReport.mimeType || mimeType || 'application/octet-stream';
  let outputExt: string | undefined;
  let engine: CleanEngine;

  if (!options.forceCanvasForImages && beforeReport.format === 'jpeg') {
    cleanedBytes = stripJpegLossless(bytes, options.preserveColorProfile);
    engine = 'jpeg-binary';
    outputMime = 'image/jpeg';
    notes.push('Limpeza binária lossless (sem recompressão JPEG).');
  } else if (!options.forceCanvasForImages && beforeReport.format === 'png') {
    cleanedBytes = stripPngLossless(bytes, options.preserveColorProfile);
    engine = 'png-binary';
    outputMime = 'image/png';
    notes.push('Limpeza binária lossless (chunks visuais PNG preservados).');
  } else if (!options.forceCanvasForImages && beforeReport.format === 'webp') {
    cleanedBytes = stripWebpLossless(bytes, options.preserveColorProfile);
    engine = 'webp-binary';
    outputMime = 'image/webp';
    notes.push('Limpeza binária lossless (cabeçalho RIFF/VP8X atualizado).');
  } else {
    const canvasOut = await reencodeImageViaCanvas(bytes, outputMime);
    cleanedBytes = canvasOut.bytes;
    outputMime = canvasOut.mimeType;
    outputExt = canvasOut.ext;
    engine = 'canvas-reencode';
    notes.push('Imagem re-codificada via Canvas local para descartar todos os metadados.');
  }

  options.onProgress?.({
    stage: 'verifying',
    percent: 90,
    message: 'Verificando arquivo limpo…',
  });

  const cleanFileName = buildCleanFileName(fileName, { overrideExt: outputExt });
  const afterReport = scanMediaBuffer(cleanedBytes, outputMime, cleanFileName);
  const { removedFindings, remainingFindings } = diffScanReports(beforeReport, afterReport);

  options.onProgress?.({
    stage: 'done',
    percent: 100,
    message: 'Imagem limpa com sucesso.',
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

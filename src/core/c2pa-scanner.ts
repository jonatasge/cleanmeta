import type {
  FindingSeverity,
  MediaFormat,
  MediaKind,
  MetadataCategory,
  MetadataFinding,
  ScanReport,
} from '../types/media';
import {
  ADOBE_XMP_UUID,
  C2PA_JUMBF_UUID,
  PNG_SIGNATURE,
  decodeAscii,
  decodeUtf8,
  formatOffsetHex,
  formatUuid,
  indexOfAscii,
  matchesAscii,
  matchesBytes,
  readUint16BE,
  readUint16LE,
  readUint32BE,
  readUint32LE,
  readUint64BE,
  toPrintablePreview,
} from './binary-utils';

const AI_SIGNATURE_PATTERNS = [
  'c2pa',
  'urn:c2pa',
  'contentcredentials',
  'contentauth',
  'trainedalgorithmicmedia',
  'compositewithtrainedalgorithmicmedia',
  'algorithmicmedia',
  'adobe firefly',
  'midjourney',
  'dall-e',
  'openai',
  'stable diffusion',
  'comfyui',
  'automatic1111',
  'imagen',
  'sora',
  'runway',
  'veo',
  'flux',
];

const PNG_AI_PROMPT_KEYS = new Set([
  'parameters',
  'prompt',
  'workflow',
  'sd-metadata',
  'dream',
  'generation_data',
  'novelai',
]);

interface DetectedFormatInfo {
  format: MediaFormat;
  mimeType: string;
  kind: MediaKind;
}

export function detectMediaFormat(
  bytes: Uint8Array,
  hintMimeType = '',
  fileName = ''
): DetectedFormatInfo {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return { format: 'jpeg', mimeType: 'image/jpeg', kind: 'image' };
  }
  if (bytes.length >= 8 && matchesBytes(bytes, 0, PNG_SIGNATURE)) {
    return { format: 'png', mimeType: 'image/png', kind: 'image' };
  }
  if (
    bytes.length >= 12 &&
    matchesAscii(bytes, 0, 'RIFF') &&
    matchesAscii(bytes, 8, 'WEBP')
  ) {
    return { format: 'webp', mimeType: 'image/webp', kind: 'image' };
  }
  if (bytes.length >= 12 && matchesAscii(bytes, 4, 'ftyp')) {
    const ftypSize = Math.min(readUint32BE(bytes, 0) || 32, bytes.length, 64);
    const brandChunk = decodeAscii(bytes, 8, ftypSize).toLowerCase();
    if (brandChunk.includes('avif') || brandChunk.includes('avis')) {
      return { format: 'avif', mimeType: 'image/avif', kind: 'image' };
    }
    if (brandChunk.startsWith('qt  ')) {
      return { format: 'mov', mimeType: 'video/quicktime', kind: 'video' };
    }
    return { format: 'mp4', mimeType: 'video/mp4', kind: 'video' };
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    const headerText = decodeAscii(bytes, 0, Math.min(bytes.length, 4096)).toLowerCase();
    if (headerText.includes('webm')) {
      return { format: 'webm', mimeType: 'video/webm', kind: 'video' };
    }
    return { format: 'mkv', mimeType: 'video/x-matroska', kind: 'video' };
  }

  const lowerMime = hintMimeType.toLowerCase();
  const lowerName = fileName.toLowerCase();
  if (lowerMime.startsWith('image/') || /\.(jpe?g|png|webp|avif|gif|bmp)$/.test(lowerName)) {
    return { format: 'unknown', mimeType: hintMimeType || 'image/unknown', kind: 'image' };
  }
  if (lowerMime.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi)$/.test(lowerName)) {
    return { format: 'unknown', mimeType: hintMimeType || 'video/unknown', kind: 'video' };
  }

  return {
    format: 'unknown',
    mimeType: hintMimeType || 'application/octet-stream',
    kind: 'unknown',
  };
}

function containsAiKeywords(text: string): string | null {
  const lower = text.toLowerCase();
  for (const pattern of AI_SIGNATURE_PATTERNS) {
    if (lower.includes(pattern)) {
      return pattern;
    }
  }
  return null;
}

interface ExifQuickInfo {
  hasGps: boolean;
  tags: string[];
  aiHint: string | null;
}

function inspectTiffExif(payload: Uint8Array, tiffStart: number): ExifQuickInfo {
  const result: ExifQuickInfo = { hasGps: false, tags: [], aiHint: null };
  if (tiffStart + 8 > payload.length) return result;

  const byteOrder = decodeAscii(payload, tiffStart, tiffStart + 2);
  const littleEndian = byteOrder === 'II';
  if (!littleEndian && byteOrder !== 'MM') return result;

  const r16 = (off: number) =>
    littleEndian ? readUint16LE(payload, off) : readUint16BE(payload, off);
  const r32 = (off: number) =>
    littleEndian ? readUint32LE(payload, off) : readUint32BE(payload, off);

  if (r16(tiffStart + 2) !== 42) return result;
  const ifd0Offset = r32(tiffStart + 4);
  const ifdStart = tiffStart + ifd0Offset;
  if (ifdStart + 2 > payload.length) return result;

  const entryCount = Math.min(r16(ifdStart), 128);
  const tagNames: Record<number, string> = {
    0x010f: 'Make',
    0x0110: 'Model',
    0x0131: 'Software',
    0x0132: 'DateTime',
    0x013b: 'Artist',
    0x8298: 'Copyright',
    0x8769: 'ExifIFD',
    0x8825: 'GPSInfo',
  };

  for (let i = 0; i < entryCount; i++) {
    const entryOffset = ifdStart + 2 + i * 12;
    if (entryOffset + 12 > payload.length) break;
    const tagId = r16(entryOffset);
    const type = r16(entryOffset + 2);
    const count = r32(entryOffset + 4);

    if (tagId === 0x8825) {
      result.hasGps = true;
      result.tags.push('GPS');
      continue;
    }

    const name = tagNames[tagId];
    if (!name) continue;

    if (type === 2 && count > 0 && count < 256) {
      let strOffset = entryOffset + 8;
      if (count > 4) {
        strOffset = tiffStart + r32(entryOffset + 8);
      }
      if (strOffset >= tiffStart && strOffset + count <= payload.length) {
        const value = decodeUtf8(payload, strOffset, strOffset + count)
          .replace(/\0+$/, '')
          .trim();
        if (value) {
          result.tags.push(`${name}: ${value}`);
          const aiMatch = containsAiKeywords(value);
          if (aiMatch && !result.aiHint) {
            result.aiHint = aiMatch;
          }
          continue;
        }
      }
    }

    result.tags.push(name);
  }

  return result;
}

function summarizeXmp(xml: string): { summary: string; aiMatch: string | null } {
  const aiMatch = containsAiKeywords(xml);
  const detectedFields: string[] = [];

  const fieldPatterns: Array<[string, RegExp]> = [
    ['CreatorTool', /(?:xmp:)?CreatorTool[=">\s]+([^<"]{2,80})/i],
    ['DigitalSourceType', /DigitalSourceType[=">\s]+([^<"]{2,120})/i],
    ['Credit', /photoshop:Credit[=">\s]+([^<"]{2,80})/i],
    ['SoftwareAgent', /softwareAgent[=">\s]+([^<"]{2,80})/i],
  ];

  for (const [label, regex] of fieldPatterns) {
    const match = xml.match(regex);
    if (match?.[1]) {
      detectedFields.push(`${label}: ${match[1].trim()}`);
    }
  }

  if (detectedFields.length > 0) {
    return {
      summary: `Pacote XMP (${detectedFields.slice(0, 3).join(' | ')})`,
      aiMatch,
    };
  }
  return {
    summary: aiMatch
      ? `Pacote XMP com indicador de IA/procedência (${aiMatch})`
      : 'Pacote de metadados Adobe XMP (XML)',
    aiMatch,
  };
}

class FindingCollector {
  private counter = 0;
  readonly findings: MetadataFinding[] = [];
  hasAiSignature = false;
  hasGpsData = false;
  readonly warnings: string[] = [];

  add(item: Omit<MetadataFinding, 'id'>): void {
    this.counter += 1;
    this.findings.push({
      id: `f-${this.counter}`,
      ...item,
    });
    if (item.category === 'C2PA' || item.category === 'JUMBF' || item.category === 'AI_PROMPT') {
      this.hasAiSignature = true;
    }
  }
}

function scanJpeg(bytes: Uint8Array, collector: FindingCollector): void {
  let offset = 2; // Skip SOI (FF D8)
  let sosOffset = -1;

  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) break;

    const marker = bytes[offset]!;
    const markerStart = offset - 1;
    offset += 1;

    if (marker === 0xd9) {
      // EOI
      if (offset < bytes.length - 2) {
        const trailing = bytes.subarray(offset);
        const text = decodeUtf8(trailing, 0, Math.min(trailing.length, 4096));
        const aiMatch = containsAiKeywords(text);
        collector.add({
          category: aiMatch ? 'C2PA' : 'CONTAINER_META',
          severity: aiMatch ? 'high' : 'medium',
          label: aiMatch ? 'Dados pós-EOI com assinatura de IA' : 'Dados extras após EOI',
          location: `JPEG pós-EOI (${formatOffsetHex(offset)})`,
          offset,
          length: trailing.length,
          summary: `${trailing.length} bytes anexados após o marcador final EOI`,
          rawPreview: toPrintablePreview(trailing),
          removable: true,
        });
      }
      return;
    }

    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }

    if (marker === 0xda) {
      // SOS: scan entropy-coded image stream to find EOI
      sosOffset = markerStart;
      break;
    }

    if (offset + 2 > bytes.length) break;
    const segLength = readUint16BE(bytes, offset);
    if (segLength < 2 || offset + segLength > bytes.length) {
      collector.warnings.push(`Segmento JPEG 0xFF${marker.toString(16).toUpperCase()} truncado.`);
      break;
    }

    const payloadStart = offset + 2;
    const payloadEnd = offset + segLength;
    const payload = bytes.subarray(payloadStart, payloadEnd);
    const totalSegmentBytes = segLength + 2;

    if (marker === 0xe1) {
      // APP1: EXIF or XMP
      if (matchesAscii(payload, 0, 'Exif\0\0')) {
        const exifInfo = inspectTiffExif(payload, 6);
        if (exifInfo.hasGps) collector.hasGpsData = true;
        if (exifInfo.aiHint) collector.hasAiSignature = true;

        collector.add({
          category: 'EXIF',
          severity: exifInfo.hasGps || exifInfo.aiHint ? 'high' : 'medium',
          label: exifInfo.hasGps ? 'EXIF (com coordenadas GPS)' : 'Metadados EXIF',
          location: `JPEG APP1 (${formatOffsetHex(markerStart)})`,
          offset: markerStart,
          length: totalSegmentBytes,
          summary:
            exifInfo.tags.length > 0
              ? `Tags detectadas: ${exifInfo.tags.slice(0, 5).join(', ')}`
              : 'Bloco EXIF (câmera, software, data/hora)',
          rawPreview: toPrintablePreview(payload),
          removable: true,
        });
      } else if (
        matchesAscii(payload, 0, 'http://ns.adobe.com/xap/1.0/\0') ||
        matchesAscii(payload, 0, 'http://ns.adobe.com/xmp/extension/\0')
      ) {
        const xml = decodeUtf8(payload, 0, Math.min(payload.length, 32768));
        const { summary, aiMatch } = summarizeXmp(xml);
        if (aiMatch) collector.hasAiSignature = true;

        collector.add({
          category: 'XMP',
          severity: aiMatch ? 'high' : 'medium',
          label: aiMatch ? 'XMP com assinatura de IA/C2PA' : 'Metadados Adobe XMP',
          location: `JPEG APP1 (${formatOffsetHex(markerStart)})`,
          offset: markerStart,
          length: totalSegmentBytes,
          summary,
          rawPreview: toPrintablePreview(payload),
          removable: true,
        });
      } else {
        collector.add({
          category: 'CONTAINER_META',
          severity: 'low',
          label: 'Segmento APP1 auxiliar',
          location: `JPEG APP1 (${formatOffsetHex(markerStart)})`,
          offset: markerStart,
          length: totalSegmentBytes,
          summary: 'Metadados proprietários no segmento APP1',
          rawPreview: toPrintablePreview(payload),
          removable: true,
        });
      }
    } else if (marker === 0xeb) {
      // APP11: JUMBF / C2PA
      const hasC2paUuid = indexOfAscii(payload, 'c2pa') >= 0 || indexOfAscii(payload, 'c2cl') >= 0;
      const hasJumb = indexOfAscii(payload, 'jumb') >= 0 || indexOfAscii(payload, 'jumd') >= 0;
      const previewText = decodeUtf8(payload, 0, Math.min(payload.length, 8192));
      const aiMatch = containsAiKeywords(previewText);
      const isC2pa = hasC2paUuid || aiMatch === 'c2pa' || aiMatch === 'urn:c2pa';

      collector.add({
        category: isC2pa ? 'C2PA' : hasJumb ? 'JUMBF' : 'CONTAINER_META',
        severity: isC2pa || hasJumb ? 'high' : 'medium',
        label: isC2pa
          ? 'Manifesto C2PA (Content Credentials)'
          : hasJumb
            ? 'Contêiner JUMBF (JPEG Universal Metadata Box)'
            : 'Segmento APP11',
        location: `JPEG APP11 (${formatOffsetHex(markerStart)})`,
        offset: markerStart,
        length: totalSegmentBytes,
        summary: isC2pa
          ? 'Assinatura criptográfica de procedência/IA embutida em box JUMBF'
          : 'Box JUMBF embutido em segmento APP11',
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    } else if (marker === 0xed) {
      // APP13: Photoshop / IPTC
      collector.add({
        category: 'IPTC',
        severity: 'medium',
        label: 'Metadados IPTC / Photoshop IRB',
        location: `JPEG APP13 (${formatOffsetHex(markerStart)})`,
        offset: markerStart,
        length: totalSegmentBytes,
        summary: 'Dados editoriais IPTC ou recursos do Adobe Photoshop',
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    } else if (marker === 0xfe) {
      // COM
      const comment = decodeUtf8(payload);
      const aiMatch = containsAiKeywords(comment);
      if (aiMatch) collector.hasAiSignature = true;

      collector.add({
        category: aiMatch ? 'AI_PROMPT' : 'COMMENT',
        severity: aiMatch ? 'high' : 'low',
        label: aiMatch ? 'Comentário com dados de IA' : 'Comentário JPEG (COM)',
        location: `JPEG COM (${formatOffsetHex(markerStart)})`,
        offset: markerStart,
        length: totalSegmentBytes,
        summary: comment.trim().slice(0, 140) || 'Comentário de texto embutido',
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    } else if (marker === 0xe2) {
      // APP2: preserve ICC_PROFILE (not flagged as privacy/AI metadata), flag other APP2 payloads (e.g. MPF)
      if (!matchesAscii(payload, 0, 'ICC_PROFILE\0')) {
        collector.add({
          category: 'CONTAINER_META',
          severity: 'low',
          label: 'Segmento APP2 auxiliar',
          location: `JPEG APP2 (${formatOffsetHex(markerStart)})`,
          offset: markerStart,
          length: totalSegmentBytes,
          summary: 'Dados estendidos APP2 (ex.: MPF/FlashPix)',
          rawPreview: toPrintablePreview(payload),
          removable: true,
        });
      }
    } else if (marker >= 0xe3 && marker <= 0xef && marker !== 0xee) {
      // Other APP segments (excluding APP14 Adobe color transform)
      const appNum = marker - 0xe0;
      collector.add({
        category: 'CONTAINER_META',
        severity: 'low',
        label: `Segmento JPEG APP${appNum}`,
        location: `JPEG APP${appNum} (${formatOffsetHex(markerStart)})`,
        offset: markerStart,
        length: totalSegmentBytes,
        summary: `Bloco de metadados proprietários APP${appNum}`,
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    }

    offset = payloadEnd;
  }

  // If we hit SOS, scan backwards from the end for EOI (FF D9) to detect trailing metadata
  if (sosOffset >= 0) {
    let eoiPos = -1;
    for (let i = bytes.length - 2; i >= sosOffset; i--) {
      if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) {
        eoiPos = i + 2;
        break;
      }
    }
    if (eoiPos > 0 && eoiPos < bytes.length - 2) {
      const trailing = bytes.subarray(eoiPos);
      const text = decodeUtf8(trailing, 0, Math.min(trailing.length, 4096));
      const aiMatch = containsAiKeywords(text);
      collector.add({
        category: aiMatch ? 'C2PA' : 'CONTAINER_META',
        severity: aiMatch ? 'high' : 'medium',
        label: aiMatch ? 'Payload pós-EOI com assinatura de IA' : 'Bytes extras após EOI',
        location: `JPEG pós-EOI (${formatOffsetHex(eoiPos)})`,
        offset: eoiPos,
        length: trailing.length,
        summary: `${trailing.length} bytes anexados após o fim da imagem (EOI)`,
        rawPreview: toPrintablePreview(trailing),
        removable: true,
      });
    }
  }
}

function scanPng(bytes: Uint8Array, collector: FindingCollector): void {
  let offset = 8; // Skip PNG signature

  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = decodeAscii(bytes, offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4; // + CRC

    if (chunkEnd > bytes.length) {
      collector.warnings.push(`Chunk PNG "${type}" truncado no offset ${formatOffsetHex(offset)}.`);
      break;
    }

    const payload = bytes.subarray(dataStart, dataEnd);
    const totalChunkBytes = length + 12;

    if (type === 'caBX') {
      collector.add({
        category: 'C2PA',
        severity: 'high',
        label: 'Chunk PNG caBX (C2PA / JUMBF)',
        location: `PNG caBX (${formatOffsetHex(offset)})`,
        offset,
        length: totalChunkBytes,
        summary: 'Manifesto oficial C2PA / Content Credentials embutido em PNG',
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    } else if (type === 'eXIf') {
      const exifInfo = inspectTiffExif(payload, 0);
      if (exifInfo.hasGps) collector.hasGpsData = true;
      if (exifInfo.aiHint) collector.hasAiSignature = true;

      collector.add({
        category: 'EXIF',
        severity: exifInfo.hasGps || exifInfo.aiHint ? 'high' : 'medium',
        label: exifInfo.hasGps ? 'Chunk PNG eXIf (com GPS)' : 'Chunk PNG eXIf',
        location: `PNG eXIf (${formatOffsetHex(offset)})`,
        offset,
        length: totalChunkBytes,
        summary:
          exifInfo.tags.length > 0
            ? `Tags detectadas: ${exifInfo.tags.slice(0, 5).join(', ')}`
            : 'Metadados EXIF embutidos no PNG',
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    } else if (type === 'iTXt' || type === 'tEXt' || type === 'zTXt') {
      const nullIdx = payload.indexOf(0);
      const keyword = nullIdx >= 0 ? decodeAscii(payload, 0, nullIdx) : decodeAscii(payload, 0, 32);
      const lowerKey = keyword.toLowerCase();
      const textSample = decodeUtf8(payload, Math.max(0, nullIdx + 1), Math.min(payload.length, 32768));

      if (lowerKey === 'xml:com.adobe.xmp') {
        const { summary, aiMatch } = summarizeXmp(textSample);
        if (aiMatch) collector.hasAiSignature = true;
        collector.add({
          category: 'XMP',
          severity: aiMatch ? 'high' : 'medium',
          label: aiMatch ? 'XMP em PNG com assinatura de IA' : 'Metadados XMP em PNG',
          location: `PNG ${type} (${formatOffsetHex(offset)})`,
          offset,
          length: totalChunkBytes,
          summary,
          rawPreview: toPrintablePreview(payload),
          removable: true,
        });
      } else if (
        PNG_AI_PROMPT_KEYS.has(lowerKey) ||
        containsAiKeywords(textSample) !== null ||
        containsAiKeywords(keyword) !== null
      ) {
        const aiMatch = containsAiKeywords(textSample) ?? containsAiKeywords(keyword);
        const isC2pa = aiMatch === 'c2pa' || aiMatch === 'urn:c2pa';
        collector.hasAiSignature = true;
        collector.add({
          category: isC2pa ? 'C2PA' : 'AI_PROMPT',
          severity: 'high',
          label: isC2pa ? `Assinatura C2PA em PNG (${keyword})` : `Prompt / Parâmetros de IA (${keyword})`,
          location: `PNG ${type} "${keyword}" (${formatOffsetHex(offset)})`,
          offset,
          length: totalChunkBytes,
          summary: `Metadado textual "${keyword}" contendo parâmetros de geração ou identificação de IA`,
          rawPreview: toPrintablePreview(payload),
          removable: true,
        });
      } else {
        collector.add({
          category: 'COMMENT',
          severity: 'low',
          label: `Texto PNG ${type} (${keyword || 'sem chave'})`,
          location: `PNG ${type} (${formatOffsetHex(offset)})`,
          offset,
          length: totalChunkBytes,
          summary: `Chave "${keyword}" (${length} bytes)`,
          rawPreview: toPrintablePreview(payload),
          removable: true,
        });
      }
    } else if (type === 'tIME') {
      collector.add({
        category: 'CONTAINER_META',
        severity: 'low',
        label: 'Carimbo de data PNG (tIME)',
        location: `PNG tIME (${formatOffsetHex(offset)})`,
        offset,
        length: totalChunkBytes,
        summary: 'Data/hora da última modificação gravada no cabeçalho PNG',
        removable: true,
      });
    } else if (type === 'IEND') {
      if (chunkEnd < bytes.length) {
        const trailing = bytes.subarray(chunkEnd);
        const aiMatch = containsAiKeywords(decodeUtf8(trailing, 0, Math.min(trailing.length, 4096)));
        collector.add({
          category: aiMatch ? 'C2PA' : 'CONTAINER_META',
          severity: aiMatch ? 'high' : 'medium',
          label: 'Dados extras após IEND',
          location: `PNG pós-IEND (${formatOffsetHex(chunkEnd)})`,
          offset: chunkEnd,
          length: trailing.length,
          summary: `${trailing.length} bytes anexados após o chunk final IEND`,
          rawPreview: toPrintablePreview(trailing),
          removable: true,
        });
      }
      return;
    }

    offset = chunkEnd;
  }
}

function scanWebp(bytes: Uint8Array, collector: FindingCollector): void {
  let offset = 12; // Skip RIFF + size + WEBP

  while (offset + 8 <= bytes.length) {
    const fourCC = decodeAscii(bytes, offset, offset + 4);
    const size = readUint32LE(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(dataStart + size, bytes.length);
    const paddedEnd = dataEnd + (size % 2);
    const totalChunkBytes = Math.min(paddedEnd, bytes.length) - offset;
    const payload = bytes.subarray(dataStart, dataEnd);

    if (fourCC === 'EXIF') {
      const tiffStart = matchesAscii(payload, 0, 'Exif\0\0') ? 6 : 0;
      const exifInfo = inspectTiffExif(payload, tiffStart);
      if (exifInfo.hasGps) collector.hasGpsData = true;
      if (exifInfo.aiHint) collector.hasAiSignature = true;

      collector.add({
        category: 'EXIF',
        severity: exifInfo.hasGps || exifInfo.aiHint ? 'high' : 'medium',
        label: exifInfo.hasGps ? 'Chunk WebP EXIF (com GPS)' : 'Chunk WebP EXIF',
        location: `WebP EXIF (${formatOffsetHex(offset)})`,
        offset,
        length: totalChunkBytes,
        summary:
          exifInfo.tags.length > 0
            ? `Tags detectadas: ${exifInfo.tags.slice(0, 5).join(', ')}`
            : 'Bloco EXIF embutido em contêiner RIFF/WebP',
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    } else if (fourCC === 'XMP ') {
      const xml = decodeUtf8(payload, 0, Math.min(payload.length, 32768));
      const { summary, aiMatch } = summarizeXmp(xml);
      if (aiMatch) collector.hasAiSignature = true;

      collector.add({
        category: 'XMP',
        severity: aiMatch ? 'high' : 'medium',
        label: aiMatch ? 'WebP XMP com assinatura de IA' : 'Chunk WebP XMP',
        location: `WebP XMP (${formatOffsetHex(offset)})`,
        offset,
        length: totalChunkBytes,
        summary,
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    } else if (fourCC === 'JUMB' || fourCC === 'C2PA') {
      const text = decodeUtf8(payload, 0, Math.min(payload.length, 8192));
      const isC2pa = fourCC === 'C2PA' || text.toLowerCase().includes('c2pa');
      collector.add({
        category: isC2pa ? 'C2PA' : 'JUMBF',
        severity: 'high',
        label: isC2pa ? `Chunk WebP ${fourCC} (C2PA)` : `Chunk WebP ${fourCC} (JUMBF)`,
        location: `WebP ${fourCC} (${formatOffsetHex(offset)})`,
        offset,
        length: totalChunkBytes,
        summary: 'Assinatura de procedência/IA embutida no contêiner WebP',
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    } else if (
      fourCC !== 'VP8 ' &&
      fourCC !== 'VP8L' &&
      fourCC !== 'VP8X' &&
      fourCC !== 'ALPH' &&
      fourCC !== 'ANIM' &&
      fourCC !== 'ANMF' &&
      fourCC !== 'ICCP'
    ) {
      collector.add({
        category: 'CONTAINER_META',
        severity: 'low',
        label: `Chunk WebP auxiliar (${fourCC.trim() || 'desconhecido'})`,
        location: `WebP ${fourCC} (${formatOffsetHex(offset)})`,
        offset,
        length: totalChunkBytes,
        summary: `Chunk não visual "${fourCC}" (${size} bytes)`,
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    }

    if (paddedEnd <= offset) break;
    offset = paddedEnd;
  }
}

const ISO_CONTAINER_BOXES = new Set([
  'moov',
  'trak',
  'mdia',
  'minf',
  'edts',
  'udta',
  'meta',
  'ilst',
  'moof',
  'traf',
]);

function looksLikeValidBoxHeader(bytes: Uint8Array, pos: number, parentEnd: number): boolean {
  if (pos + 8 > parentEnd) return false;
  const size = readUint32BE(bytes, pos);
  if (size !== 0 && size !== 1 && (size < 8 || pos + size > parentEnd)) return false;
  for (let i = 4; i < 8; i++) {
    const ch = bytes[pos + i]!;
    // Printable ASCII or Apple copyright symbol 0xA9 (©)
    if (!((ch >= 0x20 && ch <= 0x7e) || ch === 0xa9)) {
      return false;
    }
  }
  return true;
}

function scanIsoBmffRange(
  bytes: Uint8Array,
  start: number,
  end: number,
  pathPrefix: string,
  depth: number,
  collector: FindingCollector
): void {
  if (depth > 10) return;
  let offset = start;

  while (offset + 8 <= end) {
    const size32 = readUint32BE(bytes, offset);
    const type = decodeAscii(bytes, offset + 4, offset + 8);
    let headerSize = 8;
    let boxSize = size32;

    if (size32 === 1) {
      if (offset + 16 > end) break;
      const size64 = readUint64BE(bytes, offset + 8);
      if (size64 > BigInt(end - offset)) break;
      boxSize = Number(size64);
      headerSize = 16;
    } else if (size32 === 0) {
      boxSize = end - offset;
    }

    if (boxSize < headerSize || offset + boxSize > end) {
      break;
    }

    const boxEnd = offset + boxSize;
    const payloadStart = offset + headerSize;
    const payloadLen = boxEnd - payloadStart;
    const boxPath = pathPrefix ? `${pathPrefix} > ${type}` : type;

    if (type === 'mdat') {
      // Skip media bitstream payload for performance
      offset = boxEnd;
      continue;
    }

    if (type === 'uuid') {
      if (payloadLen >= 16) {
        const uuid = formatUuid(bytes, payloadStart);
        const body = bytes.subarray(payloadStart + 16, Math.min(boxEnd, payloadStart + 16 + 16384));
        const bodyText = decodeUtf8(body);
        const aiMatch = containsAiKeywords(bodyText);

        if (uuid === C2PA_JUMBF_UUID) {
          collector.hasAiSignature = true;
          collector.add({
            category: 'C2PA',
            severity: 'high',
            label: 'Box UUID C2PA / JUMBF',
            location: `${boxPath} (${formatOffsetHex(offset)})`,
            offset,
            length: boxSize,
            summary: `Assinatura C2PA oficial (UUID ${uuid})`,
            rawPreview: toPrintablePreview(body),
            removable: true,
          });
        } else if (uuid === ADOBE_XMP_UUID) {
          const { summary, aiMatch: xmpAi } = summarizeXmp(bodyText);
          if (xmpAi) collector.hasAiSignature = true;
          collector.add({
            category: 'XMP',
            severity: xmpAi ? 'high' : 'medium',
            label: xmpAi ? 'Box UUID XMP (com assinatura de IA)' : 'Box UUID Adobe XMP',
            location: `${boxPath} (${formatOffsetHex(offset)})`,
            offset,
            length: boxSize,
            summary: `${summary} — UUID ${uuid}`,
            rawPreview: toPrintablePreview(body),
            removable: true,
          });
        } else {
          if (aiMatch) collector.hasAiSignature = true;
          collector.add({
            category: aiMatch ? 'C2PA' : 'UUID',
            severity: aiMatch ? 'high' : 'medium',
            label: aiMatch ? `Box UUID com assinatura de IA (${uuid.slice(0, 8)}…)` : `Box UUID (${uuid})`,
            location: `${boxPath} (${formatOffsetHex(offset)})`,
            offset,
            length: boxSize,
            summary: `Bloco UUID proprietário (${boxSize} bytes)`,
            rawPreview: toPrintablePreview(body),
            removable: true,
          });
        }
      }
    } else if (type === 'jumb' || type === 'jumd' || type === 'c2pa') {
      const sample = bytes.subarray(payloadStart, Math.min(boxEnd, payloadStart + 16384));
      collector.hasAiSignature = true;
      collector.add({
        category: type === 'c2pa' || decodeUtf8(sample).toLowerCase().includes('c2pa') ? 'C2PA' : 'JUMBF',
        severity: 'high',
        label: `Box ${type.toUpperCase()} (C2PA/JUMBF)`,
        location: `${boxPath} (${formatOffsetHex(offset)})`,
        offset,
        length: boxSize,
        summary: 'Manifesto de procedência JUMBF/C2PA embutido no contêiner MP4/MOV',
        rawPreview: toPrintablePreview(sample),
        removable: true,
      });
    } else if (type === 'XMP_') {
      const sample = bytes.subarray(payloadStart, Math.min(boxEnd, payloadStart + 32768));
      const { summary, aiMatch } = summarizeXmp(decodeUtf8(sample));
      if (aiMatch) collector.hasAiSignature = true;
      collector.add({
        category: 'XMP',
        severity: aiMatch ? 'high' : 'medium',
        label: 'Box XMP_ (QuickTime/MP4)',
        location: `${boxPath} (${formatOffsetHex(offset)})`,
        offset,
        length: boxSize,
        summary,
        rawPreview: toPrintablePreview(sample),
        removable: true,
      });
    } else if (type === 'udta' || type === 'meta') {
      const beforeCount = collector.findings.length;
      // ISO BMFF 'meta' is a FullBox (+4 bytes version/flags), whereas QuickTime 'meta' may omit those 4 bytes
      let childStart = payloadStart;
      if (type === 'meta' && payloadLen >= 4) {
        const directChildValid = looksLikeValidBoxHeader(bytes, payloadStart, boxEnd);
        const fullBoxChildValid = looksLikeValidBoxHeader(bytes, payloadStart + 4, boxEnd);
        if (fullBoxChildValid || !directChildValid) {
          childStart = payloadStart + 4;
        }
      }

      if (childStart < boxEnd) {
        scanIsoBmffRange(bytes, childStart, boxEnd, boxPath, depth + 1, collector);
      }

      // If no granular child findings were emitted inside udta/meta, record the container box itself
      if (collector.findings.length === beforeCount && payloadLen > 4) {
        const sample = bytes.subarray(payloadStart, Math.min(boxEnd, payloadStart + 8192));
        const text = decodeUtf8(sample);
        const aiMatch = containsAiKeywords(text);
        if (aiMatch) collector.hasAiSignature = true;
        collector.add({
          category: aiMatch ? 'C2PA' : 'CONTAINER_META',
          severity: aiMatch ? 'high' : 'medium',
          label: `Metadados do contêiner (${type})`,
          location: `${boxPath} (${formatOffsetHex(offset)})`,
          offset,
          length: boxSize,
          summary: aiMatch
            ? `Bloco "${type}" contendo indicador de IA/software (${aiMatch})`
            : `Bloco "${type}" com metadados de usuário/encoder (${boxSize} bytes)`,
          rawPreview: toPrintablePreview(sample),
          removable: true,
        });
      }
    } else if (type === 'ilst' || type === 'keys' || type.startsWith('\u00a9')) {
      const sample = bytes.subarray(payloadStart, Math.min(boxEnd, payloadStart + 8192));
      const text = decodeUtf8(sample);
      const aiMatch = containsAiKeywords(text);
      const isGps = type === '\u00a9xyz' || text.includes('com.apple.quicktime.location');
      if (isGps) collector.hasGpsData = true;
      if (aiMatch) collector.hasAiSignature = true;

      let category: MetadataCategory = 'CONTAINER_META';
      let severity: FindingSeverity = 'medium';
      if (aiMatch) {
        category = aiMatch.includes('c2pa') ? 'C2PA' : 'AI_PROMPT';
        severity = 'high';
      } else if (isGps) {
        category = 'EXIF';
        severity = 'high';
      }

      collector.add({
        category,
        severity,
        label: isGps
          ? 'Localização GPS no vídeo'
          : type === 'ilst'
            ? 'Lista de tags iTunes/QuickTime (ilst)'
            : `Tag de metadados (${type})`,
        location: `${boxPath} (${formatOffsetHex(offset)})`,
        offset,
        length: boxSize,
        summary: isGps
          ? 'Coordenadas geográficas embutidas no contêiner do vídeo'
          : `Metadados de encoder/autor/ferramenta (${boxSize} bytes)`,
        rawPreview: toPrintablePreview(sample),
        removable: true,
      });
    } else if (type === 'free' || type === 'skip') {
      const sample = bytes.subarray(payloadStart, Math.min(boxEnd, payloadStart + 4096));
      const aiMatch = containsAiKeywords(decodeUtf8(sample));
      if (aiMatch) {
        collector.hasAiSignature = true;
        collector.add({
          category: 'C2PA',
          severity: 'high',
          label: `Resíduo de assinatura em box ${type}`,
          location: `${boxPath} (${formatOffsetHex(offset)})`,
          offset,
          length: boxSize,
          summary: `Box de preenchimento "${type}" contém texto de procedência (${aiMatch})`,
          rawPreview: toPrintablePreview(sample),
          removable: true,
        });
      }
    } else if (ISO_CONTAINER_BOXES.has(type)) {
      scanIsoBmffRange(bytes, payloadStart, boxEnd, boxPath, depth + 1, collector);
    }

    offset = boxEnd;
  }
}

interface EbmlVint {
  value: number;
  rawId: number;
  length: number;
}

function readEbmlId(bytes: Uint8Array, offset: number): EbmlVint | null {
  if (offset >= bytes.length) return null;
  const first = bytes[offset]!;
  if (first === 0) return null;
  let mask = 0x80;
  let length = 1;
  while (length <= 4 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 4 || offset + length > bytes.length) return null;
  let rawId = 0;
  for (let i = 0; i < length; i++) {
    rawId = (rawId << 8) | bytes[offset + i]!;
  }
  return { value: rawId >>> 0, rawId: rawId >>> 0, length };
}

function readEbmlSize(bytes: Uint8Array, offset: number): EbmlVint | null {
  if (offset >= bytes.length) return null;
  const first = bytes[offset]!;
  if (first === 0) return null;
  let mask = 0x80;
  let length = 1;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > bytes.length) return null;
  let value = first & ~mask;
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[offset + i]!;
  }
  return { value, rawId: value, length };
}

function scanEbml(bytes: Uint8Array, collector: FindingCollector): void {
  let offset = 0;
  let segmentEnd = bytes.length;

  // Walk top-level EBML elements (EBML header + Segment)
  while (offset + 4 < bytes.length) {
    const id = readEbmlId(bytes, offset);
    if (!id) break;
    const size = readEbmlSize(bytes, offset + id.length);
    if (!size) break;

    const dataStart = offset + id.length + size.length;
    const elemEnd =
      size.value === Math.pow(2, 7 * size.length) - 1
        ? bytes.length
        : Math.min(dataStart + size.value, bytes.length);

    if (id.rawId === 0x18538067) {
      // Segment: descend into its children
      offset = dataStart;
      segmentEnd = elemEnd;
      break;
    }

    offset = elemEnd;
  }

  // Walk children inside Segment, skipping Cluster (0x1F43B675)
  while (offset + 3 < segmentEnd) {
    const id = readEbmlId(bytes, offset);
    if (!id) break;
    const size = readEbmlSize(bytes, offset + id.length);
    if (!size) break;

    const dataStart = offset + id.length + size.length;
    const isUnknownSize = size.value === Math.pow(2, 7 * size.length) - 1;
    const elemEnd = isUnknownSize ? segmentEnd : Math.min(dataStart + size.value, segmentEnd);
    const totalLen = elemEnd - offset;

    if (id.rawId === 0x1f43b675) {
      // Cluster (media frames) — skip
      if (isUnknownSize) break;
      offset = elemEnd;
      continue;
    }

    if (id.rawId === 0x1254c367) {
      // Tags
      const payload = bytes.subarray(dataStart, Math.min(elemEnd, dataStart + 16384));
      const text = decodeUtf8(payload);
      const aiMatch = containsAiKeywords(text);
      if (aiMatch) collector.hasAiSignature = true;

      collector.add({
        category: aiMatch ? 'C2PA' : 'CONTAINER_META',
        severity: aiMatch ? 'high' : 'medium',
        label: aiMatch ? 'Tags WebM/MKV com assinatura de IA' : 'Tags do contêiner WebM/MKV',
        location: `EBML Tags (${formatOffsetHex(offset)})`,
        offset,
        length: totalLen,
        summary: aiMatch
          ? `Elemento EBML Tags contém referência de IA/C2PA (${aiMatch})`
          : `Bloco EBML Tags (${totalLen} bytes)`,
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    } else if (id.rawId === 0x1549a966) {
      // Info (MuxingApp, WritingApp, Title)
      const payload = bytes.subarray(dataStart, Math.min(elemEnd, dataStart + 4096));
      const text = decodeUtf8(payload);
      const aiMatch = containsAiKeywords(text);
      // Only flag Info if it carries MuxingApp (0x4D80), WritingApp (0x5741), or Title (0x7BA9)
      const hasToolTags =
        payload.includes(0x4d) || payload.includes(0x57) || payload.includes(0x7b);
      if (hasToolTags && toPrintablePreview(payload).length > 6) {
        if (aiMatch) collector.hasAiSignature = true;
        collector.add({
          category: aiMatch ? 'C2PA' : 'CONTAINER_META',
          severity: aiMatch ? 'high' : 'low',
          label: 'Metadados de muxer/encoder (EBML Info)',
          location: `EBML Info (${formatOffsetHex(offset)})`,
          offset,
          length: totalLen,
          summary: 'Informações de MuxingApp, WritingApp ou título no cabeçalho WebM/MKV',
          rawPreview: toPrintablePreview(payload),
          removable: true,
        });
      }
    } else if (id.rawId === 0x1941a469) {
      // Attachments
      const payload = bytes.subarray(dataStart, Math.min(elemEnd, dataStart + 8192));
      const aiMatch = containsAiKeywords(decodeUtf8(payload));
      if (aiMatch) collector.hasAiSignature = true;
      collector.add({
        category: aiMatch ? 'C2PA' : 'CONTAINER_META',
        severity: aiMatch ? 'high' : 'medium',
        label: 'Anexos embutidos (EBML Attachments)',
        location: `EBML Attachments (${formatOffsetHex(offset)})`,
        offset,
        length: totalLen,
        summary: `Arquivos anexados dentro do contêiner (${totalLen} bytes)`,
        rawPreview: toPrintablePreview(payload),
        removable: true,
      });
    }

    if (elemEnd <= offset) break;
    offset = elemEnd;
  }
}

export function scanMediaBuffer(
  bytes: Uint8Array,
  hintMimeType = '',
  fileName = ''
): ScanReport {
  const detected = detectMediaFormat(bytes, hintMimeType, fileName);
  const collector = new FindingCollector();

  if (bytes.length === 0) {
    collector.warnings.push('Arquivo vazio (0 bytes).');
  } else {
    switch (detected.format) {
      case 'jpeg':
        scanJpeg(bytes, collector);
        break;
      case 'png':
        scanPng(bytes, collector);
        break;
      case 'webp':
        scanWebp(bytes, collector);
        break;
      case 'mp4':
      case 'mov':
      case 'avif':
        scanIsoBmffRange(bytes, 0, bytes.length, '', 0, collector);
        break;
      case 'webm':
      case 'mkv':
        scanEbml(bytes, collector);
        break;
      default:
        collector.warnings.push(
          'Formato não reconhecido pelo parser binário; será usado o fallback compatível quando disponível.'
        );
        break;
    }
  }

  const countsByCategory: Partial<Record<MetadataCategory, number>> = {};
  let totalMetadataBytes = 0;

  for (const finding of collector.findings) {
    countsByCategory[finding.category] = (countsByCategory[finding.category] ?? 0) + 1;
    totalMetadataBytes += finding.length;
  }

  return {
    format: detected.format,
    mimeType: detected.mimeType,
    kind: detected.kind,
    fileSize: bytes.length,
    findings: collector.findings,
    countsByCategory,
    hasAiSignature: collector.hasAiSignature,
    hasGpsData: collector.hasGpsData,
    totalMetadataBytes,
    warnings: collector.warnings,
  };
}

export async function scanMediaFile(file: File): Promise<ScanReport> {
  const buffer = await file.arrayBuffer();
  return scanMediaBuffer(new Uint8Array(buffer), file.type, file.name);
}

/**
 * Computes which findings from the before report were removed vs still present after cleaning.
 */
export function diffScanReports(
  before: ScanReport,
  after: ScanReport
): { removedFindings: MetadataFinding[]; remainingFindings: MetadataFinding[] } {
  const afterByCategory = new Map<MetadataCategory, number>();
  for (const f of after.findings) {
    afterByCategory.set(f.category, (afterByCategory.get(f.category) ?? 0) + 1);
  }

  const removedFindings: MetadataFinding[] = [];
  for (const finding of before.findings) {
    const remainingOfCat = afterByCategory.get(finding.category) ?? 0;
    if (remainingOfCat > 0) {
      afterByCategory.set(finding.category, remainingOfCat - 1);
    } else {
      removedFindings.push(finding);
    }
  }

  return {
    removedFindings,
    remainingFindings: after.findings,
  };
}

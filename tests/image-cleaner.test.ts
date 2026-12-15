import { describe, expect, it } from 'vitest';
import { decodeAscii, indexOfAscii, readUint32LE } from '../src/core/binary-utils';
import { scanMediaBuffer } from '../src/core/c2pa-scanner';
import {
  cleanImageBuffer,
  stripJpegLossless,
  stripPngLossless,
  stripWebpLossless,
} from '../src/core/image-cleaner';
import {
  buildSampleJpeg,
  buildSamplePng,
  buildSampleWebp,
} from './fixtures/binary-builders';

describe('image-cleaner', () => {
  it('strips C2PA, EXIF, XMP, COM, and post-EOI data from JPEG while preserving ICC', async () => {
    const dirtyJpeg = buildSampleJpeg({
      withExif: true,
      withGps: true,
      withXmpAi: true,
      withC2pa: true,
      withIcc: true,
      withComment: true,
      withTrailingBytes: true,
    });

    const result = await cleanImageBuffer(dirtyJpeg, 'photo.jpg', 'image/jpeg', {
      preserveColorProfile: true,
      preferFastVideoStrip: true,
    });

    expect(result.engine).toBe('jpeg-binary');
    expect(result.beforeReport.findings.length).toBeGreaterThanOrEqual(5);
    expect(result.afterReport.findings).toHaveLength(0);
    expect(result.remainingFindings).toHaveLength(0);
    expect(result.bytesSaved).toBeGreaterThan(0);
    // Preserves ICC_PROFILE when preserveColorProfile is true
    expect(indexOfAscii(result.bytes, 'ICC_PROFILE')).toBeGreaterThan(0);
    // Ends cleanly with EOI (FF D9)
    expect(result.bytes[result.bytes.length - 2]).toBe(0xff);
    expect(result.bytes[result.bytes.length - 1]).toBe(0xd9);
  });

  it('strips ICC_PROFILE from JPEG when preserveColorProfile is false', () => {
    const jpegWithIcc = buildSampleJpeg({ withIcc: true, withC2pa: true });
    const cleaned = stripJpegLossless(jpegWithIcc, false);
    expect(indexOfAscii(cleaned, 'ICC_PROFILE')).toBe(-1);
    expect(scanMediaBuffer(cleaned, 'image/jpeg').findings).toHaveLength(0);
  });

  it('strips caBX, eXIf, XMP, AI prompts, and post-IEND data from PNG', async () => {
    const dirtyPng = buildSamplePng({
      withCabx: true,
      withExif: true,
      withXmp: true,
      withAiPrompt: true,
      withIccp: true,
      withTrailingBytes: true,
    });

    const result = await cleanImageBuffer(dirtyPng, 'art.png', 'image/png', {
      preserveColorProfile: true,
      preferFastVideoStrip: true,
    });

    expect(result.engine).toBe('png-binary');
    expect(result.afterReport.findings).toHaveLength(0);
    expect(result.removedFindings.length).toBe(result.beforeReport.findings.length);
    // Preserves iCCP chunk when preserveColorProfile is true
    expect(indexOfAscii(result.bytes, 'iCCP')).toBeGreaterThan(0);

    // Stripping ICC when disabled
    const noIcc = stripPngLossless(dirtyPng, false);
    expect(indexOfAscii(noIcc, 'iCCP')).toBe(-1);
  });

  it('strips EXIF, XMP, and JUMB from WebP and updates VP8X flags and RIFF size', () => {
    const dirtyWebp = buildSampleWebp({
      withIccp: true,
      withExif: true,
      withXmp: true,
      withJumb: true,
    });

    const cleaned = stripWebpLossless(dirtyWebp, true);

    expect(decodeAscii(cleaned, 0, 4)).toBe('RIFF');
    expect(decodeAscii(cleaned, 8, 12)).toBe('WEBP');
    // RIFF header size must match totalLength - 8
    expect(readUint32LE(cleaned, 4)).toBe(cleaned.length - 8);

    // VP8X flags: EXIF (0x08) and XMP (0x04) cleared, ICC (0x20) preserved
    const vp8xOffset = indexOfAscii(cleaned, 'VP8X');
    expect(vp8xOffset).toBe(12);
    const vp8xFlags = cleaned[vp8xOffset + 8]!;
    expect(vp8xFlags & 0x08).toBe(0);
    expect(vp8xFlags & 0x04).toBe(0);
    expect(vp8xFlags & 0x20).toBe(0x20);

    expect(scanMediaBuffer(cleaned, 'image/webp').findings).toHaveLength(0);
  });
});

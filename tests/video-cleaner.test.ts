import { describe, expect, it, vi } from 'vitest';
import { indexOfAscii, readUint32BE } from '../src/core/binary-utils';
import { scanMediaBuffer } from '../src/core/c2pa-scanner';
import {
  buildFfmpegCopyArgs,
  cleanVideoBuffer,
  stripIsoBmffLossless,
} from '../src/core/video-cleaner';
import type { FFmpegRunner } from '../src/types/media';
import { buildSampleMp4, buildSampleWebm } from './fixtures/binary-builders';

function readFirstStcoOffset(mp4Bytes: Uint8Array): number {
  const stcoTypeIdx = indexOfAscii(mp4Bytes, 'stco');
  if (stcoTypeIdx < 0) return -1;
  // type (4) + version/flags (4) + entryCount (4) -> first entry at +12
  return readUint32BE(mp4Bytes, stcoTypeIdx + 12);
}

describe('video-cleaner', () => {
  it('strips C2PA/XMP UUID and udta/meta from MP4 (moov before mdat) and patches stco offsets', async () => {
    const { bytes, initialChunkOffset } = buildSampleMp4({
      moovBeforeMdat: true,
      withC2paUuid: true,
      withXmpUuid: true,
      withUdtaMeta: true,
    });

    expect(readFirstStcoOffset(bytes)).toBe(initialChunkOffset);

    const mockRunner: FFmpegRunner = {
      remux: vi.fn(),
    };

    const result = await cleanVideoBuffer(
      bytes,
      'clip.mp4',
      'video/mp4',
      {
        preserveColorProfile: true,
        preferFastVideoStrip: true,
      },
      mockRunner
    );

    expect(result.engine).toBe('mp4-bmff-lossless');
    expect(mockRunner.remux).not.toHaveBeenCalled();
    expect(result.beforeReport.findings.length).toBeGreaterThanOrEqual(3);
    expect(result.afterReport.findings).toHaveLength(0);

    // Verify mdat payload offset matches patched stco entry
    const newMdatTypeIdx = indexOfAscii(result.bytes, 'mdat');
    expect(newMdatTypeIdx).toBeGreaterThan(0);
    const expectedNewChunkOffset = newMdatTypeIdx + 4;
    expect(readFirstStcoOffset(result.bytes)).toBe(expectedNewChunkOffset);
  });

  it('strips C2PA/XMP UUID from MP4 (mdat before moov) and patches stco offsets', () => {
    const { bytes } = buildSampleMp4({
      moovBeforeMdat: false,
      withC2paUuid: true,
      withXmpUuid: true,
      withUdtaMeta: true,
    });

    const attempt = stripIsoBmffLossless(bytes);
    expect(attempt.ok).toBe(true);
    expect(attempt.bytes).toBeDefined();

    const cleaned = attempt.bytes!;
    expect(scanMediaBuffer(cleaned, 'video/mp4').findings).toHaveLength(0);

    const newMdatTypeIdx = indexOfAscii(cleaned, 'mdat');
    expect(readFirstStcoOffset(cleaned)).toBe(newMdatTypeIdx + 4);
  });

  it('routes fragmented MP4 (mvex) automatically to FFmpeg.wasm (-c copy)', async () => {
    const { bytes: fragmentedMp4 } = buildSampleMp4({
      moovBeforeMdat: true,
      withC2paUuid: true,
      fragmented: true,
    });
    const { bytes: cleanMp4 } = buildSampleMp4({ moovBeforeMdat: true });

    const mockRunner: FFmpegRunner = {
      remux: vi.fn().mockResolvedValue(cleanMp4),
    };

    const result = await cleanVideoBuffer(
      fragmentedMp4,
      'frag.mp4',
      'video/mp4',
      {
        preserveColorProfile: true,
        preferFastVideoStrip: true,
      },
      mockRunner
    );

    expect(result.engine).toBe('ffmpeg-wasm-copy');
    expect(mockRunner.remux).toHaveBeenCalledTimes(1);
    expect(result.afterReport.findings).toHaveLength(0);
  });

  it('uses FFmpeg.wasm (-c copy -map_metadata -1) for WebM videos', async () => {
    const dirtyWebm = buildSampleWebm({ withAiTag: true });
    // Minimal clean WebM (EBML header + empty Segment)
    const cleanWebm = new Uint8Array([
      0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d,
      0x18, 0x53, 0x80, 0x67, 0x80,
    ]);

    const mockRunner: FFmpegRunner = {
      remux: vi.fn().mockResolvedValue(cleanWebm),
    };

    const result = await cleanVideoBuffer(
      dirtyWebm,
      'video.webm',
      'video/webm',
      {
        preserveColorProfile: true,
        preferFastVideoStrip: true,
      },
      mockRunner
    );

    expect(result.engine).toBe('ffmpeg-wasm-copy');
    expect(mockRunner.remux).toHaveBeenCalledTimes(1);
    const args = buildFfmpegCopyArgs('input.webm', 'output.webm', 'webm');
    expect(args).toContain('-c');
    expect(args).toContain('copy');
    expect(args).toContain('-map_metadata');
    expect(args).toContain('-1');
    expect(args).not.toContain('-movflags');
    expect(result.afterReport.findings).toHaveLength(0);
  });
});

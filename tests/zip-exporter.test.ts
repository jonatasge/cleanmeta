import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { cleanImageBuffer } from '../src/core/image-cleaner';
import { createBatchZip, deduplicateFileName } from '../src/services/zip-exporter';
import { buildSampleJpeg, buildSamplePng } from './fixtures/binary-builders';

describe('zip-exporter', () => {
  it('deduplicates repeated filenames while preserving extensions', () => {
    const used = new Set<string>();
    expect(deduplicateFileName('photo.jpg', used)).toBe('photo.jpg');
    expect(deduplicateFileName('photo.jpg', used)).toBe('photo (2).jpg');
    expect(deduplicateFileName('photo.jpg', used)).toBe('photo (3).jpg');
  });

  it('creates a valid .zip using original filenames by default (no suffix and no JSON report)', async () => {
    const jpgRes = await cleanImageBuffer(
      buildSampleJpeg({ withC2pa: true }),
      'photo.jpg',
      'image/jpeg',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );
    const dupJpgRes = await cleanImageBuffer(
      buildSampleJpeg({ withExif: true }),
      'photo.jpg',
      'image/jpeg',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );
    const pngRes = await cleanImageBuffer(
      buildSamplePng({ withCabx: true }),
      'art.png',
      'image/png',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );

    const zipBlob = await createBatchZip([jpgRes, dupJpgRes, pngRes]);
    const loaded = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    const fileNames = Object.keys(loaded.files);

    expect(fileNames).toHaveLength(3);
    expect(fileNames).toContain('photo.jpg');
    expect(fileNames).toContain('photo (2).jpg');
    expect(fileNames).toContain('art.png');
    expect(fileNames).not.toContain('relatorio-limpeza.json');
  });

  it('applies _clean suffix to .zip filenames when addCleanSuffix is enabled', async () => {
    const jpgRes = await cleanImageBuffer(
      buildSampleJpeg({ withC2pa: true }),
      'photo.jpg',
      'image/jpeg',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );
    const dupJpgRes = await cleanImageBuffer(
      buildSampleJpeg({ withExif: true }),
      'photo.jpg',
      'image/jpeg',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );
    const pngRes = await cleanImageBuffer(
      buildSamplePng({ withCabx: true }),
      'art.png',
      'image/png',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );

    const zipBlob = await createBatchZip([jpgRes, dupJpgRes, pngRes], {
      addCleanSuffix: true,
    });
    const loaded = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    const fileNames = Object.keys(loaded.files);

    expect(fileNames).toHaveLength(3);
    expect(fileNames).toContain('photo_clean.jpg');
    expect(fileNames).toContain('photo_clean (2).jpg');
    expect(fileNames).toContain('art_clean.png');
  });
});

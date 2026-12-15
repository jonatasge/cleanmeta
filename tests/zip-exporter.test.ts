import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { cleanImageBuffer } from '../src/core/image-cleaner';
import { createBatchZip, deduplicateFileName } from '../src/services/zip-exporter';
import { buildSampleJpeg, buildSamplePng } from './fixtures/binary-builders';

describe('zip-exporter', () => {
  it('deduplica nomes repetidos preservando extensões', () => {
    const used = new Set<string>();
    expect(deduplicateFileName('foto.jpg', used)).toBe('foto.jpg');
    expect(deduplicateFileName('foto.jpg', used)).toBe('foto (2).jpg');
    expect(deduplicateFileName('foto.jpg', used)).toBe('foto (3).jpg');
  });

  it('gera arquivo .zip com os nomes originais por padrão (sem sufixo e sem relatório JSON)', async () => {
    const jpgRes = await cleanImageBuffer(
      buildSampleJpeg({ withC2pa: true }),
      'foto.jpg',
      'image/jpeg',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );
    const dupJpgRes = await cleanImageBuffer(
      buildSampleJpeg({ withExif: true }),
      'foto.jpg',
      'image/jpeg',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );
    const pngRes = await cleanImageBuffer(
      buildSamplePng({ withCabx: true }),
      'arte.png',
      'image/png',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );

    const zipBlob = await createBatchZip([jpgRes, dupJpgRes, pngRes]);
    const loaded = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    const fileNames = Object.keys(loaded.files);

    expect(fileNames).toHaveLength(3);
    expect(fileNames).toContain('foto.jpg');
    expect(fileNames).toContain('foto (2).jpg');
    expect(fileNames).toContain('arte.png');
    expect(fileNames).not.toContain('relatorio-limpeza.json');
  });

  it('aplica sufixo _clean nos nomes do .zip quando addCleanSuffix está ativo', async () => {
    const jpgRes = await cleanImageBuffer(
      buildSampleJpeg({ withC2pa: true }),
      'foto.jpg',
      'image/jpeg',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );
    const dupJpgRes = await cleanImageBuffer(
      buildSampleJpeg({ withExif: true }),
      'foto.jpg',
      'image/jpeg',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );
    const pngRes = await cleanImageBuffer(
      buildSamplePng({ withCabx: true }),
      'arte.png',
      'image/png',
      { preserveColorProfile: true, preferFastVideoStrip: true }
    );

    const zipBlob = await createBatchZip([jpgRes, dupJpgRes, pngRes], {
      addCleanSuffix: true,
    });
    const loaded = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    const fileNames = Object.keys(loaded.files);

    expect(fileNames).toHaveLength(3);
    expect(fileNames).toContain('foto_clean.jpg');
    expect(fileNames).toContain('foto_clean (2).jpg');
    expect(fileNames).toContain('arte_clean.png');
  });
});

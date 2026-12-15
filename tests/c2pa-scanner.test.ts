import { describe, expect, it } from 'vitest';
import { detectMediaFormat, scanMediaBuffer } from '../src/core/c2pa-scanner';
import {
  buildSampleJpeg,
  buildSampleMp4,
  buildSamplePng,
  buildSampleWebm,
  buildSampleWebp,
} from './fixtures/binary-builders';

describe('c2pa-scanner', () => {
  it('detecta C2PA (APP11), EXIF+GPS, XMP de IA, COM e dados pós-EOI em JPEG', () => {
    const jpeg = buildSampleJpeg({
      withExif: true,
      withGps: true,
      withXmpAi: true,
      withC2pa: true,
      withIcc: true,
      withComment: true,
      withTrailingBytes: true,
    });

    const report = scanMediaBuffer(jpeg, 'image/jpeg', 'foto-ia.jpg');

    expect(report.format).toBe('jpeg');
    expect(report.kind).toBe('image');
    expect(report.hasAiSignature).toBe(true);
    expect(report.hasGpsData).toBe(true);
    expect(report.countsByCategory.C2PA).toBeGreaterThanOrEqual(1);
    expect(report.countsByCategory.EXIF).toBe(1);
    expect(report.countsByCategory.XMP).toBe(1);
    expect(report.countsByCategory.COMMENT).toBe(1);
    // APP2 ICC_PROFILE should NOT be flagged as privacy/AI metadata
    expect(report.findings.some((f) => f.location.includes('APP2'))).toBe(false);
  });

  it('retorna zero achados em JPEG limpo', () => {
    const cleanJpeg = buildSampleJpeg({ withIcc: true });
    const report = scanMediaBuffer(cleanJpeg, 'image/jpeg', 'limpo.jpg');
    expect(report.findings).toHaveLength(0);
    expect(report.hasAiSignature).toBe(false);
    expect(report.hasGpsData).toBe(false);
  });

  it('detecta caBX (C2PA), eXIf (GPS), XMP e prompt Stable Diffusion em PNG', () => {
    const png = buildSamplePng({
      withCabx: true,
      withExif: true,
      withXmp: true,
      withAiPrompt: true,
      withIccp: true,
      withTrailingBytes: true,
    });

    const report = scanMediaBuffer(png, 'image/png', 'render.png');

    expect(report.format).toBe('png');
    expect(report.hasAiSignature).toBe(true);
    expect(report.hasGpsData).toBe(true);
    expect(report.countsByCategory.C2PA).toBe(1);
    expect(report.countsByCategory.EXIF).toBe(1);
    expect(report.countsByCategory.XMP).toBe(1);
    expect(report.countsByCategory.AI_PROMPT).toBe(1);
    expect(report.countsByCategory.CONTAINER_META).toBe(1);
  });

  it('detecta EXIF, XMP e JUMB (C2PA) em WebP', () => {
    const webp = buildSampleWebp({
      withIccp: true,
      withExif: true,
      withXmp: true,
      withJumb: true,
    });

    const report = scanMediaBuffer(webp, 'image/webp', 'sample.webp');
    expect(report.format).toBe('webp');
    expect(report.hasAiSignature).toBe(true);
    expect(report.countsByCategory.EXIF).toBe(1);
    expect(report.countsByCategory.XMP).toBe(1);
    expect(report.countsByCategory.C2PA).toBe(1);
  });

  it('detecta boxes UUID C2PA, UUID Adobe XMP e udta/meta/ilst em MP4', () => {
    const { bytes } = buildSampleMp4({
      moovBeforeMdat: true,
      withC2paUuid: true,
      withXmpUuid: true,
      withUdtaMeta: true,
    });

    const report = scanMediaBuffer(bytes, 'video/mp4', 'video-ia.mp4');
    expect(report.format).toBe('mp4');
    expect(report.kind).toBe('video');
    expect(report.hasAiSignature).toBe(true);
    expect(report.countsByCategory.C2PA).toBe(1);
    expect(report.countsByCategory.XMP).toBe(1);
    expect(report.countsByCategory.CONTAINER_META).toBeGreaterThanOrEqual(1);
  });

  it('detecta tags EBML em WebM com assinatura C2PA', () => {
    const webm = buildSampleWebm({ withAiTag: true });
    const report = scanMediaBuffer(webm, 'video/webm', 'clip.webm');

    expect(report.format).toBe('webm');
    expect(report.kind).toBe('video');
    expect(report.hasAiSignature).toBe(true);
    expect(report.countsByCategory.C2PA).toBe(1);
  });

  it('lida com buffer vazio ou desconhecido sem lançar exceção', () => {
    const empty = scanMediaBuffer(new Uint8Array(0), '', 'vazio.bin');
    expect(empty.findings).toHaveLength(0);
    expect(empty.warnings.length).toBeGreaterThan(0);

    const detected = detectMediaFormat(new Uint8Array([1, 2, 3, 4]), 'application/octet-stream', 'x.bin');
    expect(detected.format).toBe('unknown');
  });
});

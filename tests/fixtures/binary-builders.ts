import {
  ADOBE_XMP_UUID,
  C2PA_JUMBF_UUID,
  PNG_SIGNATURE,
  computeCrc32,
  concatUint8Arrays,
  encodeUtf8,
  uuidToBytes,
  writeUint32BE,
  writeUint32LE,
} from '../../src/core/binary-utils';

export function buildJpegSegment(markerByte: number, payload: Uint8Array): Uint8Array {
  const length = payload.length + 2;
  const out = new Uint8Array(4 + payload.length);
  out[0] = 0xff;
  out[1] = markerByte;
  out[2] = (length >> 8) & 0xff;
  out[3] = length & 0xff;
  out.set(payload, 4);
  return out;
}

/**
 * Builds a minimal valid TIFF/EXIF header with Software and optional GPS IFD tag.
 */
export function buildTiffExifPayload(options: {
  includeExifPrefix?: boolean;
  includeGps?: boolean;
  software?: string;
}): Uint8Array {
  const softwareStr = (options.software ?? 'Adobe Photoshop') + '\0';
  const softwareBytes = encodeUtf8(softwareStr);
  const entryCount = options.includeGps ? 2 : 1;

  // TIFF Header (8) + EntryCount (2) + Entries (12 * N) + NextIFD (4) + Software string
  const ifdSize = 2 + entryCount * 12 + 4;
  const softwareOffset = 8 + ifdSize;
  const tiff = new Uint8Array(softwareOffset + softwareBytes.length);

  // Little-endian TIFF header 'II', magic 42, IFD0 offset 8
  tiff[0] = 0x49;
  tiff[1] = 0x49;
  tiff[2] = 42;
  tiff[3] = 0;
  writeUint32LE(tiff, 4, 8);

  // IFD0 entry count
  tiff[8] = entryCount & 0xff;
  tiff[9] = (entryCount >> 8) & 0xff;

  let cursor = 10;
  // Entry 1: Software (0x0131), ASCII (2)
  tiff[cursor] = 0x31;
  tiff[cursor + 1] = 0x01;
  tiff[cursor + 2] = 2;
  tiff[cursor + 3] = 0;
  writeUint32LE(tiff, cursor + 4, softwareBytes.length);
  writeUint32LE(tiff, cursor + 8, softwareOffset);
  cursor += 12;

  if (options.includeGps) {
    // Entry 2: GPSInfo IFD pointer (0x8825), LONG (4)
    tiff[cursor] = 0x25;
    tiff[cursor + 1] = 0x88;
    tiff[cursor + 2] = 4;
    tiff[cursor + 3] = 0;
    writeUint32LE(tiff, cursor + 4, 1);
    writeUint32LE(tiff, cursor + 8, 0);
  }

  tiff.set(softwareBytes, softwareOffset);

  if (options.includeExifPrefix) {
    return concatUint8Arrays([encodeUtf8('Exif\0\0'), tiff]);
  }
  return tiff;
}

export function buildSampleJpeg(options: {
  withExif?: boolean;
  withGps?: boolean;
  withXmpAi?: boolean;
  withC2pa?: boolean;
  withIcc?: boolean;
  withComment?: boolean;
  withTrailingBytes?: boolean;
} = {}): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array([0xff, 0xd8])]; // SOI

  // APP0 JFIF
  parts.push(
    buildJpegSegment(0xe0, concatUint8Arrays([encodeUtf8('JFIF\0'), new Uint8Array([1, 1, 0, 0, 1, 0, 1, 0, 0])]))
  );

  if (options.withExif) {
    parts.push(
      buildJpegSegment(
        0xe1,
        buildTiffExifPayload({
          includeExifPrefix: true,
          includeGps: options.withGps,
          software: 'Camera Firmware 1.0',
        })
      )
    );
  }

  if (options.withXmpAi) {
    const xmp =
      'http://ns.adobe.com/xap/1.0/\0' +
      '<x:xmpmeta><rdf:RDF><rdf:Description xmp:CreatorTool="Adobe Firefly" iptcExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/></rdf:RDF></x:xmpmeta>';
    parts.push(buildJpegSegment(0xe1, encodeUtf8(xmp)));
  }

  if (options.withIcc) {
    parts.push(
      buildJpegSegment(
        0xe2,
        concatUint8Arrays([encodeUtf8('ICC_PROFILE\0'), new Uint8Array([1, 1, 0xaa, 0xbb, 0xcc])])
      )
    );
  }

  if (options.withC2pa) {
    const jumbf = concatUint8Arrays([
      encodeUtf8('JP'),
      new Uint8Array([0x00, 0x01, 0x00, 0x00, 0x00, 0x01]),
      encodeUtf8('jumb'),
      encodeUtf8('jumd'),
      uuidToBytes(C2PA_JUMBF_UUID),
      encodeUtf8('c2pa.manifest.store urn:c2pa:fake-claim'),
    ]);
    parts.push(buildJpegSegment(0xeb, jumbf));
  }

  if (options.withComment) {
    parts.push(buildJpegSegment(0xfe, encodeUtf8('Generated comment')));
  }

  // Minimal SOF0 + SOS + entropy bytes + EOI
  parts.push(buildJpegSegment(0xc0, new Uint8Array([8, 0, 1, 0, 1, 1, 1, 0x11, 0])));
  parts.push(buildJpegSegment(0xda, new Uint8Array([1, 1, 0, 0, 63, 0])));
  // Include byte-stuffed 0xFF 0x00 inside entropy data to test scanner/stripper robustness
  parts.push(new Uint8Array([0x12, 0x34, 0xff, 0x00, 0x56, 0x78]));
  parts.push(new Uint8Array([0xff, 0xd9])); // EOI

  if (options.withTrailingBytes) {
    parts.push(encodeUtf8('EXTRA_TRAILING_C2PA_DATA'));
  }

  return concatUint8Arrays(parts);
}

export function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  writeUint32BE(out, 0, data.length);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  const crc = computeCrc32(out.subarray(4, 8 + data.length));
  writeUint32BE(out, 8 + data.length, crc);
  return out;
}

export function buildSamplePng(options: {
  withCabx?: boolean;
  withExif?: boolean;
  withXmp?: boolean;
  withAiPrompt?: boolean;
  withIccp?: boolean;
  withTrailingBytes?: boolean;
} = {}): Uint8Array {
  const ihdrData = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  const parts: Uint8Array[] = [PNG_SIGNATURE, buildPngChunk('IHDR', ihdrData)];

  if (options.withIccp) {
    parts.push(buildPngChunk('iCCP', encodeUtf8('sRGB\0\0fakeicc')));
  }
  if (options.withCabx) {
    parts.push(buildPngChunk('caBX', encodeUtf8('jumb c2pa.claim urn:c2pa:png-demo')));
  }
  if (options.withExif) {
    parts.push(
      buildPngChunk('eXIf', buildTiffExifPayload({ includeExifPrefix: false, includeGps: true }))
    );
  }
  if (options.withXmp) {
    parts.push(
      buildPngChunk(
        'iTXt',
        encodeUtf8(
          'XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta xmp:CreatorTool="ComfyUI">trainedAlgorithmicMedia</x:xmpmeta>'
        )
      )
    );
  }
  if (options.withAiPrompt) {
    parts.push(
      buildPngChunk(
        'tEXt',
        encodeUtf8('parameters\0masterpiece, 8k, Steps: 30, Sampler: DPM++ 2M, CFG scale: 7')
      )
    );
  }

  parts.push(buildPngChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01])));
  parts.push(buildPngChunk('IEND', new Uint8Array(0)));

  if (options.withTrailingBytes) {
    parts.push(encodeUtf8('TRAILING_PNG_BYTES'));
  }

  return concatUint8Arrays(parts);
}

function buildWebpChunk(fourCC: string, payload: Uint8Array): Uint8Array {
  const pad = payload.length % 2;
  const out = new Uint8Array(8 + payload.length + pad);
  for (let i = 0; i < 4; i++) {
    out[i] = fourCC.charCodeAt(i);
  }
  writeUint32LE(out, 4, payload.length);
  out.set(payload, 8);
  return out;
}

export function buildSampleWebp(options: {
  withIccp?: boolean;
  withExif?: boolean;
  withXmp?: boolean;
  withJumb?: boolean;
} = {}): Uint8Array {
  const chunks: Uint8Array[] = [];
  let vp8xFlags = 0;
  if (options.withIccp) vp8xFlags |= 0x20;
  if (options.withExif) vp8xFlags |= 0x08;
  if (options.withXmp) vp8xFlags |= 0x04;

  const vp8xPayload = new Uint8Array(10);
  vp8xPayload[0] = vp8xFlags;
  chunks.push(buildWebpChunk('VP8X', vp8xPayload));

  if (options.withIccp) {
    chunks.push(buildWebpChunk('ICCP', new Uint8Array([1, 2, 3, 4])));
  }

  chunks.push(buildWebpChunk('VP8 ', new Uint8Array([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a])));

  if (options.withExif) {
    chunks.push(
      buildWebpChunk('EXIF', buildTiffExifPayload({ includeExifPrefix: true, includeGps: false }))
    );
  }
  if (options.withXmp) {
    chunks.push(
      buildWebpChunk('XMP ', encodeUtf8('<x:xmpmeta>trainedAlgorithmicMedia</x:xmpmeta>'))
    );
  }
  if (options.withJumb) {
    chunks.push(buildWebpChunk('JUMB', encodeUtf8('jumb c2pa.signature')));
  }

  const body = concatUint8Arrays(chunks);
  const header = new Uint8Array(12);
  header.set(encodeUtf8('RIFF'), 0);
  writeUint32LE(header, 4, 4 + body.length);
  header.set(encodeUtf8('WEBP'), 8);
  return concatUint8Arrays([header, body]);
}

export function buildIsoBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  writeUint32BE(out, 0, out.length);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(payload, 8);
  return out;
}

export function buildSampleMp4(options: {
  moovBeforeMdat?: boolean;
  withC2paUuid?: boolean;
  withXmpUuid?: boolean;
  withUdtaMeta?: boolean;
  fragmented?: boolean;
} = {}): { bytes: Uint8Array; initialChunkOffset: number } {
  const ftyp = buildIsoBox('ftyp', encodeUtf8('isom\0\0\x02\0isommp41'));
  const c2paBox = options.withC2paUuid
    ? buildIsoBox(
        'uuid',
        concatUint8Arrays([uuidToBytes(C2PA_JUMBF_UUID), encodeUtf8('jumb c2pa.manifest')])
      )
    : null;
  const xmpBox = options.withXmpUuid
    ? buildIsoBox(
        'uuid',
        concatUint8Arrays([
          uuidToBytes(ADOBE_XMP_UUID),
          encodeUtf8('<x:xmpmeta>trainedAlgorithmicMedia</x:xmpmeta>'),
        ])
      )
    : null;

  const mdatPayload = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x99, 0xaa]);
  const mdat = buildIsoBox('mdat', mdatPayload);

  const buildMoovWithStcoOffset = (chunkOffset: number): Uint8Array => {
    // stco: 4 bytes version/flags + 4 bytes count (1) + 4 bytes offset
    const stcoPayload = new Uint8Array(12);
    writeUint32BE(stcoPayload, 4, 1);
    writeUint32BE(stcoPayload, 8, chunkOffset);
    const stco = buildIsoBox('stco', stcoPayload);
    const stbl = buildIsoBox('stbl', stco);
    const minf = buildIsoBox('minf', stbl);
    const mdia = buildIsoBox('mdia', minf);
    const trak = buildIsoBox('trak', mdia);

    const moovChildren: Uint8Array[] = [trak];

    if (options.withUdtaMeta) {
      const toolTag = buildIsoBox('\u00a9too', encodeUtf8('Lavf60.16.100'));
      const ilst = buildIsoBox('ilst', toolTag);
      const meta = buildIsoBox('meta', concatUint8Arrays([new Uint8Array(4), ilst]));
      const udta = buildIsoBox('udta', meta);
      moovChildren.push(udta);
    }

    if (options.fragmented) {
      moovChildren.push(buildIsoBox('mvex', new Uint8Array(8)));
    }

    return buildIsoBox('moov', concatUint8Arrays(moovChildren));
  };

  if (options.moovBeforeMdat) {
    const preMdatWithoutMoov: Uint8Array[] = [ftyp];
    if (c2paBox) preMdatWithoutMoov.push(c2paBox);
    if (xmpBox) preMdatWithoutMoov.push(xmpBox);

    // Measure moov size first so stco points accurately to mdat payload (+8 header)
    const dummyMoov = buildMoovWithStcoOffset(0);
    const preLen = preMdatWithoutMoov.reduce((s, b) => s + b.length, 0) + dummyMoov.length;
    const chunkOffset = preLen + 8;
    const realMoov = buildMoovWithStcoOffset(chunkOffset);

    return {
      bytes: concatUint8Arrays([...preMdatWithoutMoov, realMoov, mdat]),
      initialChunkOffset: chunkOffset,
    };
  }

  // mdat before moov
  const preMdat: Uint8Array[] = [ftyp];
  if (c2paBox) preMdat.push(c2paBox);
  const chunkOffset = preMdat.reduce((s, b) => s + b.length, 0) + 8;
  const postMdat: Uint8Array[] = [buildMoovWithStcoOffset(chunkOffset)];
  if (xmpBox) postMdat.push(xmpBox);

  return {
    bytes: concatUint8Arrays([...preMdat, mdat, ...postMdat]),
    initialChunkOffset: chunkOffset,
  };
}

export function buildSampleWebm(options: { withAiTag?: boolean } = {}): Uint8Array {
  const ebmlHeaderPayload = encodeUtf8('\x42\x82\x84webm');
  const ebmlHeader = concatUint8Arrays([
    new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x80 | ebmlHeaderPayload.length]),
    ebmlHeaderPayload,
  ]);

  const tagText = options.withAiTag
    ? 'C2PA_MANIFEST=urn:c2pa:webm-ai-demo'
    : 'ENCODER=Lavf60.3.100';
  const tagBytes = encodeUtf8(tagText);
  const tagsElem = concatUint8Arrays([
    new Uint8Array([0x12, 0x54, 0xc3, 0x67, 0x80 | tagBytes.length]),
    tagBytes,
  ]);

  const clusterPayload = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
  const clusterElem = concatUint8Arrays([
    new Uint8Array([0x1f, 0x43, 0xb6, 0x75, 0x80 | clusterPayload.length]),
    clusterPayload,
  ]);

  const segBody = concatUint8Arrays([tagsElem, clusterElem]);
  const segment = concatUint8Arrays([
    new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x80 | segBody.length]),
    segBody,
  ]);

  return concatUint8Arrays([ebmlHeader, segment]);
}

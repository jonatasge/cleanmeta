export type MediaKind = 'image' | 'video' | 'unknown';

export type MediaFormat =
  | 'jpeg'
  | 'png'
  | 'webp'
  | 'avif'
  | 'mp4'
  | 'mov'
  | 'webm'
  | 'mkv'
  | 'unknown';

export type MetadataCategory =
  | 'C2PA'
  | 'JUMBF'
  | 'UUID'
  | 'EXIF'
  | 'XMP'
  | 'IPTC'
  | 'AI_PROMPT'
  | 'CONTAINER_META'
  | 'COMMENT';

export type FindingSeverity = 'high' | 'medium' | 'low';

export interface MetadataFinding {
  id: string;
  category: MetadataCategory;
  severity: FindingSeverity;
  label: string;
  location: string;
  offset: number;
  length: number;
  summary: string;
  rawPreview?: string;
  removable: boolean;
}

export interface ScanReport {
  format: MediaFormat;
  mimeType: string;
  kind: MediaKind;
  fileSize: number;
  findings: MetadataFinding[];
  countsByCategory: Partial<Record<MetadataCategory, number>>;
  hasAiSignature: boolean;
  hasGpsData: boolean;
  totalMetadataBytes: number;
  warnings: string[];
}

export type CleanEngine =
  | 'jpeg-binary'
  | 'png-binary'
  | 'webp-binary'
  | 'canvas-reencode'
  | 'mp4-bmff-lossless'
  | 'ffmpeg-wasm-copy'
  | 'noop';

export interface ProcessingProgress {
  stage: 'scanning' | 'loading-ffmpeg' | 'cleaning' | 'verifying' | 'done';
  percent: number;
  message: string;
}

export interface CleanOptions {
  preserveColorProfile: boolean;
  preferFastVideoStrip: boolean;
  forceCanvasForImages?: boolean;
  onProgress?: (progress: ProcessingProgress) => void;
}

export interface CleanResult {
  bytes: Uint8Array;
  blob: Blob;
  fileName: string;
  mimeType: string;
  engine: CleanEngine;
  beforeReport: ScanReport;
  afterReport: ScanReport;
  removedFindings: MetadataFinding[];
  remainingFindings: MetadataFinding[];
  bytesSaved: number;
  durationMs: number;
  notes: string[];
}

export type FFmpegLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface FFmpegLoadState {
  status: FFmpegLoadStatus;
  progress: number;
  source?: 'local' | 'cache' | 'cdn';
  message?: string;
  error?: string;
}

export interface FFmpegRunRequest {
  inputBytes: Uint8Array;
  inputExt: string;
  outputExt: string;
  args: string[];
  onProgress?: (percent: number) => void;
}

export interface FFmpegRunner {
  remux(request: FFmpegRunRequest): Promise<Uint8Array>;
}

export type MediaItemStatus = 'scanning' | 'ready' | 'cleaning' | 'done' | 'error';

export interface MediaItemState {
  id: string;
  file: File;
  kind: MediaKind;
  previewUrl: string | null;
  status: MediaItemStatus;
  progress: ProcessingProgress | null;
  beforeReport: ScanReport | null;
  cleanResult: CleanResult | null;
  error: string | null;
}

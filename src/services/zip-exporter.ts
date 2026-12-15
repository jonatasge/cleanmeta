import JSZip from 'jszip';
import { buildCleanFileName } from '../core/binary-utils';
import type { CleanResult } from '../types/media';

export interface ZipExportOptions {
  addCleanSuffix?: boolean;
}

export function deduplicateFileName(fileName: string, usedNames: Set<string>): string {
  const lower = fileName.toLowerCase();
  if (!usedNames.has(lower)) {
    usedNames.add(lower);
    return fileName;
  }

  const dotIdx = fileName.lastIndexOf('.');
  const base = dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName;
  const ext = dotIdx > 0 ? fileName.slice(dotIdx) : '';

  let counter = 2;
  while (true) {
    const candidate = `${base} (${counter})${ext}`;
    if (!usedNames.has(candidate.toLowerCase())) {
      usedNames.add(candidate.toLowerCase());
      return candidate;
    }
    counter += 1;
  }
}

export async function createBatchZip(
  results: readonly CleanResult[],
  options: ZipExportOptions = {}
): Promise<Blob> {
  if (results.length === 0) {
    throw new Error('Nenhum arquivo limpo disponível para exportar.');
  }

  const zip = new JSZip();
  const usedNames = new Set<string>();
  const addSuffix = Boolean(options.addCleanSuffix);

  for (const item of results) {
    const desiredName = buildCleanFileName(item.fileName, { addSuffix });
    const uniqueName = deduplicateFileName(desiredName, usedNames);
    // STORE skips redundant recompression on already-compressed media files
    zip.file(uniqueName, item.bytes, { compression: 'STORE' });
  }

  return zip.generateAsync({
    type: 'blob',
    compression: 'STORE',
  });
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

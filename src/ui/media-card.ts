import { formatBytes } from '../core/binary-utils';
import type { CleanEngine, MediaItemState, MetadataCategory } from '../types/media';

export interface MediaCardCallbacks {
  onInspect: (id: string) => void;
  onClean: (id: string) => void;
  onDownload: (id: string) => void;
  onRemove: (id: string) => void;
}

const ENGINE_LABELS: Record<CleanEngine, string> = {
  'jpeg-binary': 'JPEG Lossless',
  'png-binary': 'PNG Lossless',
  'webp-binary': 'WebP Lossless',
  'canvas-reencode': 'Canvas Local',
  'mp4-bmff-lossless': 'ISO BMFF Lossless',
  'ffmpeg-wasm-copy': 'FFmpeg.wasm (-c copy)',
  noop: 'Sem alterações',
};

const CATEGORY_LABELS: Record<MetadataCategory, string> = {
  C2PA: 'C2PA',
  JUMBF: 'JUMBF',
  UUID: 'UUID',
  EXIF: 'EXIF',
  XMP: 'XMP',
  IPTC: 'IPTC',
  AI_PROMPT: 'Prompt IA',
  CONTAINER_META: 'Contêiner',
  COMMENT: 'Comentário',
};

export function hasRemovableTags(item: MediaItemState): boolean {
  return Boolean(item.beforeReport?.findings.some((finding) => finding.removable));
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderCategoryPills(
  counts: Partial<Record<MetadataCategory, number>>,
  hasGps: boolean
): string {
  const entries = Object.entries(counts) as Array<[MetadataCategory, number]>;
  if (entries.length === 0) return '';

  const pills: string[] = [];
  if (hasGps) {
    pills.push('<span class="tag-pill tag-danger">GPS</span>');
  }

  for (const [cat, count] of entries) {
    const isHigh = cat === 'C2PA' || cat === 'JUMBF' || cat === 'AI_PROMPT';
    const cls = isHigh ? 'tag-pill tag-danger' : 'tag-pill tag-amber';
    const label = CATEGORY_LABELS[cat] ?? cat;
    pills.push(`<span class="${cls}">${escapeHtml(label)}${count > 1 ? ` ×${count}` : ''}</span>`);
  }

  return pills.join('');
}

function renderMiddleStatus(item: MediaItemState): string {
  if (item.status === 'scanning') {
    return `
      <div class="row-diagnosis">
        <span class="diag-muted">Escaneando estrutura binária…</span>
      </div>
    `;
  }

  if (item.status === 'cleaning' && item.progress) {
    return `
      <div class="row-diagnosis">
        <div class="card-progress" role="progressbar" aria-valuenow="${item.progress.percent}" aria-valuemin="0" aria-valuemax="100">
          <div class="card-progress-bar" style="width: ${item.progress.percent}%"></div>
          <span class="card-progress-label">${escapeHtml(item.progress.message)}</span>
        </div>
      </div>
    `;
  }

  if (item.status === 'error' && item.error) {
    return `
      <div class="row-diagnosis">
        <div class="card-error" role="alert">${escapeHtml(item.error)}</div>
      </div>
    `;
  }

  const before = item.beforeReport;
  const result = item.cleanResult;

  // Cleaned state: concise Before -> After flow
  if (item.status === 'done' && result) {
    const allRemoved = result.remainingFindings.length === 0;
    const beforeCount = result.beforeReport.findings.length;
    const afterCount = result.remainingFindings.length;
    const removedCount = result.removedFindings.length;

    const statusBadge = allRemoved
      ? '<span class="status-pill status-clean">✓ Limpo</span>'
      : `<span class="status-pill status-amber">${afterCount} restante(s)</span>`;

    const sizeDelta =
      result.bytesSaved > 0
        ? `<span class="diag-delta">-${formatBytes(result.bytesSaved)}</span>`
        : '<span class="diag-muted">0 B removidos</span>';

    return `
      <div class="row-diagnosis">
        <div class="diag-flow">
          ${statusBadge}
          <span class="diag-metric">
            <span class="diag-before">${formatBytes(result.beforeReport.fileSize)}</span>
            <span class="diag-arrow">→</span>
            <strong class="diag-after">${formatBytes(result.afterReport.fileSize)}</strong>
            ${sizeDelta}
          </span>
        </div>
        <div class="diag-subline">
          <span>
            ${
              beforeCount === 0
                ? 'Nenhuma assinatura encontrada'
                : `${beforeCount} → ${afterCount} tags (${removedCount} removidas)`
            }
          </span>
          <span class="diag-sep">·</span>
          <span class="diag-engine">${escapeHtml(ENGINE_LABELS[result.engine])}</span>
          <span class="diag-sep">·</span>
          <span>${result.durationMs} ms</span>
        </div>
      </div>
    `;
  }

  // Ready state: clean summary of detected metadata
  if (before) {
    if (before.findings.length === 0) {
      return `
        <div class="row-diagnosis">
          <div class="diag-flow">
            <span class="status-pill status-clean">✓ Nenhuma assinatura detectada</span>
          </div>
          <div class="diag-subline">
            <span>Arquivo já está limpo — nenhuma ação necessária.</span>
          </div>
        </div>
      `;
    }

    const pills = renderCategoryPills(before.countsByCategory, before.hasGpsData);
    return `
      <div class="row-diagnosis">
        <div class="diag-flow">
          <span class="diag-count-label">
            <strong>${before.findings.length}</strong> ${before.findings.length === 1 ? 'tag encontrada' : 'tags encontradas'}
          </span>
          <span class="diag-sep">·</span>
          <span class="diag-muted">${formatBytes(before.totalMetadataBytes)} de metadados</span>
        </div>
        <div class="tag-list">${pills}</div>
      </div>
    `;
  }

  return '';
}

export function renderMediaCard(
  item: MediaItemState,
  callbacks: MediaCardCallbacks
): HTMLElement {
  const row = document.createElement('article');
  row.className = `file-row state-${item.status}${item.status === 'cleaning' ? ' animate-pulse-border' : ''}`;
  row.dataset.itemId = item.id;

  const isVideo = item.kind === 'video';
  const formatBadge = (item.beforeReport?.format ?? 'unknown').toUpperCase();
  const kindLabel = isVideo ? 'VÍDEO' : 'FOTO';

  const thumbHtml = item.previewUrl
    ? isVideo
      ? `<video class="card-thumb-media" src="${escapeHtml(item.previewUrl)}" muted playsinline preload="metadata"></video>`
      : `<img class="card-thumb-media" src="${escapeHtml(item.previewUrl)}" alt="${escapeHtml(item.file.name)}" loading="lazy" />`
    : `<div class="card-thumb-placeholder">${isVideo ? 'VID' : 'IMG'}</div>`;

  const canInspect = Boolean(item.beforeReport);
  const removable = hasRemovableTags(item);
  const canClean = (item.status === 'ready' || item.status === 'error') && removable;
  const isDone = item.status === 'done' && Boolean(item.cleanResult) && removable;

  const primaryActionHtml = isDone
    ? `
      <button type="button" class="btn btn-white" data-action="download">
        Baixar Limpo
      </button>
      <button type="button" class="btn-icon" data-action="clean" title="Limpar novamente" aria-label="Limpar novamente">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
          <path d="M21 3v6h-6"/>
        </svg>
      </button>
    `
    : item.status === 'cleaning'
      ? `
      <button type="button" class="btn btn-amber" data-action="clean" disabled>
        Limpando…
      </button>
    `
      : canClean
        ? `
      <button type="button" class="btn btn-amber" data-action="clean">
        Limpar
      </button>
    `
        : '';

  row.innerHTML = `
    <div class="row-file">
      <div class="card-thumb">
        ${thumbHtml}
        <span class="kind-badge ${isVideo ? 'kind-video' : 'kind-image'}">${kindLabel}</span>
      </div>
      <div class="row-file-info">
        <h3 class="card-title" title="${escapeHtml(item.file.name)}">${escapeHtml(item.file.name)}</h3>
        <div class="card-subtitle">
          <span>${escapeHtml(formatBadge)}</span>
          <span>·</span>
          <span>${formatBytes(item.file.size)}</span>
        </div>
      </div>
    </div>

    ${renderMiddleStatus(item)}

    <div class="row-actions">
      <button type="button" class="btn btn-surface" data-action="inspect" ${canInspect ? '' : 'disabled'}>
        Inspecionar
      </button>
      ${primaryActionHtml}
      <button type="button" class="btn-icon btn-icon-danger" data-action="remove" title="Remover da lista" aria-label="Remover arquivo">
        ✕
      </button>
    </div>
  `;

  row.querySelector('[data-action="inspect"]')?.addEventListener('click', () => callbacks.onInspect(item.id));
  row.querySelector('[data-action="clean"]')?.addEventListener('click', () => callbacks.onClean(item.id));
  row.querySelector('[data-action="download"]')?.addEventListener('click', () => callbacks.onDownload(item.id));
  row.querySelector('[data-action="remove"]')?.addEventListener('click', () => callbacks.onRemove(item.id));

  return row;
}

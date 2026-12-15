import { buildCleanFileName, formatBytes } from '../core/binary-utils';
import { scanMediaBuffer } from '../core/c2pa-scanner';
import { cleanImageBuffer } from '../core/image-cleaner';
import { cleanVideoBuffer } from '../core/video-cleaner';
import { ffmpegLoader } from '../services/ffmpeg-loader';
import { loadPreferences, savePreferences, type UserPreferences } from '../services/preferences';
import { createBatchZip, triggerBlobDownload } from '../services/zip-exporter';
import type { FFmpegLoadState, MediaItemState } from '../types/media';
import { createDropzone, setupFullPageDropzone } from './dropzone';
import { InspectorModal } from './inspector-modal';
import { escapeHtml, hasRemovableTags, renderMediaCard } from './media-card';

export class CleanMetaApp {
  private readonly root: HTMLElement;
  private readonly modal = new InspectorModal();
  private readonly items: MediaItemState[] = [];
  private preferences: UserPreferences = loadPreferences();
  private ffmpegState: FFmpegLoadState = ffmpegLoader.getState();
  private idCounter = 0;
  private exportingZip = false;

  private cardsContainerEl!: HTMLElement;
  private ffmpegBadgeEl!: HTMLElement;
  private toastContainerEl!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.mountShell();
    ffmpegLoader.subscribe((state) => {
      this.ffmpegState = state;
      this.renderFfmpegBadge();
    });
  }

  private showToast(message: string, type: 'info' | 'success' | 'error' = 'info'): void {
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    this.toastContainerEl.appendChild(el);
    requestAnimationFrame(() => el.classList.add('is-visible'));
    setTimeout(() => {
      el.classList.remove('is-visible');
      setTimeout(() => el.remove(), 300);
    }, 3200);
  }

  private mountShell(): void {
    this.root.innerHTML = `
      <div class="toast-container" data-role="toasts" aria-live="polite"></div>

      <header class="editorial-header">
        <div class="header-inner">
          <div class="brand">
            <div class="brand-monogram" aria-hidden="true">
              <svg viewBox="0 0 64 64" width="22" height="22" fill="none">
                <path d="M32 8L52 16.5V31.5C52 43.8 43.4 53.6 32 56.5C20.6 53.6 12 43.8 12 31.5V16.5L32 8Z" stroke="#D4AF37" stroke-width="4" fill="#1A1A1A"/>
                <path d="M22.5 32.5L29 39L42.5 25" stroke="#F3D97E" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </div>
            <div>
              <h1 class="brand-title">CLEANMETA</h1>
              <p class="brand-subtitle">
                Inspetor &amp; Removedor Local de C2PA, JUMBF, UUID, EXIF e XMP — Fotos e Vídeos
              </p>
            </div>
          </div>

          <div class="header-badges">
            <span class="header-pill header-pill-amber" title="Nenhum arquivo é enviado pela rede">
              <span class="dot dot-amber"></span>
              <span>100% Local</span>
            </span>
            <span class="header-pill" data-role="ffmpeg-badge"></span>
          </div>
        </div>
      </header>

      <main class="studio-main">
        <div data-slot="dropzone"></div>
        <section data-slot="cards" class="cards-section" aria-live="polite"></section>

        <section class="studio-panel limitations-panel" aria-label="Limitações técnicas">
          <div class="limitations-header">
            <span class="eyebrow">Transparência Técnica</span>
            <h3 class="panel-title">Limitações Reais da Limpeza de Metadados</h3>
          </div>
          <p class="limitations-copy">
            Esta ferramenta remove metadados e assinaturas armazenados na estrutura dos arquivos
            (<strong>C2PA, JUMBF, UUID, EXIF/GPS, XMP, IPTC, prompts PNG e tags de contêiner</strong>)
            sem enviar nada para servidores e sem exigir headers COOP/COEP.
            Porém, <strong>marcas d’água invisíveis embutidas diretamente nos pixels ou no áudio</strong>
            (como <strong>SynthID</strong>, Stable Signature ou Video Seal) e hashes perceptuais
            <strong>não são removidos</strong> apenas pela limpeza de metadados.
          </p>
        </section>
      </main>
    `;

    const dropzoneSlot = this.root.querySelector<HTMLElement>('[data-slot="dropzone"]')!;
    this.cardsContainerEl = this.root.querySelector<HTMLElement>('[data-slot="cards"]')!;
    this.ffmpegBadgeEl = this.root.querySelector<HTMLElement>('[data-role="ffmpeg-badge"]')!;
    this.toastContainerEl = this.root.querySelector<HTMLElement>('[data-role="toasts"]')!;

    const dropzone = createDropzone({
      onFilesSelected: (files) => void this.addFiles(files),
    });
    dropzoneSlot.appendChild(dropzone);

    setupFullPageDropzone((files) => void this.addFiles(files));

    this.renderFfmpegBadge();
    this.renderItems();
  }

  private renderFfmpegBadge(): void {
    const s = this.ffmpegState;
    const dotClass =
      s.status === 'ready'
        ? 'dot-amber'
        : s.status === 'loading'
          ? 'dot-pulse'
          : s.status === 'error'
            ? 'dot-red'
            : 'dot-muted';

    const label =
      s.status === 'loading'
        ? `FFmpeg.wasm ${s.progress}%`
        : s.status === 'ready'
          ? 'FFmpeg.wasm pronto'
          : s.status === 'error'
            ? 'FFmpeg.wasm indisponível'
            : 'FFmpeg.wasm sob demanda';

    this.ffmpegBadgeEl.innerHTML = `<span class="dot ${dotClass}"></span><span>${escapeHtml(label)}</span>`;
    this.ffmpegBadgeEl.title = s.message ?? label;
  }

  private async addFiles(files: File[]): Promise<void> {
    const newItems: MediaItemState[] = [];

    for (const file of files) {
      this.idCounter += 1;
      const isVideo =
        file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file.name);
      const isImage =
        file.type.startsWith('image/') || /\.(jpe?g|png|webp|avif|gif|bmp)$/i.test(file.name);

      const previewUrl = isImage || isVideo ? URL.createObjectURL(file) : null;

      const item: MediaItemState = {
        id: `media-${this.idCounter}`,
        file,
        kind: isVideo ? 'video' : isImage ? 'image' : 'unknown',
        previewUrl,
        status: 'scanning',
        progress: { stage: 'scanning', percent: 20, message: 'Escaneando metadados…' },
        beforeReport: null,
        cleanResult: null,
        error: null,
      };
      this.items.push(item);
      newItems.push(item);
    }

    this.renderItems();

    for (const item of newItems) {
      try {
        const buffer = await item.file.arrayBuffer();
        const report = scanMediaBuffer(new Uint8Array(buffer), item.file.type, item.file.name);
        item.beforeReport = report;
        if (report.kind !== 'unknown') {
          item.kind = report.kind;
        }
        item.status = 'ready';
        item.progress = null;
      } catch (err) {
        item.status = 'error';
        item.error = err instanceof Error ? err.message : 'Erro ao inspecionar arquivo.';
        item.progress = null;
      }
      this.renderItems();
    }

    this.showToast(
      `${newItems.length} ${newItems.length === 1 ? 'arquivo inspecionado' : 'arquivos inspecionados'} localmente`,
      'info'
    );
  }

  private async cleanItem(id: string, silent = false): Promise<void> {
    const item = this.items.find((entry) => entry.id === id);
    if (!item || item.status === 'cleaning' || !hasRemovableTags(item)) return;

    item.status = 'cleaning';
    item.error = null;
    item.progress = { stage: 'cleaning', percent: 10, message: 'Iniciando limpeza local…' };
    this.renderItems();

    try {
      const bytes = new Uint8Array(await item.file.arrayBuffer());
      const options = {
        preserveColorProfile: true,
        preferFastVideoStrip: true,
        onProgress: (progress: MediaItemState['progress']) => {
          item.progress = progress;
          this.updateCardProgress(item);
        },
      };

      const result =
        item.kind === 'video'
          ? await cleanVideoBuffer(bytes, item.file.name, item.file.type, options, ffmpegLoader)
          : await cleanImageBuffer(bytes, item.file.name, item.file.type, options);

      item.cleanResult = result;
      item.beforeReport = result.beforeReport;
      item.status = 'done';
      item.progress = null;
      if (!silent) {
        this.showToast(
          `"${item.file.name}" limpo (${result.removedFindings.length} tags removidas)`,
          'success'
        );
      }
    } catch (err) {
      item.status = 'error';
      item.progress = null;
      item.error = err instanceof Error ? err.message : 'Falha ao limpar o arquivo.';
      if (!silent) {
        this.showToast(`Erro ao limpar "${item.file.name}"`, 'error');
      }
    }

    this.renderItems();
  }

  private updateCardProgress(item: MediaItemState): void {
    const card = this.cardsContainerEl.querySelector<HTMLElement>(`[data-item-id="${item.id}"]`);
    if (!card || !item.progress) return;
    const bar = card.querySelector<HTMLElement>('.card-progress-bar');
    const label = card.querySelector<HTMLElement>('.card-progress-label');
    if (bar && label) {
      bar.style.width = `${item.progress.percent}%`;
      label.textContent = item.progress.message;
    } else {
      this.renderItems();
    }
  }

  private async cleanAll(): Promise<void> {
    const pending = this.items.filter(
      (item) => (item.status === 'ready' || item.status === 'error') && hasRemovableTags(item)
    );
    if (pending.length === 0) return;
    for (const item of pending) {
      await this.cleanItem(item.id, true);
    }
    this.showToast(`Lote concluído: ${pending.length} arquivo(s) processado(s)`, 'success');
  }

  private downloadItem(id: string): void {
    const item = this.items.find((entry) => entry.id === id);
    if (!item?.cleanResult) return;
    const downloadName = buildCleanFileName(item.cleanResult.fileName, {
      addSuffix: this.preferences.addCleanSuffix,
    });
    triggerBlobDownload(item.cleanResult.blob, downloadName);
  }

  private async exportAllZip(): Promise<void> {
    if (this.exportingZip) return;
    const cleaned = this.items
      .filter((item) => item.cleanResult !== null && hasRemovableTags(item))
      .map((item) => item.cleanResult)
      .filter((res): res is NonNullable<typeof res> => res !== null);

    if (cleaned.length === 0) return;

    this.exportingZip = true;
    this.renderItems();
    try {
      const zipBlob = await createBatchZip(cleaned, {
        addCleanSuffix: this.preferences.addCleanSuffix,
      });
      const dateStamp = new Date().toISOString().slice(0, 10);
      triggerBlobDownload(zipBlob, `cleanmeta-${dateStamp}.zip`);
      this.showToast(`Pacote .zip exportado com ${cleaned.length} arquivo(s)`, 'success');
    } finally {
      this.exportingZip = false;
      this.renderItems();
    }
  }

  private removeItem(id: string): void {
    const idx = this.items.findIndex((entry) => entry.id === id);
    if (idx < 0) return;
    const [removed] = this.items.splice(idx, 1);
    if (removed?.previewUrl) {
      URL.revokeObjectURL(removed.previewUrl);
    }
    this.renderItems();
  }

  private clearAll(): void {
    for (const item of this.items) {
      if (item.previewUrl) {
        URL.revokeObjectURL(item.previewUrl);
      }
    }
    this.items.length = 0;
    this.renderItems();
  }

  private renderItems(): void {
    this.cardsContainerEl.innerHTML = '';

    if (this.items.length === 0) {
      this.cardsContainerEl.innerHTML = `
        <div class="studio-panel empty-panel">
          <div class="panel-header">
            <div>
              <span class="eyebrow">Capacidades do Motor</span>
              <h2 class="panel-title">O que o CleanMeta Inspeciona &amp; Remove</h2>
            </div>
            <span class="panel-pill">0 arquivos na fila</span>
          </div>
          <div class="empty-grid">
            <div class="empty-feature">
              <span class="eyebrow">01 · Procedência IA</span>
              <h4>C2PA &amp; JUMBF</h4>
              <p>Detecta e remove segmentos JPEG <code>APP11</code>, chunks PNG <code>caBX</code>, chunks WebP <code>JUMB</code> e boxes MP4/MOV <code>uuid</code> (C2PA / Adobe XMP).</p>
            </div>
            <div class="empty-feature">
              <span class="eyebrow">02 · Privacidade</span>
              <h4>EXIF, GPS, XMP &amp; Prompts</h4>
              <p>Elimina câmera, software, coordenadas GPS, IPTC, prompts de Stable Diffusion/ComfyUI e metadados de encoder sem perda de qualidade.</p>
            </div>
            <div class="empty-feature">
              <span class="eyebrow">03 · GitHub Pages</span>
              <h4>Binário + FFmpeg Single-Thread</h4>
              <p>Limpeza instantânea em TypeScript para JPEG, PNG, WebP e MP4/MOV + fallback <code>FFmpeg.wasm</code> single-thread (<code>-c copy</code>) sem headers COOP/COEP.</p>
            </div>
          </div>
        </div>
      `;
      return;
    }

    const totalFiles = this.items.length;
    const cleanableItems = this.items.filter((i) => hasRemovableTags(i));
    const alreadyCleanCount = this.items.filter(
      (i) => i.status === 'ready' && !hasRemovableTags(i)
    ).length;
    const cleanedItems = this.items.filter(
      (i) => i.cleanResult !== null && hasRemovableTags(i)
    );
    const pendingCount = this.items.filter(
      (i) => (i.status === 'ready' || i.status === 'error') && hasRemovableTags(i)
    ).length;
    const totalRemovedTags = cleanedItems.reduce(
      (sum, i) => sum + (i.cleanResult?.removedFindings.length ?? 0),
      0
    );
    const totalSavedBytes = cleanedItems.reduce(
      (sum, i) => sum + (i.cleanResult?.bytesSaved ?? 0),
      0
    );

    const statusPillText =
      cleanableItems.length === 0 && alreadyCleanCount > 0
        ? 'Todos já sem tags'
        : `${cleanedItems.length}/${cleanableItems.length} limpo(s)${
            alreadyCleanCount > 0 ? ` · ${alreadyCleanCount} já sem tags` : ''
          }`;

    const queuePanel = document.createElement('div');
    queuePanel.className = 'studio-panel queue-panel';
    queuePanel.innerHTML = `
      <div class="queue-header">
        <div>
          <span class="eyebrow">Etapa 02 · Fila de Arquivos</span>
          <div class="queue-title-row">
            <h2 class="panel-title">${totalFiles} ${totalFiles === 1 ? 'arquivo carregado' : 'arquivos carregados'}</h2>
            <span class="panel-pill">${statusPillText}</span>
            ${
              totalRemovedTags > 0
                ? `<span class="queue-summary-amber">${totalRemovedTags} tags removidas · -${formatBytes(totalSavedBytes)}</span>`
                : ''
            }
          </div>
        </div>
        <div class="batch-actions">
          ${
            pendingCount > 0
              ? `<button type="button" class="btn btn-gold-cta" data-batch="clean-all">Limpar Todos (${pendingCount})</button>`
              : ''
          }
          ${
            cleanedItems.length > 0
              ? `
                <label class="suffix-toggle" title="Salva com _clean no final do nome (ex.: foto_clean.jpg) para não sobrescrever os originais">
                  <input type="checkbox" data-pref="addCleanSuffix" ${this.preferences.addCleanSuffix ? 'checked' : ''} />
                  <span>Renomear arquivos (_clean)</span>
                </label>
                <button type="button" class="btn btn-white" data-batch="zip" ${this.exportingZip ? 'disabled' : ''}>${
                  this.exportingZip ? 'Gerando .zip…' : `Baixar .zip (${cleanedItems.length})`
                }</button>
              `
              : ''
          }
          <button type="button" class="btn btn-ghost" data-batch="clear">
            Limpar Lista
          </button>
        </div>
      </div>
      <div class="file-list" data-role="file-list"></div>
    `;

    queuePanel
      .querySelector<HTMLInputElement>('[data-pref="addCleanSuffix"]')
      ?.addEventListener('change', (event) => {
        const input = event.currentTarget as HTMLInputElement;
        this.preferences = { ...this.preferences, addCleanSuffix: input.checked };
        savePreferences(this.preferences);
      });
    queuePanel
      .querySelector('[data-batch="clean-all"]')
      ?.addEventListener('click', () => void this.cleanAll());
    queuePanel
      .querySelector('[data-batch="zip"]')
      ?.addEventListener('click', () => void this.exportAllZip());
    queuePanel
      .querySelector('[data-batch="clear"]')
      ?.addEventListener('click', () => this.clearAll());

    const listEl = queuePanel.querySelector<HTMLElement>('[data-role="file-list"]')!;
    for (const item of this.items) {
      const row = renderMediaCard(item, {
        onInspect: (id) => {
          const found = this.items.find((entry) => entry.id === id);
          if (found) this.modal.open(found);
        },
        onClean: (id) => void this.cleanItem(id),
        onDownload: (id) => this.downloadItem(id),
        onRemove: (id) => this.removeItem(id),
      });
      listEl.appendChild(row);
    }

    this.cardsContainerEl.appendChild(queuePanel);
  }
}

import { formatBytes } from '../core/binary-utils';
import type { MediaItemState, MetadataFinding } from '../types/media';
import { escapeHtml } from './media-card';

type ModalFilter = 'all' | 'removed' | 'remaining' | 'ai';

interface DisplayFinding {
  finding: MetadataFinding;
  status: 'detected' | 'removed' | 'remaining';
}

export class InspectorModal {
  private readonly dialog: HTMLDialogElement;
  private currentItem: MediaItemState | null = null;
  private activeFilter: ModalFilter = 'all';

  constructor() {
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'inspector-dialog';
    this.dialog.setAttribute('aria-labelledby', 'inspector-modal-title');

    this.dialog.addEventListener('click', (event) => {
      if (event.target === this.dialog) {
        this.close();
      }
    });

    document.body.appendChild(this.dialog);
  }

  open(item: MediaItemState): void {
    this.currentItem = item;
    this.activeFilter = 'all';
    this.render();
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
  }

  close(): void {
    if (this.dialog.open) {
      this.dialog.close();
    }
    this.currentItem = null;
  }

  private getDisplayFindings(item: MediaItemState): DisplayFinding[] {
    if (item.cleanResult) {
      const removed: DisplayFinding[] = item.cleanResult.removedFindings.map((finding) => ({
        finding,
        status: 'removed',
      }));
      const remaining: DisplayFinding[] = item.cleanResult.remainingFindings.map((finding) => ({
        finding,
        status: 'remaining',
      }));
      return [...remaining, ...removed];
    }
    return (item.beforeReport?.findings ?? []).map((finding) => ({
      finding,
      status: 'detected',
    }));
  }

  private render(): void {
    const item = this.currentItem;
    if (!item || !item.beforeReport) return;

    const allRows = this.getDisplayFindings(item);
    const removedCount = item.cleanResult ? item.cleanResult.removedFindings.length : 0;
    const remainingCount = item.cleanResult
      ? item.cleanResult.remainingFindings.length
      : item.beforeReport.findings.length;
    const aiRows = allRows.filter(
      (r) =>
        r.finding.category === 'C2PA' ||
        r.finding.category === 'JUMBF' ||
        r.finding.category === 'AI_PROMPT' ||
        r.finding.severity === 'high'
    );

    const filtered = allRows.filter((row) => {
      if (this.activeFilter === 'removed') return row.status === 'removed';
      if (this.activeFilter === 'remaining') return row.status !== 'removed';
      if (this.activeFilter === 'ai') {
        return (
          row.finding.category === 'C2PA' ||
          row.finding.category === 'JUMBF' ||
          row.finding.category === 'AI_PROMPT' ||
          row.finding.severity === 'high'
        );
      }
      return true;
    });

    const rowsHtml =
      filtered.length === 0
        ? `<div class="modal-empty">Nenhuma tag neste filtro.</div>`
        : filtered
            .map(({ finding, status }) => {
              const statusBadge =
                status === 'removed'
                  ? '<span class="status-pill status-clean">Removida</span>'
                  : status === 'remaining'
                    ? '<span class="status-pill status-danger">Restante</span>'
                    : '<span class="status-pill status-amber">Encontrada</span>';

              const severityLabel =
                finding.severity === 'high'
                  ? 'Alta'
                  : finding.severity === 'medium'
                    ? 'Média'
                    : 'Baixa';

              const previewBlock = finding.rawPreview
                ? `
                  <details class="finding-preview">
                    <summary>Ver prévia do conteúdo bruto</summary>
                    <pre>${escapeHtml(finding.rawPreview)}</pre>
                  </details>
                `
                : '';

              return `
                <li class="finding-item severity-${finding.severity}">
                  <div class="finding-top">
                    <div class="finding-badges">
                      ${statusBadge}
                      <span class="tag-pill ${finding.severity === 'high' ? 'tag-danger' : 'tag-amber'}">${escapeHtml(finding.category)}</span>
                      <span class="tag-pill tag-muted">Prioridade: ${severityLabel}</span>
                    </div>
                    <span class="finding-size">${formatBytes(finding.length)}</span>
                  </div>
                  <div class="finding-title">${escapeHtml(finding.label)}</div>
                  <div class="finding-summary">${escapeHtml(finding.summary)}</div>
                  <div class="finding-location">Localização binária: <code>${escapeHtml(finding.location)}</code></div>
                  ${previewBlock}
                </li>
              `;
            })
            .join('');

    const notesHtml = item.cleanResult?.notes.length
      ? `
        <div class="modal-notes">
          <strong>Notas do processamento:</strong>
          <ul>
            ${item.cleanResult.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}
          </ul>
        </div>
      `
      : '';

    this.dialog.innerHTML = `
      <div class="modal-shell">
        <header class="modal-header">
          <div>
            <span class="eyebrow">Inspetor Binário</span>
            <h2 id="inspector-modal-title">Auditoria de Metadados &amp; Assinaturas</h2>
            <p class="modal-filename">${escapeHtml(item.file.name)} · ${escapeHtml(item.beforeReport.format.toUpperCase())}</p>
          </div>
          <button type="button" class="modal-close-circle modal-close" aria-label="Fechar modal">✕</button>
        </header>

        <div class="modal-kpis">
          <div class="kpi-box">
            <span>Detectadas (antes)</span>
            <strong>${item.beforeReport.findings.length}</strong>
          </div>
          <div class="kpi-box">
            <span>Removidas</span>
            <strong class="text-amber">${removedCount}</strong>
          </div>
          <div class="kpi-box">
            <span>Restantes</span>
            <strong class="${remainingCount > 0 ? 'text-danger' : 'text-clean'}">${remainingCount}</strong>
          </div>
          <div class="kpi-box">
            <span>Bytes de metadados</span>
            <strong>${formatBytes(item.beforeReport.totalMetadataBytes)}</strong>
          </div>
        </div>

        <div class="modal-tabs" role="tablist">
          <button type="button" class="tab-btn ${this.activeFilter === 'all' ? 'chip-active' : ''}" data-filter="all">
            Todas (${allRows.length})
          </button>
          <button type="button" class="tab-btn ${this.activeFilter === 'removed' ? 'chip-amber-active' : ''}" data-filter="removed">
            Removidas (${removedCount})
          </button>
          <button type="button" class="tab-btn ${this.activeFilter === 'remaining' ? 'chip-active' : ''}" data-filter="remaining">
            Pendentes/Restantes (${remainingCount})
          </button>
          <button type="button" class="tab-btn ${this.activeFilter === 'ai' ? 'chip-amber-active' : ''}" data-filter="ai">
            C2PA / IA / Alta (${aiRows.length})
          </button>
        </div>

        <div class="modal-body">
          ${notesHtml}
          <ul class="finding-list">${rowsHtml}</ul>
        </div>

        <footer class="modal-footer">
          <p class="modal-disclaimer">
            Nota técnica: esta inspeção atua sobre metadados e assinaturas de contêiner (C2PA, JUMBF, UUID, EXIF, XMP, IPTC). Marcas d’água invisíveis gravadas nos pixels ou áudio (como SynthID) não aparecem aqui e não são removidas apenas limpando metadados.
          </p>
          <button type="button" class="btn btn-white modal-close-footer">Fechar</button>
        </footer>
      </div>
    `;

    this.dialog.querySelector('.modal-close')?.addEventListener('click', () => this.close());
    this.dialog.querySelector('.modal-close-footer')?.addEventListener('click', () => this.close());

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeFilter = (btn.dataset.filter as ModalFilter) ?? 'all';
        this.render();
      });
    });
  }
}

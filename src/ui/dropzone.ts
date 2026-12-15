export interface DropzoneCallbacks {
  onFilesSelected: (files: File[]) => void;
}

const ACCEPTED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.avif',
  '.mp4',
  '.mov',
  '.m4v',
  '.webm',
  '.mkv',
].join(',');

function hasDraggedFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes('Files');
}

export function createDropzone(callbacks: DropzoneCallbacks): HTMLElement {
  const wrapper = document.createElement('section');
  wrapper.className = 'studio-panel dropzone-section';
  wrapper.innerHTML = `
    <div class="panel-header">
      <div>
        <span class="eyebrow">Etapa 01</span>
        <h2 class="panel-title">Entrada de Fotos &amp; Vídeos — Processamento 100% Local</h2>
      </div>
      <span class="panel-pill">Zero Uploads • Sem COOP/COEP</span>
    </div>

    <div class="dropzone" role="button" tabindex="0" aria-label="Selecionar ou arrastar fotos e vídeos">
      <input
        class="dropzone-input"
        type="file"
        multiple
        accept="${ACCEPTED_TYPES}"
        aria-hidden="true"
        tabindex="-1"
      />
      <div class="dropzone-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5"/>
        </svg>
      </div>
      <div class="dropzone-copy">
        <p class="dropzone-lead">
          Arraste fotos e vídeos em qualquer lugar da página, ou <span class="dropzone-link">clique para selecionar</span>
        </p>
        <p class="dropzone-formats">
          Fotos: JPEG, PNG, WebP, AVIF &nbsp;·&nbsp; Vídeos: MP4, MOV, M4V, WebM, MKV
        </p>
        <p class="dropzone-hint">
          Inspeciona e remove C2PA, JUMBF, UUID, EXIF (incl. GPS), XMP, IPTC e prompts de IA diretamente no navegador
        </p>
      </div>
    </div>
  `;

  const dropzoneEl = wrapper.querySelector<HTMLDivElement>('.dropzone')!;
  const inputEl = wrapper.querySelector<HTMLInputElement>('.dropzone-input')!;

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    callbacks.onFilesSelected(Array.from(fileList));
    inputEl.value = '';
  };

  dropzoneEl.addEventListener('click', () => inputEl.click());
  dropzoneEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      inputEl.click();
    }
  });

  inputEl.addEventListener('change', () => handleFiles(inputEl.files));

  return wrapper;
}

/**
 * Enables drag-and-drop across the entire browser viewport with an
 * Obsidian + AmberLux fullscreen overlay, firing onFilesSelected once per drop.
 */
export function setupFullPageDropzone(onFilesSelected: (files: File[]) => void): () => void {
  const overlay = document.createElement('div');
  overlay.className = 'page-drop-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div class="page-drop-frame animate-pulse-border">
      <div class="page-drop-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5"/>
        </svg>
      </div>
      <span class="eyebrow">Processamento 100% Local</span>
      <p class="page-drop-title">Solte suas fotos e vídeos em qualquer lugar</p>
      <p class="page-drop-sub">JPEG, PNG, WebP, AVIF, MP4, MOV, M4V, WebM e MKV</p>
    </div>
  `;
  document.body.appendChild(overlay);

  let dragDepth = 0;

  const resetOverlay = () => {
    dragDepth = 0;
    overlay.classList.remove('is-active');
  };

  const onDragEnter = (event: DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    overlay.classList.add('is-active');
  };

  const onDragOver = (event: DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    overlay.classList.add('is-active');
  };

  const onDragLeave = (event: DragEvent) => {
    if (dragDepth === 0) return;
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      overlay.classList.remove('is-active');
    }
  };

  const onDrop = (event: DragEvent) => {
    if (!hasDraggedFiles(event)) {
      resetOverlay();
      return;
    }
    event.preventDefault();
    resetOverlay();
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      onFilesSelected(Array.from(files));
    }
  };

  window.addEventListener('dragenter', onDragEnter);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);
  window.addEventListener('dragend', resetOverlay);
  window.addEventListener('blur', resetOverlay);
  document.addEventListener('visibilitychange', resetOverlay);

  return () => {
    window.removeEventListener('dragenter', onDragEnter);
    window.removeEventListener('dragover', onDragOver);
    window.removeEventListener('dragleave', onDragLeave);
    window.removeEventListener('drop', onDrop);
    window.removeEventListener('dragend', resetOverlay);
    window.removeEventListener('blur', resetOverlay);
    document.removeEventListener('visibilitychange', resetOverlay);
    overlay.remove();
  };
}

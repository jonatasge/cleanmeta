import { FFmpeg } from '@ffmpeg/ffmpeg';
import type { FFmpegLoadState, FFmpegRunRequest, FFmpegRunner } from '../types/media';

const FFMPEG_CORE_VERSION = '0.12.6';
const CACHE_NAME = `cleanmeta-ffmpeg-core-v${FFMPEG_CORE_VERSION}`;
const CDN_BASE = `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${FFMPEG_CORE_VERSION}/dist/esm`;

type StateListener = (state: FFmpegLoadState) => void;

function resolveLocalAssetUrl(relativePath: string): string {
  if (typeof document !== 'undefined' && document.baseURI) {
    return new URL(relativePath, document.baseURI).href;
  }
  return `./${relativePath}`;
}

async function fetchWithProgress(
  url: string,
  onProgress?: (loaded: number, total: number) => void
): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ao carregar ${url}`);
  }

  const contentLength = Number(response.headers.get('content-length') ?? '0');
  if (!response.body || !onProgress || contentLength <= 0) {
    return response;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress(loaded, contentLength);
    }
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new Response(combined, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

async function loadCachedAssetBlobUrl(
  fileName: string,
  mimeType: string,
  onProgress?: (loaded: number, total: number) => void
): Promise<{ blobUrl: string; source: 'local' | 'cache' | 'cdn' }> {
  const localUrl = resolveLocalAssetUrl(`ffmpeg/${fileName}`);
  const cdnUrl = `${CDN_BASE}/${fileName}`;
  const cacheAvailable = typeof caches !== 'undefined';

  if (cacheAvailable) {
    try {
      const cache = await caches.open(CACHE_NAME);
      const cached = (await cache.match(localUrl)) ?? (await cache.match(cdnUrl));
      if (cached && cached.ok) {
        const buffer = await cached.arrayBuffer();
        const blobUrl = URL.createObjectURL(new Blob([buffer], { type: mimeType }));
        return { blobUrl, source: 'cache' };
      }
    } catch {
      // Cache Storage may be unavailable in restricted contexts; fall through to network
    }
  }

  // Try same-origin static asset first (GitHub Pages / local static server)
  let response: Response | null = null;
  let source: 'local' | 'cdn' = 'local';
  let cacheKey = localUrl;

  try {
    const localResp = await fetchWithProgress(localUrl, onProgress);
    const contentType = localResp.headers.get('content-type') ?? '';
    // Guard against static hosts returning an HTML SPA fallback for missing files
    if (!contentType.includes('text/html')) {
      response = localResp;
      source = 'local';
      cacheKey = localUrl;
    }
  } catch {
    // Fall back to CDN below
  }

  if (!response) {
    response = await fetchWithProgress(cdnUrl, onProgress);
    source = 'cdn';
    cacheKey = cdnUrl;
  }

  const buffer = await response.arrayBuffer();

  if (cacheAvailable) {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(
        cacheKey,
        new Response(buffer.slice(0), {
          headers: { 'Content-Type': mimeType },
        })
      );
    } catch {
      // Ignore cache quota errors
    }
  }

  const blobUrl = URL.createObjectURL(new Blob([buffer], { type: mimeType }));
  return { blobUrl, source };
}

class FFmpegService implements FFmpegRunner {
  private instance: FFmpeg | null = null;
  private loadingPromise: Promise<FFmpeg> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private jobCounter = 0;
  private objectUrls: string[] = [];
  private state: FFmpegLoadState = {
    status: 'idle',
    progress: 0,
    message: 'Sob demanda (carregado apenas quando necessário)',
  };
  private listeners = new Set<StateListener>();

  getState(): FFmpegLoadState {
    return { ...this.state };
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: FFmpegLoadState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.getState());
    }
  }

  async ensureLoaded(): Promise<FFmpeg> {
    if (this.instance && this.state.status === 'ready') {
      return this.instance;
    }
    if (this.loadingPromise) {
      return this.loadingPromise;
    }

    this.loadingPromise = (async () => {
      try {
        this.setState({
          status: 'loading',
          progress: 5,
          message: 'Carregando FFmpeg.wasm single-thread…',
        });

        const coreAsset = await loadCachedAssetBlobUrl(
          'ffmpeg-core.js',
          'text/javascript',
          (loaded, total) => {
            const pct = Math.min(20, 5 + Math.round((loaded / Math.max(1, total)) * 15));
            this.setState({
              status: 'loading',
              progress: pct,
              message: 'Carregando script do FFmpeg.wasm…',
            });
          }
        );
        this.objectUrls.push(coreAsset.blobUrl);

        const wasmAsset = await loadCachedAssetBlobUrl(
          'ffmpeg-core.wasm',
          'application/wasm',
          (loaded, total) => {
            const pct = Math.min(92, 20 + Math.round((loaded / Math.max(1, total)) * 72));
            this.setState({
              status: 'loading',
              progress: pct,
              message: `Baixando núcleo WebAssembly (~31 MB, salvo em cache)… ${pct}%`,
            });
          }
        );
        this.objectUrls.push(wasmAsset.blobUrl);

        this.setState({
          status: 'loading',
          progress: 95,
          source: wasmAsset.source,
          message: 'Inicializando FFmpeg.wasm no navegador…',
        });

        const ffmpeg = new FFmpeg();
        await ffmpeg.load({
          coreURL: coreAsset.blobUrl,
          wasmURL: wasmAsset.blobUrl,
        });

        this.instance = ffmpeg;
        this.setState({
          status: 'ready',
          progress: 100,
          source: wasmAsset.source,
          message:
            wasmAsset.source === 'cache'
              ? 'FFmpeg.wasm pronto (cache local)'
              : wasmAsset.source === 'local'
                ? 'FFmpeg.wasm pronto (hospedagem estática)'
                : 'FFmpeg.wasm pronto (CDN em cache)',
        });

        return ffmpeg;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Erro desconhecido ao carregar FFmpeg.wasm.';
        this.setState({
          status: 'error',
          progress: 0,
          error: message,
          message: `Falha ao carregar FFmpeg.wasm: ${message}`,
        });
        this.loadingPromise = null;
        throw err;
      }
    })();

    return this.loadingPromise;
  }

  async remux(request: FFmpegRunRequest): Promise<Uint8Array> {
    let resultBytes: Uint8Array | null = null;
    let jobError: unknown = null;

    const runJob = async () => {
      const ffmpeg = await this.ensureLoaded();
      this.jobCounter += 1;
      const jobId = this.jobCounter;
      const inputFile = `job_${jobId}_in.${request.inputExt}`;
      const outputFile = `job_${jobId}_out.${request.outputExt}`;

      // Map generic input.<ext> / output.<ext> placeholders to unique job filenames
      const resolvedArgs = request.args.map((arg) => {
        if (arg === `input.${request.inputExt}`) return inputFile;
        if (arg === `output.${request.outputExt}`) return outputFile;
        return arg;
      });

      const progressHandler = ({ progress }: { progress: number }) => {
        if (Number.isFinite(progress)) {
          request.onProgress?.(Math.max(0, Math.min(100, progress * 100)));
        }
      };

      ffmpeg.on('progress', progressHandler);
      try {
        await ffmpeg.writeFile(inputFile, request.inputBytes.slice());
        const exitCode = await ffmpeg.exec(resolvedArgs);
        if (exitCode !== 0) {
          throw new Error(`FFmpeg encerrou com código ${exitCode} ao remuxar o vídeo.`);
        }
        const data = await ffmpeg.readFile(outputFile);
        if (typeof data === 'string') {
          throw new Error('Saída inesperada em texto do FFmpeg.wasm.');
        }
        resultBytes = new Uint8Array(data);
      } finally {
        ffmpeg.off('progress', progressHandler);
        await ffmpeg.deleteFile(inputFile).catch(() => undefined);
        await ffmpeg.deleteFile(outputFile).catch(() => undefined);
      }
    };

    const nextTask = this.queue.then(runJob).catch((err) => {
      jobError = err;
    });
    this.queue = nextTask;
    await nextTask;

    if (jobError) {
      throw jobError;
    }
    if (!resultBytes) {
      throw new Error('Nenhum dado retornado pelo FFmpeg.wasm.');
    }
    return resultBytes;
  }

  async clearCache(): Promise<void> {
    if (typeof caches !== 'undefined') {
      await caches.delete(CACHE_NAME);
    }
  }

  terminate(): void {
    this.instance?.terminate();
    this.instance = null;
    this.loadingPromise = null;
    for (const url of this.objectUrls) {
      URL.revokeObjectURL(url);
    }
    this.objectUrls = [];
    this.setState({
      status: 'idle',
      progress: 0,
      message: 'Sob demanda (carregado apenas quando necessário)',
    });
  }
}

export const ffmpegLoader = new FFmpegService();

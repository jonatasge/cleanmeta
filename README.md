# CleanMeta — Removedor Local de Metadados e Assinaturas de IA

Aplicativo web **100% estático** em **Vite + TypeScript** que inspeciona e remove metadados e assinaturas de procedência/IA (**C2PA, JUMBF, UUID, EXIF, XMP, IPTC e prompts de geradores**) de **fotos e vídeos na mesma interface**, executando integralmente no navegador do usuário sem enviar arquivos para servidores.

Projetado para funcionar no **GitHub Pages (inclusive em contas gratuitas)** e em **qualquer servidor de arquivos estáticos**, sem back-end e **sem exigir headers HTTP `COOP`/`COEP` (`SharedArrayBuffer`)**.

---

## Arquitetura

```mermaid
flowchart LR
    Drop["Dropzone Unificada\n(Fotos + Vídeos)"] --> Scanner["src/core/c2pa-scanner.ts\nInspetor Binário"]
    Drop --> ImgClean["src/core/image-cleaner.ts\nJPEG/PNG/WebP Lossless\n+ Canvas Fallback"]
    Drop --> VidClean["src/core/video-cleaner.ts\nTier 1: ISO BMFF Lossless (MP4/MOV)\nTier 2: FFmpeg.wasm Single-Thread (-c copy)"]
    VidClean --> FFmpegSvc["src/services/ffmpeg-loader.ts\nLazy Load + Cache API + Fallback CDN"]
    ImgClean --> Scanner
    VidClean --> Scanner
    Scanner --> UI["src/ui/\nCards Antes/Depois + Modal Inspetor"]
    UI --> Zip["src/services/zip-exporter.ts\nExportação em Lote (.zip STORE)"]
```

### Estrutura de Pastas

```text
cleanmeta/
├── .github/workflows/deploy.yml  # CI (typecheck + testes + build) e deploy no GitHub Pages
├── src/
│   ├── core/
│   │   ├── binary-utils.ts       # Leitura/escrita binária, UUID, CRC32 e utilitários
│   │   ├── c2pa-scanner.ts       # Inspetor binário para JPEG, PNG, WebP, MP4/MOV/AVIF e WebM/MKV
│   │   ├── image-cleaner.ts      # Stripper binário lossless (JPEG/PNG/WebP) + fallback Canvas
│   │   └── video-cleaner.ts      # Tier 1 ISO BMFF lossless (com ajuste stco/co64) + Tier 2 FFmpeg.wasm (-c copy)
│   ├── services/
│   │   ├── ffmpeg-loader.ts      # Lazy load, Cache Storage API, progresso e fila serializada
│   │   └── zip-exporter.ts       # Exportação em lote .zip (JSZip STORE) com deduplicação de nomes
│   ├── types/
│   │   └── media.ts              # Contratos e interfaces TypeScript
│   ├── ui/
│   │   ├── app.ts                # Controlador principal e ações em lote
│   │   ├── dropzone.ts           # Dropzone unificada para fotos e vídeos
│   │   ├── media-card.ts         # Card com prévia, status, comparativo antes/depois e ações
│   │   └── inspector-modal.ts    # Modal detalhado de tags encontradas, removidas e restantes
│   ├── styles/main.css           # Design system responsivo
│   └── main.ts                   # Ponto de entrada
├── tests/                        # Testes unitários Vitest (scanner, image-cleaner, video-cleaner, zip-exporter)
├── vite.config.ts                # Base path relativo + cópia automática do @ffmpeg/core para dist/ffmpeg/
└── vitest.config.ts
```

---

## O que é Inspecionado e Removido

| Formato | Assinaturas e Metadados Detectados / Removidos | Estratégia de Limpeza |
| :--- | :--- | :--- |
| **JPEG** | `APP11` (C2PA / JUMBF), `APP1` (EXIF + detecção de GPS, Adobe XMP / Extended XMP), `APP13` (IPTC/Photoshop), `COM`, segmentos `APP` proprietários e dados pós-`EOI` | Parser binário **lossless** (sem recompressão); preserva `APP2 ICC_PROFILE` e `APP14` por padrão |
| **PNG** | `caBX` (C2PA oficial), `eXIf` (incl. GPS), `iTXt` (XMP), `tEXt`/`zTXt` (prompts Stable Diffusion / ComfyUI / Automatic1111), `tIME` e dados pós-`IEND` | Parser binário **lossless**; preserva perfil de cor (`iCCP`, `sRGB`, `gAMA`, `cHRM`) por padrão |
| **WebP** | `EXIF`, `XMP `, `JUMB`, `C2PA` e chunks não visuais | Parser binário **lossless** atualizando flags `VP8X` e tamanho `RIFF` |
| **AVIF / Outras imagens** | Boxes ISO BMFF (`uuid`, `jumb`, `meta`) | Re-codificação local via **Canvas** no navegador |
| **MP4 / MOV / M4V** | Boxes `uuid` (UUID C2PA `d8fec3d6-...`, UUID Adobe XMP `be7acfcb-...`, outros `uuid`), `jumb`, `c2pa`, `udta`, `meta`, `ilst`, `XMP_`, localização `©xyz`, encoder `©too` | **Tier 1:** Stripper **ISO BMFF lossless** em TypeScript puro (ajusta offsets `stco`/`co64` sem baixar FFmpeg). **Tier 2:** `FFmpeg.wasm` single-thread (`-c copy -map_metadata -1`) para MP4 fragmentado ou layouts complexos |
| **WebM / MKV** | Elementos EBML `Tags`, `Info` (`MuxingApp`, `WritingApp`, `Title`), `Attachments` | **Tier 2:** `FFmpeg.wasm` single-thread (`-map 0:v? -map 0:a? -map 0:s? -map_metadata -1 -c copy`) sem recompressão |

### Como funciona no GitHub Pages sem headers COOP/COEP?

O GitHub Pages e a maioria dos servidores de arquivos estáticos simples não permitem configurar headers `Cross-Origin-Opener-Policy: same-origin` e `Cross-Origin-Embedder-Policy: require-corp`, o que desabilita `SharedArrayBuffer`.

Para garantir 100% de funcionamento:
1. Imagens e vídeos MP4/MOV padrão são limpos em **TypeScript puro** (instantâneo, zero WASM).
2. Quando um vídeo exige remux via FFmpeg (ex.: WebM, MKV ou MP4 fragmentado), o app carrega o núcleo **`@ffmpeg/core` single-thread** (que **não** usa `SharedArrayBuffer`), executando `-c copy` (cópia de streams sem recodificar vídeo/áudio).
3. Durante `npm run build`, os arquivos `ffmpeg-core.js` e `ffmpeg-core.wasm` são copiados automaticamente de `node_modules/@ffmpeg/core` para `dist/ffmpeg/` (sem versionar binários grandes no Git) e armazenados na **Cache Storage API** do navegador, com fallback automático para jsDelivr CDN caso necessário.

---

## Limitações Reais (Leia com Atenção)

1. **Marcas d’água invisíveis nos pixels ou áudio NÃO são removidas**:
   Tecnologias como **Google DeepMind SynthID**, **Meta Stable Signature / Video Seal**, **Tree-Ring** ou esteganografia embutem sinais diretamente nos pixels/espectro de frequência. Limpar metadados de contêiner (C2PA, EXIF, XMP, UUID) **não remove** marcas d’água imperceptíveis.
2. **Fingerprints perceptuais e registros externos**:
   Se uma plataforma manteve um hash perceptual (pHash/PDQ) da imagem ou vídeo em um banco de dados próprio, a remoção de metadados não altera a correspondência visual.
3. **Metadados em nível de bitstream de codec (SEI/VUI em H.264/HEVC)**:
   O modo `-c copy` preserva exatamente os quadros de vídeo para evitar perda de qualidade e lentidão no navegador. Metadados injetados dentro de pacotes SEI do bitstream H.264/HEVC podem permanecer em remux sem re-encode.
4. **Limite de memória do navegador em vídeos muito grandes**:
   Como todo o processamento acontece em memória RAM local (e no heap WebAssembly single-thread quando o FFmpeg.wasm é acionado), vídeos acima de ~300–500 MB podem esgotar a memória em dispositivos móveis ou abas com limite reduzido.

---

## Como Rodar Localmente

Pré-requisitos: **Node.js 20+** e **npm**.

```bash
# 1. Instalar dependências
npm install

# 2. Rodar em modo de desenvolvimento
npm run dev

# 3. Rodar verificação de tipos e testes unitários
npm run typecheck
npm test

# 4. Gerar o build estático em dist/
npm run build

# 5. Pré-visualizar o build estático localmente
npm run preview
```

---

## Publicação (GitHub Pages Gratuito ou Qualquer Servidor Estático)

### Opção 1 — Deploy automático no GitHub Pages (Conta Gratuita)

Em contas gratuitas do GitHub, o **GitHub Actions + GitHub Pages** funciona normalmente em **repositórios públicos**:

1. Crie um repositório **público** no GitHub e faça push na branch `main`.
2. No repositório, acesse **Settings → Pages**.
3. Em **Build and deployment → Source**, selecione **GitHub Actions**.
4. A cada `push` na branch `main` (ou disparo manual na aba *Actions*), o workflow `.github/workflows/deploy.yml` executará `typecheck`, `vitest`, `vite build` e publicará `dist/` automaticamente.

### Opção 2 — Qualquer servidor de arquivos estáticos (sem CI/CD)

Como o `vite.config.ts` usa `base: './'` (caminhos relativos) e inclui `dist/ffmpeg/ffmpeg-core.{js,wasm}` no build:

```bash
npm run build
```

Basta enviar o conteúdo da pasta **`dist/`** para qualquer hospedagem estática (Nginx, Apache, Caddy, Cloudflare Pages, Netlify, Vercel, Amazon S3, ou uma pasta `docs/` / branch `gh-pages`), sem nenhuma configuração de back-end ou headers COOP/COEP.

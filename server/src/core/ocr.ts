/**
 * Document text extraction.
 *
 * Three real engines, in order of preference:
 *   1. plain text        - decoded directly
 *   2. PDF text layer    - pdfjs-dist, the same parser browsers use
 *   3. OCR               - tesseract.js (WASM), for images and scanned PDFs
 *
 * LANGUAGE MATTERS, and getting it wrong is not a small degradation. A Tamil
 * petition read with the English model returned "UL LIT THM QE efleveney" at
 * 19% confidence - unusable, and worse, confidently wrong. The same image read
 * with the Tamil model returned the text correctly at 92%.
 *
 * So the engine does not guess: it runs the combined Tamil+English model,
 * which handles a page in either language or a page mixing both, and reports
 * the recognition confidence it actually achieved.
 *
 * OCR is genuinely slow (seconds per page), so it runs outside the request
 * path. The document row carries a real status the UI polls:
 * PENDING -> PROCESSING -> COMPLETED | FAILED.
 *
 * Nothing here reports success it did not achieve. A failure records why.
 */
import { createRequire } from 'node:module';
import { repairTamilText } from './tamilRepair.js';
import { renderPdfWithMuPdf } from './mupdf.js';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require_ = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));

/** Where the .traineddata language models live. */
const LANG_PATH = resolve(__dirname, '../../..');

/**
 * Tamil and English together.
 *
 * Tesseract can load several models at once and pick per word, so one pass
 * handles a Tamil page, an English page, or the mixed pages that are common in
 * practice - a Tamil letter with an English survey number, for instance.
 */
const DEFAULT_LANGS = 'tam+eng';

export interface ExtractResult {
  text: string | null;
  status: 'COMPLETED' | 'FAILED' | 'DEFERRED';
  engine: string;
  confidence?: number;
  /** Which scripts were actually found in the recognised text. */
  scripts?: string[];
  note?: string;
}

/** Decide whether extraction can complete inline or must be deferred. */
/** Word documents, both the modern XML format and the legacy binary one. */
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DOC_MIME = 'application/msword';

export function planExtraction(mime: string): 'INLINE' | 'DEFERRED' | 'UNSUPPORTED' {
  if (mime === 'text/plain') return 'INLINE';
  if (mime === 'application/pdf') return 'DEFERRED';
  if (mime.startsWith('image/')) return 'DEFERRED';
  /*
   * Word documents were accepted for upload but had no extraction path, so a
   * .docx petition was stored and then analysed against no text at all - the
   * officer saw "None matched" for an document the system had never read.
   */
  if (mime === DOCX_MIME || mime === DOC_MIME) return 'DEFERRED';
  return 'UNSUPPORTED';
}

const TAMIL_RE = /[஀-௿]/;
const LATIN_RE = /[A-Za-z]/;

function scriptsIn(text: string): string[] {
  const s: string[] = [];
  if (TAMIL_RE.test(text)) s.push('Tamil');
  if (LATIN_RE.test(text)) s.push('English');
  return s;
}

export function extractInline(buf: Buffer, mime: string): ExtractResult {
  if (mime === 'text/plain') {
    const text = buf.toString('utf8');
    return {
      text, status: 'COMPLETED', engine: 'utf8-decode',
      scripts: scriptsIn(text),
    };
  }
  return {
    text: null, status: 'FAILED', engine: 'none',
    note: `Inline extraction is not available for ${mime}.`,
  };
}

// ----------------------------------------------------------------- PDF
/**
 * Extract the PDF text layer with pdfjs-dist. Returns null when the PDF has no
 * text layer, which is the signal that it is a scan.
 */
/**
 * Assemble one line from its positioned text runs.
 *
 * TAMIL VOWEL SIGNS. Some PDF producers emit a left-hand vowel sign as its own
 * run drawn at the SAME x as the consonant cluster it belongs to - the visual
 * order, not the logical one. Sorting by x alone then left the order to chance,
 * and a real address came out as "ளமமடு பீ" instead of "பீளமேடு": every letter
 * present, in the wrong sequence, which is worse than a missing word because it
 * reads as a plausible but wrong place name.
 *
 * Where two runs share a position, the one that begins with a Tamil dependent
 * vowel sign is placed first, which restores the logical order. Runs at
 * distinct positions are unaffected.
 */
function joinLine(items: { x: number; str: string }[]): string {
  // A run that is (or starts with) a dependent vowel sign or a consonant with
  // one attached - these are the runs a producer splits out.
  const LEADING_MATRA = /^[\s]*[ா-்]/;

  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.x - b.x) > 0.5) return a.x - b.x;
    // Same position: the vowel-sign run belongs before the cluster.
    const am = LEADING_MATRA.test(a.str) ? 0 : 1;
    const bm = LEADING_MATRA.test(b.str) ? 0 : 1;
    return am - bm;
  });

  /*
   * Runs at the same position are parts of one word, so they are joined
   * without a space; separate positions keep the space between them.
   */
  let out = '';
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    if (i === 0) { out = cur.str; continue; }
    const prev = sorted[i - 1];
    out += Math.abs(cur.x - prev.x) <= 0.5 ? cur.str : ` ${cur.str}`;
  }
  return out;
}

/*
 * Sequences that CANNOT occur in correctly encoded Tamil.
 *
 * A dependent vowel sign (matra) always attaches to a consonant. It can never
 * begin a word, never follow a space, a digit or a Latin letter, never follow
 * another matra, and never follow a virama (pulli). Any of these is proof that
 * the producing font's ToUnicode map is wrong - not a stylistic variation and
 * not an OCR slip.
 */
const TA_CONSONANT = /[க-ஹ]/g;
const TA_ORPHAN_MATRA = /(^|[\s\d\x00-])[ா-ௌௗ]/gm;
const TA_ILLEGAL_SEQ =
  /[ா-ௌௗ][ா-ௌௗ]|்[ா-ௌௗ]/g;

/**
 * Does this Tamil text show signs of a broken ToUnicode map?
 *
 * WHY THE OLD TEST MISSED REAL CORRUPTION. It counted only matra-after-matra
 * and matra-after-virama, and required more than one such sequence per fifty
 * Tamil characters. A common failure mode produces neither: the map drops the
 * vowel sign entirely, so "கைபேசி" arrives as "ககபசி" and "பொருள்" as
 * "பபொருள்" - sequences that are perfectly legal Tamil in isolation. A real
 * petition scored 0.0038 against a 0.02 threshold, so its mangled text was
 * accepted, stored, analysed, and shown to the officer as the citizen's words.
 *
 * WHAT IT MEASURES NOW. Both illegal-sequence families, including a matra with
 * no consonant to attach to ("க ாயம்புத்தூர்" - the consonant was lost and the
 * vowel sign left stranded after a space). These are impossible rather than
 * merely unusual, so the expected count in good text is ZERO: measured across
 * real documents, a correct tesseract extraction scored 0.0 per 1000
 * consonants while two mis-mapped PDFs scored 13.0 and 18.6.
 *
 * The threshold is therefore set low but not at zero, so that a single stray
 * character in a long document does not needlessly cost an OCR pass.
 */
export function tamilLooksCorrupt(text: string): boolean {
  const t = String(text || '');
  if (!TAMIL_RE.test(t)) return false;

  TA_CONSONANT.lastIndex = 0;
  const consonants = (t.match(TA_CONSONANT) || []).length;
  if (consonants < 20) return false;   // too little to judge

  TA_ORPHAN_MATRA.lastIndex = 0;
  TA_ILLEGAL_SEQ.lastIndex = 0;
  const impossible =
    (t.match(TA_ORPHAN_MATRA) || []).length + (t.match(TA_ILLEGAL_SEQ) || []).length;

  // More than two impossible sequences per thousand consonants.
  return (impossible / consonants) * 1000 > 2;
}

async function extractPdfTextLayer(
  buf: Buffer,
): Promise<{ text: string; pages: number; pagesWithText: number } | null> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');

  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buf),
    /*
     * Node has no Web Worker.
     *
     * Setting workerSrc to an empty string is falsy, so pdf.js fell back to
     * spawning a "fake worker" and threw:
     *   Setting up fake worker failed: No "GlobalWorkerOptions.workerSrc" specified
     * Every PDF therefore failed to parse and the analyser had nothing to read.
     * `disableWorker` tells pdf.js to run on the main thread, which is correct
     * for a server.
     */
    disableWorker: true,
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: true,
    // A scanned petition often has no embedded fonts; without this, pages with
    // partial font data throw instead of yielding the text they do have.
    stopAtErrors: false,
  }).promise;

  const parts: string[] = [];
  let pagesWithText = 0;

  for (let i = 1; i <= doc.numPages; i++) {
    try {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();

      /*
       * Reconstruct lines from item positions.
       *
       * Joining every item with a space runs a whole page together, which
       * destroys the structure of a petition - the name, address and survey
       * number all collapse into one line and the analyser reads them as prose.
       * Items are grouped by their y coordinate so lines survive.
       */
      const lines = new Map<number, { x: number; str: string }[]>();
      for (const it of content.items as any[]) {
        const str = typeof it.str === 'string' ? it.str : '';
        if (!str.trim()) continue;
        const y = Math.round((it.transform?.[5] ?? 0) * 2) / 2;   // half-point buckets
        const x = it.transform?.[4] ?? 0;
        if (!lines.has(y)) lines.set(y, []);
        lines.get(y)!.push({ x, str });
      }

      const pageText = [...lines.entries()]
        .sort((a, b) => b[0] - a[0])                       // top of page first
        .map(([, items]) => joinLine(items))
        .join('\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();

      if (pageText.length > 10) {
        parts.push(`--- Page ${i} ---
${pageText}`);
        pagesWithText++;
      }
      page.cleanup?.();
    } catch {
      // One unreadable page must not lose the rest of the document.
    }
  }

  const pages = doc.numPages;
  await doc.destroy?.();

  const text = parts.join('\n\n').trim();
  return text.length > 20 ? { text, pages, pagesWithText } : null;
}

/**
 * Render PDF pages to images so a scanned PDF can be read by OCR.
 *
 * CANVAS BACKEND, and why it is not the obvious one.
 *
 * pdf.js selects `@napi-rs/canvas` by default under Node. Rendering an image
 * XObject through it SEGFAULTS the process - not an exception that can be
 * caught, but a hard crash that would take the API server down with it. So the
 * rendering path is pinned to `canvas` (node-canvas) instead, supplied through
 * pdf.js's own `CanvasFactory` option so that every intermediate canvas pdf.js
 * creates comes from the same backend as the one it draws into. Mixing the two
 * is what produces "Image or Canvas expected".
 *
 * `createImageBitmap` is also overridden: Node 22 has a native one, but the
 * `ImageBitmap` it returns cannot be passed to node-canvas's `drawImage`.
 *
 * Where node-canvas is not installed this returns null and the caller says
 * plainly that the scan could not be rasterised, rather than reporting an
 * empty result as though the page were blank.
 */
export async function rasterisePdf(buf: Buffer, maxPages = 10): Promise<Buffer[] | null> {
  let canvasMod: any;
  try {
    canvasMod = await import('canvas');
  } catch {
    return null;
  }

  const { createCanvas, Image: CanvasImage } = canvasMod;

  // pdf.js decodes images via createImageBitmap; node-canvas cannot draw the
  // native ImageBitmap that Node returns, so decode into a node-canvas Image.
  const priorCreateImageBitmap = (globalThis as any).createImageBitmap;
  (globalThis as any).createImageBitmap = async (src: any) => {
    const data = src?.arrayBuffer ? Buffer.from(await src.arrayBuffer()) : src;
    const img = new CanvasImage();
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = rej;
      img.src = data;
    });
    return img;
  };

  /** Every canvas pdf.js builds internally must come from node-canvas too. */
  class NodeCanvasFactory {
    create(w: number, h: number) {
      const canvas = createCanvas(Math.max(1, w), Math.max(1, h));
      return { canvas, context: canvas.getContext('2d') };
    }
    reset(cc: any, w: number, h: number) {
      cc.canvas.width = Math.max(1, w);
      cc.canvas.height = Math.max(1, h);
    }
    destroy(cc: any) {
      cc.canvas.width = 0;
      cc.canvas.height = 0;
      cc.canvas = null;
      cc.context = null;
    }
  }

  try {
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(buf),
      disableWorker: true,
      useWorkerFetch: false,
      isEvalSupported: false,
      useSystemFonts: true,
      stopAtErrors: false,
      CanvasFactory: NodeCanvasFactory,
    }).promise;

    const images: Buffer[] = [];
    const count = Math.min(doc.numPages, maxPages);

    for (let i = 1; i <= count; i++) {
      try {
        const page = await doc.getPage(i);
        // 2x scale: Tamil glyphs are dense, and OCR accuracy falls sharply
        // below roughly 200 dpi.
        const viewport = page.getViewport({ scale: 2 });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const ctx = canvas.getContext('2d');
        // Scans are often transparent where the page is blank; OCR needs white.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx as any, viewport }).promise;
        images.push(canvas.toBuffer('image/png'));
        page.cleanup?.();
      } catch {
        // Skip a page that will not render; the others still contribute.
      }
    }

    await doc.destroy?.();
    return images.length ? images : null;
  } finally {
    (globalThis as any).createImageBitmap = priorCreateImageBitmap;
  }
}

// ---------------------------------------------------------------- WORD
/**
 * Extract text from a Word document.
 *
 * `.docx` is a zip of XML and is read directly by mammoth, which preserves the
 * Unicode text - so a Tamil petition written in Word comes through intact,
 * with no OCR involved and no loss.
 *
 * The legacy `.doc` binary format is NOT readable this way. Rather than
 * returning whatever fragments fall out of a binary blob and passing it off as
 * the petition, this says plainly that the format cannot be read and asks for
 * a PDF or .docx. A garbled half-transcript would be worse than none: the
 * analyser would match an Act against noise.
 */
async function extractWord(buf: Buffer, mime: string): Promise<ExtractResult> {
  if (mime === DOC_MIME) {
    // A .docx is sometimes mislabelled as .doc by the browser; a zip header
    // ("PK") tells us it is really the modern format, so read it as one.
    const isReallyDocx = buf[0] === 0x50 && buf[1] === 0x4b;
    if (!isReallyDocx) {
      return {
        text: null, status: 'FAILED', engine: 'none',
        note:
          'This is a legacy Word (.doc) binary document, which cannot be read reliably. ' +
          'Please upload it as a PDF or .docx, or enter the text manually.',
      };
    }
  }

  try {
    const mammoth: any = await import('mammoth');
    const result = await mammoth.extractRawText({ buffer: buf });
    const text = String(result?.value ?? '').replace(/\n{3,}/g, '\n\n').trim();

    if (text.length < 2) {
      return {
        text: null, status: 'FAILED', engine: 'mammoth',
        note:
          'The Word document was read but contains no text. It may hold only images - ' +
          'in that case upload the scan as a PDF or an image so OCR can run.',
      };
    }

    const scripts = scriptsIn(text);
    return {
      text, status: 'COMPLETED', engine: 'mammoth (docx)',
      scripts,
      note: scripts.length ? `Script detected: ${scripts.join(' and ')}.` : undefined,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      text: null, status: 'FAILED', engine: 'mammoth',
      note: `The Word document could not be read: ${msg}. An officer may enter the text manually.`,
    };
  }
}

// ----------------------------------------------------------------- OCR
const workers = new Map<string, Promise<any>>();

/**
 * One shared worker per language set.
 *
 * Creating a worker costs time and several hundred MB, so it is created once
 * and reused. Keyed by language so a future single-language request does not
 * discard the combined worker.
 */
async function getWorker(langs: string): Promise<any> {
  const existing = workers.get(langs);
  if (existing) return existing;

  const { createWorker } = require_('tesseract.js');
  const w: Promise<any> = (async () => {
    /*
     * `osd` is deliberately NOT loaded alongside the language models.
     *
     * PSM 1 asks for orientation detection, and tesseract logs "Failed loading
     * language 'osd'" when the model is absent. Loading it silences that, but
     * `osd` is a legacy (non-LSTM) model, so mixing it in makes tesseract fall
     * back with "LSTM requested, but not present!!" - trading a cosmetic
     * warning for a worse engine.
     *
     * Measured on a Tamil + English page, all three configurations recognised
     * the text identically at 95%: tam+eng PSM 1, tam+eng+osd PSM 1, and
     * tam+eng PSM 3. So the warning costs nothing and the LSTM models are kept.
     */
    const worker = await createWorker(langs, 1, {
      // Models are read from disk; without these the worker downloads them on
      // every cold start, which fails on an air-gapped deployment.
      langPath: LANG_PATH,
      cachePath: LANG_PATH,
    });
    /*
     * PSM 1 — Automatic page segmentation with orientation and script
     * detection. Government documents may be slightly rotated or contain
     * multiple columns. PSM 1 handles these much better than the default
     * PSM 3 (fully automatic without OSD).
     *
     * preserve_interword_spaces keeps word boundaries in Tamil script,
     * where word segmentation is different from English.
     */
    try {
      await worker.setParameters({
        tessedit_pageseg_mode: '1',
        preserve_interword_spaces: '1',
      });
    } catch {
      // Older tesseract.js versions may not support setParameters; continue.
    }
    return worker;
  })().catch((e: unknown) => {
    workers.delete(langs);
    throw e;
  });

  workers.set(langs, w);
  return w;
}

export async function terminateWorkers(): Promise<void> {
  for (const [langs, w] of workers) {
    try { (await w).terminate?.(); } catch { /* already gone */ }
    workers.delete(langs);
  }
}

/** Which language models are present on disk. */
export function availableLanguages(): { tamil: boolean; english: boolean } {
  return {
    tamil: existsSync(resolve(LANG_PATH, 'tam.traineddata')),
    english: existsSync(resolve(LANG_PATH, 'eng.traineddata')),
  };
}

/**
 * Report which OCR engines are ready to use.
 *
 * Tesseract status is synchronous (just a file-system check). PaddleOCR
 * status is async because it needs a Python subprocess probe — the result is
 * cached in paddle.ts so subsequent calls are instant.
 */
export async function availableEngines(): Promise<{
  tesseract: { available: boolean; tamil: boolean; english: boolean };
  paddle: { available: boolean; version: string | null };
}> {
  const langs = availableLanguages();
  let paddle = { available: false, version: null as string | null };
  try {
    const { isPaddleAvailable } = await import('./paddle.js');
    paddle = await isPaddleAvailable();
  } catch { /* paddle.ts not importable */ }
  return {
    tesseract: { available: langs.english || langs.tamil, ...langs },
    paddle,
  };
}

/**
 * Resolve the language set to use.
 *
 * Falls back honestly: if the Tamil model is missing the caller is told, rather
 * than silently reading a Tamil page with the English model and returning
 * nonsense at high apparent confidence.
 */
function resolveLangs(requested?: string): { langs: string; warning?: string } {
  const avail = availableLanguages();
  const want = requested || process.env.OCR_LANGS || DEFAULT_LANGS;

  const parts = want.split('+').filter(Boolean);
  const usable = parts.filter((p) =>
    (p === 'tam' && avail.tamil) || (p === 'eng' && avail.english) || (p !== 'tam' && p !== 'eng'));

  if (!usable.length) {
    return {
      langs: avail.english ? 'eng' : 'eng',
      warning: 'No language model was found on disk. Text recognition will be unreliable.',
    };
  }

  if (parts.includes('tam') && !avail.tamil) {
    return {
      langs: usable.join('+'),
      warning:
        'The Tamil language model (tam.traineddata) is not installed, so a Tamil document ' +
        'cannot be read correctly. Install it to enable Tamil recognition.',
    };
  }

  return { langs: usable.join('+') };
}

export async function ocrImage(buf: Buffer, requested?: string): Promise<ExtractResult> {
  const { langs, warning } = resolveLangs(requested);
  const worker = await getWorker(langs);
  const { data } = await worker.recognize(buf);

  /*
   * Strip zero-width joiners before anything else sees the text.
   *
   * Tesseract appends U+200C (ZWNJ) after most Tamil words - 84 of them in one
   * two-page petition. They are invisible on screen, so the text looks perfect,
   * but every downstream regex fails silently: "அனுப்புநர்‌," does not match
   * /அனுப்புநர்/, so the sender block was skipped, the petitioner's name came
   * out as a fragment from the middle of the letter, and the subject line was
   * read as "அனுப்புநர்,".
   *
   * They carry no meaning in this text - Tamil uses them only for rare ligature
   * control, which OCR does not reproduce - so removing them loses nothing and
   * makes the output match what the page actually reads.
   */
  const text = String(data?.text ?? '').replace(/[‌‍]/g, '').trim();
  const confidence = typeof data?.confidence === 'number' ? data.confidence / 100 : undefined;
  const scripts = scriptsIn(text);

  if (!text) {
    return {
      text: null, status: 'FAILED', engine: `tesseract:${langs}`, confidence,
      note: warning
        ?? 'OCR completed but recognised no text. The image may be blank, rotated, or too low in resolution.',
    };
  }

  /*
   * A very low confidence result is worse than none, because an officer may act
   * on it. It is still returned - the officer may recognise the document even
   * where the engine could not - but it is marked plainly.
   */
  const notes: string[] = [];
  if (warning) notes.push(warning);
  if (confidence !== undefined && confidence < 0.55) {
    notes.push(
      `Recognition confidence is low (${Math.round(confidence * 100)}%). The text below may be ` +
      'unreliable - please read the original document.',
    );
  }
  if (scripts.length) {
    notes.push(`Script detected: ${scripts.join(' and ')}.`);
  }

  return {
    text, status: 'COMPLETED', engine: `tesseract:${langs}`,
    confidence, scripts,
    note: notes.length ? notes.join(' ') : undefined,
  };
}

/**
 * Full extraction for a stored document. Called from the background path,
 * never from the request path.
 */
export async function extractDeferred(
  buf: Buffer,
  mime: string,
  opts: { langs?: string } = {},
): Promise<ExtractResult> {
  if (mime === 'application/pdf') {
    // Set when the text layer was read but judged untrustworthy.
    let layerRejected = false;
    /*
     * The rejected layer is KEPT, not thrown away.
     *
     * A mis-mapped font damages only part of the text - measured at 12.4% of
     * words on a real petition - and the page often cannot be rasterised for
     * OCR at all, because the embedded subset has no glyphs node-canvas can
     * draw. Discarding the layer in that case left the officer with nothing,
     * which is worse than text that is mostly right and visibly imperfect.
     */
    let rejectedLayer: { text: string; pages: number } | null = null;
    try {
      const layer = await extractPdfTextLayer(buf);
      layerRejected = !!layer && tamilLooksCorrupt(layer.text);
      if (layer && layerRejected) rejectedLayer = { text: layer.text, pages: layer.pages };
      if (layer && !layerRejected) {
        /*
         * Repair an ACCEPTED layer too, not only a rejected one.
         *
         * tamilLooksCorrupt is a threshold: a file has to be damaged
         * enough to fail it. A PDF with a handful of mis-mapped words sits
         * under that line, is accepted, and used to be returned exactly as
         * extracted - so the officer read "ககலக்டர்" for "கலெக்டர்" with
         * nothing to say the text had been damaged at all. That is the
         * common case, because most producers get most of the page right.
         *
         * Running the repair here is safe for the same reason it is safe
         * on the rejected path: every rule rewrites only a sequence that
         * cannot occur in Tamil, so a clean document passes through
         * unchanged and reports no repairs.
         */
        const fixed = repairTamilText(layer.text);
        return {
          text: fixed.text, status: 'COMPLETED',
          engine: fixed.repaired
            ? `pdfjs (${layer.pages} page${layer.pages === 1 ? '' : 's'}, ${fixed.repairs} repaired)`
            : `pdfjs (${layer.pages} page${layer.pages === 1 ? '' : 's'})`,
          scripts: scriptsIn(fixed.text),
          // Only when something was actually changed; a clean file gets no note.
          ...(fixed.repaired ? {
            note:
              `This PDF stored ${fixed.repairs} Tamil character sequence${fixed.repairs === 1 ? '' : 's'} `
              + 'incorrectly, which were corrected automatically. The rest of the text is as '
              + 'extracted. Please check it against the original before acting on it.',
          } : {}),
        };
      }
      /*
       * A text layer we do not trust.
       *
       * Some producers embed a font whose ToUnicode map is wrong, so the layer
       * yields real Tamil letters in impossible sequences - one file reported a
       * citizen's address as "மகாயம்புெ்தூர்" where the page plainly reads
       * "கோயம்புத்தூர்". Every glyph is a valid character, so nothing throws and
       * nothing looks obviously broken; it simply names the wrong place.
       *
       * Reordering cannot recover it because the CODEPOINTS are wrong, not
       * their order. So the layer is discarded and the page is rasterised and
       * read by OCR instead, which reads the glyphs as drawn. Falling through
       * to the scanned path below does exactly that.
       */
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return {
        text: null, status: 'FAILED', engine: 'pdfjs',
        note: `The PDF could not be parsed: ${msg}. It may be encrypted or damaged. An officer may enter the text manually.`,
      };
    }
    /*
     * No text layer means the PDF is a scan. Render each page to an image and
     * run the same Tamil+English OCR used for uploaded photographs, so a
     * scanned Tamil petition is read rather than rejected.
     */
    /*
     * MUPDF FIRST, then pdf.js.
     *
     * pdf.js cannot draw every embedded font. A real petition embeds a subset
     * of NirmalaUI with no ToUnicode table, and pdf.js rendered every glyph as
     * a tofu box - OCR read ZERO characters from a page that is perfectly
     * legible in a browser. MuPDF renders the same page correctly, and OCR then
     * recovers the document as written: "கைபேசி எண்" and
     * "கோயம்புத்தூர்" instead of the mangled forms the broken text layer
     * yields.
     *
     * pdf.js remains the fallback so a deployment without Python still
     * rasterises scans, exactly as before.
     */
    let images: Buffer[] | null = null;
    const muTemp: string[] = [];
    try {
      const { writeFileSync, mkdtempSync } = await import('node:fs');
      const { join } = await import('node:path');
      const { tmpdir } = await import('node:os');
      const dir = mkdtempSync(join(tmpdir(), 'egov-pdf-'));
      const srcPath = join(dir, 'in.pdf');
      writeFileSync(srcPath, buf);
      muTemp.push(srcPath, dir);

      const rendered = await renderPdfWithMuPdf(srcPath, { dpi: 300, maxPages: 10 });
      if (rendered?.pages.length) {
        const { readFileSync } = await import('node:fs');
        images = rendered.pages.map((f) => readFileSync(f));
        muTemp.push(...rendered.pages);
      }
    } catch {
      images = null;
    }

    if (!images) {
      try {
        images = await rasterisePdf(buf);
      } catch {
        images = null;
      }
    }

    if (!images) {
      return {
        text: null, status: 'FAILED', engine: 'pdfjs',
        note:
          'This PDF contains no text layer, so it is a scanned document. Page rasterisation for ' +
          'OCR requires the @napi-rs/canvas backend, which is not installed. Upload the scan as ' +
          'a JPG or PNG to run OCR, or enter the text manually.',
      };
    }

    /* The rendered pages are read into memory above, so the files can go. */
    const cleanUpRenders = async () => {
      if (!muTemp.length) return;
      try {
        const { rmSync } = await import('node:fs');
        for (const f of muTemp) {
          try { rmSync(f, { force: true, recursive: true }); } catch { /* best effort */ }
        }
      } catch { /* best effort */ }
    };

    const pageTexts: string[] = [];
    const confidences: number[] = [];
    const notes: string[] = [];

    for (let i = 0; i < images.length; i++) {
      try {
        const r = await ocrImage(images[i], opts.langs);
        if (r.text) {
          pageTexts.push(`--- Page ${i + 1} ---\n${r.text}`);
          if (typeof r.confidence === 'number') confidences.push(r.confidence);
        }
      } catch {
        // A page that will not OCR must not lose the pages that will.
      }
    }

    await cleanUpRenders();

    if (!pageTexts.length) {
      /*
       * Distinguish a blank scan from a file we rejected.
       *
       * When the text layer was discarded as untrustworthy AND the page then
       * renders no ink, the cause is the same broken embedded font in both
       * cases - the file cannot be read by any route here. Saying that plainly
       * is more use to an officer than "the scan may be blank", which sends
       * them looking for a problem with their scanner.
       */
      /*
       * OCR found nothing, but we still hold the text layer we rejected.
       *
       * Return it REPAIRED rather than returning nothing. The repair only
       * rewrites sequences that are impossible in Tamil, so it cannot invent
       * words; what it cannot resolve is left visibly damaged, and the note
       * tells the officer to check the document against the original - which
       * the viewer shows on the same screen.
       */
      if (rejectedLayer) {
        const fixed = repairTamilText(rejectedLayer.text);
        return {
          text: fixed.text,
          status: 'COMPLETED',
          engine: `pdfjs (${rejectedLayer.pages} page${rejectedLayer.pages === 1 ? '' : 's'}, repaired)`,
          scripts: scriptsIn(fixed.text),
          note:
            'This PDF embeds a damaged font, so some Tamil characters were stored incorrectly. '
            + `${fixed.repairs} clearly wrong sequence${fixed.repairs === 1 ? ' was' : 's were'} `
            + 'corrected automatically; others could not be resolved and remain as extracted. '
            + 'Please check the text against the original document before acting on it.',
        };
      }

      return {
        text: null, status: 'FAILED', engine: 'pdfjs+tesseract',
        note:
          'The PDF was rendered but OCR recognised no text on any page. The scan may be blank, '
          + 'rotated, or too low in resolution. An officer may enter the text manually.',
      };
    }

    /*
     * OCR output is repaired too.
     *
     * Tesseract makes the same class of Tamil error as a broken embedded
     * font: it reads a left-side vowel sign as a second copy of the
     * consonant beside it, because that is what the two look like at
     * render resolution. Re-running a scanned petition through OCR left
     * 13 impossible sequences standing, which the repair resolves to 0.
     *
     * Safe here for the same reason as the other two paths: the rules only
     * rewrite sequences Tamil cannot produce, so correctly recognised text
     * passes through and reports no repairs.
     */
    const ocrText = pageTexts.join('\n\n');
    const mended = repairTamilText(ocrText);
    const text = mended.text;
    const confidence = confidences.length
      ? confidences.reduce((a, b) => a + b, 0) / confidences.length
      : undefined;
    const scripts = scriptsIn(text);

    if (confidence !== undefined && confidence < 0.55) {
      notes.push(
        `Recognition confidence is low (${Math.round(confidence * 100)}%). The text below may be ` +
        'unreliable - please read the original document.',
      );
    }
    if (mended.repaired) {
      notes.push(
        `${mended.repairs} Tamil character sequence${mended.repairs === 1 ? '' : 's'} were `
        + 'recognised incorrectly and corrected automatically. Please check the text against '
        + 'the original before acting on it.',
      );
    }
    if (scripts.length) notes.push(`Script detected: ${scripts.join(' and ')}.`);
    if (pageTexts.length < images.length) {
      notes.push(`${pageTexts.length} of ${images.length} rendered pages yielded text.`);
    }

    return {
      text, status: 'COMPLETED',
      engine: `pdfjs+tesseract (${pageTexts.length} page${pageTexts.length === 1 ? '' : 's'} scanned)`,
      confidence, scripts,
      note: notes.length ? notes.join(' ') : undefined,
    };
  }

  if (mime === DOCX_MIME || mime === DOC_MIME) {
    return await extractWord(buf, mime);
  }

  if (mime.startsWith('image/')) {
    try {
      return await ocrImage(buf, opts.langs);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return {
        text: null, status: 'FAILED', engine: 'tesseract',
        note: `OCR failed: ${msg}. An officer may enter the document text manually.`,
      };
    }
  }

  return {
    text: null, status: 'FAILED', engine: 'none',
    note: `Text extraction is not supported for ${mime}.`,
  };
}

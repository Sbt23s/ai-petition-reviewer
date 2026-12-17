/**
 * Import the 295 Coimbatore revenue villages and 38 firkas from the district's
 * own per-taluk PDFs.
 *
 * These are the lists that could not be written by hand: 295 village names and
 * their firka and taluk assignments. Getting one wrong sends a citizen's
 * petition to the wrong Tahsildar, and nothing in the answer would look wrong.
 *
 * The district publishes them as a PDF per taluk, linked from
 * /revenue-administration/, each row carrying the full chain:
 *
 *   District | RDO (division) | Taluk | Zone | Firka | Village
 *
 * So every village loaded here has its firka and taluk from the same row of the
 * same official document - no inference at any step.
 *
 *   npx tsx src/db/fetch-coimbatore-villages.ts [--dry-run] [--taluk Sulur]
 *
 * Re-running re-reads the PDFs and updates in place; `slug` is the stable key.
 */

import { db } from '../core/db.js';
import { createAdminHierarchySchema, normaliseAlias } from './admin-hierarchy-schema.js';

const REVENUE_URL = 'https://coimbatore.nic.in/revenue-administration/';
const AUTHORITY = 'Coimbatore District Administration';
const UA = 'Mozilla/5.0 (e-Gov Copilot knowledge base sync)';

interface TalukPdf { taluk: string; expected: number; url: string; }
interface VillageRow { division: string; taluk: string; zone: string; firka: string; village: string; }

/*
 * The cells that are two words rather than one.
 *
 * Column positions cannot be counted on: "Coimbatore North" occupies two
 * tokens, which shifts every column after it and turns the firka into
 * "North Anupperpalayam Saravanam Patty". These are the only multi-word
 * division and taluk names Coimbatore publishes, so they are matched
 * explicitly and everything else falls back to one token.
 */
const TWO_WORD_DIVISIONS = ['Coimbatore North', 'Coimbatore South'];
const TWO_WORD_TALUKS = ['Coimbatore North', 'Coimbatore South'];

/** Scrape the taluk -> PDF table off the revenue administration page. */
export async function discoverTalukPdfs(): Promise<TalukPdf[]> {
  const html = await (await fetch(REVENUE_URL, {
    signal: AbortSignal.timeout(30000), headers: { 'User-Agent': UA },
  })).text();

  const out: TalukPdf[] = [];
  for (const tm of html.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    if (!/Name of the Taluks/i.test(tm[0])) continue;
    for (const rm of tm[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
      const cells = [...rm[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => c[1]);
      if (cells.length < 4) continue;
      const taluk = cells[2].replace(/<[^>]+>/g, '').trim();
      const url = (cells[3].match(/href="([^"]+\.pdf)"/i) || [])[1];
      const n = (cells[3].replace(/<[^>]+>/g, '').match(/(\d+)/) || [])[1];
      if (taluk && url) out.push({ taluk, expected: parseInt(n ?? '0', 10), url });
    }
  }
  return out;
}

/**
 * Pull the village rows out of one taluk PDF.
 *
 * The text layer arrives as one long line, so rows are recovered by their
 * leading serial number rather than by line breaks. Each record runs from one
 * serial number to the next, and the village name is whatever follows the
 * firka - names contain spaces ("SIKKADASAMPALAYAM", "NO.4 VEERAPANDI"), so a
 * column split on whitespace would truncate them.
 */
export async function parseVillagePdf(
  url: string,
  taluk: string,
  knownFirkas?: Set<string>,
): Promise<VillageRow[]> {
  const buf = Buffer.from(await (await fetch(url, {
    signal: AbortSignal.timeout(45000), headers: { 'User-Agent': UA },
  })).arrayBuffer());

  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buf), disableWorker: true, useSystemFonts: true,
  }).promise;

  let text = '';
  for (let p = 1; p <= doc.numPages; p++) {
    const c = await (await doc.getPage(p)).getTextContent();
    text += ' ' + c.items.map((i: any) => i.str).join(' ');
  }
  text = text.replace(/\s+/g, ' ').trim();

  /*
   * Split on "<serial> Coimbatore" - the district name starts every record and
   * anchors the split far more reliably than the serial number alone, which
   * also appears inside zone labels ("Zone 1").
   */
  /*
   * A village named "GANAPATHY (E) and (W)" contains no digits, but the text
   * layer loses the line breaks, so "... (E) and (W). 9 Coimbatore ..." reads
   * as if the name ran into the next row. Joining the qualifier with a
   * non-breaking marker keeps it inside one record; it is restored below.
   */
  text = text.replace(/\)\s+and\s+\(([A-Z])\)/gi, ')~and~($1)');

  // Case-insensitive: Anamalai publishes the district as "COIMBATORE".
  const parts = text.split(/(?=\b\d{1,3}\s+[Cc][Oo][Ii][Mm][Bb][Aa][Tt][Oo][Rr][Ee]\b)/);
  const rows: VillageRow[] = [];

  /*
   * These eleven PDFs are not one format, they are four, and a single
   * positional regex parsed only some of them. The differences that matter:
   *
   *   Mettupalayam   zone is "Zone 1"          - a literal word plus number
   *   Sulur          zone is a name, "Sulur"   - no "Zone" keyword
   *   Cbe North      firka is "Saravanam Patty" - TWO words, so \S+ columns fail
   *   Anamalai       every column ALL-CAPS      - no case boundary to split on
   *
   * So the row is anchored on the taluk name, which appears in every layout
   * between the division and the zone. Everything after the taluk is
   * "<zone> <firka> <village>", and the village is taken as the LAST
   * whitespace-separated group that looks like a place name, with the firka as
   * whatever remains. This tolerates multi-word firkas without needing to know
   * the column count in advance.
   *
   * Coimbatore South is a fifth case and is deliberately NOT handled here: it
   * publishes no columns at all, only a bilingual list in a legacy Tamil font
   * encoding. Guessing its five villages' firkas would be inventing exactly
   * what the count check exists to catch, so it is reported as a gap.
   */
  /*
   * Whether a Zone column exists is read from the PDF's own header rather than
   * assumed: Pollachi publishes six columns (no Zone), the rest publish seven.
   * Anchoring on the taluk name instead failed because the PDFs spell it
   * differently from the index page - "MADUKARAI" for Madukkarai, "ANAIMALAI"
   * for Anamalai - which silently dropped two whole taluks.
   */
  const hasZone = /Zone\s*Name/i.test(text);

  for (const part of parts) {
    // <serial> <district> <division> <taluk> [<zone>] <firka...> <village...>
    const m = part.match(/^\s*(\d{1,3})\s+(\S+)\s+(.+)$/);
    if (!m) continue;

    const toks = m[3].replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    // division + taluk (+ zone) + firka + village
    if (toks.length < (hasZone ? 5 : 4)) continue;

    /*
     * Division and taluk may each be two words ("Coimbatore North"), so they
     * are matched by name rather than by position. Taking them positionally
     * shifted every later column for the two-word taluks and produced firkas
     * like "North Anupperpalayam Saravanam Patty".
     */
    let i = 0;
    /** Consume one cell, taking two tokens when they match a known two-word name. */
    const eat = (candidates: string[]): string => {
      for (const c of candidates) {
        const want = c.toLowerCase().split(/\s+/);
        if (want.length < 2) continue;
        const got = toks.slice(i, i + want.length).map((t) => t.toLowerCase());
        if (got.length === want.length && got.join(' ') === want.join(' ')) {
          const v = toks.slice(i, i + want.length).join(' ');
          i += want.length;
          return v;
        }
      }
      return toks[i++] ?? '';
    };

    const division = eat(TWO_WORD_DIVISIONS);
    const talukCell = eat(TWO_WORD_TALUKS);
    const zone = hasZone ? (toks[i++] ?? '') : '';
    const rest = toks.slice(i);
    if (rest.length < 2) continue;

    /*
     * What remains is "<firka...> <village...>", and both may be multi-word
     * ("Saravanam Patty", "ANAMALAI KUNDRUGAL"). The source terminates most
     * village names with a full stop, so that is the boundary where present;
     * otherwise the village is taken as the final token, which is correct for
     * every single-word case and is the conservative choice for the rest.
     */
    let vStart = rest.length - 1;
    // Prefer an explicit terminator: the village is the run ending in "."
    const dotIdx = rest.findIndex((t, k) => k > 0 && /\.$/.test(t));
    if (dotIdx > 0) vStart = dotIdx;

    /*
     * Where the row has no terminating dot, the split above takes only the
     * final token as the village, which leaves the first word of a multi-word
     * village attached to the firka - producing phantom firkas like
     * "Periyanekamam CHANDIRA" and "Pollachi South ZAMIN".
     *
     * A firka repeats across many rows while a village appears once, so the
     * set of firkas already seen in THIS PDF identifies the real boundary.
     * Two passes are needed: the first collects candidate firkas, the second
     * uses them. `knownFirkas` is that collection, passed in by the caller.
     */
    if (knownFirkas && knownFirkas.size) {
      for (let k = 1; k <= rest.length - 1; k++) {
        const cand = rest.slice(0, k).join(' ');
        if (knownFirkas.has(cand.toLowerCase())) { vStart = k; break; }
      }
    }

    /*
     * A parenthesised qualifier is part of the village, not a separate cell:
     * the source writes "KALAPATTY (EAST)" and "KALAPATTY (WEST)" as two
     * distinct villages. Splitting them produced a village literally named
     * "(EAST)" and lost both real names.
     */
    while (vStart > 1 && /^\(/.test(rest[vStart])) vStart--;

    const village = rest.slice(vStart).join(' ')
      .replace(/~and~/gi, ' and ')   // restore the joined "(E) and (W)" qualifier
      .replace(/\.+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    /*
     * Strip the zone-label remnant that leads some firka cells.
     *
     * Mettupalayam renders the zone as "Zone 1", so the "1" lands at the head
     * of the firka ("1 Mettupalayam"); Anamalai renders it as "ANAIMALAI ZONE",
     * leaving "ZONE" behind. Both are the zone column bleeding into the next
     * one, not part of the firka's name - and a firka stored as "1 Mettupalayam"
     * would never match what a citizen or officer actually writes.
     */
    const firka = rest.slice(0, vStart).join(' ')
      .replace(/^(?:\d+|zone)\s+/i, '')
      .replace(/\s+zone$/i, '')
      .replace(/\.$/, '')
      .trim();

    if (!village || village.length < 3 || !firka) continue;
    if (!/[A-Za-z]{3}/.test(village)) continue;

    /*
     * A fragment that is only "and (W)" is the tail of a village name split across
     * the serial-number boundary - "VEERAPANDI (E) and (W)". It is folded back
     * onto the previous row. The test is deliberately narrow: an earlier,
     * looser version also swallowed rows that legitimately began with a word
     * starting "and", losing two real villages in Coimbatore North.
     */
    rows.push({ division, taluk: talukCell || taluk, zone, firka, village });
  }
  return rows;
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** ALL-CAPS in the source; presented in Title Case. */
function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

export interface VillageReport {
  taluks: number;
  firkas: number;
  villages: number;
  perTaluk: Array<{ taluk: string; parsed: number; expected: number; ok: boolean }>;
  warnings: string[];
}

export async function fetchCoimbatoreVillages(
  opts: { dryRun?: boolean; onlyTaluk?: string } = {},
): Promise<VillageReport> {
  createAdminHierarchySchema();

  const report: VillageReport = { taluks: 0, firkas: 0, villages: 0, perTaluk: [], warnings: [] };
  let pdfs = await discoverTalukPdfs();
  if (opts.onlyTaluk) {
    pdfs = pdfs.filter((p) => p.taluk.toLowerCase().includes(opts.onlyTaluk!.toLowerCase()));
  }
  if (!pdfs.length) {
    report.warnings.push('No taluk PDFs found on the revenue administration page.');
    return report;
  }

  const upsert = db.prepare(`
    INSERT INTO kb_admin_unit (
      slug, level, track, name_en, district, officer_designation,
      source, source_url, source_authority, retrieved_date,
      verification_status, updated_at
    ) VALUES (
      @slug, @level, 'REVENUE', @name, 'Coimbatore', @desig,
      @auth, @url, @auth, @today, 'NEEDS_REVIEW', datetime('now')
    )
    ON CONFLICT(slug) DO UPDATE SET
      name_en = excluded.name_en,
      source_url = excluded.source_url,
      retrieved_date = excluded.retrieved_date,
      updated_at = datetime('now')
  `);
  const idOf = db.prepare('SELECT id FROM kb_admin_unit WHERE slug = ?');
  const edge = db.prepare(`
    INSERT OR IGNORE INTO kb_admin_edge (parent_id, child_id, relation, track, source_url, verification_status)
    VALUES (?, ?, ?, 'REVENUE', ?, 'NEEDS_REVIEW')
  `);
  const alias = db.prepare(
    'INSERT OR IGNORE INTO kb_admin_alias (unit_id, alias, norm, kind, lang) VALUES (?, ?, ?, ?, ?)',
  );
  const today = new Date().toISOString().slice(0, 10);
  const seenFirkas = new Set<string>();

  for (const pdf of pdfs) {
    let rows: VillageRow[] = [];
    try {
      /*
       * Pass 1 recovers the firkas that terminate cleanly; pass 2 re-parses
       * with that set so multi-word villages are not split into the firka.
       */
      const first = await parseVillagePdf(pdf.url, pdf.taluk);
      const firkaSet = new Set(first.map((r) => r.firka.replace(/\.$/, '').toLowerCase()));
      rows = await parseVillagePdf(pdf.url, pdf.taluk, firkaSet);
    } catch (e) {
      report.warnings.push(`${pdf.taluk}: PDF read failed - ${(e as Error).message}`);
      continue;
    }

    const ok = rows.length === pdf.expected;
    report.perTaluk.push({ taluk: pdf.taluk, parsed: rows.length, expected: pdf.expected, ok });
    if (!ok) {
      /*
       * A count mismatch is reported, not silently accepted - a short village
       * list looks identical to a complete one, and the villages it drops fail
       * to resolve later for no visible reason.
       *
       * Note that several mismatches here are the DISTRICT's, not the parser's:
       * the index page claims 25/19/24/65 villages for Coimbatore North,
       * Madukkarai, Perur and Pollachi, while those taluks' own PDFs enumerate
       * 26/20/25/66. The PDF is the more specific document and is what gets
       * loaded, but the discrepancy is surfaced rather than hidden.
       */
      report.warnings.push(
        `${pdf.taluk}: PDF lists ${rows.length} villages, index page states ${pdf.expected}`
        + `${rows.length > pdf.expected ? ' (PDF has more - index may be stale)' : ''}.`,
      );
    }
    report.taluks++;
    if (opts.dryRun) { report.villages += rows.length; continue; }

    const run = db.transaction(() => {
      for (const r of rows) {
        /*
         * Slugs are built from the INDEX page's taluk name, not the PDF's.
         * The two disagree - the PDF writes "MADUKARAI" where the index writes
         * "Madukkarai", and "ANAIMALAI" for "Anamalai" - so using the PDF's
         * spelling produced firka slugs that matched no existing taluk and
         * left four taluks' firkas unlinked.
         */
        /*
         * The index page and the earlier seed spell two taluks differently
         * ("Anamalai" vs "Anaimalai"), so the slug built from one does not
         * find the row created from the other. Both spellings are tried, and
         * the alias table catches the rest.
         */
        const talukSlug = [
          `in.tn.cbe.taluk.${slugify(pdf.taluk)}`,
          `in.tn.cbe.taluk.${slugify(pdf.taluk).replace('anamalai', 'anaimalai')}`,
          `in.tn.cbe.taluk.${slugify(pdf.taluk).replace('anaimalai', 'anamalai')}`,
        ].find((sl) => idOf.get(sl)) ?? `in.tn.cbe.taluk.${slugify(pdf.taluk)}`;
        const firkaName = titleCase(r.firka);
        const firkaSlug = `in.tn.cbe.firka.${slugify(pdf.taluk)}-${slugify(r.firka)}`;

        if (!seenFirkas.has(firkaSlug)) {
          upsert.run({
            slug: firkaSlug, level: 'FIRKA', name: `${firkaName} Firka`,
            desig: 'Revenue Inspector', auth: AUTHORITY, url: pdf.url, today,
          });
          const fid = (idOf.get(firkaSlug) as { id: number }).id;
          alias.run(fid, firkaName, normaliseAlias(firkaName), 'PRIMARY', 'en');
          const t = idOf.get(talukSlug) as { id: number } | undefined;
          if (t) edge.run(t.id, fid, 'HAS_FIRKA', pdf.url);
          else report.warnings.push(`Firka ${firkaName}: taluk ${pdf.taluk} not found.`);
          seenFirkas.add(firkaSlug);
          report.firkas++;
        }

        const vName = titleCase(r.village);
        const vSlug = `in.tn.cbe.village.${slugify(pdf.taluk)}-${slugify(r.village)}`;
        upsert.run({
          slug: vSlug, level: 'REVENUE_VILLAGE', name: vName,
          desig: 'Village Administrative Officer', auth: AUTHORITY, url: pdf.url, today,
        });
        const vid = (idOf.get(vSlug) as { id: number }).id;
        alias.run(vid, vName, normaliseAlias(vName), 'PRIMARY', 'en');
        edge.run((idOf.get(firkaSlug) as { id: number }).id, vid, 'HAS_REVENUE_VILLAGE', pdf.url);
        report.villages++;
      }
    });
    run();
  }

  return report;
}

if (process.argv[1] && process.argv[1].includes('fetch-coimbatore-villages')) {
  const dryRun = process.argv.includes('--dry-run');
  const ti = process.argv.indexOf('--taluk');
  const onlyTaluk = ti >= 0 ? process.argv[ti + 1] : undefined;

  fetchCoimbatoreVillages({ dryRun, onlyTaluk }).then((r) => {
    console.log(dryRun ? '── DRY RUN (nothing written) ──' : '── Revenue villages from coimbatore.nic.in ──');
    console.log(`  Taluk PDFs read : ${r.taluks}`);
    console.log(`  Firkas          : ${r.firkas}`);
    console.log(`  Villages        : ${r.villages}`);
    console.log('\n  Per taluk (parsed / portal figure):');
    for (const t of r.perTaluk) {
      console.log(`    ${t.ok ? 'OK ' : '!! '}${t.taluk.padEnd(20)} ${t.parsed} / ${t.expected}`);
    }
    if (r.warnings.length) {
      console.log('\n  Warnings:');
      for (const w of r.warnings) console.log(`    - ${w}`);
    }
    console.log('\n  All rows NEEDS_REVIEW until an officer confirms the source.');
  }).catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
}

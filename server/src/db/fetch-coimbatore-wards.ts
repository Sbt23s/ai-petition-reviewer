/**
 * Import the 100 Coimbatore Municipal Corporation wards.
 *
 * Source: the CCMC councillor schedule, which is the only official document
 * found that enumerates every ward.
 *
 * WHAT IS DELIBERATELY NOT IMPORTED
 *
 * That PDF is a roster of elected representatives: councillor names, home
 * addresses, personal mobile numbers, personal email addresses and party
 * affiliation, captured in 2022. None of it is loaded.
 *
 *   - It is personal data about private individuals at their home addresses,
 *     and a grievance Copilot has no need to recite a councillor's mobile
 *     number to a citizen.
 *   - It is an elected roster, so it goes stale at every election. A Copilot
 *     confidently naming a councillor who lost their seat is worse than one
 *     that names nobody.
 *
 * What IS taken is the ward's own identity - its number, and the localities
 * named in the address field, which is what lets "I am in Thudiyalur" resolve
 * to a ward. The ward is a permanent administrative unit; who represents it is
 * not, and the two do not belong in the same record.
 *
 *   npx tsx src/db/fetch-coimbatore-wards.ts [--dry-run]
 */

import { db } from '../core/db.js';
import { createAdminHierarchySchema, normaliseAlias } from './admin-hierarchy-schema.js';

const WARD_PDF = 'https://www.ccmc.gov.in/img/upload/CCMC-Councilors%20Details%202022.pdf';
const CCMC_PORTAL = 'https://www.ccmc.gov.in/';
const AUTHORITY = 'Coimbatore City Municipal Corporation';
const UA = 'Mozilla/5.0 (e-Gov Copilot knowledge base sync)';

/*
 * Ward -> zone.
 *
 * The zone ranges are published on the district portal and already seeded as
 * CCMC zone units; this expands them so each ward can be linked to its zone.
 * Ranges rather than a per-ward list because ranges are what the source gives.
 */
const ZONE_RANGES: Array<{ slug: string; wards: number[] }> = [
  { slug: 'north', wards: [...range(1, 15), ...range(25, 32)] },
  { slug: 'west', wards: [...range(16, 24), ...range(33, 37), ...range(71, 75)] },
  { slug: 'central', wards: [...range(38, 49), ...range(58, 61), ...range(67, 70)] },
  { slug: 'east', wards: [...range(50, 57), ...range(62, 66)] },
  { slug: 'south', wards: range(76, 100) },
];

function range(a: number, b: number): number[] {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

function zoneOf(ward: number): string | null {
  return ZONE_RANGES.find((z) => z.wards.includes(ward))?.slug ?? null;
}

export interface WardRow { number: number; localities: string[]; }

/**
 * Extract ward numbers and the localities named against them.
 *
 * Localities come from the councillor's address, which is the only place the
 * document names places at all. They are stored as ALIASES of the ward, not as
 * its name - "Thudiyalur" is where a councillor lives, which is evidence the
 * locality falls in that ward, not proof the ward is called Thudiyalur.
 */
export async function parseWardPdf(): Promise<WardRow[]> {
  const buf = Buffer.from(await (await fetch(WARD_PDF, {
    signal: AbortSignal.timeout(60000), headers: { 'User-Agent': UA },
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
  text = text.replace(/\s+/g, ' ');

  const out = new Map<number, Set<string>>();
  // Each record starts "Ward-NN"; the segment runs to the next one.
  const parts = text.split(/(?=Ward-\d{1,3}\b)/);

  for (const part of parts) {
    const m = part.match(/^Ward-(\d{1,3})\b([\s\S]*)$/);
    if (!m) continue;
    const num = parseInt(m[1], 10);
    if (!num || num > 100) continue;

    /*
     * Take only the address portion, and only its place-like tokens. The
     * segment also holds a name, a mobile number, an email and a party; none
     * of those are wanted, and stopping at the first digit-run drops the
     * contact details before they are ever parsed.
     */
    const seg = m[2].split(/\b\d{10}\b|\bNil\b|@/)[0] ?? '';
    const locs = new Set<string>();
    for (const piece of seg.split(/[,.]/)) {
      const s = piece.replace(/\b\d+\/?\d*\b/g, ' ')          // door numbers
        .replace(/\b(Coimbatore|PO|Post|Road|Street|Nagar|Colony|Layout|Garden)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      // A locality is a single capitalised word of reasonable length.
      if (/^[A-Z][A-Za-z]{4,24}$/.test(s)) locs.add(s);
    }
    if (!out.has(num)) out.set(num, new Set());
    for (const l of locs) out.get(num)!.add(l);
  }

  return [...out.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([number, s]) => ({ number, localities: [...s] }));
}

export interface WardReport {
  wards: number;
  linkedToZone: number;
  localities: number;
  warnings: string[];
}

export async function fetchCoimbatoreWards(dryRun = false): Promise<WardReport> {
  createAdminHierarchySchema();
  const report: WardReport = { wards: 0, linkedToZone: 0, localities: 0, warnings: [] };

  const rows = await parseWardPdf();
  report.wards = rows.length;
  report.localities = rows.reduce((n, r) => n + r.localities.length, 0);

  if (rows.length !== 100) {
    report.warnings.push(`Parsed ${rows.length} wards; CCMC has 100.`);
  }
  if (dryRun) return report;

  const upsert = db.prepare(`
    INSERT INTO kb_admin_unit (
      slug, level, track, name_en, district, officer_designation,
      source, source_url, source_authority, retrieved_date,
      notes, verification_status, updated_at
    ) VALUES (
      @slug, 'WARD', 'URBAN', @name, 'Coimbatore', 'Ward Councillor / Zonal Officer',
      @auth, @url, @auth, @today,
      @notes, 'NEEDS_REVIEW', datetime('now')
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
    VALUES (?, ?, ?, 'URBAN', ?, 'NEEDS_REVIEW')
  `);
  const alias = db.prepare(
    'INSERT OR IGNORE INTO kb_admin_alias (unit_id, alias, norm, kind, lang) VALUES (?, ?, ?, ?, ?)',
  );
  const today = new Date().toISOString().slice(0, 10);

  const run = db.transaction(() => {
    for (const w of rows) {
      const slug = `in.tn.cbe.ulb.ccmc.ward.${String(w.number).padStart(3, '0')}`;
      upsert.run({
        slug, name: `CCMC Ward ${w.number}`, auth: AUTHORITY, url: WARD_PDF, today,
        notes: w.localities.length
          ? `Localities (from the councillor schedule's address field, indicative): ${w.localities.join(', ')}`
          : null,
      });
      const id = (idOf.get(slug) as { id: number }).id;

      alias.run(id, `Ward ${w.number}`, normaliseAlias(`ward ${w.number}`), 'PRIMARY', 'en');
      alias.run(id, `CCMC Ward ${w.number}`, normaliseAlias(`ccmc ward ${w.number}`), 'ALIAS', 'en');
      /*
       * Localities are aliases, so "I am in Ganapathy" can reach the ward,
       * but they are NOT the ward's name - one councillor's address is weak
       * evidence and several wards may share a locality.
       */
      for (const l of w.localities) {
        alias.run(id, l, normaliseAlias(l), 'LOCALITY', 'en');
      }

      const z = zoneOf(w.number);
      const parent = z
        ? idOf.get(`in.tn.cbe.ulb.ccmc.zone.${z}`) as { id: number } | undefined
        : undefined;
      if (parent) {
        edge.run(parent.id, id, 'HAS_WARD', WARD_PDF);
        report.linkedToZone++;
      } else {
        const c = idOf.get('in.tn.cbe.ulb.ccmc') as { id: number } | undefined;
        if (c) edge.run(c.id, id, 'HAS_WARD', WARD_PDF);
        report.warnings.push(`Ward ${w.number}: no zone range matched; linked to CCMC directly.`);
      }
    }
  });
  run();

  return report;
}

if (process.argv[1] && process.argv[1].includes('fetch-coimbatore-wards')) {
  const dry = process.argv.includes('--dry-run');
  fetchCoimbatoreWards(dry).then((r) => {
    console.log(dry ? '── DRY RUN (nothing written) ──' : '── CCMC wards ──');
    console.log(`  Wards          : ${r.wards}`);
    console.log(`  Linked to zone : ${r.linkedToZone}`);
    console.log(`  Localities     : ${r.localities} (stored as aliases, indicative only)`);
    console.log('\n  Councillor names, home addresses, mobile numbers, emails and party');
    console.log('  affiliation are present in the source and are NOT imported.');
    if (r.warnings.length) {
      console.log('\n  Warnings:');
      for (const w of r.warnings.slice(0, 10)) console.log(`    - ${w}`);
    }
  }).catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
}

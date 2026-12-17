/**
 * Load administrative units from an official export.
 *
 * This is the path by which the ~400 revenue villages, ~230 village
 * panchayats and 100 corporation wards enter the system. They are deliberately
 * not hard-coded anywhere: a village-to-taluk mapping written from memory is
 * indistinguishable from a correct one until a petition goes to the wrong
 * office, so the only acceptable source is a file an officer downloaded from
 * LGD, TNRD or the district portal.
 *
 * USAGE
 *
 *   npx tsx src/db/ingest-admin-hierarchy.ts <file.json|file.csv> [--verified]
 *
 * --verified marks the loaded rows VERIFIED. It is opt-in and requires every
 * row to carry a source_url, because a verification flag that anyone can set
 * without a source is what produced the existing Act table's 288-verified /
 * 2-sourced discrepancy.
 *
 * INPUT SHAPE (JSON array, or CSV with these column headers)
 *
 *   slug          required, stable key e.g. tn.cbe.village.somanur
 *   level         required, one of the AdminLevel values
 *   track         REVENUE | DEVELOPMENT | URBAN | GENERAL
 *   name_en       required
 *   name_ta       optional
 *   parent_slug   optional, must already exist
 *   relation      optional, e.g. HAS_REVENUE_VILLAGE
 *   lgd_code      optional - NEVER fill this in by hand
 *   source_url    required for --verified
 *   aliases       optional, "a|b|c" in CSV or an array in JSON
 *
 * Rows that fail validation are reported and skipped; the rest still load.
 * A partial, honest load beats an all-or-nothing failure on one bad row.
 */

import { readFileSync } from 'node:fs';
import { db } from '../core/db.js';
import { createAdminHierarchySchema, normaliseAlias } from './admin-hierarchy-schema.js';

const VALID_LEVELS = new Set([
  'COUNTRY', 'STATE', 'DISTRICT',
  'REVENUE_DIVISION', 'TALUK', 'FIRKA', 'REVENUE_VILLAGE',
  'DEVELOPMENT_BLOCK', 'PANCHAYAT_UNION', 'VILLAGE_PANCHAYAT', 'HABITATION',
  'CORPORATION', 'MUNICIPALITY', 'TOWN_PANCHAYAT', 'ZONE', 'WARD',
]);
const VALID_TRACKS = new Set(['REVENUE', 'DEVELOPMENT', 'URBAN', 'GENERAL']);

interface Row {
  slug?: string;
  level?: string;
  track?: string;
  name_en?: string;
  name_ta?: string;
  parent_slug?: string;
  relation?: string;
  lgd_code?: string;
  office_name?: string;
  officer_designation?: string;
  address?: string;
  phone?: string;
  email?: string;
  source?: string;
  source_url?: string;
  source_authority?: string;
  aliases?: string | string[];
  [k: string]: unknown;
}

/** Minimal CSV reader: quoted fields, embedded commas, doubled quotes. */
function parseCsv(text: string): Row[] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === ',') { row.push(field); field = ''; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    if (c === '\r') continue;
    field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }

  const [header, ...body] = rows.filter((r) => r.some((c) => c.trim()));
  if (!header) return [];
  const keys = header.map((h) => h.trim());
  return body.map((r) => {
    const o: Row = {};
    keys.forEach((k, i) => { o[k] = (r[i] ?? '').trim(); });
    return o;
  });
}

export interface IngestReport {
  read: number;
  inserted: number;
  updated: number;
  skipped: number;
  edges: number;
  aliases: number;
  errors: Array<{ row: number; slug: string; reason: string }>;
}

/**
 * Load rows that are already parsed.
 *
 * Split out from the file-reading wrapper so the HTTP import route and the CLI
 * run the SAME validation and the same insert path. A second implementation
 * behind an API would drift from this one, and the divergence would show up as
 * rows that load from a file but are rejected over HTTP, or worse, the reverse.
 */
export function ingestAdminHierarchyRows(rows: Row[], markVerified = false): IngestReport {
  createAdminHierarchySchema();

  const report: IngestReport = {
    read: rows.length, inserted: 0, updated: 0, skipped: 0,
    edges: 0, aliases: 0, errors: [],
  };

  const exists = db.prepare('SELECT id FROM kb_admin_unit WHERE slug = ?');
  const insert = db.prepare(`
    INSERT INTO kb_admin_unit (
      slug, level, track, name_en, name_ta, district, lgd_code,
      office_name, officer_designation, address, phone, email,
      source, source_url, source_authority, retrieved_date, last_verified,
      verification_status, updated_at
    ) VALUES (
      @slug, @level, @track, @name_en, @name_ta, @district, @lgd_code,
      @office_name, @officer_designation, @address, @phone, @email,
      @source, @source_url, @source_authority, @today, @last_verified,
      @status, datetime('now')
    )
    ON CONFLICT(slug) DO UPDATE SET
      level = excluded.level,
      track = excluded.track,
      name_en = excluded.name_en,
      name_ta = COALESCE(excluded.name_ta, kb_admin_unit.name_ta),
      lgd_code = COALESCE(excluded.lgd_code, kb_admin_unit.lgd_code),
      office_name = COALESCE(excluded.office_name, kb_admin_unit.office_name),
      officer_designation = COALESCE(excluded.officer_designation, kb_admin_unit.officer_designation),
      address = COALESCE(excluded.address, kb_admin_unit.address),
      phone = COALESCE(excluded.phone, kb_admin_unit.phone),
      email = COALESCE(excluded.email, kb_admin_unit.email),
      source_url = COALESCE(excluded.source_url, kb_admin_unit.source_url),
      source_authority = COALESCE(excluded.source_authority, kb_admin_unit.source_authority),
      last_verified = COALESCE(excluded.last_verified, kb_admin_unit.last_verified),
      verification_status = excluded.verification_status,
      updated_at = datetime('now')
  `);
  const insertEdge = db.prepare(`
    INSERT OR IGNORE INTO kb_admin_edge (parent_id, child_id, relation, track, source_url, verification_status)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insertAlias = db.prepare(`
    INSERT OR IGNORE INTO kb_admin_alias (unit_id, alias, norm, kind, lang) VALUES (?, ?, ?, ?, ?)
  `);

  const today = new Date().toISOString().slice(0, 10);

  const run = db.transaction(() => {
    rows.forEach((r, i) => {
      const slug = String(r.slug ?? '').trim();
      const level = String(r.level ?? '').trim().toUpperCase();
      const name = String(r.name_en ?? '').trim();

      const fail = (reason: string) => {
        report.errors.push({ row: i + 1, slug: slug || '(no slug)', reason });
        report.skipped++;
      };

      if (!slug) return fail('missing slug');
      if (!VALID_LEVELS.has(level)) return fail(`invalid level "${level}"`);
      if (!name) return fail('missing name_en');

      const track = String(r.track ?? 'GENERAL').trim().toUpperCase();
      if (!VALID_TRACKS.has(track)) return fail(`invalid track "${track}"`);

      const sourceUrl = String(r.source_url ?? '').trim() || null;
      if (markVerified && !sourceUrl) {
        return fail('--verified requires a source_url on every row');
      }

      const had = exists.get(slug);
      insert.run({
        slug, level, track, name_en: name,
        name_ta: String(r.name_ta ?? '').trim() || null,
        district: 'Coimbatore',
        lgd_code: String(r.lgd_code ?? '').trim() || null,
        office_name: String(r.office_name ?? '').trim() || null,
        officer_designation: String(r.officer_designation ?? '').trim() || null,
        address: String(r.address ?? '').trim() || null,
        phone: String(r.phone ?? '').trim() || null,
        email: String(r.email ?? '').trim() || null,
        source: String(r.source ?? '').trim() || null,
        source_url: sourceUrl,
        source_authority: String(r.source_authority ?? '').trim() || null,
        today,
        last_verified: markVerified ? today : null,
        status: markVerified ? 'VERIFIED' : 'NEEDS_REVIEW',
      });
      had ? report.updated++ : report.inserted++;

      const self = exists.get(slug) as { id: number };

      const parentSlug = String(r.parent_slug ?? '').trim();
      if (parentSlug) {
        const parent = exists.get(parentSlug) as { id: number } | undefined;
        if (!parent) {
          report.errors.push({
            row: i + 1, slug,
            reason: `parent_slug "${parentSlug}" not found - unit loaded without a parent link`,
          });
        } else {
          const rel = String(r.relation ?? '').trim() || `HAS_${level}`;
          report.edges += insertEdge.run(
            parent.id, self.id, rel, track, sourceUrl,
            markVerified ? 'VERIFIED' : 'NEEDS_REVIEW',
          ).changes;
        }
      }

      const aliasList = Array.isArray(r.aliases)
        ? r.aliases
        : String(r.aliases ?? '').split('|');
      for (const a of [name, r.name_ta, ...aliasList]) {
        const s = String(a ?? '').trim();
        if (!s) continue;
        const n = normaliseAlias(s);
        if (!n) continue;
        report.aliases += insertAlias.run(
          self.id, s, n, s === name ? 'PRIMARY' : 'ALIAS',
          /[஀-௿]/.test(s) ? 'ta' : 'en',
        ).changes;
      }
    });
  });

  run();
  return report;
}

/** Read a CSV or JSON file and load it. Thin wrapper over the row loader. */
export function ingestAdminHierarchy(path: string, markVerified = false): IngestReport {
  const raw = readFileSync(path, 'utf8');
  const rows: Row[] = path.toLowerCase().endsWith('.csv')
    ? parseCsv(raw)
    : JSON.parse(raw);
  return ingestAdminHierarchyRows(rows, markVerified);
}

if (process.argv[1] && process.argv[1].includes('ingest-admin-hierarchy')) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: tsx src/db/ingest-admin-hierarchy.ts <file.json|file.csv> [--verified]');
    process.exit(1);
  }
  const verified = process.argv.includes('--verified');
  const r = ingestAdminHierarchy(file, verified);
  console.log(`Read ${r.read} rows: ${r.inserted} inserted, ${r.updated} updated, ${r.skipped} skipped.`);
  console.log(`Edges: +${r.edges}   Aliases: +${r.aliases}`);
  console.log(`Marked: ${verified ? 'VERIFIED' : 'NEEDS_REVIEW'}`);
  if (r.errors.length) {
    console.log(`\n${r.errors.length} problem(s):`);
    for (const e of r.errors.slice(0, 30)) console.log(`  row ${e.row} [${e.slug}]: ${e.reason}`);
    if (r.errors.length > 30) console.log(`  ... ${r.errors.length - 30} more`);
  }
}

/**
 * Pull the Coimbatore administrative hierarchy from the district's own portal.
 *
 * Earlier versions of this knowledge base hard-coded what "looked right" and
 * got it wrong twice - a single Coimbatore revenue division where there are
 * three, and taluk-to-division links that were guessed. Both were only caught
 * by comparing against published counts.
 *
 * So this reads the published tables instead of anyone's memory. Every unit it
 * writes carries the page it came from, and re-running it re-verifies the whole
 * set against the live source rather than trusting what is already stored.
 *
 *   npx tsx src/db/fetch-coimbatore-official.ts [--dry-run]
 *
 * Source pages:
 *   /revenue-administration/  divisions, taluks, firka + village counts
 *   /local-bodies/            corporation, municipalities, unions, town panchayats
 *
 * WHAT IT STILL CANNOT GET
 *
 * The 295 revenue villages are published as per-taluk PDFs, and the 227 village
 * panchayats and ~100 wards are not on these pages at all. Those remain a
 * genuine gap - see ADMIN-HIERARCHY.md.
 */

import { db } from '../core/db.js';
import { createAdminHierarchySchema, normaliseAlias } from './admin-hierarchy-schema.js';

const PORTAL = 'https://coimbatore.nic.in';
const REVENUE_URL = `${PORTAL}/revenue-administration/`;
const LOCAL_BODIES_URL = `${PORTAL}/local-bodies/`;
const AUTHORITY = 'Coimbatore District Administration';

/** Parse every <table> into rows of trimmed cell text. */
function parseTables(html: string): string[][][] {
  const out: string[][][] = [];
  for (const tm of html.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const rows: string[][] = [];
    for (const rm of tm[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
      const cells = [...rm[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) =>
        c[1]
          .replace(/<[^>]+>/g, ' ')
          .replace(/&#8211;/g, '-')
          .replace(/&amp;/g, '&')
          .replace(/&nbsp;/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      );
      if (cells.length) rows.push(cells);
    }
    if (rows.length) out.push(rows);
  }
  return out;
}

async function getTables(url: string): Promise<string[][][]> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(30000),
    headers: { 'User-Agent': 'Mozilla/5.0 (e-Gov Copilot knowledge base sync)' },
  });
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return parseTables(await res.text());
}

/** Find the table whose header row contains all the given fragments. */
function findTable(tables: string[][][], ...needles: string[]): string[][] | null {
  for (const t of tables) {
    const head = (t[0] ?? []).join(' | ').toLowerCase();
    if (needles.every((n) => head.includes(n.toLowerCase()))) return t;
  }
  return null;
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Title Case for the ALL-CAPS town panchayat names the portal publishes. */
function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\bNo\.(\d)/i, 'No.$1');
}

export interface FetchReport {
  divisions: number;
  taluks: number;
  talukLinks: number;
  municipalities: number;
  panchayatUnions: number;
  townPanchayats: number;
  counts: Record<string, number>;
  warnings: string[];
}

export async function fetchCoimbatoreOfficial(dryRun = false): Promise<FetchReport> {
  createAdminHierarchySchema();

  const report: FetchReport = {
    divisions: 0, taluks: 0, talukLinks: 0,
    municipalities: 0, panchayatUnions: 0, townPanchayats: 0,
    counts: {}, warnings: [],
  };

  const revTables = await getTables(REVENUE_URL);
  const lbTables = await getTables(LOCAL_BODIES_URL);

  // ── Published totals, used to check our own work ─────────────────────────
  const totalsTable = findTable(revTables, 's.no', 'name', 'total');
  if (totalsTable) {
    for (const row of totalsTable.slice(1)) {
      if (row.length >= 3) {
        const n = parseInt(row[2].replace(/\D/g, ''), 10);
        if (!Number.isNaN(n)) report.counts[row[1]] = n;
      }
    }
  }

  /*
   * Division -> taluk.
   *
   * The portal renders this with rowspan: the first taluk of a division shares
   * its row with the division name, and subsequent taluks are one-cell rows.
   * So a single-cell row belongs to whichever division was last seen.
   */
  const mapTable = findTable(revTables, 'division name', 'taluk name');
  const divisionOf = new Map<string, string>();
  const divisions = new Set<string>();

  if (!mapTable) {
    report.warnings.push('Division-to-taluk table not found - taluk links skipped.');
  } else {
    let current = '';
    for (const row of mapTable.slice(1)) {
      let taluk: string;
      if (row.length >= 3) { current = row[1].trim(); taluk = row[2]; }
      else if (row.length === 1 && current) { taluk = row[0]; }
      else continue;

      const name = taluk.replace(/^\s*\d+\.\s*/, '').trim();
      if (!name || !current) continue;
      divisions.add(current);
      divisionOf.set(name, current);
    }
  }

  const upsert = db.prepare(`
    INSERT INTO kb_admin_unit (
      slug, level, track, name_en, district, officer_designation,
      source, source_url, source_authority, retrieved_date,
      verification_status, updated_at
    ) VALUES (
      @slug, @level, @track, @name, 'Coimbatore', @desig,
      @src, @url, @auth, @today, 'NEEDS_REVIEW', datetime('now')
    )
    ON CONFLICT(slug) DO UPDATE SET
      level = excluded.level,
      track = excluded.track,
      name_en = excluded.name_en,
      officer_designation = COALESCE(kb_admin_unit.officer_designation, excluded.officer_designation),
      source_url = excluded.source_url,
      source_authority = excluded.source_authority,
      retrieved_date = excluded.retrieved_date,
      updated_at = datetime('now')
  `);
  const idOf = db.prepare('SELECT id FROM kb_admin_unit WHERE slug = ?');
  const edge = db.prepare(`
    INSERT OR IGNORE INTO kb_admin_edge (parent_id, child_id, relation, track, source_url, verification_status)
    VALUES (?, ?, ?, ?, ?, 'NEEDS_REVIEW')
  `);
  const alias = db.prepare(
    'INSERT OR IGNORE INTO kb_admin_alias (unit_id, alias, norm, kind, lang) VALUES (?, ?, ?, ?, ?)',
  );
  const today = new Date().toISOString().slice(0, 10);

  const put = (slug: string, level: string, track: string, name: string, desig: string, url: string) => {
    upsert.run({ slug, level, track, name, desig, src: AUTHORITY, url, auth: AUTHORITY, today });
    const id = (idOf.get(slug) as { id: number }).id;
    alias.run(id, name, normaliseAlias(name), 'PRIMARY', 'en');
    return id;
  };

  const link = (parentSlug: string, childId: number, relation: string, track: string, url: string) => {
    const p = idOf.get(parentSlug) as { id: number } | undefined;
    if (!p) return 0;
    return edge.run(p.id, childId, relation, track, url).changes;
  };

  if (dryRun) {
    report.divisions = divisions.size;
    report.taluks = divisionOf.size;
    const muni = findTable(lbTables, 'name of the municipality');
    const union = findTable(lbTables, 'name of the panchayat union');
    const tp = findTable(lbTables, 'name of the town panchayat');
    report.municipalities = muni ? muni.length - 1 : 0;
    report.panchayatUnions = union ? union.length - 1 : 0;
    report.townPanchayats = tp ? tp.length - 1 : 0;
    return report;
  }

  const run = db.transaction(() => {
    // Divisions, then taluks under them.
    for (const d of divisions) {
      const slug = `in.tn.cbe.div.${slugify(d)}`;
      put(slug, 'REVENUE_DIVISION', 'REVENUE', `${d} Revenue Division`,
        'Revenue Divisional Officer (Sub Collector)', REVENUE_URL);
      link('in.tn.cbe', (idOf.get(slug) as any).id, 'HAS_REVENUE_DIVISION', 'REVENUE', REVENUE_URL);
      report.divisions++;
    }

    for (const [taluk, div] of divisionOf) {
      const slug = `in.tn.cbe.taluk.${slugify(taluk)}`;
      const id = put(slug, 'TALUK', 'REVENUE', taluk, 'Tahsildar', REVENUE_URL);
      report.taluks++;
      /*
       * The division link now comes from the source. Any earlier edge that
       * attached this taluk straight to the district was a placeholder for
       * exactly this unknown, so it is removed rather than left alongside -
       * two parents would make the chain ambiguous.
       */
      db.prepare(`
        DELETE FROM kb_admin_edge
        WHERE child_id = ? AND relation = 'HAS_TALUK_DIVISION_UNCONFIRMED'
      `).run(id);
      report.talukLinks += link(`in.tn.cbe.div.${slugify(div)}`, id, 'HAS_TALUK', 'REVENUE', REVENUE_URL);
    }

    const muni = findTable(lbTables, 'name of the municipality');
    if (muni) {
      for (const row of muni.slice(1)) {
        const name = (row[1] ?? '').trim();
        if (!name) continue;
        const slug = `in.tn.cbe.ulb.muni.${slugify(name)}`;
        const id = put(slug, 'MUNICIPALITY', 'URBAN', `${name} Municipality`,
          'Municipal Commissioner', LOCAL_BODIES_URL);
        alias.run(id, name, normaliseAlias(name), 'ALIAS', 'en');
        link('in.tn.cbe', id, 'HAS_ULB', 'URBAN', LOCAL_BODIES_URL);
        report.municipalities++;
      }
    } else report.warnings.push('Municipality table not found.');

    const union = findTable(lbTables, 'name of the panchayat union');
    if (union) {
      for (const row of union.slice(1)) {
        const name = (row[1] ?? '').trim();
        if (!name) continue;
        const slug = `in.tn.cbe.union.${slugify(name)}`;
        const id = put(slug, 'PANCHAYAT_UNION', 'DEVELOPMENT', `${name} Panchayat Union`,
          'Block Development Officer', LOCAL_BODIES_URL);
        alias.run(id, name, normaliseAlias(name), 'ALIAS', 'en');
        link('in.tn.cbe', id, 'HAS_PANCHAYAT_UNION', 'DEVELOPMENT', LOCAL_BODIES_URL);
        report.panchayatUnions++;
      }
    } else report.warnings.push('Panchayat union table not found.');

    const tp = findTable(lbTables, 'name of the town panchayat');
    if (tp) {
      for (const row of tp.slice(1)) {
        const raw = (row[1] ?? '').trim();
        if (!raw) continue;
        const name = titleCase(raw);
        const slug = `in.tn.cbe.ulb.tp.${slugify(name)}`;
        const id = put(slug, 'TOWN_PANCHAYAT', 'URBAN', `${name} Town Panchayat`,
          'Executive Officer', LOCAL_BODIES_URL);
        alias.run(id, name, normaliseAlias(name), 'ALIAS', 'en');
        link('in.tn.cbe', id, 'HAS_ULB', 'URBAN', LOCAL_BODIES_URL);
        report.townPanchayats++;
      }
    } else report.warnings.push('Town panchayat table not found.');
  });

  run();

  // Cross-check against the portal's own totals.
  const check = (label: string, got: number, key: string) => {
    const want = report.counts[key];
    if (want !== undefined && want !== got) {
      report.warnings.push(`${label}: loaded ${got}, portal states ${want}.`);
    }
  };
  check('Revenue divisions', report.divisions, 'Revenue Divisions');
  check('Revenue taluks', report.taluks, 'Revenue Taluks');

  return report;
}

if (process.argv[1] && process.argv[1].includes('fetch-coimbatore-official')) {
  const dry = process.argv.includes('--dry-run');
  fetchCoimbatoreOfficial(dry).then((r) => {
    console.log(dry ? '── DRY RUN (nothing written) ──' : '── Fetched from coimbatore.nic.in ──');
    console.log(`  Revenue divisions : ${r.divisions}`);
    console.log(`  Taluks            : ${r.taluks} (${r.talukLinks} newly linked to a division)`);
    console.log(`  Municipalities    : ${r.municipalities}`);
    console.log(`  Panchayat unions  : ${r.panchayatUnions}`);
    console.log(`  Town panchayats   : ${r.townPanchayats}`);
    if (Object.keys(r.counts).length) {
      console.log('\n  Portal-published totals:');
      for (const [k, v] of Object.entries(r.counts)) console.log(`    ${k}: ${v}`);
    }
    if (r.warnings.length) {
      console.log('\n  Warnings:');
      for (const w of r.warnings) console.log(`    - ${w}`);
    }
    console.log('\n  All rows NEEDS_REVIEW until an officer confirms the source.');
  }).catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
}

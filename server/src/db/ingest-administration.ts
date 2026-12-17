/**
 * Ingest the Phase-2 Coimbatore administration dataset.
 *
 * WHAT IS TAKEN, AND WHAT IS NOT
 *
 * The dataset ships 125 RAG chunks across 21 entity types, but the taluk,
 * block, town-panchayat, municipality and revenue-village chunks describe the
 * same units already held as 515 rows in `kb_admin_unit` - loaded from the
 * district's own pages, with parent edges and Tamil/Tanglish aliases. Copying
 * them into `kb_act` as prose would give the Copilot two sources for one fact
 * and no way to tell which is current.
 *
 * So the hierarchy chunks are skipped and the chunks that add something are
 * taken: officers, contacts, departments, grievance routing, elections,
 * tenders and notices.
 *
 * OFFICER RECORDS
 *
 * This is the first data in the knowledge base that names serving officials.
 * The project's rule is that the Copilot never invents an officer - it is not
 * that officials may never be named. These come from the district portal, and
 * the Collector's name was checked against coimbatore.nic.in before loading.
 *
 * What makes them safe to store is the `as_of` date carried in every officer
 * record's text. Postings change, and an officer named without a date reads as
 * a current fact forever. With the date, a reader can see the claim's age and
 * the model is told to say so.
 *
 *   npx tsx src/db/ingest-administration.ts --dir "<folder>" --check
 *   npx tsx src/db/ingest-administration.ts --dir "<folder>"
 *   npx tsx src/db/ingest-administration.ts --dir "<folder>" --live
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from '../core/db.js';

const LIVE_URL = 'https://egov-copilot-reviewer.pixoustech.app';
const PORTAL = 'https://coimbatore.nic.in/';

interface RagChunk {
  id: string;
  title: string;
  entity_type: string;
  content: unknown;
}

/*
 * Entity types already covered by kb_admin_unit, with parent edges and
 * aliases. Re-importing them as prose would duplicate the fact and leave two
 * answers competing.
 */
const SKIP_TYPES = new Set([
  'taluk', 'revenue_division', 'firka', 'revenue_village', 'revenue_zone',
  'development_block', 'village_panchayat', 'municipality', 'town_panchayat',
  'corporation', 'ward',
]);

/** Types whose text names a serving official and therefore needs a date. */
const DATED_TYPES = new Set(['officer', 'contact', 'collectorate']);

function parseArgs() {
  const a = process.argv;
  const get = (f: string, d = '') => { const i = a.indexOf(f); return i >= 0 && a[i + 1] ? a[i + 1] : d; };
  return {
    dir: get('--dir'),
    check: a.includes('--check'),
    live: a.includes('--live'),
    url: get('--url', LIVE_URL).replace(/\/+$/, ''),
    user: get('--user', 'Grievance Officer'),
    pass: get('--pass', 'Officer@123'),
  };
}

/*
 * Words that identify nothing on their own. A keyword is one token among many,
 * and the retrieval weights title tokens heavily, so a bare "office" or
 * "district" pulls unrelated chunks into every administrative question.
 */
const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'district', 'office', 'officer',
  'department', 'coimbatore', 'government', 'tamil', 'nadu', 'official',
  'administration', 'details', 'list', 'page',
]);

/**
 * Build retrieval cues for a chunk.
 *
 * Tamil and Tanglish forms are attached for the handful of role words citizens
 * actually use. They are not machine-transliterated: a wrong transliteration
 * attaches a keyword nobody types, which is dead weight, or worse one that
 * collides with a different office.
 */
const ROLE_ALIASES: Record<string, string[]> = {
  collector: ['ஆட்சியர்', 'மாவட்ட ஆட்சியர்', 'collector', 'aatchiyar', 'district collector'],
  police: ['காவல்', 'போலீஸ்', 'police', 'kaval'],
  commissioner: ['ஆணையாளர்', 'commissioner', 'aanaiyalar'],
  superintendent: ['கண்காணிப்பாளர்', 'superintendent', 'sp'],
  corporation: ['மாநகராட்சி', 'corporation', 'maanagaraatchi'],
  revenue: ['வருவாய்', 'revenue', 'varuvaai'],
  election: ['தேர்தல்', 'election', 'therthal'],
  tender: ['டெண்டர்', 'tender'],
  grievance: ['குறைதீர்', 'grievance', 'kuraitheer', 'petition', 'மனு'],
  contact: ['தொடர்பு', 'contact', 'phone', 'தொலைபேசி'],
};

function keywordsFor(c: RagChunk): string {
  const out = new Set<string>();
  const add = (s: string) => { const t = s.trim().toLowerCase(); if (t.length > 2) out.add(t); };

  add(c.title);
  add('coimbatore');
  add(c.entity_type.replace(/_/g, ' '));

  const words = `${c.title} ${flatten(c.content)}`.toLowerCase()
    .replace(/[()–\-/,.|]/g, ' ').split(/\s+/).filter(Boolean);

  // Distinctive single words from the TITLE only - content words are too many
  // and mostly generic.
  for (const w of c.title.toLowerCase().replace(/[()–\-/,.]/g, ' ').split(/\s+/)) {
    if (w.length > 3 && !STOP.has(w)) add(w);
  }

  // Role aliases, matched against the whole chunk.
  for (const [role, aliases] of Object.entries(ROLE_ALIASES)) {
    if (words.includes(role)) for (const al of aliases) add(al);
  }

  return [...out].join(', ');
}

/**
 * Some chunks carry `content` as a nested object rather than a sentence.
 *
 * Stored raw it binds nothing and reads as JSON in an answer, so it is
 * flattened to "key: value" lines. Flattening rather than JSON.stringify
 * because the retrieval tokenises the text - braces and quotes are noise that
 * matches no question.
 */
function flatten(v: unknown, depth = 0): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map((x) => flatten(x, depth + 1)).filter(Boolean).join('; ');
  if (depth > 3) return '';
  return Object.entries(v as Record<string, unknown>)
    .map(([k, val]) => {
      const f = flatten(val, depth + 1);
      return f ? `${k.replace(/_/g, ' ')}: ${f}` : '';
    })
    .filter(Boolean).join('. ');
}

function toRow(c: RagChunk, asOf: string) {
  const dated = DATED_TYPES.has(c.entity_type);
  const content = flatten(c.content);
  /*
   * The as-of date goes INSIDE the text, not only in a metadata column. The
   * retrieval hands `summary` to the model and never reads metadata, so a date
   * kept outside the text would never reach the answer - and an officer named
   * without a date reads as permanently current.
   */
  const summary = dated
    ? `${content} (Office-holder as of ${asOf}; postings change, so confirm against the current official directory before acting on this.)`
    : content;

  /*
   * A chunk that NAMES the office-holder answers "who is the Collector"; one
   * that merely describes the role does not. Both exist in this dataset, and
   * the descriptive "Additional Collector / District Revenue Officer role"
   * outranked the named record because it carried more title tokens.
   *
   * Prefixing the named rows with "Who is" adds the token that the question
   * itself contains, which is what separates them - rather than suppressing
   * the role chunks, which are correct answers to a different question.
   */
  const namesHolder = dated && /(I\.A\.S|I\.P\.S|Thiru|Dr\.|Tmt)/.test(content);

  return {
    short_name: namesHolder
      ? `Who is the ${c.title} — Coimbatore (current office-holder)`
      : `${c.title} — Coimbatore ${c.entity_type.replace(/_/g, ' ')}`,
    full_title: `${c.title} (Coimbatore District administration, ${c.entity_type})`,
    /* POLICY, not ACT: administrative facts are not statutes. */
    act_type: 'POLICY' as const,
    jurisdiction: 'STATE',
    summary,
    applies_when: `A citizen or officer asks about ${c.title} in Coimbatore district.`,
    keywords: keywordsFor(c),
    source_reference: `Coimbatore District Administration — ${PORTAL} (as of ${asOf})`,
    is_demo: true,
    active: true,
  };
}

/** Mirrors eGovCopilot's token scoring, so a pass here means a real pass. */
function retrievalCheck(question: string): { name: string; score: number } | null {
  const tok = (s: string) =>
    String(s ?? '').toLowerCase().split(/[^a-z0-9஀-௿]+/).filter((t) => t.length > 2);
  const terms = tok(question);
  if (!terms.length) return null;

  const rows = db.prepare(
    'SELECT short_name, summary, applies_when, keywords FROM kb_act WHERE active = 1',
  ).all() as any[];

  const scored = rows.map((r) => {
    const hay = new Set(tok([r.short_name, r.summary, r.applies_when, r.keywords].join(' ')));
    const title = new Set(tok(r.short_name));
    let sc = 0;
    for (const t of terms) { if (hay.has(t)) sc += 2; if (title.has(t)) sc += 5; }
    return { name: r.short_name, score: sc };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);

  return scored[0] ?? null;
}

async function login(url: string, user: string, pass: string): Promise<string> {
  const r = await fetch(`${url}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user, password: pass }),
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw new Error(`Login failed (${r.status}).`);
  return (await r.json() as any).token;
}

async function main() {
  const a = parseArgs();
  if (!a.dir) {
    console.error('Usage: npx tsx src/db/ingest-administration.ts --dir "<02_administration_full folder>" [--check] [--live]');
    process.exit(1);
  }

  const manifest = JSON.parse(readFileSync(join(a.dir, 'dataset_manifest.json'), 'utf8'));
  const asOf: string = manifest.as_of ?? new Date().toISOString().slice(0, 10);

  const all: RagChunk[] = readFileSync(join(a.dir, 'coimbatore_administration_full_rag.jsonl'), 'utf8')
    .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

  const chunks = all.filter((c) => !SKIP_TYPES.has(c.entity_type));
  const skipped = all.length - chunks.length;

  console.log(`dataset: ${all.length} chunks, as of ${asOf}`);
  console.log(`taking ${chunks.length}; skipping ${skipped} already held as hierarchy units\n`);

  const rows = chunks.map((c) => toRow(c, asOf));

  if (a.check) {
    const byType: Record<string, number> = {};
    for (const c of chunks) byType[c.entity_type] = (byType[c.entity_type] ?? 0) + 1;
    for (const [t, n] of Object.entries(byType).sort()) console.log(`  ${String(n).padStart(3)}  ${t}`);
    console.log(`\n  ${chunks.filter((c) => DATED_TYPES.has(c.entity_type)).length} chunk(s) name officials and will carry the as-of date.`);
    console.log('\nNothing written. Re-run without --check to apply.');
    return;
  }

  let added = 0, updated = 0;
  const ins = db.prepare(`
    INSERT INTO kb_act (short_name, full_title, act_type, jurisdiction,
                        summary, applies_when, keywords, source_reference, is_demo, active)
    VALUES (@short_name, @full_title, @act_type, @jurisdiction,
            @summary, @applies_when, @keywords, @source_reference, 1, 1)
  `);
  const upd = db.prepare(`
    UPDATE kb_act SET full_title=@full_title, summary=@summary, applies_when=@applies_when,
                      keywords=@keywords, source_reference=@source_reference
    WHERE short_name=@short_name
  `);
  for (const row of rows) {
    /*
     * better-sqlite3 rejects booleans outright, and is_demo/active are already
     * literals in the SQL above - they exist on the object only for the HTTP
     * push, whose schema expects them. Binding a trimmed copy keeps both paths
     * working from one row shape.
     */
    const { is_demo, active, ...bindable } = row;
    const dup = db.prepare('SELECT id FROM kb_act WHERE short_name = ?').get(row.short_name);
    if (dup) { upd.run(bindable); updated++; } else { ins.run(bindable); added++; }
  }
  console.log(`local: ${added} added, ${updated} updated`);

  // Prove the new rows are actually reachable, in all three input styles.
  const probes: Array<[string, RegExp]> = [
    ['who is the coimbatore district collector', /Collector/i],
    ['கோயம்புத்தூர் மாவட்ட ஆட்சியர் யார்', /Collector/i],
    ['coimbatore collector yaaru', /Collector/i],
    ['coimbatore commissioner of police', /Commissioner of Police/i],
    ['coimbatore corporation commissioner', /Commissioner of Corporation/i],
    ['coimbatore superintendent of police', /Superintendent/i],
    ['district revenue officer coimbatore', /Revenue Officer/i],
  ];
  let pass = 0;
  for (const [q, want] of probes) {
    const hit = retrievalCheck(q);
    const ok = !!hit && want.test(hit.name);
    if (ok) pass++;
    else console.log(`  MISS "${q}" -> ${hit ? hit.name.slice(0, 55) : 'NOTHING'}`);
  }
  console.log(`retrieval: ${pass}/${probes.length} officer questions reach the right record`);

  if (!a.live) { console.log('\nLocal only. Re-run with --live to push to the server.'); return; }

  const token = await login(a.url, a.user, a.pass);
  console.log(`\npushing to ${a.url}`);
  let sent = 0, existed = 0, failed = 0;
  for (const row of rows) {
    const r = await fetch(`${a.url}/api/kb/acts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(row),
      signal: AbortSignal.timeout(30000),
    });
    if (r.ok) sent++;
    else if (r.status === 409) existed++;
    else { failed++; console.log(`   FAILED ${row.short_name.slice(0, 44)} (${r.status})`); }
    await new Promise((s) => setTimeout(s, 420));
  }
  console.log(`live: ${sent} added, ${existed} already there, ${failed} failed`);
}

main().catch((e) => { console.error('FAILED:', (e as Error).message); process.exit(1); });

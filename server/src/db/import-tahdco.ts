/**
 * Import the TAHDCO scheme dataset into the knowledge base.
 *
 * WHAT THE DATASET IS
 *
 * 40 records covering TAHDCO's own schemes plus the NSCFDC, NSTFDC, NSKFDC and
 * Cleanliness Workers Welfare Board programmes it administers. Every record
 * already carries source_url, last_verified and a verification_note, which is
 * the metadata standard this knowledge base requires - so it can be loaded as
 * sourced material rather than as an unattributed claim.
 *
 * WHY A DEDICATED IMPORTER
 *
 * add-knowledge.ts takes a hand-written file. This dataset has its own shape
 * (scheme_id, eligibility_summary, benefits_summary, verification_note), and
 * mapping it by hand for 40 records would be slow and error-prone. More
 * importantly, retrieval depends on keywords, and the dataset has none: a
 * scheme nobody can phrase a question for is a scheme the Copilot never finds.
 * This derives them.
 *
 * WHAT IT DOES NOT DO
 *
 * It does not invent eligibility, amounts or terms. Those are copied verbatim
 * from the dataset, and where the dataset says a figure is legacy-page detail,
 * that caveat is carried into the record. The verification_note travels with
 * every row for the same reason: an officer reading the answer needs to know
 * the benefit figure must be confirmed against the current G.O. before anyone
 * acts on it.
 *
 * USAGE
 *
 *   npx tsx src/db/import-tahdco.ts --dir "C:\path\TAHDCO_EGovCopilot_Dataset" --dry-run
 *   npx tsx src/db/import-tahdco.ts --dir "..."
 *   npx tsx src/db/import-tahdco.ts --dir "..." --url https://host --user "Grievance Officer" --pass '...'
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from '../core/db.js';

interface TahdcoRecord {
  scheme_id: string;
  scheme_name: string;
  category: string;
  target_group: string;
  purpose: string;
  status: string;
  eligibility_summary: string;
  benefits_summary: string;
  required_documents: string;
  source_url: string;
  last_verified: string;
  source_type: string;
  verification_note: string;
}

function parseArgs() {
  const a = process.argv;
  const get = (f: string, d = '') => { const i = a.indexOf(f); return i >= 0 && a[i + 1] ? a[i + 1] : d; };
  return {
    dir: get('--dir'),
    url: get('--url').replace(/\/+$/, ''),
    user: get('--user', 'Grievance Officer'),
    pass: get('--pass'),
    dryRun: a.includes('--dry-run'),
  };
}

/*
 * Tamil and Tanglish for the words that actually appear in these scheme names.
 *
 * Restricted to terms that are genuinely part of the scheme vocabulary. A
 * broader list would match unrelated questions - "loan" alone would pull a
 * TAHDCO record into any question mentioning borrowing - and a wrong scheme
 * presented confidently is worse than no scheme at all.
 */
const TERM_ALIASES: Record<string, string[]> = {
  thozhil: ['தொழில்', 'thozhil', 'business', 'entrepreneur'],
  munaivor: ['முனைவோர்', 'munaivor', 'entrepreneur'],
  vetri: ['வெற்றி', 'vetri'],
  kalvi: ['கல்வி', 'kalvi', 'education'],
  kadan: ['கடன்', 'kadan', 'loan'],
  magal: ['மகள்', 'magal'],
  mannin: ['மண்ணின்', 'mannin'],
  thittam: ['திட்டம்', 'thittam', 'scheme'],
  mahila: ['மகளிர்', 'mahila', 'women', 'magalir'],
  education: ['கல்வி', 'kalvi', 'padippu', 'education loan'],
  loan: ['கடன்', 'kadan', 'loan'],
  training: ['பயிற்சி', 'payirchi', 'training'],
  skill: ['திறன்', 'thiran', 'skill'],
  women: ['மகளிர்', 'magalir', 'women', 'penn'],
  marriage: ['திருமணம்', 'thirumanam', 'marriage', 'kalyanam'],
  maternity: ['மகப்பேறு', 'magapperu', 'maternity', 'pirasavam'],
  agricultural: ['விவசாயம்', 'vivasayam', 'agriculture', 'farming'],
  sanitary: ['சுகாதாரம்', 'sugatharam', 'sanitary'],
  green: ['பசுமை', 'pasumai', 'green'],
};

/**
 * Build the retrieval cues for one scheme.
 *
 * Three sources, in order of reliability: the scheme's own name and id, any
 * acronym it publishes, and the small alias table above. Nothing is invented
 * beyond that - a keyword that does not appear in the record is a keyword that
 * can match the wrong question.
 */
function deriveKeywords(r: TahdcoRecord): string[] {
  const out = new Set<string>();
  const add = (s: string) => { const t = s.trim().toLowerCase(); if (t.length > 2) out.add(t); };

  add('tahdco');
  add(r.scheme_name);
  add(r.scheme_id);

  // "Vetri Thozhil Munaivor Thittam (VTM)" -> VTM
  for (const m of r.scheme_name.matchAll(/\(([A-Z][A-Z0-9-]{1,12})\)/g)) add(m[1]);

  // Individual significant words, minus the ones common to every scheme.
  /*
   * Individual words from the name, minus the generic ones.
   *
   * The stop list is long on purpose. A bare "training" or "marriage" as a
   * keyword matches any question containing that word, so "CNC operator
   * training" retrieved a vocational LOAN scheme and "marriage assistance"
   * retrieved the Hindu Marriage Act - both real rows, both the wrong answer.
   * Distinctive words ("swachhta", "adivasi", "vetri") stay; words that
   * describe half the catalogue do not.
   */
  const STOP = new Set([
    'the', 'and', 'for', 'scheme', 'yojana', 'loan', 'nscfdc', 'nstfdc', 'nskfdc',
    'training', 'education', 'educational', 'marriage', 'assistance', 'welfare',
    'board', 'general', 'term', 'micro', 'credit', 'finance', 'business',
    'development', 'programme', 'program', 'diploma', 'workers', 'operator',
    'design', 'systems', 'technology', 'management', 'applied', 'advanced',
  ]);
  const words = r.scheme_name.toLowerCase().replace(/[()–\-/,&]/g, ' ').split(/\s+/).filter(Boolean);
  for (const w of words) if (w.length > 3 && !STOP.has(w)) add(w);

  /*
   * Two-word phrases from the name.
   *
   * "cnc operator" and "marriage assistance" identify a scheme where either
   * word alone does not, so the pairs carry the generic vocabulary instead.
   */
  for (let k = 0; k < words.length - 1; k++) {
    const pair = `${words[k]} ${words[k + 1]}`;
    if (pair.length > 7) add(pair);
  }

  /*
   * Tamil and Tanglish aliases, but only for words actually in THIS scheme's
   * name. Expanding from `purpose` as well pulled the same generic aliases
   * onto dozens of schemes, which is how a question aimed at one scheme
   * matched a different one.
   */
  for (const w of words) {
    for (const alias of TERM_ALIASES[w] ?? []) {
      // A bare, generic English alias is the over-broad case guarded above;
      // the Tamil and Tanglish forms are distinctive enough to keep.
      if (!alias.includes(' ') && STOP.has(alias)) continue;
      add(alias);
    }
  }

  // The administering corporation, so "NSKFDC scheme" retrieves its schemes.
  const corp = r.scheme_name.match(/NS[CTK]FDC/)?.[0] ?? (r.category.match(/ns[ctk]fdc/i)?.[0]);
  if (corp) add(corp);

  return [...out];
}

/** Map a dataset record onto the kb_act row shape. */
function toActRow(r: TahdcoRecord) {
  /*
   * Everything an officer needs in order to judge the answer goes into the
   * summary: what the scheme is for, who qualifies, what it pays, what to
   * bring, and - last, deliberately - the caveat that the figures must be
   * re-checked. Splitting these across fields the retrieval does not read
   * would hide them.
   */
  const summary = [
    r.purpose,
    r.eligibility_summary ? `Eligibility: ${r.eligibility_summary}` : '',
    r.benefits_summary ? `Benefit: ${r.benefits_summary}` : '',
    r.required_documents ? `Documents: ${r.required_documents}` : '',
    r.status && r.status !== 'Current' ? `Status: ${r.status}` : '',
    r.verification_note ? `NOTE: ${r.verification_note}` : '',
  ].filter(Boolean).join(' | ');

  return {
    short_name: r.scheme_name,
    full_title: `${r.scheme_name} — TAHDCO (${r.target_group}, ${r.category})`,
    /*
     * POLICY, never ACT. These are welfare schemes; labelling them ACT would
     * let the Copilot cite one as the statutory basis for a decision.
     */
    act_type: 'POLICY' as const,
    jurisdiction: 'STATE',
    summary,
    applies_when: `A citizen asks about ${r.scheme_name} or about ${r.purpose.toLowerCase()} for ${r.target_group}.`,
    keywords: deriveKeywords(r).join(', '),
    source_reference: `${r.source_type} — ${r.source_url} (verified ${r.last_verified})`,
    is_demo: true,
    active: true,
  };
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
    console.error('Usage: npx tsx src/db/import-tahdco.ts --dir "<dataset folder>" [--dry-run] [--url ... --user ... --pass ...]');
    process.exit(1);
  }

  const file = join(a.dir, '01_scheme_master', 'tahdco_40_records.json');
  const records: TahdcoRecord[] = JSON.parse(readFileSync(file, 'utf8'));
  console.log(`Dataset: ${records.length} records`);

  const rows = records.map(toActRow);

  // Surface anything that would retrieve badly BEFORE writing it.
  const thin = rows.filter((x) => x.keywords.split(',').length < 4);
  if (thin.length) {
    console.log(`\n${thin.length} record(s) have few keywords and may retrieve poorly:`);
    for (const t of thin.slice(0, 5)) console.log(`   ${t.short_name.slice(0, 50)}`);
  }

  if (a.dryRun) {
    console.log('\nDRY RUN — sample of what would be stored:\n');
    for (const x of rows.slice(0, 2)) {
      console.log(`  ${x.short_name}`);
      console.log(`     keywords: ${x.keywords.slice(0, 150)}`);
      console.log(`     summary : ${x.summary.slice(0, 150)}...`);
      console.log(`     source  : ${x.source_reference}\n`);
    }
    console.log(`Would add ${rows.length} records.`);
    return;
  }

  const remote = !!a.url;
  const token = remote ? await login(a.url, a.user, a.pass) : undefined;
  console.log(`Target: ${remote ? a.url : '(this machine)'}\n`);

  let added = 0, existed = 0, failed = 0;
  for (const row of rows) {
    const label = row.short_name.slice(0, 52);
    try {
      if (remote) {
        const r = await fetch(`${a.url}/api/kb/acts`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(row),
          signal: AbortSignal.timeout(30000),
        });
        if (r.ok) { added++; console.log(`  added       ${label}`); }
        else if (r.status === 409) { existed++; console.log(`  already had ${label}`); }
        else { failed++; console.log(`  FAILED      ${label} (${r.status})`); }
        await new Promise((s) => setTimeout(s, 420));   // 150 req/min limit
      } else {
        const dup = db.prepare('SELECT id FROM kb_act WHERE short_name = ?').get(row.short_name);
        if (dup) { existed++; console.log(`  already had ${label}`); continue; }
        db.prepare(`
          INSERT INTO kb_act (short_name, full_title, act_type, jurisdiction,
                              summary, applies_when, keywords, source_reference, is_demo, active)
          VALUES (@short_name, @full_title, @act_type, @jurisdiction,
                  @summary, @applies_when, @keywords, @source_reference, 1, 1)
        `).run(row);
        added++; console.log(`  added       ${label}`);
      }
    } catch (e) {
      failed++; console.log(`  FAILED      ${label} (${(e as Error).message.slice(0, 70)})`);
    }
  }

  console.log(`\nadded ${added}, already there ${existed}, failed ${failed}`);
}

main().catch((e) => { console.error('FAILED:', (e as Error).message); process.exit(1); });

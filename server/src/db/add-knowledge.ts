/**
 * Add government knowledge - schemes, policies, department information - from
 * a simple file, without shell access to the server.
 *
 * WHY THIS AND NOT train-keywords.ts
 *
 * They solve different problems. train-keywords teaches the Copilot new WAYS
 * OF ASKING about something it already knows ("theru light" for street light).
 * This adds the THING ITSELF: TAHDCO's schemes, a department's remit, a G.O. -
 * subject matter the knowledge base has no row for at all.
 *
 * Both are needed. A scheme with no keywords is never retrieved; a keyword
 * pointing at nothing retrieves an empty answer.
 *
 * WHERE IT GOES
 *
 * Schemes and policies are stored in kb_act with act_type POLICY. That is not
 * a workaround - the table already holds 19 such rows, and the Copilot's
 * retrieval reads kb_act regardless of act_type. Giving schemes their own
 * table would mean a second retrieval path, a second set of bugs, and no gain.
 *
 * WHAT IT WILL NOT DO
 *
 * It does not invent content. Every row comes from the file you supply, and
 * `source_reference` is where the official page it came from is recorded. A
 * scheme with no source still loads, but it loads as what it is - unverified -
 * rather than being dressed up as confirmed.
 *
 * USAGE
 *
 *   npx tsx src/db/add-knowledge.ts --file schemes.json
 *   npx tsx src/db/add-knowledge.ts --file schemes.json --url https://host --user "Grievance Officer" --pass '...'
 *   npx tsx src/db/add-knowledge.ts --file schemes.json --dry-run
 *   npx tsx src/db/add-knowledge.ts --template            # writes a starter file
 *
 * FILE SHAPE (JSON array)
 *
 *   [
 *     {
 *       "name":     "TAHDCO Vetri Thozhil Munaivor Thittam",   // required
 *       "title":    "TAHDCO first-generation entrepreneur subsidy scheme",
 *       "summary":  "Capital subsidy and margin money for SC/ST first-generation entrepreneurs.",
 *       "when":     "A citizen asks about TAHDCO business loans or entrepreneur support.",
 *       "keywords": "tahdco, entrepreneur subsidy, தொழில் முனைவோர், thozhil munaivor",
 *       "source":   "https://tahdco.com/...",
 *       "year":     2023
 *     }
 *   ]
 *
 * Only `name` is required. Everything else is optional, and what you leave out
 * is simply absent rather than guessed.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { db } from '../core/db.js';

interface Entry {
  name: string;
  title?: string;
  summary?: string;
  when?: string;
  keywords?: string;
  source?: string;
  year?: number;
  type?: 'ACT' | 'RULE' | 'GO' | 'CIRCULAR' | 'POLICY';
}

function parseArgs() {
  const a = process.argv;
  const get = (f: string, d = '') => { const i = a.indexOf(f); return i >= 0 && a[i + 1] ? a[i + 1] : d; };
  return {
    file: get('--file'),
    url: get('--url').replace(/\/+$/, ''),
    user: get('--user', 'Grievance Officer'),
    pass: get('--pass'),
    dryRun: a.includes('--dry-run'),
    template: a.includes('--template'),
  };
}

const TEMPLATE: Entry[] = [
  {
    name: 'TAHDCO Vetri Thozhil Munaivor Thittam',
    title: 'TAHDCO first-generation entrepreneur subsidy scheme',
    summary: 'Capital subsidy and margin-money assistance for first-generation SC/ST entrepreneurs, administered by the Tamil Nadu Adi Dravidar Housing and Development Corporation.',
    when: 'A citizen asks about TAHDCO business loans, entrepreneur subsidy or self-employment support for SC/ST applicants.',
    keywords: 'tahdco, vetri thozhil, entrepreneur subsidy, first generation entrepreneur, தொழில் முனைவோர், வெற்றி தொழில், thozhil munaivor, business loan sc st',
    source: 'https://tahdco.com/',
    type: 'POLICY',
  },
];

async function login(url: string, user: string, pass: string): Promise<string> {
  const r = await fetch(`${url}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user, password: pass }),
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw new Error(`Login failed (${r.status}).`);
  return (await r.json() as any).token;
}

/** Shape one entry into the row the Acts endpoint accepts. */
function toRow(e: Entry) {
  const row: Record<string, unknown> = {
    short_name: e.name.trim(),
    full_title: (e.title ?? e.name).trim(),
    /*
     * POLICY, not ACT, unless the caller says otherwise. A welfare scheme is
     * not a statute, and labelling it ACT would let the Copilot cite a
     * "scheme" as the legal basis for a decision.
     */
    act_type: e.type ?? 'POLICY',
    jurisdiction: 'STATE',
    /*
     * is_demo marks a row as locally added rather than officially seeded, so
     * an officer reviewing the knowledge base can tell the two apart.
     */
    is_demo: true,
    active: true,
  };
  if (e.summary) row.summary = e.summary.trim();
  if (e.when) row.applies_when = e.when.trim();
  if (e.keywords) row.keywords = e.keywords.trim();
  if (e.source) row.source_reference = e.source.trim();
  if (typeof e.year === 'number') row.year = e.year;
  return row;
}

async function main() {
  const a = parseArgs();

  if (a.template) {
    writeFileSync('knowledge-template.json', JSON.stringify(TEMPLATE, null, 2), 'utf8');
    console.log('Wrote knowledge-template.json');
    console.log('Edit it, then run:  npx tsx src/db/add-knowledge.ts --file knowledge-template.json');
    return;
  }

  if (!a.file) {
    console.error('Usage:');
    console.error('  --template                              write a starter file');
    console.error('  --file schemes.json                     add to this machine');
    console.error('  --file schemes.json --url https://host --user "Grievance Officer" --pass "..."');
    console.error('  --dry-run                               show what would happen');
    process.exit(1);
  }

  const entries: Entry[] = JSON.parse(readFileSync(a.file, 'utf8'));
  if (!Array.isArray(entries) || !entries.length) {
    console.error('The file must contain a non-empty JSON array.');
    process.exit(1);
  }

  const bad = entries.filter((e) => !e?.name?.trim());
  if (bad.length) {
    console.error(`${bad.length} entr${bad.length === 1 ? 'y has' : 'ies have'} no "name". Fix the file first.`);
    process.exit(1);
  }

  const remote = !!a.url;
  const token = remote && !a.dryRun ? await login(a.url, a.user, a.pass) : undefined;
  console.log(`Target: ${remote ? a.url : '(this machine)'}${a.dryRun ? '  (DRY RUN)' : ''}`);
  console.log(`Entries: ${entries.length}\n`);

  let added = 0, existed = 0, failed = 0;

  for (const e of entries) {
    const row = toRow(e);
    const label = String(row.short_name).slice(0, 54);

    if (a.dryRun) {
      console.log(`  would add   ${label}`);
      added++;
      continue;
    }

    try {
      if (remote) {
        const r = await fetch(`${a.url}/api/kb/acts`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(row),
          signal: AbortSignal.timeout(30000),
        });
        if (r.ok) { console.log(`  added       ${label}`); added++; }
        else if (r.status === 409) { console.log(`  already had ${label}`); existed++; }
        else {
          const b = await r.text().catch(() => '');
          console.log(`  FAILED      ${label}  (${r.status} ${b.slice(0, 80)})`);
          failed++;
        }
        // The server allows 150 requests a minute on /api/kb.
        await new Promise((s) => setTimeout(s, 420));
      } else {
        const dup = db.prepare('SELECT id FROM kb_act WHERE short_name = ?').get(row.short_name);
        if (dup) { console.log(`  already had ${label}`); existed++; continue; }
        db.prepare(`
          INSERT INTO kb_act (short_name, full_title, act_type, year, jurisdiction,
                              summary, applies_when, keywords, source_reference, is_demo, active)
          VALUES (@short_name, @full_title, @act_type, @year, @jurisdiction,
                  @summary, @applies_when, @keywords, @source_reference, 1, 1)
        `).run({
          short_name: row.short_name, full_title: row.full_title, act_type: row.act_type,
          year: row.year ?? null, jurisdiction: row.jurisdiction,
          summary: row.summary ?? null, applies_when: row.applies_when ?? null,
          keywords: row.keywords ?? null, source_reference: row.source_reference ?? null,
        });
        console.log(`  added       ${label}`);
        added++;
      }
    } catch (err) {
      console.log(`  FAILED      ${label}  (${(err as Error).message.slice(0, 80)})`);
      failed++;
    }
  }

  console.log(`\nadded ${added}, already there ${existed}, failed ${failed}`);

  const noKw = entries.filter((e) => !e.keywords?.trim()).length;
  if (noKw) {
    console.log(`\n${noKw} entr${noKw === 1 ? 'y has' : 'ies have'} no keywords and will rarely be retrieved.`);
    console.log('Add the words citizens actually type - in Tamil, English AND Tanglish.');
  }
}

main().catch((e) => { console.error('FAILED:', (e as Error).message); process.exit(1); });

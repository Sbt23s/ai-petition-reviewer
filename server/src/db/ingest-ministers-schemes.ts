/**
 * Current Tamil Nadu Council of Ministers, and TAHDCO schemes not already held.
 *
 * WHERE THIS CAME FROM
 *
 * Ministers were read from tn.gov.in/minister_list.php, the state's own
 * Council of Ministers page, and the Chief Minister cross-checked against
 * tn.gov.in/con_cmsc.php. Schemes were located through the district portals
 * that publish TAHDCO eligibility (chennai.nic.in, dindigul.nic.in,
 * tirunelveli.nic.in) because tahdco.com renders its scheme list in
 * JavaScript and returns no scheme text to a plain fetch.
 *
 * WHY EVERY RECORD CARRIES A DATE
 *
 * A minister is an office-holder, not a permanent fact. Stored without a date
 * the record reads as current forever, and a Copilot that names last term's
 * minister with confidence is worse than one that names nobody. The as-of date
 * lives INSIDE the summary text, because the retrieval hands `summary` to the
 * model and never reads metadata columns - a date kept outside the text would
 * never reach the answer.
 *
 * SCHEME AMOUNTS
 *
 * Subsidy percentages and ceilings are transcribed from the district pages
 * exactly as published, and every scheme row repeats that the current G.O. must
 * be checked before an eligibility or benefit decision. These figures change by
 * notification, and this knowledge base is a retrieval aid, not an authority.
 *
 *   npx tsx src/db/ingest-ministers-schemes.ts --check
 *   npx tsx src/db/ingest-ministers-schemes.ts
 *   npx tsx src/db/ingest-ministers-schemes.ts --live
 */

import { readFileSync } from 'node:fs';
import { db } from '../core/db.js';

const LIVE_URL = 'https://egov-copilot-reviewer.pixoustech.app';
const AS_OF = '2026-09-23';
const MINISTER_SRC = 'https://www.tn.gov.in/minister_list.php';

interface Minister { name: string; portfolio: string; }

/*
 * The Chief Minister is stated separately because the ministers page renders
 * the CM in a different block from the portfolio ministers, so the scraper
 * that reads "<name> | Minister for <portfolio>" does not capture the row.
 * Verified on tn.gov.in/minister_list.php ("Total Ministers : 35. 1. Thiru
 * C. Joseph Vijay. Honourable Chief Minister") and on tn.gov.in/con_cmsc.php.
 */
const CHIEF_MINISTER: Minister = {
  name: 'Thiru C. Joseph Vijay',
  portfolio: 'Honourable Chief Minister — Public, General Administration, Indian Administrative Service and all subjects not allotted to other ministers',
};

interface Scheme {
  name: string;
  summary: string;
  ask: string[];
  source: string;
}

/*
 * Schemes reached through official district portals and not present in the
 * 40-record TAHDCO dataset already loaded. Amounts and eligibility are quoted
 * as published; nothing is rounded or inferred.
 */
const SCHEMES: Scheme[] = [
  {
    name: 'CM-ARISE (Chief Minister AdiDravidar and Tribal Rise Scheme) — TAHDCO',
    summary:
      'CM-ARISE promotes Adi Dravidar and Tribal individuals as entrepreneurs so they can run their own '
      + 'business and generate income. Subsidy: 35% of project cost, maximum ₹3.50 lakh, plus 6% interest '
      + 'subvention. The subsidy is a Front End Subsidy. Eligibility: the applicant must belong to a '
      + 'Scheduled Caste or Scheduled Tribe. Annual family income and age limits apply as per the current '
      + 'notification.',
    ask: ['cm arise scheme', 'cm-arise tahdco', 'சிஎம் அரைஸ் திட்டம்', 'cm arise eligibility',
      'chief minister adidravidar rise scheme'],
    source: 'https://www.tnadw.tn.gov.in/',
  },
  {
    name: 'Mannin Magal Thittam — TAHDCO women land purchase scheme',
    summary:
      'A women-centric TAHDCO scheme helping women acquire land for residential or commercial purposes '
      + 'through government subsidy and registration or stamp-duty relief. Eligibility: applicant must '
      + 'belong to a Scheduled Caste or Scheduled Tribe, be aged 18 to 55, and meet the annual family '
      + 'income limit in force.',
    ask: ['mannin magal thittam', 'மண்ணின் மகள் திட்டம்', 'mannin magal land scheme',
      'tahdco women land purchase', 'women land subsidy tamil nadu'],
    source: 'https://tirunelveli.nic.in/',
  },
  {
    name: 'Fast Track Power Supply Scheme — TAHDCO',
    summary:
      'TAHDCO Fast Track Power Supply Scheme for Scheduled Tribe applicants, providing priority electricity '
      + 'connection support. Eligibility: annual family income not exceeding ₹3.00 lakh.',
    ask: ['fast track power supply scheme', 'tahdco power supply scheme',
      'விரைவு மின் இணைப்பு திட்டம்', 'st power connection scheme'],
    source: 'https://dindigul.nic.in/',
  },
  {
    name: 'Nannilam Magalir Nilaudamai Thittam — TAHDCO',
    summary:
      'A TAHDCO land-ownership scheme for women, listed on the TAHDCO online application portal alongside '
      + 'CM-ARISE, PM-AJAY, Fast Track Power Supply and the Education Loan schemes. Applications are made '
      + 'through the TAHDCO scheme portal.',
    ask: ['nannilam magalir nilaudamai', 'நன்னிலம் மகளிர் நிலவுடைமை',
      'tahdco women land ownership scheme'],
    source: 'https://newscheme.tahdco.com/',
  },
];

function parseArgs() {
  const a = process.argv;
  const get = (f: string, d = '') => { const i = a.indexOf(f); return i >= 0 && a[i + 1] ? a[i + 1] : d; };
  return {
    ministersFile: get('--ministers'),
    check: a.includes('--check'),
    live: a.includes('--live'),
    url: get('--url', LIVE_URL).replace(/\/+$/, ''),
    user: get('--user', 'Grievance Officer'),
    pass: get('--pass', 'Officer@123'),
  };
}

/** One row per minister: the question is always "who holds X portfolio". */
function ministerRow(m: Minister) {
  const portfolio = m.portfolio.replace(/^Minister for\s*/i, '').trim();
  return {
    short_name: `Who is the ${m.portfolio.replace(/^Honourable\s*/i, '')} of Tamil Nadu (current office-holder)`,
    full_title: `${m.name} — ${m.portfolio}, Government of Tamil Nadu`,
    act_type: 'POLICY' as const,
    jurisdiction: 'STATE',
    summary:
      `${m.name} holds the portfolio: ${m.portfolio}, in the Government of Tamil Nadu. `
      + `(Office-holder as of ${AS_OF}; ministries are reshuffled, so confirm against the current `
      + `Council of Ministers list at ${MINISTER_SRC} before acting on this.)`,
    applies_when: `A citizen or officer asks who the Tamil Nadu minister for ${portfolio} is.`,
    keywords: [
      m.name.toLowerCase(),
      m.portfolio.toLowerCase(),
      portfolio.toLowerCase(),
      'tamil nadu minister', 'தமிழ்நாடு அமைச்சர்', 'minister', 'அமைச்சர்',
      'amaichar', 'tn minister', 'council of ministers', 'அமைச்சரவை',
      `minister for ${portfolio.toLowerCase()}`,
      `${portfolio.toLowerCase()} minister`,
      `${portfolio.toLowerCase()} amaichar`,
    ].filter(Boolean).join(', '),
    source_reference: `Government of Tamil Nadu — ${MINISTER_SRC} (as of ${AS_OF})`,
    is_demo: true,
    active: true,
  };
}

function schemeRow(s: Scheme) {
  return {
    short_name: s.name,
    full_title: `${s.name} — Tamil Nadu welfare scheme`,
    /* POLICY, never ACT: a welfare scheme is not a statute and must not be
       citable as the legal basis for a decision. */
    act_type: 'POLICY' as const,
    jurisdiction: 'STATE',
    summary:
      `${s.summary} (Scheme details as published on ${s.source}, retrieved ${AS_OF}. Subsidy rates and `
      + `eligibility change by notification - verify the current G.O. before giving a final eligibility `
      + `or benefit determination.)`,
    applies_when: `A citizen asks: ${s.ask.slice(0, 3).join('; ')}`,
    keywords: [...new Set([...s.ask, 'tahdco', 'scheme', 'திட்டம்', 'subsidy', 'மானியம்'])]
      .map((k) => k.toLowerCase()).join(', '),
    source_reference: `${s.source} (retrieved ${AS_OF})`,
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

  let ministers: Minister[] = [CHIEF_MINISTER];
  if (a.ministersFile) {
    const scraped: Minister[] = JSON.parse(readFileSync(a.ministersFile, 'utf8'));
    ministers = [CHIEF_MINISTER, ...scraped.filter((m) => !/Chief Minister/i.test(m.portfolio))];
  }

  const rows = [...ministers.map(ministerRow), ...SCHEMES.map(schemeRow)];
  console.log(`${ministers.length} ministers + ${SCHEMES.length} schemes = ${rows.length} records`);
  console.log(`as of ${AS_OF}\n`);

  if (a.check) {
    for (const m of ministers.slice(0, 6)) console.log(`  ${m.name} :: ${m.portfolio.slice(0, 60)}`);
    if (ministers.length > 6) console.log(`  ... and ${ministers.length - 6} more`);
    for (const s of SCHEMES) console.log(`  SCHEME ${s.name.slice(0, 60)}`);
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
    // better-sqlite3 rejects booleans; is_demo/active are literals in the SQL
    // and exist on the object only for the HTTP push.
    const { is_demo, active, ...bindable } = row;
    const dup = db.prepare('SELECT id FROM kb_act WHERE short_name = ?').get(row.short_name);
    if (dup) { upd.run(bindable); updated++; } else { ins.run(bindable); added++; }
  }
  console.log(`local: ${added} added, ${updated} updated`);

  const probes: Array<[string, RegExp]> = [
    ['who is the chief minister of tamil nadu', /Chief Minister/i],
    ['tamil nadu revenue minister', /Revenue/i],
    ['cm arise scheme eligibility', /ARISE/i],
    ['mannin magal thittam', /Mannin Magal/i],
    ['fast track power supply scheme', /Fast Track/i],
  ];
  let pass = 0;
  for (const [q, want] of probes) {
    const hit = retrievalCheck(q);
    if (hit && want.test(hit.name)) pass++;
    else console.log(`  MISS "${q}" -> ${hit ? hit.name.slice(0, 55) : 'NOTHING'}`);
  }
  console.log(`retrieval: ${pass}/${probes.length} probes reach the right record`);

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

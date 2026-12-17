/**
 * The current TAHDCO scheme list, with per-scheme detail and an overview row.
 *
 * WHAT WAS MISSING
 *
 * The knowledge base already held 44 TAHDCO rows, but testing the questions
 * people actually ask exposed three gaps:
 *
 *   "list all tahdco schemes"      -> returned ONE arbitrary scheme
 *   "தாட்கோ திட்டங்கள் பட்டியல்"    -> no match at all
 *   "who can apply for tahdco"     -> returned a minister
 *
 * The first is the important one. Retrieval returns the best-matching row, so
 * with only per-scheme rows a list question can only ever return one scheme -
 * there was nothing that answered "what schemes exist". Hence the overview
 * row, which exists purely to be that answer.
 *
 * SOURCE
 *
 * theni.nic.in/tahdco/ publishes the full scheme table in HTML - name,
 * eligibility, subsidy and conditions in one place. tahdco.com renders its own
 * list in JavaScript and returns no scheme text to a fetch, so the district
 * portal is the usable authority. Amounts below are transcribed from that
 * table verbatim; none is rounded, converted or inferred.
 *
 *   npx tsx src/db/ingest-tahdco-current.ts --check
 *   npx tsx src/db/ingest-tahdco-current.ts
 *   npx tsx src/db/ingest-tahdco-current.ts --live
 */

import { db } from '../core/db.js';

const LIVE_URL = 'https://egov-copilot-reviewer.pixoustech.app';
const AS_OF = '2026-09-23';
const SRC = 'https://theni.nic.in/tahdco/';

interface Scheme {
  no: number;
  name: string;
  eligibility: string;
  benefit: string;
  conditions: string;
  ask: string[];
}

/* Transcribed from the theni.nic.in TAHDCO table, retrieved 2026-09-23. */
const SCHEMES: Scheme[] = [
  {
    no: 1,
    name: 'Vetri Thozhil Munaivor Thittam',
    eligibility: 'SC / ST; age 18-55 years; annual family income ≤ ₹3.00 lakh.',
    benefit: 'Capital subsidy: 35% of project cost or ₹3.50 lakh, whichever is lower. 6% interest subsidy also provided.',
    conditions: 'For first-generation entrepreneurs.',
    ask: ['vetri thozhil munaivor thittam', 'வெற்றி தொழில் முனைவோர் திட்டம்',
      'vetri thozhil eligibility', 'first generation entrepreneur subsidy tahdco'],
  },
  {
    no: 2,
    name: 'Pradhan Mantri Anusuchit Jaati Abhyuday Yojana (PM-AJAY)',
    eligibility: 'SC; age 18-55 years; annual family income ≤ ₹3.00 lakh.',
    benefit: '50% of project cost or ₹50,000, whichever is lower.',
    conditions: 'Assets created under the scheme shall be registered only in the beneficiary\'s name.',
    ask: ['pm ajay scheme', 'pradhan mantri anusuchit jaati abhyuday yojana',
      'pm-ajay eligibility tahdco', 'பிஎம் அஜய் திட்டம்'],
  },
  {
    no: 3,
    name: 'Economic Development Scheme for Women Self-Help Groups (TAHDCO)',
    eligibility: 'SC women; group of 12 members; members aged 18-55; each member\'s annual family income ≤ ₹3.00 lakh. The group should be registered with the Mahalir Thittam Office.',
    benefit: '50% of project cost or ₹6.00 lakh, whichever is lower.',
    conditions: 'Group should be registered with the Mahalir Thittam Office.',
    ask: ['women self help group scheme tahdco', 'shg scheme sc women',
      'மகளிர் சுய உதவிக் குழு திட்டம்', 'mahalir thittam tahdco shg'],
  },
  {
    no: 4,
    name: 'Mannin Magal Thittam (TAHDCO land purchase for women)',
    eligibility: 'SC / ST; age 18-55 years; annual family income ≤ ₹3.00 lakh.',
    benefit: '50% of project cost or ₹5.00 lakh, whichever is lower, based on market value of land.',
    conditions: 'Seller must be non-SC/ST. Maximum 2.5 acres wetland or 5 acres dryland. Full exemption from stamp duty and registration charges. Land cannot be sold for 10 years.',
    ask: ['mannin magal thittam', 'மண்ணின் மகள் திட்டம்', 'tahdco land purchase women',
      'mannin magal eligibility', 'women land subsidy stamp duty exemption'],
  },
  {
    no: 5,
    name: 'Fast Track Power Supply Scheme (TAHDCO)',
    eligibility: 'ST; annual family income ≤ ₹3.00 lakh.',
    benefit: '90% Government subsidy + 10% beneficiary contribution, based on horsepower. 5 HP: ₹2,25,000 subsidy + ₹25,000 contribution (₹2,50,000 total). 7.5 HP: ₹2,47,500 + ₹27,500 (₹2,75,000). 10 HP: ₹2,70,000 + ₹30,000 (₹3,00,000). 15 HP: ₹3,60,000 + ₹40,000 (₹4,00,000).',
    conditions: 'Land must be owned by the applicant and have a well or borewell. Applicant must have applied to TNPDCL for an electricity service connection.',
    ask: ['fast track power supply scheme', 'tahdco power connection subsidy',
      'விரைவு மின் இணைப்பு திட்டம்', 'st farmer electricity subsidy', 'borewell motor subsidy tahdco'],
  },
  {
    no: 6,
    name: 'Education Loan Scheme (TAHDCO Kalvi Kadan)',
    eligibility: 'SC / ST / dependents of Cleanliness Workers. Income limits: SC ₹5 lakh; ST ₹3 lakh; dependents of Cleanliness Workers ₹4.50 lakh.',
    benefit: 'SC (Adi Dravidar students): up to ₹40.00 lakh at 6.5% interest. ST (Tribal students): up to ₹10.00 lakh at 6%. Dependents of Cleanliness Workers: up to ₹10.00 lakh in India and ₹20.00 lakh abroad, at 6% in India and 7% abroad.',
    conditions: 'For professional and technical courses in India and abroad. Interest is payable monthly from sanction; after course completion, principal and interest are repaid in 60 monthly instalments over 5 years, whichever is earlier.',
    ask: ['tahdco education loan', 'kalvi kadan tahdco', 'கல்வி கடன் தாட்கோ',
      'education loan sc st interest rate', 'tahdco study abroad loan', 'education loan eligibility tahdco'],
  },
  {
    no: 7,
    name: 'Cleanliness Workers Welfare Board (TAHDCO)',
    eligibility: 'Eligible sanitation workers; registration through the prescribed authority and the District Manager, TAHDCO.',
    benefit: 'Accident and natural death assistance, funeral assistance, scholarships (₹1,000 for a pass in Class X, ₹1,500 for Class XII), marriage assistance (₹3,000 male / ₹5,000 female), maternity assistance ₹1,000 per month up to ₹6,000, spectacles reimbursement up to ₹500, disability assistance ₹1,00,000 to ₹5,00,000, and old-age pension assistance.',
    conditions: 'Eligible workers obtain membership and a Smart Card after verification.',
    ask: ['cleanliness workers welfare board', 'sanitation worker welfare tahdco',
      'தூய்மை பணியாளர் நல வாரியம்', 'cleanliness worker marriage assistance',
      'sanitary worker scholarship'],
  },
];

/*
 * The overview row.
 *
 * Retrieval returns the single best-matching row, so a question like "list all
 * TAHDCO schemes" could previously only surface one scheme - there was nothing
 * whose job was to answer "what exists". This row is that answer, and it is
 * the reason the list questions now work.
 */
const OVERVIEW = {
  short_name: 'List of all TAHDCO schemes in Tamil Nadu (complete current list)',
  full_title: 'TAHDCO — Tamil Nadu Adi Dravidar Housing and Development Corporation: all current schemes',
  act_type: 'POLICY' as const,
  jurisdiction: 'STATE',
  summary:
    'TAHDCO (Tamil Nadu Adi Dravidar Housing and Development Corporation) currently operates these '
    + 'schemes for SC/ST communities and sanitation workers: '
    + SCHEMES.map((s) => `${s.no}. ${s.name}`).join('; ')
    + '. TAHDCO also administers NSCFDC, NSTFDC and NSKFDC national corporation schemes and skill '
    + 'development programmes. Common eligibility across most schemes: applicant must belong to a '
    + 'Scheduled Caste or Scheduled Tribe, be aged 18-55, and have annual family income not exceeding '
    + '₹3.00 lakh (higher limits apply for the Education Loan Scheme). Usual documents: community '
    + 'certificate, income certificate, Aadhaar card, family card, project report and quotation. '
    + `(List as published on ${SRC}, retrieved ${AS_OF}. Schemes and amounts change by G.O. - verify `
    + 'the current notification before a final eligibility or benefit determination.)',
  applies_when:
    'A citizen or officer asks what TAHDCO schemes exist, for the full list of TAHDCO schemes, '
    + 'how many schemes TAHDCO has, or who can apply for TAHDCO schemes.',
  keywords: [
    'list all tahdco schemes', 'tahdco schemes list', 'all tahdco schemes',
    'how many tahdco schemes', 'what tahdco schemes are there',
    'தாட்கோ திட்டங்கள்', 'தாட்கோ திட்டங்கள் பட்டியல்', 'தாட்கோ திட்டம்',
    'tahdco la enna schemes irukku', 'tahdco schemes enna', 'tahdco thittam',
    'who can apply for tahdco', 'tahdco eligibility', 'tahdco income limit',
    'tahdco documents required', 'tahdco application process',
    'tahdco', 'adi dravidar', 'tribal welfare scheme', 'sc st scheme tamil nadu',
  ].join(', '),
  source_reference: `${SRC} (retrieved ${AS_OF})`,
  is_demo: true,
  active: true,
};

function parseArgs() {
  const a = process.argv;
  const get = (f: string, d = '') => { const i = a.indexOf(f); return i >= 0 && a[i + 1] ? a[i + 1] : d; };
  return {
    check: a.includes('--check'),
    live: a.includes('--live'),
    url: get('--url', LIVE_URL).replace(/\/+$/, ''),
    user: get('--user', 'Grievance Officer'),
    pass: get('--pass', 'Officer@123'),
  };
}

function schemeRow(s: Scheme) {
  return {
    /* The scheme's own name leads, so a question naming it matches on title. */
    short_name: `${s.name} — TAHDCO scheme details`,
    full_title: `${s.name} (TAHDCO scheme ${s.no}, Tamil Nadu)`,
    act_type: 'POLICY' as const,
    jurisdiction: 'STATE',
    summary:
      `Eligibility: ${s.eligibility} Financial assistance: ${s.benefit} Conditions: ${s.conditions} `
      + `Documents usually required: community certificate, income certificate, Aadhaar card, family `
      + `card, project report and quotation. (As published on ${SRC}, retrieved ${AS_OF}. Amounts and `
      + `eligibility change by G.O. - verify the current notification before a final determination.)`,
    applies_when: `A citizen asks: ${s.ask.slice(0, 3).join('; ')}`,
    keywords: [...new Set([...s.ask, 'tahdco', s.name.toLowerCase()])].join(', '),
    source_reference: `${SRC} (retrieved ${AS_OF})`,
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
  const rows = [OVERVIEW, ...SCHEMES.map(schemeRow)];
  console.log(`1 overview + ${SCHEMES.length} scheme detail rows = ${rows.length}\n`);

  if (a.check) {
    for (const r of rows) console.log(`  ${r.short_name.slice(0, 70)}`);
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
    const { is_demo, active, ...bindable } = row;
    const dup = db.prepare('SELECT id FROM kb_act WHERE short_name = ?').get(row.short_name);
    if (dup) { upd.run(bindable); updated++; } else { ins.run(bindable); added++; }
  }
  console.log(`local: ${added} added, ${updated} updated`);

  const probes: Array<[string, RegExp]> = [
    ['list all tahdco schemes', /List of all TAHDCO/i],
    ['tahdco schemes list', /List of all TAHDCO/i],
    ['தாட்கோ திட்டங்கள் பட்டியல்', /List of all TAHDCO/i],
    ['tahdco la enna schemes irukku', /List of all TAHDCO/i],
    ['who can apply for tahdco schemes', /List of all TAHDCO/i],
    ['tahdco education loan interest rate', /Education Loan/i],
    ['fast track power supply scheme', /Fast Track/i],
    ['mannin magal thittam eligibility', /Mannin Magal/i],
    ['cleanliness workers welfare board', /Cleanliness Workers/i],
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

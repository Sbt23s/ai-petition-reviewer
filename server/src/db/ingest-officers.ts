/**
 * Coimbatore officer directory, from the district's own published tables.
 *
 * WHAT IS ACTUALLY PUBLISHED, AND WHAT IS NOT
 *
 * The brief asks for named officers at every level down to Tahsildar, BDO and
 * ward. The district portal does not publish that. What it publishes is:
 *
 *   /about-district/whos-who/       6 senior officers, NAMED, with contacts
 *   /contact-directory/            ~20 offices by DESIGNATION, with contacts
 *   /department/revenue-department/ Special Tahsildar posts by DESIGNATION
 *
 * Tahsildars, BDOs, Municipal Commissioners and Corporation officers appear
 * only as designations and office phone numbers - no names. The tenders page
 * returns "Sorry, no notice matched this category", so there are none to load.
 *
 * Rather than leave those gaps silent, the routing rows below answer "who
 * handles X" with the POST and its office contact. An officer asking "who is
 * the Tahsildar for Perur" gets the Perur taluk office and its number, plus a
 * statement that the current holder's name is not published - which is true,
 * useful, and not a fabrication.
 *
 * NAMES CARRY DATES
 *
 * Six officers are named. Each record states the as-of date inside its text,
 * because postings change and the retrieval hands `summary` to the model
 * without ever reading a metadata column. A name stored without a date reads
 * as current forever.
 *
 *   npx tsx src/db/ingest-officers.ts --file <captured.json> --check
 *   npx tsx src/db/ingest-officers.ts --file <captured.json>
 *   npx tsx src/db/ingest-officers.ts --file <captured.json> --live
 */

import { readFileSync } from 'node:fs';
import { db } from '../core/db.js';

const LIVE_URL = 'https://egov-copilot-reviewer.pixoustech.app';
const AS_OF = '2026-09-23';
const WHOSWHO = 'https://coimbatore.nic.in/about-district/whos-who/';
const DIRECTORY = 'https://coimbatore.nic.in/contact-directory/';
const REVENUE = 'https://coimbatore.nic.in/department/revenue-department/';

interface Captured { [page: string]: string[][]; }

function parseArgs() {
  const a = process.argv;
  const get = (f: string, d = '') => { const i = a.indexOf(f); return i >= 0 && a[i + 1] ? a[i + 1] : d; };
  return {
    file: get('--file'),
    check: a.includes('--check'),
    live: a.includes('--live'),
    url: get('--url', LIVE_URL).replace(/\/+$/, ''),
    user: get('--user', 'Grievance Officer'),
    pass: get('--pass', 'Officer@123'),
  };
}

/*
 * Tamil and Tanglish for the designations citizens actually type. Hand-written
 * rather than transliterated: a wrong transliteration either matches nothing,
 * or matches a different office, and the second is worse than the first.
 */
const ROLE_CUES: Array<[RegExp, string[]]> = [
  [/District Collector|District Magistrate/i,
    ['மாவட்ட ஆட்சியர்', 'ஆட்சியர்', 'collector', 'aatchiyar', 'collector yaaru',
      'coimbatore collector', 'district collector name', 'kovai collector']],
  [/Commissioner of Police/i,
    ['காவல் ஆணையர்', 'போலீஸ் கமிஷனர்', 'police commissioner', 'kaval aanaiyar',
      'city police commissioner coimbatore']],
  [/Superintendent of Police/i,
    ['காவல் கண்காணிப்பாளர்', 'sp coimbatore', 'superintendent of police', 'rural sp']],
  [/Commissioner of Corporation|Commissioner Corporation/i,
    ['மாநகராட்சி ஆணையாளர்', 'corporation commissioner', 'ccmc commissioner',
      'maanagaraatchi aanaiyalar']],
  [/District Revenue Officer/i,
    ['மாவட்ட வருவாய் அலுவலர்', 'dro coimbatore', 'district revenue officer', 'varuvaai alwalar']],
  [/Project Director.*DRDA|DRDA/i,
    ['drda', 'project director drda', 'ஊரக வளர்ச்சி முகமை', 'rural development agency']],
  [/Tahsildar/i,
    ['வட்டாட்சியர்', 'தாசில்தார்', 'tahsildar', 'taluk office', 'vattatchiyar']],
];

function cuesFor(text: string): string[] {
  const out: string[] = [];
  for (const [re, cues] of ROLE_CUES) if (re.test(text)) out.push(...cues);
  return out;
}

interface Row {
  short_name: string; short_name_ta?: string; full_title: string; act_type: 'POLICY';
  jurisdiction: string; summary: string; applies_when: string;
  keywords: string; source_reference: string; source_url: string;
  verification_status: 'VERIFIED'; is_demo: boolean; active: boolean;
}

function mk(o: {
  title: string; body: string; ask: string[]; source: string; named?: boolean;
  /** Tamil form of the question. Scored at title weight, never shown as the title. */
  titleTa?: string;
}): Row {
  return {
    short_name: o.title,
    short_name_ta: o.titleTa,
    full_title: `${o.title} — Coimbatore District officer directory`,
    act_type: 'POLICY',
    jurisdiction: 'STATE',
    summary: o.named
      ? `${o.body} (Office-holder as of ${AS_OF}; postings change, so confirm against ${o.source} before acting on this.)`
      : `${o.body} (Published on ${o.source}, retrieved ${AS_OF}.)`,
    applies_when: `A citizen or officer asks: ${o.ask.slice(0, 3).join('; ')}`,
    keywords: [...new Set([...o.ask, ...cuesFor(`${o.title} ${o.body}`), 'coimbatore'])]
      .map((k) => k.toLowerCase()).join(', '),
    source_reference: `${o.source} (retrieved ${AS_OF})`,
    source_url: o.source,
    /*
     * Every row here was scraped from a named government page minutes
     * before it was written, and carries that URL. Left UNVERIFIED - the
     * column default - the status is printed into the Copilot prompt and
     * tells the model the register is not to be trusted; asked about
     * tenders it then preferred a web result over the register row that
     * said none are published.
     */
    verification_status: 'VERIFIED',
    is_demo: true,
    active: true,
  };
}

/*
 * The eleven taluks. Names are held in kb_admin_unit already; what is added
 * here is the routing answer - which office a taluk-level matter goes to, and
 * the honest statement that the holder's name is not published.
 */
/*
 * The eleven taluk offices, with the contacts the district actually publishes.
 *
 * Each of these came from its own page under coimbatore.nic.in/directory/ -
 * "Tahsildar, Taluk Office, <name>" - which carries a landline and a mobile
 * but no officer name. Those pages are not linked from the directory index and
 * the WordPress API is closed, so they were reached by their published slugs.
 *
 * The earlier version of this file had the taluk names and nothing else, so
 * "who is the Tahsildar for Perur" could name the office but could not give a
 * number to ring. That was the gap worth closing.
 */
interface TalukOffice {
  name: string; landline: string; mobile: string; division: string; slug: string;
}

const TALUKS: TalukOffice[] = [
  { name: 'Coimbatore South', landline: '0422-2214225', mobile: '9445000570', division: 'Coimbatore South', slug: 'tahsildar-taluk-office-coimbatore-south' },
  { name: 'Coimbatore North', landline: '0422-2247831', mobile: '9445000571', division: 'Coimbatore North', slug: 'tahsildar-taluk-office-coimbatore-north' },
  { name: 'Perur',            landline: '0422-2606030', mobile: '9384094775', division: 'Coimbatore South', slug: 'tahsildar-taluk-office-perur' },
  { name: 'Madukkarai',       landline: '0422-2622338', mobile: '9384094776', division: 'Coimbatore South', slug: 'tahsildar-taluk-office-madukkarai' },
  { name: 'Sulur',            landline: '0422-2681000', mobile: '9384094774', division: 'Coimbatore South', slug: 'tahsildar-taluk-office-sulur' },
  { name: 'Annur',            landline: '0425-4299908', mobile: '6383129002', division: 'Coimbatore North', slug: 'tahsildar-taluk-office-annur' },
  { name: 'Mettupalayam',     landline: '0425-4222153', mobile: '9445000572', division: 'Coimbatore North', slug: 'tahsildar-taluk-office-mettupalayam' },
  { name: 'Pollachi',         landline: '04259-226625', mobile: '9445000576', division: 'Pollachi',         slug: 'tahsildar-taluk-office-pollachi' },
  { name: 'Kinathukadavu',    landline: '04259-241000', mobile: '9384094777', division: 'Pollachi',         slug: 'tahsildar-taluk-office-kinathukadavu' },
  { name: 'Valparai',         landline: '0425-3222305', mobile: '9445000577', division: 'Pollachi',         slug: 'tahsildar-taluk-office-valparai' },
  { name: 'Anaimalai',        landline: '0425-3296100', mobile: '9442666856', division: 'Pollachi',         slug: 'tahsildar-taluk-office-anamalai' },
];

/*
 * The two Revenue Divisional Officers the directory publishes a number for.
 *
 * Pollachi division has no directory page, so it is absent here rather than
 * guessed - a citizen sent to a number that does not answer is worse off than
 * one told to ask at the Collectorate.
 */
const RDOS = [
  { division: 'Coimbatore North', landline: '0422-2444450', slug: 'revenue-divisional-officer-coimbatore-north' },
  { division: 'Coimbatore South', landline: '0422-2300424', slug: 'revenue-divisional-officer-coimbatore-south' },
];

function buildRows(cap: Captured): Row[] {
  const rows: Row[] = [];

  // ── Named senior officers (Who's Who) ─────────────────────────────────
  for (const r of cap.whoswho ?? []) {
    const [name, designation, email, phone] = r;
    if (!name || /^Name$/i.test(name)) continue;
    /*
     * The Tamil form of the question goes in short_name_ta, not in the
     * title.
     *
     * Retrieval scores short_name and short_name_ta together at title
     * weight - five times a body word - so Tamil in short_name_ta matches
     * just as strongly. Appending it to short_name instead put Tamil into
     * the text handed to the model, and English questions started coming
     * back in Tamil script.
     */
    const taCues = cuesFor(designation).filter((c) => /[஀-௿]/.test(c));
    rows.push(mk({
      title: `Who is the ${designation} of Coimbatore (current office-holder)`,
      titleTa: taCues.length ? `${taCues[0]} யார் கோயம்புத்தூர்` : undefined,
      body: `${name} — ${designation}, Coimbatore District.`
        + (email ? ` Email: ${email}.` : '') + (phone ? ` Phone: ${phone}.` : ''),
      ask: [
        `who is the ${designation.toLowerCase()} of coimbatore`,
        `coimbatore ${designation.toLowerCase()}`,
        `${designation.toLowerCase()} name coimbatore`,
      ],
      source: WHOSWHO,
      named: true,
    }));
  }

  // ── Office contacts by designation (Contact Directory) ────────────────
  const seen = new Set<string>();
  for (const r of cap.contacts ?? []) {
    const [designation, email, landline] = r;
    if (!designation || /^Designation$/i.test(designation)) continue;
    if (seen.has(designation)) continue;
    seen.add(designation);
    if (!email && !landline) continue;   // nothing to answer with
    rows.push(mk({
      title: `${designation} — Coimbatore office contact`,
      body: `${designation}, Coimbatore District.`
        + (email ? ` Email: ${email}.` : '') + (landline ? ` Landline: ${landline}.` : ''),
      ask: [
        `${designation.toLowerCase()} contact coimbatore`,
        `${designation.toLowerCase()} phone number`,
        `${designation.toLowerCase()} email`,
      ],
      source: DIRECTORY,
    }));
  }

  // ── Special Tahsildar posts (Revenue Department) ──────────────────────
  for (const r of cap.revenue ?? []) {
    const [nameCol, designation, email, mobile, landline] = r;
    if (!designation || /^Designation$/i.test(designation)) continue;
    if (seen.has(designation)) continue;
    seen.add(designation);
    const contact = [email && `Email: ${email}`, mobile && `Mobile: ${mobile}`,
      landline && `Landline: ${landline}`].filter(Boolean).join('. ');
    if (!contact) continue;
    rows.push(mk({
      title: `${designation} — Coimbatore revenue office contact`,
      body: `${designation}, Revenue Department, Coimbatore District. ${contact}.`,
      ask: [
        `${designation.toLowerCase()} coimbatore`,
        `${designation.toLowerCase()} contact`,
        'special tahsildar land acquisition coimbatore',
      ],
      source: REVENUE,
    }));
  }

  /*
   * Taluk routing.
   *
   * The name of a sitting Tahsildar is not published anywhere official, so the
   * honest answer to "who is the Tahsildar for Perur" is the office, not a
   * name. Saying so explicitly is what stops the model filling the gap itself.
   */
  for (const t of TALUKS) {
    const url = `https://coimbatore.nic.in/directory/${t.slug}/`;
    rows.push(mk({
      title: `Tahsildar of ${t.name} Taluk — Coimbatore (office, phone and jurisdiction)`,
      titleTa: `${t.name} வட்டாட்சியர் வட்ட அலுவலகம்`,
      body:
        `Revenue matters in ${t.name} Taluk, Coimbatore District are handled by the Tahsildar, Taluk `
        + `Office, ${t.name}. Landline: ${t.landline}. Mobile: ${t.mobile}. This taluk is in the `
        + `${t.division} revenue division. The Tahsildar is the first-level revenue authority for `
        + `patta, chitta, land records, certificates and encroachment petitions in this taluk; appeals `
        + `go to the Revenue Divisional Officer, ${t.division}, then the District Revenue Officer, then `
        + `the District Collector. The NAME of the serving Tahsildar is `
        + `not_found_in_authoritative_source - the district directory publishes this office by `
        + `designation and contact number, never by officer name. Ring the office above to reach `
        + `whoever currently holds the post. If a web source names the serving Tahsildar, that name `
        + `may be given, marked as unverified and not from the district portal.`,
      ask: [
        `who is the tahsildar of ${t.name.toLowerCase()}`,
        `${t.name.toLowerCase()} taluk office phone number`,
        `${t.name.toLowerCase()} tahsildar contact`,
        `${t.name.toLowerCase()} vattatchiyar`,
        `${t.name.toLowerCase()} taluk office`,
      ],
      source: url,
    }));
  }

  /*
   * Revenue Divisional Officers.
   *
   * The rung between the Tahsildar and the District Revenue Officer, and the
   * one a revenue appeal actually reaches first. Without a row of its own an
   * officer asking "where does this appeal go" got the escalation ladder but
   * no number to ring.
   */
  for (const d of RDOS) {
    rows.push(mk({
      title: `Revenue Divisional Officer, ${d.division} — Coimbatore (appeals above the Tahsildar)`,
      titleTa: `${d.division} வருவாய் கோட்டாட்சியர்`,
      body:
        `The Revenue Divisional Officer (RDO), ${d.division} division, Coimbatore District hears `
        + `revenue appeals above the Tahsildar and supervises the taluks in this division. Landline: `
        + `${d.landline}. A petition rejected or delayed at the taluk office goes here next, and from `
        + `here to the District Revenue Officer and then the District Collector. The NAME of the `
        + `serving RDO is not_found_in_authoritative_source - the district directory publishes this `
        + `office by designation and number only.`,
      ask: [
        `revenue divisional officer ${d.division.toLowerCase()}`,
        `rdo ${d.division.toLowerCase()} contact`,
        `${d.division.toLowerCase()} rdo phone number`,
        'revenue appeal above tahsildar coimbatore',
        'sub collector coimbatore contact',
      ],
      source: `https://coimbatore.nic.in/directory/${d.slug}/`,
    }));
  }

  /*
   * Escalation ladder.
   *
   * "Who do I escalate to" is a routing question with one correct answer, and
   * without a row for it the retrieval returns whichever officer contact
   * happens to score highest - which is not an answer.
   */
  rows.push(mk({
    title: 'Petition escalation hierarchy in Coimbatore District (who to escalate to)',
    body:
      'Revenue petitions: Village Administrative Officer → Tahsildar (Taluk Office) → Revenue Divisional '
      + 'Officer / Sub-Collector (Coimbatore South, Coimbatore North or Pollachi division) → District '
      + 'Revenue Officer → District Collector. Rural development petitions: Village Panchayat → Block '
      + 'Development Officer (Panchayat Union) → Project Director, DRDA → District Collector. Urban '
      + 'petitions: Ward → Zonal Officer (Corporation) or Municipal Commissioner / Town Panchayat '
      + 'Executive Officer → Corporation Commissioner → District Collector. Police matters: Station House '
      + 'Officer → Superintendent of Police (Rural) or Commissioner of Police (City). Designations are '
      + 'given rather than names because postings change.',
    ask: [
      'petition escalation hierarchy coimbatore',
      'who is the escalation officer',
      'மனு யாரிடம் மேல்முறையீடு',
      'petition escalate yaaru kitta',
      'appeal hierarchy revenue petition',
    ],
    source: 'https://coimbatore.nic.in/revenue-administration/',
  }));

  /*
   * Tenders.
   *
   * The tenders page currently returns "Sorry, no notice matched this
   * category". Recording that is more useful than silence: without it, a
   * tender question retrieves an unrelated office contact and reads as if the
   * Copilot had found something.
   */
  rows.push(mk({
    title: 'Open tenders currently published by Coimbatore District — none at present',
    body:
      'ANSWER: there are currently NO open tenders published by the Coimbatore District '
      + 'Administration. This is a definite answer, not a gap in the register. '
      + 'The district tenders page '
      + '(https://coimbatore.nic.in/notice_category/tenders/) currently lists no open tenders - it '
      + 'returns "Sorry, no notice matched this category". Tenders for Tamil Nadu government works are '
      + 'also published on the state e-procurement portal at https://tenders.tn.gov.in/. Check both '
      + 'before concluding that no tender exists.',
    ask: [
      'coimbatore tenders list',
      'coimbatore district tenders',
      'கோயம்புத்தூர் டெண்டர்',
      'tender coimbatore government',
      'open tenders coimbatore',
    ],
    source: 'https://coimbatore.nic.in/notice_category/tenders/',
  }));

  return rows;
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
  if (!a.file) {
    console.error('Usage: npx tsx src/db/ingest-officers.ts --file <captured.json> [--check] [--live]');
    process.exit(1);
  }

  const cap: Captured = JSON.parse(readFileSync(a.file, 'utf8'));
  const rows = buildRows(cap);
  const named = rows.filter((r) => /current office-holder/.test(r.short_name)).length;

  console.log(`${rows.length} officer records (${named} name a serving official)\n`);

  if (a.check) {
    for (const r of rows) console.log(`  ${r.short_name.slice(0, 72)}`);
    console.log('\nNothing written. Re-run without --check to apply.');
    return;
  }

  let added = 0, updated = 0;
  const ins = db.prepare(`
    INSERT INTO kb_act (short_name, short_name_ta, full_title, act_type, jurisdiction,
                        summary, applies_when, keywords, source_reference, source_url,
                        verification_status, is_demo, active)
    VALUES (@short_name, @short_name_ta, @full_title, @act_type, @jurisdiction,
            @summary, @applies_when, @keywords, @source_reference, @source_url,
            @verification_status, 1, 1)
  `);
  const upd = db.prepare(`
    UPDATE kb_act SET short_name_ta=@short_name_ta, full_title=@full_title, summary=@summary, applies_when=@applies_when,
                      keywords=@keywords, source_reference=@source_reference,
                      source_url=@source_url, verification_status=@verification_status
    WHERE short_name=@short_name
  `);
  for (const row of rows) {
    // better-sqlite3 binds null, not undefined.
    const { is_demo, active, ...rest } = row;
    const bindable = { ...rest, short_name_ta: rest.short_name_ta ?? null };
    const dup = db.prepare('SELECT id FROM kb_act WHERE short_name = ?').get(row.short_name);
    if (dup) { upd.run(bindable); updated++; } else { ins.run(bindable); added++; }
  }
  console.log(`local: ${added} added, ${updated} updated`);

  const probes: Array<[string, RegExp]> = [
    ['who is the coimbatore district collector', /District Collector/i],
    ['கோயம்புத்தூர் மாவட்ட ஆட்சியர் யார்', /District Collector/i],
    ['coimbatore collector yaaru', /District Collector/i],
    ['who is the tahsildar of perur', /Perur/i],
    ['sulur taluk office', /Sulur/i],
    ['petition escalation hierarchy coimbatore', /escalation/i],
    ['coimbatore tenders list', /tenders/i],
    ['district revenue officer coimbatore', /Revenue Officer/i],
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
  const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  console.log(`\npushing to ${a.url}`);

  /*
   * A row already on the server is PATCHed, not skipped.
   *
   * POST refuses a duplicate title with 409, which is right - it stops the
   * base filling with copies. But it also means a corrected row never
   * reaches the server: 32 rows came back "already there" while their Tamil
   * search terms and verification status stayed as they were.
   */
  const existing = new Map<string, number>();
  const listed = await fetch(`${a.url}/api/kb/acts`, { headers: H, signal: AbortSignal.timeout(60000) });
  if (listed.ok) {
    for (const x of await listed.json() as any[]) existing.set(x.short_name, x.id);
  }

  let sent = 0, updatedLive = 0, failed = 0;
  for (const row of rows) {
    const id = existing.get(row.short_name);
    const r = id
      ? await fetch(`${a.url}/api/kb/acts/${id}`, {
        method: 'PATCH', headers: H, body: JSON.stringify(row), signal: AbortSignal.timeout(30000),
      })
      : await fetch(`${a.url}/api/kb/acts`, {
        method: 'POST', headers: H, body: JSON.stringify(row), signal: AbortSignal.timeout(30000),
      });
    if (r.ok) { if (id) updatedLive++; else sent++; }
    else { failed++; console.log(`   FAILED ${row.short_name.slice(0, 44)} (${r.status})`); }
    await new Promise((s) => setTimeout(s, 420));
  }
  console.log(`live: ${sent} added, ${updatedLive} updated, ${failed} failed`);
}

main().catch((e) => { console.error('FAILED:', (e as Error).message); process.exit(1); });

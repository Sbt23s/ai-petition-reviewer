/**
 * District department offices, from each department's own page.
 *
 * WHAT THESE ANSWER
 *
 * "Which office handles a TAHDCO loan petition, and what is its number?" The
 * register already held the escalation ladder and the revenue chain; what was
 * missing was the department offices a citizen is actually sent to.
 *
 * WHERE THE DATA COMES FROM
 *
 * Each department has a page under coimbatore.nic.in whose "Contacts"
 * accordion carries the office address, the phone and the head-of-department
 * DESIGNATION. The pages are built with a page builder, so the department's
 * own details sit inside that one panel while everything around it is the site
 * navigation repeated on every page - a plain text sweep returns the menu,
 * not the department.
 *
 * NO NAMES
 *
 * None of these pages names the serving officer, only the post. So do the
 * rows: they give the designation, the office and the number, and say the name
 * is not published rather than filling the gap from elsewhere.
 *
 *   npx tsx src/db/ingest-department-offices.ts --check
 *   npx tsx src/db/ingest-department-offices.ts
 *   npx tsx src/db/ingest-department-offices.ts --live
 */

import { db } from '../core/db.js';

const LIVE_URL = 'https://egov-copilot-reviewer.pixoustech.app';
const AS_OF = '2026-09-23';

interface DeptOffice {
  /** Department as the district names it. */
  name: string;
  /** Tamil, for retrieval - hand-written, not transliterated. */
  nameTa: string;
  /** The post that heads it. The page gives this; it never gives a name. */
  hod: string;
  office: string;
  phone: string;
  path: string;
  /** What a citizen brings to this office. */
  handles: string;
  /** Words a citizen or officer would actually type. */
  cues: string[];
}

/*
 * Read from each department's Contacts panel on 2026-09-23. Departments whose
 * panel published no phone - Agriculture, Education, Highways - are absent
 * rather than carrying a number from somewhere else.
 */
const DEPARTMENTS: DeptOffice[] = [
  {
    name: 'TAHDCO (Tamil Nadu Adi Dravidar Housing and Development Corporation)',
    nameTa: 'தாட்கோ ஆதிதிராவிடர் வளர்ச்சிக் கழகம்',
    hod: 'District Manager, TAHDCO',
    office: 'District Manager Office, TAHDCO, Dr. Balasundaram Road, Coimbatore 641018',
    phone: '0422-2240111',
    path: '/tahdco/',
    handles: 'TAHDCO loan and subsidy applications, self-employment schemes, housing assistance and '
      + 'training schemes for Adi Dravidar and Tribal beneficiaries',
    cues: ['tahdco office coimbatore', 'tahdco district manager', 'tahdco loan apply',
      'tahdco contact number', 'தாட்கோ அலுவலகம்', 'tahdco scheme enga apply pannanum'],
  },
  {
    name: 'District Backward Classes Welfare',
    nameTa: 'மாவட்ட பிற்படுத்தப்பட்டோர் நலத்துறை',
    hod: 'District Backward Classes Welfare Officer',
    office: 'District Backward Classes Welfare Office, Collectorate Building, Coimbatore',
    phone: '0422-2300404',
    path: '/district-backward-classes-welfare/',
    handles: 'BC, MBC and Denotified Communities welfare schemes, hostels, scholarships and '
      + 'community welfare matters',
    cues: ['backward classes welfare office coimbatore', 'bc mbc welfare officer', 'bc hostel coimbatore',
      'bc scholarship office', 'பிற்படுத்தப்பட்டோர் நலத்துறை', 'bc welfare officer contact'],
  },
  {
    name: 'Medical and Rural Health Services',
    nameTa: 'மருத்துவ மற்றும் ஊரக நல சேவைகள்',
    hod: 'Joint Director of Medical and Rural Health Services',
    office: 'Office of the Joint Director of Medical and Rural Health Services, 219 Race Course Road, Coimbatore 641047',
    phone: '0422-2220364',
    path: '/health/',
    handles: 'government hospital and primary health centre matters, rural health services and '
      + 'public health complaints in the district',
    cues: ['district health officer coimbatore', 'joint director health services', 'health department coimbatore',
      'government hospital complaint', 'சுகாதாரத் துறை கோயம்புத்தூர்', 'health office contact number'],
  },
  {
    name: 'District Industries Centre',
    nameTa: 'மாவட்ட தொழில் மையம்',
    hod: 'General Manager, District Industries Centre',
    office: 'District Industries Centre, No. 2 Raja Street, Town Hall, Coimbatore 641001',
    phone: '0422-2391678',
    path: '/industry/',
    handles: 'MSME registration, industrial subsidy and incentive applications, entrepreneur '
      + 'assistance schemes and industrial grievances',
    cues: ['district industries centre coimbatore', 'dic general manager', 'msme registration coimbatore',
      'industry subsidy apply', 'மாவட்ட தொழில் மையம்', 'dic contact number'],
  },
  {
    name: 'Labour Welfare and Skill Development',
    nameTa: 'தொழிலாளர் நலன் மற்றும் திறன் மேம்பாட்டுத் துறை',
    hod: 'Assistant Commissioner of Labour (Social Security Scheme)',
    office: 'Office of the Assistant Commissioner of Labour (Social Security Scheme), 1847 Trichy Road, Ramanathapuram, Coimbatore 641045',
    phone: '0422-2324988',
    path: '/labour-welfare-and-skill-development/',
    handles: 'labour welfare board registration, unorganised workers social security schemes, '
      + 'wage and workplace grievances',
    cues: ['labour officer coimbatore', 'assistant commissioner of labour', 'labour welfare board coimbatore',
      'wage complaint office', 'தொழிலாளர் நல அலுவலகம்', 'labour office contact'],
  },
  {
    name: 'Animal Husbandry',
    nameTa: 'கால்நடை பராமரிப்புத் துறை',
    hod: 'Regional Joint Director, Animal Husbandry',
    office: 'Office of the Regional Joint Director, Veterinary Poly Clinic Campus, Townhall, Coimbatore 641001',
    phone: '0422-2381900',
    path: '/animal-husbandry-department-2/',
    handles: 'veterinary services, cattle and livestock schemes, and animal husbandry subsidy matters',
    cues: ['animal husbandry coimbatore', 'veterinary office coimbatore', 'cattle scheme apply',
      'கால்நடை துறை', 'veterinary poly clinic coimbatore'],
  },
  {
    name: 'Horticulture and Plantation Crops',
    nameTa: 'தோட்டக்கலை மற்றும் பெருந்தோட்டப் பயிர்கள் துறை',
    hod: 'Deputy Director of Horticulture',
    office: 'Deputy Director of Horticulture, 1422 Thadagam Road, GCT Post, Coimbatore 641013',
    phone: '90809 92549',
    path: '/department-of-horticulture-plantation-crops/',
    handles: 'horticulture subsidy schemes, drip irrigation and precision farming assistance, '
      + 'nursery and plantation crop support',
    cues: ['horticulture office coimbatore', 'deputy director horticulture', 'drip irrigation subsidy',
      'தோட்டக்கலைத் துறை', 'horticulture scheme apply coimbatore'],
  },
];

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

interface Row {
  short_name: string; short_name_ta?: string; full_title: string; act_type: 'POLICY';
  jurisdiction: string; summary: string; applies_when: string;
  keywords: string; source_reference: string; source_url: string;
  verification_status: 'VERIFIED'; is_demo: boolean; active: boolean;
}

function buildRows(): Row[] {
  return DEPARTMENTS.map((d) => {
    const url = `https://coimbatore.nic.in${d.path}`;
    return {
      short_name: `${d.name} — Coimbatore district office, contact and what it handles`,
      short_name_ta: d.nameTa,
      full_title: `${d.name} — Coimbatore District department office`,
      act_type: 'POLICY' as const,
      jurisdiction: 'STATE',
      summary:
        `In Coimbatore District, ${d.handles} are handled by the ${d.hod}. Office: ${d.office}. `
        + `Phone: ${d.phone}. Petitions on these matters are submitted here; if unresolved they are `
        + `escalated to the District Collector through the Collectorate. The NAME of the serving `
        + `officer is not_found_in_authoritative_source - the department page publishes this post by `
        + `designation and contact only. Ring the office above to reach whoever currently holds it. If a `
        + `web source names the serving officer, that name may be given, marked as unverified. `
        + `(Published on ${url}, retrieved ${AS_OF}.)`,
      applies_when: `A citizen or officer asks: ${d.cues.slice(0, 3).join('; ')}`,
      keywords: [...new Set([...d.cues, d.hod.toLowerCase(), d.name.toLowerCase(), 'coimbatore',
        'which office', 'department contact'])].map((k) => k.toLowerCase()).join(', '),
      source_reference: `${url} (retrieved ${AS_OF})`,
      source_url: url,
      verification_status: 'VERIFIED' as const,
      is_demo: true,
      active: true,
    };
  });
}

/** Mirrors the agent's scoring, so a pass here means a real pass. */
function retrievalCheck(question: string): { name: string; score: number } | null {
  const tok = (s: string) =>
    String(s ?? '').toLowerCase().split(/[^a-z0-9஀-௿]+/).filter((t) => t.length > 2);
  const terms = tok(question);
  if (!terms.length) return null;
  const rows = db.prepare(
    'SELECT short_name, short_name_ta, summary, applies_when, keywords FROM kb_act WHERE active = 1',
  ).all() as any[];
  const scored = rows.map((r) => {
    const hay = new Set(tok([r.short_name, r.short_name_ta, r.summary, r.applies_when, r.keywords].join(' ')));
    const title = new Set(tok([r.short_name, r.short_name_ta].join(' ')));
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
  const rows = buildRows();
  console.log(`${rows.length} department office records\n`);

  if (a.check) {
    for (const r of rows) console.log(`  ${r.short_name.slice(0, 74)}`);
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
    UPDATE kb_act SET short_name_ta=@short_name_ta, full_title=@full_title, summary=@summary,
                      applies_when=@applies_when, keywords=@keywords,
                      source_reference=@source_reference, source_url=@source_url,
                      verification_status=@verification_status
    WHERE short_name=@short_name
  `);
  for (const row of rows) {
    const { is_demo, active, ...rest } = row;
    const bindable = { ...rest, short_name_ta: rest.short_name_ta ?? null };
    const dup = db.prepare('SELECT id FROM kb_act WHERE short_name = ?').get(row.short_name);
    if (dup) { upd.run(bindable); updated++; } else { ins.run(bindable); added++; }
  }
  console.log(`local: ${added} added, ${updated} updated`);

  const probes: Array<[string, RegExp]> = [
    ['tahdco office coimbatore contact', /TAHDCO/i],
    ['district industries centre coimbatore', /Industries/i],
    ['labour officer coimbatore contact', /Labour/i],
    ['backward classes welfare officer coimbatore', /Backward Classes/i],
    ['veterinary office coimbatore', /Animal Husbandry/i],
    ['horticulture subsidy office coimbatore', /Horticulture/i],
  ];
  let pass = 0;
  for (const [q, want] of probes) {
    const hit = retrievalCheck(q);
    if (hit && want.test(hit.name)) pass++;
    else console.log(`  MISS "${q}" -> ${hit ? hit.name.slice(0, 52) : 'NOTHING'}`);
  }
  console.log(`retrieval: ${pass}/${probes.length} probes reach the right record`);

  if (!a.live) { console.log('\nLocal only. Re-run with --live to push to the server.'); return; }

  const token = await login(a.url, a.user, a.pass);
  const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  console.log(`\npushing to ${a.url}`);
  const existing = new Map<string, number>();
  const listed = await fetch(`${a.url}/api/kb/acts`, { headers: H, signal: AbortSignal.timeout(60000) });
  if (listed.ok) for (const x of await listed.json() as any[]) existing.set(x.short_name, x.id);

  let sent = 0, updatedLive = 0, failed = 0;
  for (const row of rows) {
    const id = existing.get(row.short_name);
    const r = id
      ? await fetch(`${a.url}/api/kb/acts/${id}`, { method: 'PATCH', headers: H, body: JSON.stringify(row), signal: AbortSignal.timeout(30000) })
      : await fetch(`${a.url}/api/kb/acts`, { method: 'POST', headers: H, body: JSON.stringify(row), signal: AbortSignal.timeout(30000) });
    if (r.ok) { if (id) updatedLive++; else sent++; }
    else { failed++; console.log(`   FAILED ${row.short_name.slice(0, 44)} (${r.status})`); }
    await new Promise((s) => setTimeout(s, 420));
  }
  console.log(`live: ${sent} added, ${updatedLive} updated, ${failed} failed`);
}

main().catch((e) => { console.error('FAILED:', (e as Error).message); process.exit(1); });

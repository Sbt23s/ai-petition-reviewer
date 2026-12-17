/**
 * Ingest the Coimbatore district profile as retrievable knowledge.
 *
 * WHAT THIS IS FOR
 *
 * The Copilot could already answer "which office receives this petition". It
 * could not answer "what is Coimbatore's population", "which crops grow here"
 * or "what industries does the district have" - the district profile existed
 * only as a 6,000-character prompt block that was included wholesale or not at
 * all, and never as rows the retrieval could select from.
 *
 * WHY CHUNKS RATHER THAN DOCUMENTS
 *
 * One row per JSON file would mean a question about coconut cultivation
 * retrieves the entire agriculture document, including the irrigation and soil
 * sections that have nothing to do with it. Each fact therefore becomes its own
 * row with its own keywords, which is what lets "Coimbatore population" and
 * "கோயம்புத்தூர் மக்கள் தொகை" reach the same short answer.
 *
 * TIME-SENSITIVE FACTS
 *
 * Population is Census 2011; rainfall is 2023-24; GDDP is 2022-23. Every such
 * figure carries its reference year INSIDE the text, not just in metadata,
 * because the retrieval passes text to the model and metadata is not read. A
 * 2011 population presented as today's is the most likely wrong answer this
 * dataset could produce.
 *
 *   npx tsx src/db/ingest-district-profile.ts --check
 *   npx tsx src/db/ingest-district-profile.ts
 *   npx tsx src/db/ingest-district-profile.ts --live
 */

import { db } from '../core/db.js';

const PORTAL = 'https://coimbatore.nic.in/';
const TRACKER = 'https://tnclimatetracker.tn.gov.in/districtprofile/coimbatore';
const LIVE_URL = 'https://egov-copilot-reviewer.pixoustech.app';
const RETRIEVED = '2026-09-23';

interface Chunk {
  id: string;
  category: string;
  title: string;
  /** The answer itself. Reference years belong in here, not only in metadata. */
  text: string;
  /** Phrasings a citizen or officer would actually type, in all three forms. */
  ask: string[];
  source: string;
}

/*
 * Every figure below is transcribed from the supplied dataset, which cites the
 * district portal and the Tamil Nadu Climate Tracker. Nothing is rounded,
 * updated or inferred: where the source gives a year, the year travels with
 * the number.
 */
const CHUNKS: Chunk[] = [
  // ── identity ──────────────────────────────────────────────────────────
  {
    id: 'CBE-IDENTITY-001',
    category: 'identity',
    title: 'Coimbatore Kovai Manchester of South India profile',
    text: 'Coimbatore District (கோயம்புத்தூர் மாவட்டம், commonly கோவை / Kovai) is in Tamil Nadu, India. '
      + 'Headquarters: Coimbatore. Area: 4,723 sq km. Known as the "Manchester of South India" and the '
      + 'textile capital of South India. It is an industrial district covering textiles, engineering, pump '
      + 'manufacturing, IT and services, agriculture, and is a gateway to the Western Ghats.',
    ask: ['coimbatore district identity', 'கோயம்புத்தூர் மாவட்டம் பற்றி', 'kovai district about',
      'why is coimbatore called manchester of south india', 'coimbatore area sq km'],
    source: PORTAL,
  },
  {
    id: 'CBE-IDENTITY-002',
    category: 'identity',
    title: 'Coimbatore taluks divisions blocks constituencies count',
    text: 'Coimbatore District administration: 3 revenue divisions, 11 taluks, 295 revenue villages, '
      + '13 development blocks, 227 panchayat villages, 1 municipal corporation, 3 municipalities, '
      + '37 town panchayats, 2 Lok Sabha constituencies and 10 assembly constituencies.',
    ask: ['how many taluks in coimbatore', 'கோயம்புத்தூரில் எத்தனை வட்டங்கள்',
      'coimbatore la evlo taluks', 'coimbatore revenue divisions count',
      'coimbatore assembly constituencies'],
    source: PORTAL,
  },

  // ── history ───────────────────────────────────────────────────────────
  {
    id: 'CBE-HISTORY-001',
    category: 'history',
    title: 'Coimbatore history Kongu Nadu Sangam age rulers',
    text: 'Coimbatore formed part of the Kongu Nadu (கொங்கு நாடு) region, with a history the district '
      + 'administration traces to the Sangam age. The area was successively associated with the early '
      + 'Cholas, Rashtrakutas, Chalukyas, Pandyas, Hoysalas and the Vijayanagara Empire.',
    ask: ['coimbatore history', 'கோயம்புத்தூர் வரலாறு', 'kovai history', 'kongu nadu',
      'coimbatore sangam age'],
    source: `${PORTAL}history/`,
  },
  {
    id: 'CBE-HISTORY-002',
    category: 'history',
    title: 'Coimbatore district formation Tiruppur bifurcation milestones',
    text: 'Administrative milestones: 1804 - Coimbatore areas merged for revenue administration under one '
      + 'District Collector. 1868 - Nilgiris bifurcated from Coimbatore. 2008 - Tiruppur District formed '
      + 'from parts of Coimbatore and Erode. 2014 - Madukkarai and Perur taluks created by reorganising '
      + 'Coimbatore South taluk. 2018 - Anaimalai taluk created by bifurcating Pollachi taluk.',
    ask: ['when was tiruppur district formed', 'coimbatore district formation history',
      'எப்போது திருப்பூர் மாவட்டம் உருவானது', 'anaimalai taluk created when'],
    source: `${PORTAL}history/`,
  },

  // ── geography and climate ─────────────────────────────────────────────
  {
    id: 'CBE-GEO-001',
    category: 'geography',
    title: 'Coimbatore geography Palakkad Gap Western Ghats Anaimalai hills',
    text: 'Coimbatore covers 4,723 sq km in western Tamil Nadu, in the Kongu region beside the Western '
      + 'Ghats. The Palakkad Gap, roughly 25 km wide, influences local climate and allows air movement '
      + 'between Kerala and Tamil Nadu. Hill regions include the Anaimalai Hills, Valparai, Siruvani Hills '
      + 'and the Karamadai forest region. The district lies in the rain-shadow of the Western Ghats.',
    ask: ['coimbatore geography', 'palakkad gap', 'கோயம்புத்தூர் புவியியல்',
      'coimbatore western ghats', 'anaimalai hills'],
    source: `${PORTAL}about-district/`,
  },
  {
    id: 'CBE-CLIMATE-001',
    category: 'climate',
    title: 'Coimbatore climate rainfall temperature',
    text: 'Coimbatore falls in the Western agro-climatic region. In 2022-23 the average annual temperature '
      + 'ranged from a minimum of 20.7 C to a maximum of 35.2 C. Average annual rainfall in 2023-24 was '
      + '1,510 mm. Climate is shaped by the Western Ghats, the Palakkad Gap, elevation and monsoon '
      + 'patterns. These figures vary year to year and must always be quoted with their reference year.',
    ask: ['coimbatore rainfall', 'coimbatore temperature', 'கோயம்புத்தூர் மழையளவு',
      'kovai climate', 'coimbatore weather average'],
    source: TRACKER,
  },

  // ── water ─────────────────────────────────────────────────────────────
  {
    id: 'CBE-WATER-001',
    category: 'water_resources',
    title: 'Coimbatore Noyyal river Siruvani dams water bodies',
    text: 'The Noyyal River (நொய்யல் ஆறு) is historically central to Coimbatore. Major water bodies and '
      + 'projects include Siruvani Dam, Pillur Dam, Aliyar Dam and Ukkadam Lake, with hill water sources '
      + 'in the Siruvani Hills, Western Ghats and Anaimalai Hills.',
    ask: ['noyyal river', 'நொய்யல் ஆறு', 'siruvani water', 'coimbatore rivers',
      'coimbatore dams', 'kovai water bodies'],
    source: `${PORTAL}`,
  },
  {
    id: 'CBE-WATER-002',
    category: 'water_resources',
    title: 'Coimbatore groundwater recharge water demand statistics',
    text: 'For 2024, Coimbatore district reported annual groundwater recharge of 57,003.58 ham, an annual '
      + 'extractable groundwater resource of 51,644.16 ham, and estimated water demand of 488.92 MLD. '
      + 'Water management topics include groundwater management, urban water supply, irrigation, drinking '
      + 'water, rainwater harvesting and lake restoration.',
    ask: ['coimbatore groundwater', 'coimbatore water demand', 'கோயம்புத்தூர் நிலத்தடி நீர்',
      'coimbatore water resources statistics'],
    source: TRACKER,
  },

  // ── demographics ──────────────────────────────────────────────────────
  {
    id: 'CBE-DEMO-001',
    category: 'demographics',
    title: 'Coimbatore population Census 2011 demographics',
    text: 'As per Census 2011, Coimbatore District had a total population of 3,458,045 - 1,729,297 male '
      + 'and 1,728,748 female. The urban share was 75.73% and rural 24.27%. This is the 2011 Census '
      + 'figure and is NOT the current population; use a newer official estimate when answering about '
      + 'today.',
    ask: ['coimbatore population', 'கோயம்புத்தூர் மக்கள் தொகை', 'coimbatore population enna',
      'kovai population', 'coimbatore urban rural population'],
    source: PORTAL,
  },

  // ── economy ───────────────────────────────────────────────────────────
  {
    id: 'CBE-ECONOMY-001',
    category: 'economy',
    title: 'Coimbatore textile pump wet grinder industries economy',
    text: 'Coimbatore is a major industrial district. Key sectors: textiles (cotton textiles, yarn, dyed '
      + 'fabric, knitwear, home furnishings), pump and motor manufacturing, automobile components, textile '
      + 'machinery, wet grinders (the Coimbatore Wet Grinder holds a Geographical Indication), information '
      + 'technology and BPO, agro and food processing, and jewellery manufacturing. It is known as the '
      + 'Manchester of South India and as a pump city and engineering hub.',
    ask: ['coimbatore industries', 'கோவையில் என்ன தொழில்கள் உள்ளன', 'coimbatore famous industries',
      'coimbatore textile industry', 'கோயம்புத்தூர் ஜவுளி தொழில்', 'wet grinder coimbatore',
      'coimbatore pump manufacturing'],
    source: `${PORTAL}economy/`,
  },
  {
    id: 'CBE-ECONOMY-002',
    category: 'economy',
    title: 'Coimbatore GDDP district domestic product',
    text: 'For 2022-23, Coimbatore district GDDP at constant prices was 9,476,876 lakh, approximately 6.5% '
      + 'of Tamil Nadu. This is a 2022-23 figure and should be quoted with that year.',
    ask: ['coimbatore gddp', 'coimbatore district economy size', 'coimbatore gdp contribution'],
    source: TRACKER,
  },

  // ── agriculture ───────────────────────────────────────────────────────
  {
    id: 'CBE-AGRI-001',
    category: 'agriculture',
    title: 'Coimbatore agriculture coconut crops cultivation',
    text: 'Coconut is the major plantation crop of Coimbatore district. Other major crops include millets, '
      + 'pulses, oilseeds, cotton, sugarcane, banana and cholam. Official figures: geographical area '
      + '367,097 ha, net cultivated area 165,260 ha, coconut area 85,831 ha. The current climate profile '
      + 'reports net sown area 1,600.50 sq km and gross cropped area 1,674.81 sq km.',
    ask: ['coimbatore agriculture crops', 'கோயம்புத்தூரில் முக்கிய பயிர்கள்',
      'coimbatore la agriculture crops', 'coconut cultivation coimbatore',
      'coimbatore main crop'],
    source: `${PORTAL}agriculture/`,
  },

  // ── education ─────────────────────────────────────────────────────────
  {
    id: 'CBE-EDU-001',
    category: 'education',
    title: 'Coimbatore universities TNAU Bharathiar Anna colleges',
    text: 'Coimbatore is a major educational centre. Universities include Tamil Nadu Agricultural '
      + 'University (TNAU, 1971), Bharathiar University (1982), Anna University Coimbatore (2007), '
      + 'Karunya University (1986), Avinashilingam University (1987), Amrita University (2003) and '
      + 'Karpagam University (2005). Historic institutions include Government Arts College (1875-76), '
      + 'Forest College and Research Institute (1916), Government College of Technology, Coimbatore '
      + 'Medical College (1966) and Government Law College (1978).',
    ask: ['coimbatore universities', 'கோவையில் பல்கலைக்கழகங்கள்', 'coimbatore colleges',
      'tnau established', 'bharathiar university', 'coimbatore education'],
    source: `${PORTAL}education/`,
  },

  // ── health ────────────────────────────────────────────────────────────
  {
    id: 'CBE-HEALTH-001',
    category: 'health',
    title: 'Coimbatore government hospitals CMCH health facilities',
    text: 'Coimbatore district health services are under the Joint Director, Medical and Rural Health '
      + 'Services, with 13 government hospitals. Major facilities: Government Coimbatore Medical College '
      + 'Hospital (Trichy Road), Government ESI Medical College and Hospital (Singanallur), and Government '
      + 'Hospitals at Mettupalayam, Pollachi and Valparai. Services include dialysis, 24-hour CEmONC, '
      + 'newborn care, trauma care, CT scan, mental health OP, dental, geriatric care, family planning, '
      + 'non-communicable disease treatment, the Chief Minister Comprehensive Health Insurance Scheme and '
      + 'Innuyir Kappom - Nammai Kakkum 48. Verify hospital contact details against the current official '
      + 'directory before acting on them.',
    ask: ['coimbatore government hospitals', 'கோவையில் அரசு மருத்துவமனைகள்',
      'coimbatore hospital list', 'cmch coimbatore', 'government hospital pollachi'],
    source: `${PORTAL}health/`,
  },

  // ── infrastructure and transport ──────────────────────────────────────
  {
    id: 'CBE-INFRA-001',
    category: 'infrastructure',
    title: 'Coimbatore TIDEL CODISSIA infrastructure power capacity',
    text: 'Major infrastructure includes Coimbatore International Airport, TIDEL Park, CODISSIA Trade '
      + 'Centre, the Coimbatore Collectorate, Ukkadam Lake, Pillur Dam and Aliyar Dam. For 2023-24 the '
      + 'district reported installed capacity of 730.1 MW, all renewable, generating 1,317 MU.',
    ask: ['coimbatore infrastructure', 'tidel park coimbatore', 'codissia',
      'coimbatore power capacity', 'coimbatore renewable energy'],
    source: TRACKER,
  },
  {
    id: 'CBE-TRANSPORT-001',
    category: 'transport',
    title: 'Coimbatore airport railway station highways transport',
    text: 'Air: Coimbatore International Airport connects major Indian cities and international '
      + 'destinations. Rail: major stations are Coimbatore Junction, Coimbatore North, Podanur, Pollachi '
      + 'and Mettupalayam. National highways: NH 81 (towards Karur/Tiruchirappalli), NH 83 (Pollachi/'
      + 'Dindigul/Nagapattinam), NH 181 (Mettupalayam/Ooty direction), NH 544 (Salem-Coimbatore-Palakkad-'
      + 'Thrissur) and NH 948 (Karnataka direction). Bus services connect Tamil Nadu, Kerala, Karnataka, '
      + 'Puducherry and Andhra Pradesh.',
    ask: ['coimbatore airport', 'coimbatore railway station', 'coimbatore roads',
      'கோயம்புத்தூர் போக்குவரத்து', 'how to reach coimbatore', 'coimbatore national highways'],
    source: `${PORTAL}how-to-reach/`,
  },

  // ── tourism ───────────────────────────────────────────────────────────
  {
    id: 'CBE-TOURISM-001',
    category: 'tourism',
    title: 'Coimbatore tourist places Valparai Monkey Falls Kutralam',
    text: 'Major tourist destinations: Valparai (வால்பாறை) hill station, Aliyar Dam, Monkey Falls '
      + '(குரங்கு நீர்வீழ்ச்சி), Kovai Kutralam (கோவை குற்றாலம்), Siruvani Dam, Cholayar Dam, Pillur Dam, '
      + 'Baralikaadu eco-tourism, Salim Ali Ornithology Centre, Regional Science Centre, Gass Forest '
      + 'Museum, G.D. Naidu Automobile Museum and the TNAU Botanical Garden.',
    ask: ['coimbatore tourist places', 'கோவையில் சுற்றுலா தலங்கள்', 'coimbatore la tourist places enna',
      'valparai', 'monkey falls', 'kovai kutralam', 'coimbatore famous places'],
    source: `${PORTAL}tourism/`,
  },
  {
    id: 'CBE-TOURISM-002',
    category: 'tourism',
    title: 'Coimbatore temples Marudamalai Perur Eachanari',
    text: 'Major religious destinations include Perur Pateeswarar Temple (பேரூர் பட்டீஸ்வரர் கோயில்), '
      + 'Marudamalai Murugan Temple (மருதமலை முருகன் கோயில்) and Eachanari Vinayagar Temple '
      + '(ஈச்சனாரி விநாயகர் கோயில்).',
    ask: ['coimbatore temples', 'கோயம்புத்தூர் கோயில்கள்', 'marudamalai temple',
      'perur temple', 'eachanari vinayagar'],
    source: `${PORTAL}tourist-places/`,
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

/** Retrieval cues: the asked phrasings, plus distinctive words from the title. */
function keywordsFor(c: Chunk): string {
  const out = new Set<string>();
  const add = (s: string) => { const t = s.trim().toLowerCase(); if (t.length > 2) out.add(t); };
  for (const q of c.ask) add(q);
  add('coimbatore');
  add('கோயம்புத்தூர்');
  add('kovai');
  add(c.category.replace(/_/g, ' '));
  return [...out].join(', ');
}

function toRow(c: Chunk) {
  return {
    short_name: c.title,
    full_title: `${c.title} — Coimbatore District Profile (${c.category})`,
    /*
     * POLICY, not ACT. These are district facts, not statutes, and an ACT row
     * can be cited by the Copilot as the legal basis for a decision.
     */
    act_type: 'POLICY' as const,
    jurisdiction: 'STATE',
    summary: c.text,
    applies_when: `A citizen or officer asks: ${c.ask.slice(0, 3).join('; ')}`,
    keywords: keywordsFor(c),
    source_reference: `Coimbatore District Administration — ${c.source} (retrieved ${RETRIEVED})`,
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
  const rows = CHUNKS.map(toRow);
  console.log(`${CHUNKS.length} district-profile chunks\n`);

  if (a.check) {
    for (const c of CHUNKS) console.log(`  ${c.id.padEnd(20)} ${c.category.padEnd(16)} ${c.title}`);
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
    const dup = db.prepare('SELECT id FROM kb_act WHERE short_name = ?').get(row.short_name);
    if (dup) { upd.run(row); updated++; } else { ins.run(row); added++; }
  }
  console.log(`local: ${added} added, ${updated} updated`);

  // Verify every asked phrasing reaches its own chunk.
  let checked = 0;
  const misses: string[] = [];
  for (let i = 0; i < CHUNKS.length; i++) {
    for (const q of CHUNKS[i].ask) {
      checked++;
      const hit = retrievalCheck(q);
      if (!hit || hit.name !== rows[i].short_name) {
        misses.push(`  "${q}"\n     wanted: ${rows[i].short_name}\n     got   : ${hit ? `${hit.name} (${hit.score})` : 'NOTHING'}`);
      }
    }
  }
  console.log(`retrieval: ${checked - misses.length}/${checked} questions reach the right chunk`);
  for (const m of misses.slice(0, 8)) console.log(m);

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

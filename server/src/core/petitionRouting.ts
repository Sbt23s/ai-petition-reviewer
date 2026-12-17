/**
 * Which OFFICE receives this petition, given where the citizen is?
 *
 * The knowledge base already answers the other halves of that question: 78
 * subjects map a grievance to a department, 399 Acts supply the statute, and
 * the admin hierarchy resolves a place to its taluk, firka, ward or block.
 * What was missing is the join - a land dispute in Sulur goes to the Sulur
 * Tahsildar, the same dispute inside CCMC Ward 12 does not.
 *
 * This module derives the receiving office from the RESOLVED jurisdiction and
 * the department, and derives nothing when either is unknown. That last part
 * is the point: "I cannot determine the office" is a correct answer, and the
 * alternative - naming the nearest plausible office - is the failure this
 * whole knowledge base exists to prevent.
 *
 * Escalation ladders are the published revenue and local-body chains, not
 * invented ones, and each step names only a DESIGNATION (Tahsildar, RDO,
 * Collector). No officer is ever named: those change, and a Copilot
 * confidently naming last year's Tahsildar is worse than one naming a post.
 */

import { db } from './db.js';
import { resolveLocations, jurisdictionChain, type ResolvedUnit } from './locationResolver.js';

export interface RoutingStep {
  designation_en: string;
  designation_ta: string;
  level: string;
  /** The specific unit, when the hierarchy resolved one. */
  unit?: string;
  unit_ta?: string;
}

export interface PetitionRoute {
  /** The administrative track the matter belongs to. */
  track: 'REVENUE' | 'URBAN' | 'DEVELOPMENT' | 'UNKNOWN';
  /** Where the petition is first submitted. Null when it cannot be determined. */
  receiving: RoutingStep | null;
  /** Appeal / escalation ladder above the receiving office. */
  escalation: RoutingStep[];
  /** The resolved location this route was derived from, if any. */
  jurisdiction: ResolvedUnit | null;
  /** Full chain from the district down, for display. */
  chain: string[];
  /** Why no office could be determined - shown to the officer, not guessed past. */
  unresolved_reason?: string;
  verification_status: string;
  source_url: string | null;
}

/*
 * The published ladders.
 *
 * Revenue: Village Administrative Officer → Tahsildar → Revenue Divisional
 * Officer (Sub Collector) → District Collector. Urban and rural local bodies
 * run their own chains up to the Collector, who is the district's common apex.
 */
const REVENUE_LADDER: RoutingStep[] = [
  { designation_en: 'Tahsildar', designation_ta: 'வட்டாட்சியர்', level: 'TALUK' },
  { designation_en: 'Revenue Divisional Officer (Sub Collector)', designation_ta: 'வருவாய் கோட்டாட்சியர்', level: 'REVENUE_DIVISION' },
  { designation_en: 'District Collector', designation_ta: 'மாவட்ட ஆட்சியர்', level: 'DISTRICT' },
];

const URBAN_LADDER: Record<string, RoutingStep[]> = {
  CORPORATION: [
    { designation_en: 'Zonal Officer', designation_ta: 'மண்டல அலுவலர்', level: 'ZONE' },
    { designation_en: 'Corporation Commissioner', designation_ta: 'மாநகராட்சி ஆணையாளர்', level: 'CORPORATION' },
    { designation_en: 'District Collector', designation_ta: 'மாவட்ட ஆட்சியர்', level: 'DISTRICT' },
  ],
  MUNICIPALITY: [
    { designation_en: 'Municipal Commissioner', designation_ta: 'நகராட்சி ஆணையாளர்', level: 'MUNICIPALITY' },
    { designation_en: 'District Collector', designation_ta: 'மாவட்ட ஆட்சியர்', level: 'DISTRICT' },
  ],
  TOWN_PANCHAYAT: [
    { designation_en: 'Executive Officer', designation_ta: 'செயல் அலுவலர்', level: 'TOWN_PANCHAYAT' },
    { designation_en: 'District Collector', designation_ta: 'மாவட்ட ஆட்சியர்', level: 'DISTRICT' },
  ],
};

const DEVELOPMENT_LADDER: RoutingStep[] = [
  { designation_en: 'Block Development Officer', designation_ta: 'ஒன்றிய வளர்ச்சி அலுவலர்', level: 'PANCHAYAT_UNION' },
  { designation_en: 'Project Director, DRDA', designation_ta: 'திட்ட இயக்குநர், மாவட்ட ஊரக வளர்ச்சி முகமை', level: 'DISTRICT' },
  { designation_en: 'District Collector', designation_ta: 'மாவட்ட ஆட்சியர்', level: 'DISTRICT' },
];

/** Where the first submission goes, by the level the citizen resolved to. */
const RECEIVING_BY_LEVEL: Record<string, RoutingStep> = {
  REVENUE_VILLAGE: { designation_en: 'Village Administrative Officer', designation_ta: 'கிராம நிர்வாக அலுவலர்', level: 'REVENUE_VILLAGE' },
  FIRKA: { designation_en: 'Revenue Inspector', designation_ta: 'வருவாய் ஆய்வாளர்', level: 'FIRKA' },
  TALUK: { designation_en: 'Tahsildar', designation_ta: 'வட்டாட்சியர்', level: 'TALUK' },
  REVENUE_DIVISION: { designation_en: 'Revenue Divisional Officer (Sub Collector)', designation_ta: 'வருவாய் கோட்டாட்சியர்', level: 'REVENUE_DIVISION' },
  WARD: { designation_en: 'Zonal Officer', designation_ta: 'மண்டல அலுவலர்', level: 'ZONE' },
  ZONE: { designation_en: 'Zonal Officer', designation_ta: 'மண்டல அலுவலர்', level: 'ZONE' },
  CORPORATION: { designation_en: 'Corporation Commissioner', designation_ta: 'மாநகராட்சி ஆணையாளர்', level: 'CORPORATION' },
  MUNICIPALITY: { designation_en: 'Municipal Commissioner', designation_ta: 'நகராட்சி ஆணையாளர்', level: 'MUNICIPALITY' },
  TOWN_PANCHAYAT: { designation_en: 'Executive Officer', designation_ta: 'செயல் அலுவலர்', level: 'TOWN_PANCHAYAT' },
  PANCHAYAT_UNION: { designation_en: 'Block Development Officer', designation_ta: 'ஒன்றிய வளர்ச்சி அலுவலர்', level: 'PANCHAYAT_UNION' },
  DEVELOPMENT_BLOCK: { designation_en: 'Block Development Officer', designation_ta: 'ஒன்றிய வளர்ச்சி அலுவலர்', level: 'DEVELOPMENT_BLOCK' },
};

/**
 * Work out where a petition goes.
 *
 * `text` is the citizen's own words; the location is resolved from it rather
 * than asked for separately, because a petition rarely states its taluk.
 */
export function routePetition(text: string): PetitionRoute {
  const hits = resolveLocations(text, 8);

  if (!hits.length) {
    return {
      track: 'UNKNOWN',
      receiving: null,
      escalation: [],
      jurisdiction: null,
      chain: [],
      unresolved_reason:
        'No place in this petition matches the configured administrative hierarchy,'
        + ' so the receiving office cannot be determined. Officer verification required.',
      verification_status: 'UNRESOLVED',
      source_url: null,
    };
  }

  /*
   * Where the petition names the body type, that wins over match depth.
   *
   * Coimbatore has a Pollachi taluk, a Pollachi municipality and a Pollachi
   * revenue village. "Pollachi municipality water supply" was routing to the
   * revenue village's VAO - a real office, entirely the wrong one, and the
   * kind of wrong that reads as correct.
   */
  const TYPE_HINTS: Array<[RegExp, string[]]> = [
    [/\b(corporation|ccmc|மாநகராட்சி)\b/i, ['CORPORATION', 'ZONE', 'WARD']],
    [/\b(municipality|municipal|நகராட்சி)\b/i, ['MUNICIPALITY']],
    [/\b(town\s*panchayat|பேரூராட்சி)\b/i, ['TOWN_PANCHAYAT']],
    [/\b(village\s*panchayat|ஊராட்சி)\b/i, ['VILLAGE_PANCHAYAT']],
    [/\b(block|panchayat\s*union|ஒன்றிய)\b/i, ['PANCHAYAT_UNION', 'DEVELOPMENT_BLOCK']],
    [/\b(taluk|வட்டம்|தாலுகா)\b/i, ['TALUK']],
    [/\b(firka|வட்டாட்சி)\b/i, ['FIRKA']],
  ];

  let unit = hits[0];
  for (const [re, levels] of TYPE_HINTS) {
    if (!re.test(text)) continue;
    const preferred = hits.find((h) => levels.includes(h.level));
    if (preferred) { unit = preferred; break; }
  }
  const chainInfo = jurisdictionChain(unit.id);
  const chain = chainInfo
    ? [...chainInfo.ancestors.map((a) => a.name_en).reverse(), unit.name_en]
    : [unit.name_en];

  const track: PetitionRoute['track'] =
    unit.track === 'REVENUE' ? 'REVENUE'
      : unit.track === 'URBAN' ? 'URBAN'
        : unit.track === 'DEVELOPMENT' ? 'DEVELOPMENT'
          : 'UNKNOWN';

  const receivingTemplate = RECEIVING_BY_LEVEL[unit.level];
  if (!receivingTemplate) {
    return {
      track,
      receiving: null,
      escalation: [],
      jurisdiction: unit,
      chain,
      unresolved_reason:
        `"${unit.name_en}" resolved to level ${unit.level}, which has no published`
        + ' receiving office in the configured routing. Officer verification required.',
      verification_status: unit.verification_status,
      source_url: unit.source_url,
    };
  }

  /*
   * Name the unit alongside the designation where the chain supplies it, so
   * the answer is "Tahsildar, Sulur Taluk" rather than a bare job title. The
   * unit is taken from the resolved chain, never constructed.
   */
  const unitForLevel = (level: string): ResolvedUnit | undefined => {
    if (unit.level === level) return unit;
    return chainInfo?.ancestors.find((a) => a.level === level);
  };

  const fill = (s: RoutingStep): RoutingStep => {
    const u = unitForLevel(s.level);
    return u ? { ...s, unit: u.name_en, unit_ta: u.name_ta ?? undefined } : s;
  };

  const receiving = fill(receivingTemplate);

  let ladder: RoutingStep[];
  if (track === 'URBAN') {
    const ulb = unit.level === 'WARD' || unit.level === 'ZONE'
      ? 'CORPORATION'
      : unit.level;
    ladder = URBAN_LADDER[ulb] ?? URBAN_LADDER.CORPORATION;
  } else if (track === 'DEVELOPMENT') {
    ladder = DEVELOPMENT_LADDER;
  } else {
    ladder = REVENUE_LADDER;
  }

  // Everything strictly above the receiving office, de-duplicated.
  const escalation = ladder
    .filter((s) => s.designation_en !== receiving.designation_en)
    .map(fill);

  return {
    track,
    receiving,
    escalation,
    jurisdiction: unit,
    chain,
    verification_status: unit.verification_status,
    source_url: unit.source_url,
  };
}

/**
 * Departments that handle a grievance category, from the configured subjects.
 *
 * Reads `kb_subject` rather than carrying its own list, so the routing cannot
 * drift away from the departments the rest of the system already uses.
 */
export function departmentsForSubject(text: string, limit = 3): Array<{
  subject: string;
  subject_ta: string | null;
  department: string;
  department_ta: string | null;
}> {
  const t = String(text ?? '').toLowerCase();
  if (!t.trim()) return [];

  try {
    const rows = db.prepare(`
      SELECT s.name subject, s.name_ta subject_ta,
             d.name department, d.name_ta department_ta,
             s.keywords
      FROM kb_subject s
      LEFT JOIN kb_department d ON d.id = s.default_department_id
      WHERE s.active = 1
    `).all() as any[];

    const scored = rows.map((r) => {
      const kws = String(r.keywords ?? '').split(',').map((k) => k.trim().toLowerCase()).filter(Boolean);
      const hits = kws.filter((k) => k.length > 2 && t.includes(k)).length;
      return { r, hits };
    }).filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, limit);

    return scored.map(({ r }) => ({
      subject: r.subject,
      subject_ta: r.subject_ta,
      department: r.department ?? 'Not mapped',
      department_ta: r.department_ta,
    }));
  } catch {
    return [];
  }
}

/** Render the route as a prompt block, or null when nothing was determined. */
export function buildRoutingContext(text: string, lang: 'en' | 'ta' | 'tanglish'): string | null {
  const route = routePetition(text);
  const depts = departmentsForSubject(text);
  if (!route.receiving && !depts.length) return null;

  const ta = lang === 'ta';
  const out: string[] = ['PETITION ROUTING (derived from the configured hierarchy):'];

  if (depts.length) {
    out.push('Likely department(s):');
    for (const d of depts) {
      out.push(`  • ${ta && d.subject_ta ? d.subject_ta : d.subject} → ${ta && d.department_ta ? d.department_ta : d.department}`);
    }
  }

  if (route.receiving) {
    const r = route.receiving;
    const who = ta ? r.designation_ta : r.designation_en;
    out.push(`Receiving office: ${who}${r.unit ? ` — ${ta && r.unit_ta ? r.unit_ta : r.unit}` : ''}`);
    if (route.chain.length) out.push(`Jurisdiction: ${route.chain.join(' > ')}`);
    if (route.escalation.length) {
      out.push('Escalation (in order):');
      route.escalation.forEach((s, i) => {
        const w = ta ? s.designation_ta : s.designation_en;
        out.push(`  ${i + 1}. ${w}${s.unit ? ` — ${ta && s.unit_ta ? s.unit_ta : s.unit}` : ''}`);
      });
    }
    out.push(
      `Verification: ${route.verification_status}`
      + (route.source_url ? ` (source: ${route.source_url})` : ''),
    );
    if (route.verification_status !== 'VERIFIED') {
      out.push(
        '  → NOT officer-verified. State that verification is required'
        + (ta ? ' (அதிகாரி சரிபார்ப்பு தேவை).' : '.'),
      );
    }
  } else if (route.unresolved_reason) {
    out.push(`Receiving office: NOT DETERMINED. ${route.unresolved_reason}`);
    out.push('  → Do NOT name an office. Say officer verification is required.');
  }

  out.push(
    'Use ONLY the offices above. Do not add an officer\'s name, phone number or',
    'address that does not appear here. The Government Grievance Officer makes',
    'the final decision; this is a recommendation.',
  );

  return out.join('\n');
}

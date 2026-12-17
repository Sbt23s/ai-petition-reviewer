/**
 * Resolve a place named in a petition to a unit in the administrative tree.
 *
 * This exists to make one rule enforceable: the Copilot must not name a
 * receiving office until it knows the jurisdiction. Before this, a question
 * like "naan Sulur la irukken, patta thappa iruku" could be answered with a
 * confident office name the model inferred rather than retrieved.
 *
 * The resolver returns what it actually found, including nothing. An
 * unresolved location is a normal, useful answer - it tells the Copilot to say
 * verification is required instead of guessing.
 *
 * Matching is alias-based rather than fuzzy. Fuzzy matching on Tamil place
 * names produces confident wrong answers (Perur/Peelamedu, Annur/Avinashi are
 * each a couple of edits apart), and a wrong taluk misroutes a real petition.
 * A miss is recoverable; a plausible-looking wrong match is not.
 */

import { db } from './db.js';
import { normaliseAlias } from '../db/admin-hierarchy-schema.js';

export interface ResolvedUnit {
  id: number;
  slug: string;
  level: string;
  track: string;
  name_en: string;
  name_ta: string | null;
  office_name: string | null;
  officer_designation: string | null;
  officer_designation_ta: string | null;
  address: string | null;
  phone: string | null;
  lgd_code: string | null;
  source_url: string | null;
  verification_status: string;
  /** How the text matched - exact alias, or a word inside a longer phrase. */
  matchKind: 'EXACT' | 'PHRASE';
  matchedOn: string;
}

export interface JurisdictionChain {
  unit: ResolvedUnit;
  /** Ancestors nearest-first, following one track only. */
  ancestors: ResolvedUnit[];
  /**
   * True when the whole chain up to the district is present.
   * A partial chain must not be presented as a complete routing answer.
   */
  complete: boolean;
}

const UNIT_COLUMNS = `
  u.id, u.slug, u.level, u.track, u.name_en, u.name_ta,
  u.office_name, u.officer_designation, u.officer_designation_ta,
  u.address, u.phone, u.lgd_code, u.source_url, u.verification_status
`;

/** True when the hierarchy tables exist and hold anything. */
export function hierarchyAvailable(): boolean {
  try {
    const t = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='kb_admin_unit'",
    ).get();
    if (!t) return false;
    const n = db.prepare('SELECT COUNT(*) n FROM kb_admin_unit WHERE active = 1').get() as any;
    return (n?.n ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Find every administrative unit named in a piece of text.
 *
 * Longer aliases are tried first so "Coimbatore North" wins over "Coimbatore",
 * and results are de-duplicated per unit keeping the most specific level.
 */
export function resolveLocations(text: string, limit = 5): ResolvedUnit[] {
  if (!hierarchyAvailable()) return [];

  const norm = normaliseAlias(text);
  if (!norm) return [];

  const rows = db.prepare(`
    SELECT ${UNIT_COLUMNS}, a.alias AS alias, a.norm AS anorm
    FROM kb_admin_alias a
    JOIN kb_admin_unit u ON u.id = a.unit_id
    WHERE u.active = 1
    ORDER BY LENGTH(a.norm) DESC
  `).all() as any[];

  const padded = ` ${norm} `;
  const seen = new Map<number, ResolvedUnit>();

  for (const r of rows) {
    const an = String(r.anorm ?? '');
    if (an.length < 3) continue; // "in", "tn" would match half the alphabet

    let kind: 'EXACT' | 'PHRASE' | null = null;
    if (norm === an) kind = 'EXACT';
    else if (padded.includes(` ${an} `)) kind = 'PHRASE';
    if (!kind) continue;

    const existing = seen.get(r.id);
    if (existing && !(existing.matchKind === 'PHRASE' && kind === 'EXACT')) continue;

    seen.set(r.id, {
      id: r.id,
      slug: r.slug,
      level: r.level,
      track: r.track,
      name_en: r.name_en,
      name_ta: r.name_ta,
      office_name: r.office_name,
      officer_designation: r.officer_designation,
      officer_designation_ta: r.officer_designation_ta,
      address: r.address,
      phone: r.phone,
      lgd_code: r.lgd_code,
      source_url: r.source_url,
      verification_status: r.verification_status,
      matchKind: kind,
      matchedOn: r.alias,
    });
  }

  /*
   * Rank the most specific unit first.
   *
   * A petition that says "Sulur, Coimbatore" is about Sulur; the district is
   * context. Ordering by depth means the caller can take [0] and get the unit
   * that actually determines the office.
   */
  const DEPTH: Record<string, number> = {
    COUNTRY: 0, STATE: 1, DISTRICT: 2,
    REVENUE_DIVISION: 3, TALUK: 4, FIRKA: 5, REVENUE_VILLAGE: 6,
    DEVELOPMENT_BLOCK: 3, PANCHAYAT_UNION: 4, VILLAGE_PANCHAYAT: 5, HABITATION: 6,
    CORPORATION: 3, MUNICIPALITY: 3, TOWN_PANCHAYAT: 3, ZONE: 4, WARD: 5,
  };

  /*
   * An exact alias match outranks depth. "வால்பாறை நகராட்சி" names the
   * municipality outright, so it must not be demoted below the taluk that
   * happens to share the town's name and sit deeper in the revenue chain.
   */
  return [...seen.values()]
    .sort((a, b) => {
      if (a.matchKind !== b.matchKind) return a.matchKind === 'EXACT' ? -1 : 1;
      return (DEPTH[b.level] ?? 0) - (DEPTH[a.level] ?? 0);
    })
    .slice(0, limit);
}

/**
 * Walk up from a unit to the district, staying on one track.
 *
 * Staying on one track is the point: a revenue village has a taluk above it
 * and, separately, a block. Following whichever edge appeared first would mix
 * the two chains and produce a route that exists in no government process.
 */
export function jurisdictionChain(unitId: number): JurisdictionChain | null {
  if (!hierarchyAvailable()) return null;

  const self = db.prepare(`SELECT ${UNIT_COLUMNS} FROM kb_admin_unit u WHERE u.id = ?`)
    .get(unitId) as any;
  if (!self) return null;

  const unit: ResolvedUnit = { ...self, matchKind: 'EXACT', matchedOn: self.name_en };
  const ancestors: ResolvedUnit[] = [];

  const parentOf = db.prepare(`
    SELECT ${UNIT_COLUMNS}
    FROM kb_admin_edge e
    JOIN kb_admin_unit u ON u.id = e.parent_id
    WHERE e.child_id = ?
      AND (e.track = ? OR u.level IN ('DISTRICT','STATE','COUNTRY'))
    ORDER BY CASE u.level
      WHEN 'DISTRICT' THEN 2 WHEN 'STATE' THEN 3 WHEN 'COUNTRY' THEN 4 ELSE 1 END
    LIMIT 1
  `);

  let cursor = unit.id;
  const track = unit.track;
  let sawDistrict = unit.level === 'DISTRICT';

  // Bounded: the deepest real chain is country > state > district > division >
  // taluk > firka > village. The cap stops a bad edge from looping forever.
  for (let hop = 0; hop < 10; hop++) {
    const p = parentOf.get(cursor, track) as any;
    if (!p) break;
    ancestors.push({ ...p, matchKind: 'EXACT', matchedOn: p.name_en });
    if (p.level === 'DISTRICT') sawDistrict = true;
    if (p.level === 'COUNTRY') break;
    cursor = p.id;
  }

  return { unit, ancestors, complete: sawDistrict };
}

/**
 * Ground a question in retrieved hierarchy, as a prompt block.
 *
 * Returns null when nothing resolved, so the caller adds no block at all
 * rather than an empty heading the model might fill in itself.
 */
export function buildJurisdictionContext(text: string, lang: 'en' | 'ta' | 'tanglish'): string | null {
  const hits = resolveLocations(text, 3);

  /*
   * Nothing resolved.
   *
   * Returning null here was wrong: with no block at all, the model fell back on
   * its own knowledge and answered a question about one unlisted village by
   * listing every taluk in the district - technically not a fabrication, but it
   * left the citizen no wiser and implied the question had been addressed.
   * Saying plainly that the place is not in the knowledge base is both honest
   * and more useful.
   */
  if (!hits.length) {
    // Kept short on purpose: this block is added to every unresolved routing
    // question, and the live model has a per-minute token ceiling that a long
    // instruction block pushes prompts over - at which point the request fails
    // and the deterministic fallback answers instead, defeating the rule.
    return [
      'RETRIEVED JURISDICTION: no match. The place named is NOT in the configured',
      'hierarchy, so its taluk, block, panchayat, ULB and ward are UNKNOWN.',
      'MUST: state the jurisdiction could not be confirmed'
        + (lang === 'ta' ? ' (அதிகாரி சரிபார்ப்பு தேவை);' : ' and officer verification is required;')
        + ' do NOT name any office, panchayat or ward for it; do NOT infer it from the',
      'name; do NOT list all taluks instead of answering.',
      'MAY: give the general procedure and documents, and say to confirm jurisdiction',
      'at the District Collectorate or the official district portal.',
    ].join('\n');
  }

  const ta = lang === 'ta';
  const lines: string[] = [
    'RETRIEVED ADMINISTRATIVE JURISDICTION (from the configured hierarchy - the ONLY',
    'jurisdiction facts you may state. Do not add offices, officers or codes not listed here):',
    '',
  ];

  for (const hit of hits) {
    const chain = jurisdictionChain(hit.id);
    const name = ta && hit.name_ta ? hit.name_ta : hit.name_en;
    lines.push(`• ${name} — level: ${hit.level}, track: ${hit.track}`);

    if (hit.officer_designation) {
      const desig = ta && hit.officer_designation_ta ? hit.officer_designation_ta : hit.officer_designation;
      lines.push(`  Officer: ${desig}`);
    }
    if (hit.office_name) lines.push(`  Office: ${hit.office_name}`);
    if (hit.address) lines.push(`  Address: ${hit.address}`);
    if (hit.phone) lines.push(`  Phone: ${hit.phone}`);
    if (hit.lgd_code) lines.push(`  LGD code: ${hit.lgd_code}`);

    if (chain?.ancestors.length) {
      const path = chain.ancestors.map((a) => a.name_en).reverse().join(' > ');
      lines.push(`  Hierarchy: ${path} > ${hit.name_en}`);
    }
    if (chain && !chain.complete) {
      lines.push('  NOTE: the chain above the district is incomplete in the knowledge base.');
    }

    lines.push(
      `  Verification: ${hit.verification_status}`
      + (hit.source_url ? ` (source: ${hit.source_url})` : ' (no source URL recorded)'),
    );
    if (hit.verification_status !== 'VERIFIED') {
      lines.push(
        '  → This record is NOT officer-verified. State that verification is required'
        + (ta ? ' (அதிகாரி சரிபார்ப்பு தேவை).' : '.'),
      );
    }
    lines.push('');
  }

  lines.push(
    'IF the citizen named a village, panchayat or ward that does NOT appear above,',
    'say the jurisdiction could not be confirmed and that officer verification is',
    'required. Do NOT infer the taluk, block, panchayat or ward from the name.',
    'A revenue village is NOT a village panchayat; a municipality is NOT a town',
    'panchayat; a corporation ward is NOT a revenue village.',
  );

  return lines.join('\n');
}

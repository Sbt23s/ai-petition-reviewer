/**
 * Repair Tamil text from a PDF whose ToUnicode map emits the wrong codepoints.
 *
 * WHAT GOES WRONG. Some Windows producers embed a subset of NirmalaUI with no
 * ToUnicode table at all. pdf.js then reconstructs text from a guessed
 * encoding, and for Tamil that guess fails in two specific, mechanical ways:
 *
 *   1. A LEFT-SIDE VOWEL SIGN becomes a copy of the consonant it attaches to.
 *      Tamil draws ெ ே ை to the left of their consonant, and the faulty map
 *      emits the consonant's own codepoint in the vowel sign's place:
 *          கைபேசி  ->  ககசபசி      (ை became a second க)
 *          பெறுநர் ->  பபறுநர்      (ெ became a second ப)
 *          பொருள்  ->  பபொருள்      (ப duplicated before the ொ)
 *
 *   2. ே (U+0BC7) IS EMITTED WHERE ச (U+0B9A) BELONGS. The two glyphs are
 *      near-identical in this typeface, so the guessed encoding confuses them:
 *          சரிபார்க்கவும் -> ேரிபார்க்கவும்
 *
 * WHY REPAIR RATHER THAN RE-OCR. Measured on a real petition, 87.6% of the
 * Tamil words came through correctly; only 12.4% carried the damage. The page
 * cannot be rasterised for OCR on this platform - node-canvas has no glyphs for
 * the embedded subset and draws tofu boxes, so OCR reads nothing at all.
 * Discarding the layer therefore loses a document that is mostly right, and an
 * officer is left with no text whatsoever.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO. It does not guess at words. Every rule
 * below rewrites a sequence that is ORTHOGRAPHICALLY IMPOSSIBLE in Tamil into
 * the one reading that is possible, so a correct document passes through
 * untouched. Where a sequence is merely unusual it is left alone: a wrong
 * repair would put words in a citizen's mouth, which is worse than leaving the
 * text visibly damaged for an officer to check against the original.
 */

/** Tamil consonants க..ஹ */
const CONS = 'க-ஹ';

/**
 * A duplicated consonant that should be a consonant plus a left-side matra.
 *
 * Tamil does write geminates, but always with a virama between the pair
 * (ப்ப, ட்ட). Two BARE identical consonants in succession cannot occur, so the
 * second one is the mis-emitted vowel sign.
 *
 * Which vowel sign it was is decided by what follows, because the faulty map
 * is consistent: a following ா means the original was the two-part ொ, and a
 * bare duplicate at the start of a syllable was ை or ெ. Only the cases the
 * evidence actually supports are rewritten.
 */
interface Rule {
  /** What the broken text contains. */
  find: RegExp;
  /** What it must be replaced with. */
  replace: string;
  /** Why this rewrite is the only possible reading. */
  because: string;
}

const RULES: Rule[] = [
  /*
   * "பபொருள்" -> "பொருள்". The ொ is already present and correct; the
   * duplicated ப before it is the artefact. Removing the duplicate is safe
   * because a bare consonant immediately followed by the same consonant
   * carrying ொ cannot occur in Tamil.
   */
  {
    find: new RegExp(`([${CONS}])\\1(ொ|ோ)`, 'g'),
    replace: '$1$2',
    because: 'consonant duplicated before a two-part vowel sign',
  },

  /*
   * A BARE DOUBLED CONSONANT IS DELIBERATELY NOT REPAIRED.
   *
   * It is genuinely ambiguous, and the evidence shows why: the identical
   * broken pattern stands for different vowel signs, and sometimes for one
   * that belongs to a later consonant entirely.
   *
   *     ககசபசி     ->  கைபேசி       (ை here)
   *     பபறுநர்    ->  பெறுநர்       (ெ here)
   *     ககலக்டர்   ->  கலெக்டர்      (ெ, and it belongs AFTER the next letter)
   *     உத்தரவுககள ->  உத்தரவுகளை    (ை, and it moves past ள)
   *
   * Choosing between them needs the word, not the letters. Guessing would put
   * words the citizen never wrote into an official record - "கைலக்டர்" for
   * "கலெக்டர்" - which reads as authoritative and is wrong. Leaving the
   * damage visible is safer: the officer sees that the text is mangled and
   * checks it against the original, which the document viewer shows alongside.
   */

  /*
   * "ேரிபார்" -> "சரிபார்". A dependent vowel sign cannot begin a word, so a
   * ே at the start of a run is not a vowel sign at all: it is ச, whose glyph
   * is nearly identical in this typeface.
   */
  {
    find: /(^|[^஀-௿])ே(?=[஀-௿])/gm,
    replace: '$1ச',
    because: 'ே cannot start a word - it is ச mis-mapped',
  },

  /*
   * The same collision inside a word: a ே directly after a virama is
   * impossible, because a virama closes the preceding consonant.
   */
  {
    find: /்ே/g,
    replace: '்ச',
    because: 'ே cannot follow a virama - it is ச mis-mapped',
  },

  /*
   * A SPACE SPLIT A CONSONANT FROM THE RIGHT HALF OF A TWO-PART VOWEL SIGN.
   *
   * A second, distinct failure of the same broken font. Tamil's ொ ோ ௌ are
   * drawn in two pieces, one either side of the consonant. Here the LEFT piece
   * is dropped and a space is emitted in its place, stranding the right piece
   * (which is ா on its own) one character away:
   *
   *     கோயம்புத்தூர்  ->  "க ாயம்புத்தூர்"
   *     கொண்டு         ->  "க ாண்டு"
   *     விநியோகம்      ->  "விநிய ொகம்"
   *
   * A vowel sign cannot follow whitespace - it has nothing to attach to - so
   * the sign demonstrably belongs to the consonant before the gap. That part
   * is certain.
   *
   * What is NOT certain is WHICH two-part sign it was: ொ and ோ both leave ா
   * behind, and the left half that would distinguish them is exactly what the
   * font destroyed. Joining "க" and "ா" into "கா" would be worse than leaving
   * the gap, because "காயம்புத்தூர்" is a plausible-looking word that is
   * simply wrong, and nothing downstream would flag it.
   *
   * So the gap is closed with U+25CC DOTTED CIRCLE, the Unicode convention for
   * a combining mark whose base is unknown. The officer sees "க◌ாயம்புத்தூர்"
   * - visibly incomplete, aligned with the note on the document, and never
   * mistakable for the real spelling.
   */
  {
    find: new RegExp(`([${CONS}])[ \\t\\n]+([ா-ௌௗ])`, 'g'),
    replace: '$1◌$2',
    because:
      'a vowel sign cannot follow a space; the consonant is certain but the '
      + 'dropped left half of the two-part sign is not, so the gap is marked',
  },

  /*
   * The same split, but with a virama.
   *
   * "ம ்" is impossible for the identical reason: a virama closes the
   * consonant it sits on, so it cannot be separated from it by a space.
   */
  {
    find: new RegExp(`([${CONS}])[ \\t]+(\u0BCD)`, 'g'),
    replace: '$1$2',
    because: 'a virama cannot follow a space - it belongs to the preceding consonant',
  },
];

/*
 * KNOWN WORDS, FOR THE DAMAGE THAT CANNOT BE REASONED OUT.
 *
 * The bare doubled consonant above is deliberately not repaired by rule,
 * because the letters alone do not say which vowel sign was lost, or which
 * consonant it belonged to. That is still true.
 *
 * What IS decidable is a whole word. Two bare identical consonants in
 * succession cannot occur in Tamil - a real geminate always carries a virama
 * between the pair (ப்ப, ட்ட) - so any word containing one is damaged, and a
 * damaged form that matches exactly one known word has one reading, not
 * several. That is a lookup, not a guess.
 *
 * The safety property this rests on, checked for every entry: the broken form
 * contains a bare double, and the repaired form does not. A correct document
 * therefore never matches a key here, so it can never be rewritten.
 *
 * Entries are the forms actually seen in petitions, paired with the word the
 * petition plainly meant. Nothing is added speculatively: a word that has not
 * been observed damaged is not listed, because an unobserved key could collide
 * with a real word nobody checked.
 */
const KNOWN_WORDS: Record<string, string> = {
  // Observed in a Coimbatore petition, 2026.
  'ககசபசி': 'கைபேசி',              // mobile phone
  'பபறுநர்': 'பெறுநர்',             // recipient
  'ககலக்டர்': 'கலெக்டர்',           // Collector
  'உத்தரவுககள': 'உத்தரவுகளை',       // the orders (object)

  // Found by running the repair over the petitions already uploaded and
  // listing the words that still carried an impossible bare double.
  'பபரும்': 'பெரும்',                    // large, great
  'நிலல': 'நிலை',                        // state, condition
  'பபாது': 'பொது',                      // public
  'பபாதுப்': 'பொதுப்',                  // public (adjectival)
  'பபண்': 'பெண்',                        // woman
  'ககாண்டு': 'கொண்டு',                  // with, having
  'நடவடிக்கக': 'நடவடிக்கை',            // action taken
  'நடவடிக்கககள்': 'நடவடிக்கைகள்',      // actions
  'எரியவில்லல': 'எரியவில்லை',        // is not lit (street light petitions)
  'பழுதடடந்துள்ள': 'பழுதடைந்துள்ள',    // is damaged
  'பற்றொக்குறற': 'பற்றாக்குறை',      // shortage
  'கககயாப்பமிடுவதற்கு': 'கையொப்பமிடுவதற்கு',
  'வாே்க்கக': 'வாழ்க்கை',                // life
  'தட்டுப்பொட்டட': 'தட்டுப்பாட்டை',  // the shortage (object)

  // OCR read ச as the grantha ஜ. Seen on CP-2026-0013, where it also stopped
  // the phone line being recognised and left it inside the address.
  'கைபேஜதி': 'கைபேசி',                  // mobile phone
};

/** Two bare identical consonants - impossible in Tamil, so a damage marker. */
const BARE_DOUBLE = /([க-ஹ])\1/;

/*
 * Guard the table at load, rather than trusting it stays correct.
 *
 * An entry whose key is possible Tamil, or whose value is still damaged, would
 * quietly start rewriting real words. Dropping it is better than shipping it:
 * the text stays visibly broken, which is the behaviour without the table at
 * all.
 */
/*
 * The second damage marker: a grantha letter where a Tamil one belongs.
 *
 * OCR reads ச as ஜ at render resolution - கைபேசி came back as கைபேஜதி on a real
 * petition. ஜ, ஷ, ஸ, ஹ and க்ஷ are grantha: Tamil uses them only in loanwords
 * and names (ராஜா, ஜன்னல்), so a word carrying one MAY be damaged - but may
 * equally be someone's name, which is why this is not a letter rule.
 *
 * It only widens what a known-word ENTRY may be keyed on. The reading
 * still has to be a whole word someone wrote down after reading the page.
 */
const GRANTHA = /[\u0B9C\u0BB7\u0BB8\u0BB9]/;

/*
 * An entry is kept only if its key is DAMAGED and its reading is CLEAN.
 *
 * Damaged means the key carries a marker that Tamil does not produce here:
 * a bare doubled consonant, or a grantha letter that the reading drops. A
 * key without one could match a word somebody actually wrote, so it is
 * discarded rather than shipped - the text then stays visibly broken,
 * which is the behaviour without the table at all.
 */
const SAFE_WORDS: Record<string, string> = Object.fromEntries(
  Object.entries(KNOWN_WORDS).filter(([broken, fixed]) => {
    const doubleFixed = BARE_DOUBLE.test(broken) && !BARE_DOUBLE.test(fixed);
    const granthaFixed = GRANTHA.test(broken) && !GRANTHA.test(fixed);
    return doubleFixed || granthaFixed;
  }),
);

export interface RepairResult {
  text: string;
  /** How many substitutions were made, for the audit trail. */
  repairs: number;
  /** True when the text was changed at all. */
  repaired: boolean;
}

/**
 * Repair the mechanical damage, leaving everything else exactly as extracted.
 *
 * The petitioner's words are the record, so this only ever rewrites sequences
 * that could not have been written by a person.
 */
export function repairTamilText(text: string): RepairResult {
  const src = String(text ?? '');
  if (!src) return { text: src, repairs: 0, repaired: false };

  let out = src;
  let repairs = 0;

  /*
   * Whole known words first, so a word the table settles is not first
   * half-rewritten by a rule into something the table no longer matches.
   */
  for (const [broken, fixed] of Object.entries(SAFE_WORDS)) {
    if (!out.includes(broken)) continue;
    out = out.split(broken).join(fixed);
    repairs++;
  }

  for (const rule of RULES) {
    rule.find.lastIndex = 0;
    out = out.replace(rule.find, (...args) => {
      repairs++;
      // Build the replacement from the captured groups, as String.replace would.
      const groups = args.slice(0, -2) as string[];
      return rule.replace.replace(/\$(\d)/g, (_, d) => groups[Number(d)] ?? '');
    });
  }

  return { text: out, repairs, repaired: out !== src };
}

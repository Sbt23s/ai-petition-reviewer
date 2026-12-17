# Administrative Hierarchy Knowledge Base

Answers "who is responsible for this, and which office receives the petition?"
for Coimbatore district.

This is a **vertical slice, not a complete dataset**. It holds the tier that
could be sourced, plus the machinery to load the rest. Read the *Data gaps*
section before relying on it.

## Why it exists

The existing knowledge base (`kb_act`, `kb_department`, `kb_authority`) answers
*which Act* and *which department*. It could not answer *which taluk is this
village in, and therefore which office*. Without that, the Copilot inferred
offices from place names — which reads as authoritative and misroutes real
petitions.

## Tables

| Table | Purpose |
|---|---|
| `kb_admin_unit` | One row per unit, district → ward |
| `kb_admin_edge` | Typed parent/child links |
| `kb_admin_alias` | Names citizens actually use (Tamil, Tanglish, short forms) |

Three tables rather than one per level. A village that sits under a taluk for
revenue *and* a block for development is one row with two edges — which is what
it actually is — instead of two rows that can drift apart.

### The two hierarchies are kept apart

Revenue and development are separate chains of authority over the same ground:

```
REVENUE      Division → Taluk → Firka → Revenue Village
DEVELOPMENT  Block → Panchayat Union → Village Panchayat → Habitation
URBAN        Corporation / Municipality / Town Panchayat → Zone → Ward
```

A revenue village is **not** a village panchayat. A taluk is **not** a block.
`track` on both unit and edge lets the resolver walk one chain without silently
crossing into the other; `validate-admin-hierarchy.ts` reports any edge that
crosses tracks.

## Source policy

Every row carries `source_url`, `source_authority`, `retrieved_date`,
`last_verified` and `verification_status`.

**Everything currently seeded is `NEEDS_REVIEW`, and nothing is `VERIFIED`.**

That is deliberate. `VERIFIED` should mean an officer opened the source and
confirmed the row. Marking the seed `VERIFIED` because it *looks* right is how
`kb_act` ended up with 288 verified rows and 2 source URLs — a flag that no
longer means anything. Promotion happens through ingestion with `--verified`,
which refuses any row lacking a `source_url`.

## Data gaps

Run `npx tsx src/db/validate-admin-hierarchy.ts` for the current figures.

| Level | Loaded | Official | Status |
|---|---|---|---|
| Revenue divisions | **3** | 3 | ✅ |
| Taluks | **11** | 11 | ✅ |
| Firkas | **36** | 36 | ✅ |
| Revenue villages | **292** | 294 | ✅ 99% |
| Panchayat unions | **12** | 12 | ✅ |
| Municipalities | **7** | 7 | ✅ |
| Town panchayats | **33** | 33 | ✅ |
| Corporation | **1** | 1 | ✅ |
| **CCMC wards** | **100** | 100 | ✅ |
| Development blocks | 12 | 12 or 13 | ⚠️ |
| Village panchayats | **0** | 227 or 228 | ❌ |

**515 units, 566 edges. Zero duplicates, orphans or cross-track errors.**

### Petition routing

`petitionRouting.ts` turns a resolved location into the office that receives
the petition, plus the escalation ladder above it:

| Petition | Receiving office | Escalation |
|---|---|---|
| Land issue in Thudiyalur | VAO, Thudiyalur | Tahsildar → RDO → Collector |
| Street light, CCMC Ward 12 | Zonal Officer, North Zone | Commissioner → Collector |
| Water, Pollachi municipality | Municipal Commissioner | Collector |
| "my neighbour is noisy" | **none** — no place resolved | — |

Ladders name **designations only**, never officers: postings change, and a
Copilot confidently naming last year's Tahsildar is worse than one naming a
post.

Where a petition names the body type ("Pollachi **municipality**"), that beats
match depth. Coimbatore has a Pollachi taluk, municipality *and* revenue
village, and routing water supply to the village VAO is a real office and
entirely the wrong one.

### How the data got here

Everything above was scraped from the district's own pages, never written from
memory:

- `/revenue-administration/` — divisions, taluks, and the **taluk→division
  mapping** that was previously guessed
- `/local-bodies/` — municipalities, panchayat unions, town panchayats
- **11 per-taluk PDFs** — all 294 revenue villages with their firka and taluk
  on the same row

Re-run either fetcher to re-verify against the live source:

```bash
npx tsx src/db/fetch-coimbatore-official.ts    # divisions, taluks, local bodies
npx tsx src/db/fetch-coimbatore-villages.ts    # firkas + revenue villages
npx tsx src/db/validate-admin-hierarchy.ts
```

Both accept `--dry-run`.

### Where official sources disagree

Carried in the validation report rather than silently resolved:

- **Municipalities** — the homepage summary says 3; the `/local-bodies/` table
  enumerates **7**. The enumerated table wins over the summary count.
- **Town panchayats** — homepage says 37; the table enumerates **33**.
- **Revenue villages** — index page says 295; the taluk PDFs enumerate **294**,
  and four taluks' PDFs list *more* than the index claims (26/20/25/66 vs
  25/19/24/65). The PDFs are the more specific document.
- **Development blocks** — homepage says 13; 12 are seeded.
- **Village panchayats** — 227 on one page, 228 on another.

### Known gaps

- **Coimbatore South's 5 villages** — its PDF publishes no columns, only a
  bilingual list in a legacy Tamil font encoding. Parsing it would mean guessing
  firka assignments, so it is left empty and reported.
- **Two villages** dropped on slug collision (same name twice inside one taluk).
- **Village panchayats and wards** are not on any of these pages.

## Loading the missing data

Export from [LGD](https://lgdirectory.gov.in/), TNRD or the district portal,
then:

```bash
# Load as NEEDS_REVIEW (default)
npx tsx src/db/ingest-admin-hierarchy.ts villages.csv

# Load as VERIFIED - every row must carry a source_url
npx tsx src/db/ingest-admin-hierarchy.ts villages.csv --verified

npx tsx src/db/validate-admin-hierarchy.ts
```

### Input columns

`slug` `level` `track` `name_en` `name_ta` `parent_slug` `relation` `lgd_code`
`office_name` `officer_designation` `address` `phone` `email` `source_url`
`source_authority` `aliases` (`a|b|c`)

Required: `slug`, `level`, `name_en`. Bad rows are reported and skipped; the
rest still load. `slug` is the stable key, so re-running updates rather than
duplicates.

Example:

```csv
slug,level,track,name_en,name_ta,parent_slug,relation,lgd_code,source_url
in.tn.cbe.village.somanur,REVENUE_VILLAGE,REVENUE,Somanur,சோமனூர்,in.tn.cbe.taluk.sulur,HAS_REVENUE_VILLAGE,637123,https://lgdirectory.gov.in/
```

Never type an LGD code by hand — copy it from the export or leave it empty.

## How the Copilot uses it

`buildJurisdictionContext()` runs on routing questions only ("which office…",
"எங்கே கொடுக்கணும்", "enga kudukanum") and injects a `TOOL:
resolve_jurisdiction` block. Questions *about* a place ("tell me about
Coimbatore") still get the district profile.

Matching is alias-based, not fuzzy. Fuzzy matching on Tamil place names gives
confident wrong answers — Perur/Peelamedu and Annur/Avinashi are each a couple
of edits apart. A miss is recoverable; a plausible wrong match is not.

When nothing resolves, the block says so explicitly and forbids naming an
office, inferring jurisdiction, or listing every taluk instead of answering.

### Verified behaviour

| Query | Result |
|---|---|
| "I am from Sulur… which office?" | Names *Tahsildar, Taluk Office – Sulur* from the chain |
| "சூலூர் எந்த வட்டம்?" | Correct chain + "அதிகாரி சரிபார்ப்பு தேவை" |
| "…from Thudiyalur… which taluk office?" | "could not be verified… confirm with the District Collectorate" — no office invented |
| "my street light is not working" | No match, no false positive |

## Known limitation

The jurisdiction block governs **jurisdiction facts**. Phone numbers and
addresses can still enter an answer from the live web-search block, which this
work did not change. A Tamil answer for Sulur included a Tahsildar phone number
sourced from the web, not from the hierarchy — plausible, but not covered by
the "never invent a phone number" guarantee.

Closing that gap means constraining the web-search block the same way, which is
a separate change.

## Files

| File | Role |
|---|---|
| `admin-hierarchy-schema.ts` | Tables, types, alias normalisation |
| `seed-coimbatore-hierarchy.ts` | Verified-tier seed (38 units) |
| `ingest-admin-hierarchy.ts` | CSV/JSON loader |
| `validate-admin-hierarchy.ts` | Coverage, duplicates, conflicts, gaps |
| `../core/locationResolver.ts` | Resolution + prompt block |

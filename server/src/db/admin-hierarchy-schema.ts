/**
 * Administrative hierarchy: the tables behind "who is responsible for this?".
 *
 * The existing knowledge base answers "which Act, which department". It cannot
 * answer "which taluk is this village in, and therefore which office receives
 * the petition" - and an office named without jurisdiction is exactly the kind
 * of confident-sounding guess this system must never make.
 *
 * Three tables rather than one per administrative level:
 *
 *   kb_admin_unit  - every unit, from district to ward, one row each
 *   kb_admin_edge  - typed parent/child links between them
 *   kb_admin_alias - the names citizens actually use (Tamil, Tanglish, short)
 *
 * A level-per-table design (taluks, firkas, villages, blocks, panchayats,
 * wards...) would need a new table and new query for every level, and a village
 * that is under a taluk for revenue purposes and a block for development would
 * have to be stored twice. Here it is one row with two edges, which is what it
 * actually is.
 *
 * The edge table is also what keeps the two hierarchies apart. Revenue
 * (division > taluk > firka > revenue village) and development (block >
 * panchayat union > village panchayat > habitation) are separate chains of
 * authority that happen to cover the same ground. A revenue village is NOT a
 * village panchayat. Storing the relationship type on the edge means the
 * resolver can walk one chain without ever silently crossing into the other.
 */

import { db } from '../core/db.js';

/** Where a unit sits in the administrative tree. */
export type AdminLevel =
  | 'COUNTRY'
  | 'STATE'
  | 'DISTRICT'
  | 'REVENUE_DIVISION'
  | 'TALUK'
  | 'FIRKA'
  | 'REVENUE_VILLAGE'
  | 'DEVELOPMENT_BLOCK'
  | 'PANCHAYAT_UNION'
  | 'VILLAGE_PANCHAYAT'
  | 'HABITATION'
  | 'CORPORATION'
  | 'MUNICIPALITY'
  | 'TOWN_PANCHAYAT'
  | 'ZONE'
  | 'WARD';

/**
 * Which chain of authority a unit belongs to.
 *
 * Carried on the unit as well as the edge so a query can filter to one
 * hierarchy without walking the graph first.
 */
export type AdminTrack = 'REVENUE' | 'DEVELOPMENT' | 'URBAN' | 'GENERAL';

/**
 * How confident we are that a record reflects official reality.
 *
 * VERIFIED requires a source_url that an officer could open. Anything sourced
 * from a secondary reference, or carried over from earlier hard-coded data
 * without a citation, is NEEDS_REVIEW - visible and usable, but never
 * presented to a citizen as confirmed.
 */
export type VerificationStatus = 'VERIFIED' | 'NEEDS_REVIEW' | 'UNVERIFIED';

export function createAdminHierarchySchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kb_admin_unit (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      -- Stable, human-readable key (e.g. 'tn.cbe.taluk.sulur'). Used by the
      -- ingestion scripts to update a record instead of inserting a duplicate.
      slug                TEXT NOT NULL UNIQUE,
      level               TEXT NOT NULL,
      track               TEXT NOT NULL DEFAULT 'GENERAL',
      name_en             TEXT NOT NULL,
      name_ta             TEXT,
      -- Official codes. Never invented: null means "not looked up yet".
      lgd_code            TEXT,
      census_code         TEXT,
      district            TEXT,
      office_name         TEXT,
      office_name_ta      TEXT,
      officer_designation TEXT,
      officer_designation_ta TEXT,
      address             TEXT,
      address_ta          TEXT,
      phone               TEXT,
      email               TEXT,
      website             TEXT,
      notes               TEXT,
      -- Source metadata, mirroring the convention already used by kb_act.
      source              TEXT,
      source_url          TEXT,
      source_authority    TEXT,
      retrieved_date      TEXT,
      last_verified       TEXT,
      verification_status TEXT NOT NULL DEFAULT 'NEEDS_REVIEW',
      active              INTEGER NOT NULL DEFAULT 1,
      created_at          TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS ix_admin_unit_level    ON kb_admin_unit(level, active);
    CREATE INDEX IF NOT EXISTS ix_admin_unit_track    ON kb_admin_unit(track, level);
    CREATE INDEX IF NOT EXISTS ix_admin_unit_district ON kb_admin_unit(district);
    CREATE INDEX IF NOT EXISTS ix_admin_unit_lgd      ON kb_admin_unit(lgd_code);

    /*
     * Typed edges.
     *
     * UNIQUE(parent, child, relation) allows the same two units to be linked
     * more than once under different relations, which is what happens when a
     * town is both an urban local body and part of a taluk for revenue.
     */
    CREATE TABLE IF NOT EXISTS kb_admin_edge (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_id  INTEGER NOT NULL REFERENCES kb_admin_unit(id) ON DELETE CASCADE,
      child_id   INTEGER NOT NULL REFERENCES kb_admin_unit(id) ON DELETE CASCADE,
      relation   TEXT NOT NULL,
      track      TEXT NOT NULL DEFAULT 'GENERAL',
      source_url TEXT,
      verification_status TEXT NOT NULL DEFAULT 'NEEDS_REVIEW',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(parent_id, child_id, relation)
    );

    CREATE INDEX IF NOT EXISTS ix_admin_edge_parent ON kb_admin_edge(parent_id, relation);
    CREATE INDEX IF NOT EXISTS ix_admin_edge_child  ON kb_admin_edge(child_id, relation);

    /*
     * Aliases.
     *
     * A citizen writes "kovai", "Covai", "கோவை" or "Coimbatore" and means the
     * same district. Without this the resolver fails on the spellings people
     * actually use, and a failed resolve means the Copilot cannot name a
     * jurisdiction - so aliases are what keep the honest path usable.
     *
     * norm is the lowercased, punctuation-stripped form that lookups match on.
     */
    CREATE TABLE IF NOT EXISTS kb_admin_alias (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id INTEGER NOT NULL REFERENCES kb_admin_unit(id) ON DELETE CASCADE,
      alias   TEXT NOT NULL,
      norm    TEXT NOT NULL,
      kind    TEXT NOT NULL DEFAULT 'ALIAS',
      lang    TEXT NOT NULL DEFAULT 'en',
      UNIQUE(unit_id, norm)
    );

    CREATE INDEX IF NOT EXISTS ix_admin_alias_norm ON kb_admin_alias(norm);
  `);
}

/** Lowercase, strip punctuation and collapse spaces, for alias matching. */
export function normaliseAlias(s: string): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[‌‍]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

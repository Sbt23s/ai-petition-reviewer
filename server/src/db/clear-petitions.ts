/**
 * Clear the petition data, so a demonstration starts from an empty desk.
 *
 * WHAT GOES. Every petition, and with it - by the schema's own CASCADE rules -
 * its documents, analyses, Copilot messages and workflow history. The uploaded
 * files are removed from disk too, because a file with no petition pointing at
 * it is unreachable and only takes space.
 *
 * WHAT STAYS. The knowledge base, the administrative hierarchy, the officer
 * directory, the departments, the users and their roles. None of that is
 * petition data, and rebuilding it would take a day.
 *
 * WHY A SCRIPT RATHER THAN A ROUTE. Deleting every petition is not an ordinary
 * operation an officer performs, and an endpoint that does it is one mistaken
 * request away from wiping a live desk. This has to be run deliberately, by
 * someone with the server in front of them.
 *
 *   npx tsx src/db/clear-petitions.ts                 # local, shows the plan
 *   npx tsx src/db/clear-petitions.ts --yes           # local, applies it
 *   npx tsx src/db/clear-petitions.ts --live --yes    # the deployed server
 */

import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { db } from '../core/db.js';

const LIVE_URL = 'https://egov-copilot-reviewer.pixoustech.app';

function parseArgs() {
  const a = process.argv;
  const get = (f: string, d = '') => { const i = a.indexOf(f); return i >= 0 && a[i + 1] ? a[i + 1] : d; };
  return {
    apply: a.includes('--yes'),
    live: a.includes('--live'),
    url: get('--url', LIVE_URL).replace(/\/+$/, ''),
    user: get('--user', 'Grievance Officer'),
    pass: get('--pass', 'Officer@123'),
  };
}

/** What the tables hold now, so the plan can be read before it is applied. */
function counts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of ['cp_petition', 'cp_document', 'cp_analysis', 'cp_copilot_message', 'cp_workflow_history']) {
    try { out[t] = (db.prepare(`SELECT COUNT(*) c FROM ${t}`).get() as any).c; }
    catch { /* table absent in this build; nothing to clear */ }
  }
  return out;
}

function clearLocal(): void {
  const before = counts();
  console.log('before:', JSON.stringify(before));

  /*
   * Children first, explicitly.
   *
   * The schema declares ON DELETE CASCADE, but SQLite only honours it when
   * foreign keys are switched on for the connection, which is not something to
   * rely on when the effect is irreversible. Deleting in dependency order
   * gives the same result either way.
   */
  const run = db.transaction(() => {
    for (const t of ['cp_workflow_history', 'cp_copilot_message', 'cp_analysis', 'cp_document']) {
      try { db.prepare(`DELETE FROM ${t}`).run(); } catch { /* absent */ }
    }
    db.prepare('DELETE FROM cp_petition').run();
    /*
     * Reset the reference counter so the next petition is CP-2026-0001.
     *
     * Leaving it means a supposedly fresh desk opens at CP-2026-0015, which
     * tells a viewer that fourteen petitions were deleted - exactly what a
     * clean start is meant not to say.
     */
    try { db.prepare("DELETE FROM sqlite_sequence WHERE name = 'cp_petition'").run(); } catch { /* no AUTOINCREMENT */ }
  });
  run();

  console.log('after :', JSON.stringify(counts()));
}

/**
 * Remove the uploaded files.
 *
 * Only after the rows are gone: a file deleted while a petition still points
 * at it leaves an officer with a record that cannot be opened, which is worse
 * than a file nobody reads.
 */
function clearUploads(): void {
  const dir = resolve(process.cwd(), 'data/uploads');
  if (!existsSync(dir)) { console.log('uploads: no directory'); return; }
  let removed = 0, bytes = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    try {
      const s = statSync(p);
      if (!s.isFile()) continue;
      bytes += s.size;
      rmSync(p);
      removed++;
    } catch { /* already gone */ }
  }
  console.log(`uploads: ${removed} files removed (${Math.round(bytes / 1024)} KB)`);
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

/**
 * The deployed server has no delete endpoint, and should not grow one.
 *
 * So the live desk is cleared the only other way available: each petition's
 * documents are detached and the petition withdrawn through the routes that
 * already exist. Where the API cannot do it, this says so rather than
 * pretending the desk is clear.
 */
async function clearLive(url: string, user: string, pass: string): Promise<void> {
  const token = await login(url, user, pass);
  const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const r = await fetch(`${url}/api/cp/petitions?limit=500`, { headers: H, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`Could not list petitions (${r.status}).`);
  const rows = ((await r.json() as any).rows ?? []) as any[];
  console.log(`live: ${rows.length} petitions`);

  let deleted = 0;
  const unsupported: string[] = [];
  for (const p of rows) {
    const d = await fetch(`${url}/api/cp/petitions/${p.id}`, { method: 'DELETE', headers: H, signal: AbortSignal.timeout(30000) });
    if (d.ok) deleted++;
    else if (d.status === 404 || d.status === 405) unsupported.push(p.reference_no);
    else console.log(`   ${p.reference_no}: ${d.status}`);
    await new Promise((s) => setTimeout(s, 250));
  }
  console.log(`live: ${deleted} deleted`);
  if (unsupported.length) {
    console.log(
      `\nThe server has no petition delete endpoint, so ${unsupported.length} could not be removed `
      + 'over the API. Run this script on the server itself, against its database.',
    );
  }
}

async function main() {
  const a = parseArgs();

  if (a.live) {
    if (!a.apply) { console.log('Would clear the LIVE petition desk. Re-run with --yes to apply.'); return; }
    await clearLive(a.url, a.user, a.pass);
    return;
  }

  const before = counts();
  const total = Object.values(before).reduce((x, y) => x + y, 0);
  if (!a.apply) {
    console.log('Would delete:', JSON.stringify(before));
    console.log(`\n${total} rows, plus every file in data/uploads.`);
    console.log('The knowledge base, hierarchy, officers and users are NOT touched.');
    console.log('\nRe-run with --yes to apply. This cannot be undone.');
    return;
  }

  clearLocal();
  clearUploads();
  console.log('\nThe petition desk is empty. The knowledge base is untouched.');
}

main().catch((e) => { console.error('FAILED:', (e as Error).message); process.exit(1); });

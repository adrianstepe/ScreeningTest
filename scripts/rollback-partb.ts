/**
 * Rollback the Part B re-grade by restoring each candidate row from the pre-change backup JSON.
 * Restores ONLY: part_b_key, key_status, key_version, key_updated_at, key_notes, scores, score_history.
 * Never touches token, submissions, timestamps, or part_a_key.
 *
 * Run:  BACKUP=backups/db-candidates-before-regrade-XXXX.json npx tsx scripts/rollback-partb.ts          (dry run)
 *       COMMIT=1 BACKUP=backups/db-candidates-before-regrade-XXXX.json npx tsx scripts/rollback-partb.ts  (restore)
 *
 * After running, also restore the source files from git:
 *   git checkout -- lib/scoring.ts lib/screeningMaterials.ts screening/Audio/PartB_TFinal.txt
 */
import { readFileSync } from "node:fs";
import path from "node:path";

function loadEnv() {
  const raw = readFileSync(path.join(process.cwd(), ".env"), "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!(m[1] in process.env)) process.env[m[1]] = val;
  }
}
loadEnv();

const COMMIT = process.env.COMMIT === "1";
const BACKUP = process.env.BACKUP;
if (!BACKUP) { console.error("Set BACKUP=<path to backup json>"); process.exit(1); }

async function main() {
  const { Pool } = await import("pg");
  const before = JSON.parse(readFileSync(BACKUP!, "utf8")) as Array<Record<string, unknown>>;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });

  for (const b of before) {
    if (b.status !== "Submitted") { console.log(`skip ${b.name} (was ${b.status})`); continue; }
    if (!COMMIT) { console.log(`DRY: would restore ${b.name}`); continue; }
    const res = await pool.query(
      `update candidates set part_b_key=$1, key_status=$2, key_version=$3, key_updated_at=$4,
         key_notes=$5, scores=$6::jsonb, score_history=$7::jsonb where id=$8`,
      [
        b.part_b_key, b.key_status ?? null, b.key_version ?? null, b.key_updated_at ?? null,
        b.key_notes ?? null, JSON.stringify(b.scores ?? null), JSON.stringify(b.score_history ?? []), b.id
      ]
    );
    console.log(`restored ${b.name}: ${res.rowCount} row`);
  }
  await pool.end();
  console.log(COMMIT ? "Rollback complete." : "Dry run complete. Re-run with COMMIT=1 to restore.");
}
main().catch((e) => { console.error("FATAL", e); process.exit(1); });

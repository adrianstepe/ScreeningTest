/**
 * Targeted Part B re-grade for already-submitted candidates.
 *
 * - Computes scores with the LIVE grading path (calculateCandidateScores / scoreDiarization),
 *   so results match the production pipeline exactly.
 * - Re-grades ONLY candidates with status === "Submitted" (excludes pending/Created).
 * - Persists via a narrow UPDATE that touches only: part_b_key, key_status, key_version,
 *   key_updated_at, key_notes, scores, score_history. It never writes token, submissions,
 *   submitted_at, created_at, part_a_key, or any manual-review field.
 * - Idempotent: skips a candidate already at keyVersion NEW_KEY_VERSION with the new key.
 * - Dry-run by default. Set COMMIT=1 to write.
 *
 * Run:  npx tsx scripts/regrade-partb.ts          (dry run, prints table)
 *       COMMIT=1 npx tsx scripts/regrade-partb.ts  (writes after validating targets)
 */
import { readFileSync } from "node:fs";
import path from "node:path";

// --- load .env into process.env BEFORE importing modules that read it at load time ---
function loadEnv() {
  const envPath = path.join(process.cwd(), ".env");
  const raw = readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(m[1] in process.env)) process.env[m[1]] = val;
  }
}
loadEnv();

const NEW_KEY_VERSION = "adjudicated-2026-06-03";
const COMMIT = process.env.COMMIT === "1";
const TOLERANCE = 0.5; // percentage points considered "near" the expected target

// Expected Part B final WER (new key, fillers-out) supplied by the operator.
const TARGETS: Record<string, number> = {
  "Elīna": 9.9,
  "Sintija": 11.0,
  "Endija": 12.7,
  "Lauris": 13.3
};

async function main() {
  const { listCandidates } = await import("@/lib/db");
  const { calculateCandidateScores, snapshotCurrentScores } = await import("@/lib/workflows");
  const { scoreTranscript, scoreDiarization } = await import("@/lib/scoring");
  const { loadScreeningTextDefaults } = await import("@/lib/screeningMaterials");
  const { Pool } = await import("pg");

  const defaults = await loadScreeningTextDefaults();
  const newPartBKey = defaults.partBKey;
  if (!newPartBKey || !newPartBKey.includes("Savienība") || !newPartBKey.includes("arī pašām")) {
    throw new Error("Corrected Part B key not found in PartB_TFinal.txt — aborting.");
  }

  const all = await listCandidates();
  const submitted = all.filter((c) => c.status === "Submitted" && c.submittedAt);
  const pending = all.filter((c) => !(c.status === "Submitted" && c.submittedAt));

  console.log(`Loaded ${all.length} candidates: ${submitted.length} submitted, ${pending.length} pending.`);
  console.log(`Pending (UNTOUCHED): ${pending.map((c) => `${c.name}[${c.status}]`).join(", ") || "none"}`);
  console.log(`Mode: ${COMMIT ? "COMMIT (will write)" : "DRY RUN (no writes)"}`);
  console.log("");

  type Row = {
    name: string;
    a1: number; a2: number; a3: number;
    b1: number; b2: number; b3: number;
    refTurns: number; candTurns: number;
    parityOk: boolean;
    target?: number; targetOk: boolean;
    candidate: typeof submitted[number];
    finalScores: ReturnType<typeof calculateCandidateScores>;
    snapshotHistory: unknown[];
  };

  const rows: Row[] = [];

  for (const c of submitted) {
    const partA = c.partASubmission ?? "";
    const partB = c.partBSubmission ?? "";

    // Column 1: original = old (stored) key, fillers IN. Use the live stored scores as source of truth,
    // and independently recompute to verify the standalone math == the pipeline that produced them.
    const a1 = c.scores?.partA?.wer ?? NaN;
    const b1 = c.scores?.partB?.wer ?? NaN;
    const a1re = scoreTranscript(c.partAKey, partA, { ignoreFillers: false }).wer;
    const b1re = scoreDiarization(c.partBKey, partB, { ignoreFillers: false }).wer;
    const parityOk = Math.abs(a1re - a1) < 0.01 && Math.abs(b1re - b1) < 0.01;

    // Column 2: key-fix-only = NEW Part B key, fillers IN. Part A key is unchanged, so Part A col2 == col1.
    const a2 = a1;
    const b2 = scoreDiarization(newPartBKey, partB, { ignoreFillers: false }).wer;

    // Column 3: final = NEW Part B key, fillers OUT (the new default). Computed by the LIVE path.
    const draft: typeof c = {
      ...c,
      partBKey: newPartBKey,            // Part B key updated
      keyVersion: NEW_KEY_VERSION       // stamps scores.keyVersion
      // partAKey intentionally left as-is — Part A key is NOT touched
    };
    const finalScores = calculateCandidateScores(draft);
    const a3 = finalScores.partA?.wer ?? NaN;
    const b3 = finalScores.partB?.wer ?? NaN;
    const refTurns = finalScores.partB?.referenceTurnCount ?? NaN;
    const candTurns = finalScores.partB?.candidateTurnCount ?? NaN;

    const target = TARGETS[c.name];
    const targetOk = target === undefined ? true : Math.abs(b3 - target) <= TOLERANCE;

    // Build score_history snapshot (replicates snapshotCurrentScores, non-destructive append).
    const snap = { ...c };
    snapshotCurrentScores(snap, "Part B key corrected 2026-06-03 + fillers ignored by default");

    rows.push({
      name: c.name, a1, a2, a3, b1, b2, b3, refTurns, candTurns,
      parityOk, target, targetOk, candidate: c, finalScores,
      snapshotHistory: snap.scoreHistory ?? []
    });
  }

  // ---- Print before/after table ----
  const f = (n: number) => (Number.isNaN(n) ? "  n/a" : n.toFixed(2).padStart(6));
  console.log("PART A WER                         |  orig  | keyfix |  final | (keyfix=orig: Part A key untouched)");
  for (const r of rows) {
    console.log(`  ${r.name.padEnd(8)}                        |${f(r.a1)} |${f(r.a2)} |${f(r.a3)} |`);
  }
  console.log("");
  console.log("PART B WER                         |  orig  | keyfix |  final | target | turns(ref/cand) | parity | target");
  for (const r of rows) {
    const tgt = r.target === undefined ? "  -  " : r.target.toFixed(1).padStart(6);
    console.log(
      `  ${r.name.padEnd(8)}                        |${f(r.b1)} |${f(r.b2)} |${f(r.b3)} |${tgt}  |     ${r.refTurns}/${r.candTurns}        |  ${r.parityOk ? "OK " : "MISMATCH"} |  ${r.targetOk ? "OK" : "OFF"}`
    );
  }
  console.log("");
  console.log("Legend: orig = old key, fillers-in (current live scores) | keyfix = new key, fillers-in | final = new key, fillers-out (written)");
  console.log("        keyfix-orig = effect of the key fix; final-keyfix = effect of the filler rule.");
  console.log("");

  const parityFailures = rows.filter((r) => !r.parityOk);
  const targetFailures = rows.filter((r) => !r.targetOk);

  if (parityFailures.length) {
    console.log(`⚠ PARITY MISMATCH on: ${parityFailures.map((r) => r.name).join(", ")}`);
    console.log("  The recomputed 'orig' column does not match stored DB scores — pipeline differs from what graded them.");
  }
  if (targetFailures.length) {
    console.log(`⚠ TARGET MISMATCH (final Part B WER not within ±${TOLERANCE}pp): ` +
      targetFailures.map((r) => `${r.name} got ${r.b3.toFixed(2)} expected ${r.target}`).join("; "));
  }

  if (targetFailures.length) {
    console.log("\nSTOPPING: final numbers do not match expected targets. No DB writes performed.");
    process.exit(2);
  }

  if (!COMMIT) {
    console.log("DRY RUN complete. Targets matched. Re-run with COMMIT=1 to write.");
    process.exit(0);
  }

  // ---- Commit: narrow UPDATE per submitted candidate ----
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const nowIso = new Date().toISOString();
  let written = 0, skipped = 0;
  for (const r of rows) {
    const c = r.candidate;
    if (c.keyVersion === NEW_KEY_VERSION && c.partBKey === newPartBKey) {
      console.log(`  SKIP ${r.name}: already at ${NEW_KEY_VERSION} with corrected key (idempotent).`);
      skipped++;
      continue;
    }
    const scoresJson = JSON.stringify(r.finalScores);
    const historyJson = JSON.stringify(r.snapshotHistory);
    const res = await pool.query(
      `update candidates
         set part_b_key = $1,
             key_status = $2,
             key_version = $3,
             key_updated_at = $4,
             key_notes = $5,
             scores = $6::jsonb,
             score_history = $7::jsonb
       where id = $8 and status = 'Submitted'`,
      [
        newPartBKey,
        "Adjudicated key",
        NEW_KEY_VERSION,
        nowIso,
        defaults.keyNotes,
        scoresJson,
        historyJson,
        c.id
      ]
    );
    console.log(`  WROTE ${r.name}: ${res.rowCount} row updated (Part B WER ${r.b3.toFixed(2)}).`);
    written += res.rowCount ?? 0;
  }
  await pool.end();
  console.log(`\nCommit complete: ${written} written, ${skipped} skipped.`);
}

main().catch((e) => { console.error("FATAL", e); process.exit(1); });

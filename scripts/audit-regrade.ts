/**
 * READ-ONLY re-grade audit. Loads the submitted candidates from the newest
 * backups/db-candidates-before-regrade-*.json snapshot, re-grades each with the
 * CURRENT live path (calculateCandidateScores) against the CURRENT adjudicated
 * keys, and prints the operator-visible fields plus a compact table.
 *
 * No DB connection and no writes — safe to run anytime. Use it to see how the
 * corrected grader scores everyone before deciding whether to persist anything.
 *
 * Run: npx tsx scripts/audit-regrade.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

function newestBackup() {
  const dir = path.join(process.cwd(), "backups");
  const files = readdirSync(dir)
    .filter((f) => f.startsWith("db-candidates-before-regrade-") && f.endsWith(".json"))
    .sort();
  if (!files.length) throw new Error("No backups/db-candidates-before-regrade-*.json snapshot found.");
  return path.join(dir, files[files.length - 1]);
}

async function main() {
  const { calculateCandidateScores } = await import("@/lib/workflows");
  const { loadScreeningTextDefaults } = await import("@/lib/screeningMaterials");

  const defaults = await loadScreeningTextDefaults();
  const backupPath = newestBackup();
  console.log(`Snapshot: ${path.basename(backupPath)}`);
  console.log(`Keys:     ${defaults.keyVersion} (${defaults.keyStatus})\n`);

  const rows = JSON.parse(readFileSync(backupPath, "utf8")) as Array<Record<string, string | null>>;
  const submitted = rows.filter((r) => r.status === "Submitted" && r.part_a_submission && r.part_b_submission);

  const table: string[] = [];
  for (const r of submitted) {
    const candidate = {
      id: String(r.id), token: String(r.token), name: String(r.name), email: String(r.email),
      status: "Submitted" as const, createdAt: String(r.created_at), submittedAt: String(r.submitted_at),
      partAKey: defaults.partAKey, partBKey: defaults.partBKey,
      keyVersion: defaults.keyVersion, keyStatus: defaults.keyStatus,
      partAWhisperDraft: r.part_a_whisper_draft || undefined, partBWhisperDraft: r.part_b_whisper_draft || undefined,
      partADraft: r.part_a_draft || undefined, partBDraft: r.part_b_draft || undefined,
      partASubmission: String(r.part_a_submission), partBSubmission: String(r.part_b_submission),
      scores: {}, decision: "" as const, tier: "" as const
    };

    const s = calculateCandidateScores(candidate as never);
    const f = (n?: number) => (n === undefined ? "  n/a" : `${n.toFixed(2)}%`.padStart(7));
    table.push(
      `  ${candidate.name.padEnd(10)} A ${f(s.partA?.wer)}  B ${f(s.partB?.wer)}  spk ${String(s.partB?.speakerSequenceAccuracy ?? "n/a").padStart(3)}%  ` +
      `imprA ${String(s.improvement?.partA?.werPercentagePoints ?? "n/a").padStart(5)}pp  => ${s.summary?.overall}`
    );

    console.log("==================================================");
    console.log(candidate.name);
    console.log(`  Part A WER ${s.partA?.wer}%  CER ${s.partA?.cer}%  | improvement ${s.improvement?.partA?.werPercentagePoints}pp`);
    console.log(`  Part B WER ${s.partB?.wer}%  CER ${s.partB?.cer}%  | improvement ${s.improvement?.partB?.werPercentagePoints}pp  | speaker accuracy ${s.partB?.speakerSequenceAccuracy}%`);
    console.log(`  Part A red flags : ${JSON.stringify(s.partA?.redFlags)}`);
    console.log(`  Part B red flags : ${JSON.stringify(s.partB?.redFlags)}`);
    console.log(`  Key self-check   : ${JSON.stringify(s.selfCheck?.warnings)}`);
    console.log(`  >> SUGGESTED STATUS: ${s.summary?.overall}`);
    console.log(`  issues : ${JSON.stringify(s.summary?.issues)}`);
  }

  console.log("\n================ SUMMARY TABLE ================");
  console.log(table.join("\n"));
}

main().catch((e) => { console.error("FATAL", e); process.exit(1); });

import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function main() {
  const tempDataDir = await mkdtemp(path.join(os.tmpdir(), "stepe-workflow-test-"));
  process.env.STEPE_DATA_DIR = tempDataDir;

  const { calculateCandidateScores, markScoresStale, recordCandidateSubmission } = await import("@/lib/workflows");

  await writeFile(
    path.join(tempDataDir, "db.json"),
    JSON.stringify(
      {
        candidates: [
          {
            id: "workflow-candidate",
            token: "workflowtoken",
            name: "Workflow Test",
            email: "workflow@example.com",
            status: "Created",
            partAWhisperDraft: "Whisper draft is not the Part A key.",
            partBWhisperDraft: "[S1]: Whisper draft is not the Part B key.",
            partADraft: "Whisper draft is not the Part A key.",
            partBDraft: "[S1]: Whisper draft is not the Part B key.",
            createdAt: new Date().toISOString(),
            partAKey: "\u0160is ir \u012bss tests.",
            partBKey: "[S1]: Pirmais run\u0101t\u0101js.\n[S2]: Otrais run\u0101t\u0101js.",
            keyVersion: "test-v1",
            keyStatus: "Adjudicated key",
            scores: {},
            scoreHistory: [],
            decision: "",
            tier: ""
          }
        ],
        files: []
      },
      null,
      2
    )
  );

  const candidate = await recordCandidateSubmission("workflowtoken", "\u0160is ir \u012bss tests.", "[S1]: Pirmais run\u0101t\u0101js.\n[S2]: Otrais run\u0101t\u0101js.");

  assert.equal(candidate.status, "Submitted");
  assert.equal(candidate.token, "workflowtoken");
  assert.equal(candidate.scores.keyVersion, "test-v1");
  assert.equal(candidate.scores.partA?.wer, 0);
  assert.equal(candidate.scores.partB?.wer, 0);
  assert.equal(candidate.scores.partB?.speakerSequenceAccuracy, 100);
  assert.ok((candidate.scores.whisperBaseline?.partA?.wer || 0) > 0);
  assert.ok((candidate.scores.whisperBaseline?.partB?.wer || 0) > 0);
  assert.ok((candidate.scores.improvement?.partA?.werPercentagePoints || 0) > 1.5);
  assert.ok((candidate.scores.improvement?.partB?.werPercentagePoints || 0) > 1.5);
  assert.equal(candidate.scores.summary?.overall, "Auto Pass");

  const lowCerHighWer = calculateCandidateScores({
    ...candidate,
    partAKey: "mama mana lapa saka runa dala kara mala zeme upe",
    partASubmission: "mama nana lapa saka runa dala kara sala zeme upe",
    partBKey: "[S1]: Pirmais run\u0101t\u0101js.",
    partBSubmission: "[S1]: Pirmais run\u0101t\u0101js.",
    partAWhisperDraft: undefined,
    partBWhisperDraft: undefined
  });
  assert.equal(lowCerHighWer.partA?.wer, 20);
  assert.ok((lowCerHighWer.partA?.cer || 100) < 6);
  assert.equal(lowCerHighWer.summary?.overall, "Needs Manual Review");

  const noSpeakerLabels = calculateCandidateScores({
    ...candidate,
    partBSubmission: "Pirmais run\u0101t\u0101js. Otrais run\u0101t\u0101js."
  });
  assert.ok(noSpeakerLabels.partB?.redFlags.includes("No speaker labels used"));
  assert.equal(noSpeakerLabels.summary?.overall, "Auto Fail");

  const copiedWhisper = calculateCandidateScores({
    ...candidate,
    partAKey: "mama mana lapa saka runa dala kara mala zeme upe",
    partASubmission: "mama nana lapa saka runa dala kara sala zeme upe",
    partAWhisperDraft: "mama nana lapa saka runa dala kara sala zeme upe",
    partBSubmission: "[S1]: Pirmais run\u0101t\u0101js.\n[S2]: Otrais run\u0101t\u0101js."
  });
  assert.ok(copiedWhisper.partA?.redFlags.some((flag) => /Low measured improvement from Whisper|nearly identical to Whisper/i.test(flag)));
  assert.equal(copiedWhisper.summary?.overall, "Needs Manual Review");

  markScoresStale(candidate, "Answer key edited");
  assert.equal(candidate.scores.isStale, true);
  assert.equal(candidate.scores.summary?.overall, "Needs Manual Review");
  assert.equal(candidate.scoreHistory?.length, 1);

  const regraded = calculateCandidateScores({ ...candidate, partAKey: "\u0160is ir \u012bss tests.", keyVersion: "test-v2" });
  assert.equal(regraded.keyVersion, "test-v2");
  assert.equal(regraded.isStale, false);

  console.log("Workflow tests passed.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

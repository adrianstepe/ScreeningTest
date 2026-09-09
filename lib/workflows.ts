import { getCandidateByToken, saveCandidate } from "@/lib/db";
import { scoreDiarization, scoreTranscript, selfCheck, transcriptSimilarity } from "@/lib/scoring";
import type { Candidate, PartScore, ScoreImprovement, Scores } from "@/lib/types";
import { ValidationError, parseOrThrow, submissionSchema } from "@/lib/validation";

const LOW_IMPROVEMENT_THRESHOLD = 1.5;
const RAW_DRAFT_SIMILARITY_THRESHOLD = 98.5;

export const LOW_IMPROVEMENT_NOTE =
  "Low measured improvement over the Whisper baseline (informational only — not a red flag). " +
  "The answer key is verbatim-with-fillers, so a clean, correctly hand-corrected transcript can " +
  "legitimately show a near-zero delta versus Whisper. Judge this candidate on absolute WER/CER and " +
  "the formatting rubric, not on the delta-vs-Whisper.";

function roundMetric(value: number) {
  return Number(value.toFixed(2));
}

function originalWhisperDraft(candidate: Candidate, part: "a" | "b") {
  if (part === "a") {
    if (candidate.partAWhisperDraft) return candidate.partAWhisperDraft;
    if (candidate.partADraft && candidate.partADraft !== candidate.partASubmission) return candidate.partADraft;
  } else {
    if (candidate.partBWhisperDraft) return candidate.partBWhisperDraft;
    if (candidate.partBDraft && candidate.partBDraft !== candidate.partBSubmission) return candidate.partBDraft;
  }
  return "";
}

// Splits the Whisper comparison into (a) a genuine red flag and (b) an informational note.
//   Red flag  — the submission is a near-verbatim copy of the Whisper draft AND still carries
//               likely-uncorrected ASR errors: an uncorrected machine dump, a real reject signal
//               (matches the "raw-ASR dump" auto-reject in screening_test_instructions.md).
//   Note only — a small WER/CER delta over Whisper. This is NOT a defect: a correct, clean
//               transcript graded against the verbatim-with-fillers key can show ~0pp gain, which
//               roughly cancels real gains. Low delta must therefore never drive the suggested
//               status; absolute WER + the formatting rubric are the decision drivers.
function improvementSignals(score: PartScore, improvement: ScoreImprovement) {
  const redFlags: string[] = [];
  const notes: string[] = [];
  if (improvement.draftSimilarity >= RAW_DRAFT_SIMILARITY_THRESHOLD && score.wer > 8 && score.cer > 4) {
    redFlags.push("Candidate output is nearly identical to Whisper and still has likely uncorrected ASR errors");
  }
  if (improvement.werPercentagePoints <= LOW_IMPROVEMENT_THRESHOLD && improvement.cerPercentagePoints <= LOW_IMPROVEMENT_THRESHOLD) {
    notes.push(LOW_IMPROVEMENT_NOTE);
  }
  return { redFlags, notes };
}

function compareWithWhisperDraft(score: PartScore, baseline: PartScore, draft: string, submission: string, stripTags = false): ScoreImprovement {
  const improvement: ScoreImprovement = {
    werPercentagePoints: roundMetric(baseline.wer - score.wer),
    cerPercentagePoints: roundMetric(baseline.cer - score.cer),
    draftSimilarity: transcriptSimilarity(draft, submission, { stripTags })
  };
  const { redFlags, notes } = improvementSignals(score, improvement);
  // Only genuine red flags are merged into score.redFlags, which feeds the suggested status.
  // The low-improvement signal stays out of red flags and rides along as an informational note.
  if (redFlags.length) score.redFlags = Array.from(new Set([...score.redFlags, ...redFlags]));
  if (notes.length) improvement.note = notes.join(" ");
  return improvement;
}

function mostlySubstitutions(score: PartScore) {
  const total = score.substitutions + score.deletions + score.insertions;
  return total > 0 && score.substitutions / total >= 0.7;
}

function hasFlag(scores: Scores, predicate: (flag: string) => boolean) {
  return [...(scores.partA?.redFlags || []), ...(scores.partB?.redFlags || [])].some(predicate);
}

function partNeedsManualReview(label: string, score: PartScore, issues: string[], reasons: string[]) {
  if (score.wer >= 10 && score.wer <= 20) {
    issues.push(`${label} WER is in the 10-20% manual review band`);
    reasons.push(`${label} WER is above the automatic pass band.`);
  }
  if (score.wer > 15 && score.cer < 6 && mostlySubstitutions(score)) {
    issues.push(`${label} WER is above 15% but CER is under 6%; possible key/version/wording issue`);
    reasons.push(`${label} CER is low, so the transcript may still be close.`);
  }
  if (score.wer > 20 && score.cer < 8) {
    issues.push(`${label} WER is high while CER remains low; review diff before rejecting`);
    reasons.push(`${label} may be affected by key wording, segmentation, or small-token differences.`);
  }
}

function summarizeScores(scores: Candidate["scores"]) {
  if (!scores.partA || !scores.partB) return undefined;

  const issues: string[] = [];
  const reason: string[] = [];
  const redFlags = [...scores.partA.redFlags, ...scores.partB.redFlags];

  partNeedsManualReview("Part A", scores.partA, issues, reason);
  partNeedsManualReview("Part B", scores.partB, issues, reason);

  if (!scores.whisperBaseline?.partA || !scores.improvement?.partA) issues.push("Part A Whisper baseline comparison is unavailable");
  if (!scores.whisperBaseline?.partB || !scores.improvement?.partB) issues.push("Part B Whisper baseline comparison is unavailable");
  if (scores.partB.speakerSequenceAccuracy < 85) issues.push("Part B speaker sequence accuracy is below the helper target");
  if (scores.partB.missingSpeakers.length) issues.push(`Part B missing speakers: ${scores.partB.missingSpeakers.join(", ")}`);
  if (scores.partB.extraSpeakers.length) issues.push(`Part B extra speakers: ${scores.partB.extraSpeakers.join(", ")}`);
  if (scores.partB.possibleMergedTurns > 0) issues.push("Part B possible merged speaker turn");
  if (scores.isStale) issues.push("Stored auto score is stale; regrade with latest keys");
  issues.push(...redFlags);

  const severeTextFailure =
    scores.partA.wer > 35 ||
    scores.partB.wer > 35 ||
    scores.partA.cer > 18 ||
    scores.partB.cer > 18 ||
    hasFlag(scores, (flag) => /empty or near-empty|missing large sections|stripped|unrelated/i.test(flag));
  const severeDiarizationFailure = scores.partB.redFlags.includes("No speaker labels used") && scores.partB.referenceSpeakerCount > 1;
  const clearAutoFail = severeTextFailure || severeDiarizationFailure;

  const needsReview =
    scores.isStale ||
    scores.partA.wer > 10 ||
    scores.partB.wer > 10 ||
    scores.partA.cer > 4 ||
    scores.partB.cer > 4 ||
    scores.partB.speakerSequenceAccuracy < 95 ||
    redFlags.length > 0 ||
    !scores.whisperBaseline?.partA ||
    !scores.whisperBaseline?.partB;

  // Improvement-over-Whisper is informational only: surface its note as a reason, never as an
  // issue or a status driver. A candidate with passing absolute WER is never flagged on low delta.
  const improvementNotes = [scores.improvement?.partA?.note, scores.improvement?.partB?.note].filter(
    (note): note is string => Boolean(note)
  );
  if (improvementNotes.length) reason.push(...improvementNotes);
  if (scores.partB.speakerSequenceAccuracy < 100 || scores.partB.possibleMergedTurns > 0) {
    reason.push("Review speaker turns before making a final diarization decision.");
  }
  if (needsReview) reason.push("Review highlighted differences before rejecting.");

  return {
    overall: clearAutoFail ? "Auto Fail" : needsReview ? "Needs Manual Review" : "Auto Pass",
    averageWer: roundMetric((scores.partA.wer + scores.partB.wer) / 2),
    issues: Array.from(new Set(issues)),
    reason: Array.from(new Set(reason))
  } satisfies NonNullable<Candidate["scores"]["summary"]>;
}

export function snapshotCurrentScores(candidate: Candidate, reason: string) {
  if (!candidate.scores || Object.keys(candidate.scores).length === 0) return;
  candidate.scoreHistory = [
    ...(candidate.scoreHistory || []),
    {
      keyVersion: candidate.scores.keyVersion || candidate.keyVersion,
      gradedAt: candidate.scores.gradedAt,
      staleAt: new Date().toISOString(),
      reason,
      scores: candidate.scores
    }
  ];
}

export function markScoresStale(candidate: Candidate, reason = "Key updated") {
  if (!candidate.scores || Object.keys(candidate.scores).length === 0 || candidate.scores.isStale) return;
  snapshotCurrentScores(candidate, reason);
  candidate.scores = {
    ...candidate.scores,
    isStale: true,
    summary: candidate.scores.summary
      ? {
          ...candidate.scores.summary,
          overall: "Needs Manual Review",
          issues: Array.from(new Set([...candidate.scores.summary.issues, "Stored auto score is stale; regrade with latest keys"])),
          reason: Array.from(new Set([...(candidate.scores.summary.reason || []), "The answer key changed after this score was generated."]))
        }
      : candidate.scores.summary
  };
}

export function calculateCandidateScores(candidate: Candidate) {
  const scores: Candidate["scores"] = {
    keyVersion: candidate.keyVersion,
    gradedAt: new Date().toISOString(),
    isStale: false,
    selfCheck: selfCheck(candidate.partAKey, candidate.partBKey)
  };

  if (candidate.partASubmission) {
    scores.partA = scoreTranscript(candidate.partAKey, candidate.partASubmission);
    const draft = originalWhisperDraft(candidate, "a");
    if (draft) {
      scores.whisperBaseline ??= {};
      scores.improvement ??= {};
      scores.whisperBaseline.partA = scoreTranscript(candidate.partAKey, draft);
      scores.improvement.partA = compareWithWhisperDraft(scores.partA, scores.whisperBaseline.partA, draft, candidate.partASubmission);
    }
  }
  if (candidate.partBSubmission) {
    scores.partB = scoreDiarization(candidate.partBKey, candidate.partBSubmission);
    const draft = originalWhisperDraft(candidate, "b");
    if (draft) {
      scores.whisperBaseline ??= {};
      scores.improvement ??= {};
      scores.whisperBaseline.partB = scoreDiarization(candidate.partBKey, draft);
      scores.improvement.partB = compareWithWhisperDraft(scores.partB, scores.whisperBaseline.partB, draft, candidate.partBSubmission, true);
    }
  }
  scores.summary = summarizeScores(scores);
  return scores;
}

/** True once a candidate's optional deadline has elapsed. */
export function isPastDeadline(candidate: Pick<Candidate, "deadlineAt">, now = Date.now()) {
  if (!candidate.deadlineAt) return false;
  const deadline = Date.parse(candidate.deadlineAt);
  return Number.isFinite(deadline) && now > deadline;
}

/**
 * Server-side gate for every candidate write. The UI hides the form after submission and
 * past the deadline, but the server action and the draft endpoint are directly callable
 * by anyone holding the link, so the rules have to be enforced here too.
 */
export function assertCandidateCanWrite(candidate: Candidate) {
  if (candidate.submittedAt) throw new ValidationError("This test has already been submitted and can no longer be changed.");
  if (isPastDeadline(candidate)) throw new ValidationError("The deadline for this test has passed.");
}

export async function recordCandidateSubmission(token: string, partA: string, partB: string) {
  const candidate = await getCandidateByToken(token);
  if (!candidate) throw new ValidationError("Invalid test link");
  assertCandidateCanWrite(candidate);
  const parsed = parseOrThrow(submissionSchema, { partA, partB });

  const now = new Date().toISOString();
  candidate.partASubmission = parsed.partA;
  candidate.partBSubmission = parsed.partB;
  candidate.partADraft = candidate.partASubmission;
  candidate.partBDraft = candidate.partBSubmission;
  candidate.submittedAt = now;
  candidate.status = "Submitted";
  candidate.scores = calculateCandidateScores(candidate);
  await saveCandidate(candidate);
  return candidate;
}

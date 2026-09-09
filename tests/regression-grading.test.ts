/**
 * Regression guard for the live grading defects fixed in this change set.
 *
 * Defect #1 — "False low-improvement red flag." A strong candidate (clean, correctly
 *   hand-corrected) graded against the verbatim-with-fillers answer key shows ~0pp improvement
 *   over the Whisper baseline and used to be auto-flagged "Needs Manual Review / Low measured
 *   improvement." Models the real Lauris case (Part A WER 11.28%, ~0pp improvement, 100% speaker
 *   accuracy). After the fix, low-improvement is informational only and never drives the suggested
 *   status; absolute WER (on a filler-consistent basis) is the decision driver.
 *
 * Defect #4 / key structure — a structurally valid long two-speaker / two-turn key (each speaker
 *   taking one long turn, e.g. a debate clip) must never produce a speaker-turn red flag against
 *   the candidate, and the removed "very few speaker turns" heuristic must not fire anywhere. A
 *   candidate with 100% speaker accuracy is judged on accuracy, not on the key's turn structure.
 */
import assert from "node:assert/strict";
import type { Candidate } from "@/lib/types";
import { calculateCandidateScores, LOW_IMPROVEMENT_NOTE } from "@/lib/workflows";

function candidate(overrides: Partial<Candidate>): Candidate {
  return {
    id: "fixture",
    token: "fixture",
    name: "Fixture",
    email: "fixture@example.com",
    status: "Submitted",
    createdAt: "2026-06-15T00:00:00.000Z",
    submittedAt: "2026-06-15T00:00:00.000Z",
    keyVersion: "test",
    keyStatus: "Adjudicated key",
    partAKey: "",
    partBKey: "",
    scores: {},
    decision: "",
    tier: "",
    ...overrides
  };
}

const improvementFlag = /improvement|nearly identical to Whisper/i;

// ---------------------------------------------------------------------------
// Defect #1 — verbatim-with-fillers KEY vs CLEAN candidate => ~0pp improvement.
// The key carries non-lexical fillers ("mm", "ē"); the candidate writes clean. With the shared
// filler-ignoring normalization, Part A WER is a passing 7.69% and the delta vs Whisper is 0pp.
// ---------------------------------------------------------------------------
const lauris = candidate({
  name: "Lauris",
  partAKey: "Ziemā mm mēs sagatavojam malku ē un nodrošinām siltumu savai mājai un arī garāžai obligāti.",
  partASubmission: "Ziemā mēs sagatavojam malku un nodrošinām siltumu savai mājai un arī garāžā obligāti.",
  partAWhisperDraft: "Ziemā mēs sagatavojam malku un nodrošinam siltumu savai mājai un arī garāžai obligāti.",
  partBKey: "[S1]: Pirmais runātājs.\n[S2]: Otrais runātājs.",
  partBSubmission: "[S1]: Pirmais runātājs.\n[S2]: Otrais runātājs.",
  partBWhisperDraft: "[S1]: kaut kas pavisam cits šeit.\n[S2]: vēl kaut kas atšķirīgs te."
});

const e = calculateCandidateScores(lauris);

// Filler-consistent absolute WER: the key's "mm"/"ē" are dropped from BOTH sides, so a clean
// candidate is NOT penalized for omitting them. WER lands in the passing band, not the ~20% it
// would be if fillers were counted as deletions against the candidate.
assert.equal(e.partA?.wer, 7.69, "Part A WER must be graded on the filler-consistent basis");
assert.ok((e.partA?.cer ?? 99) <= 4, "Part A CER stays in the passing band");

// The low-improvement condition genuinely holds (this is what the OLD code flagged on)...
assert.ok(
  (e.improvement?.partA?.werPercentagePoints ?? 99) <= 1.5,
  "fixture must actually exhibit a low delta vs Whisper (otherwise it doesn't test the bug)"
);
// ...but it is now an informational note, NOT a red flag, and NOT a blocking issue.
assert.equal(e.improvement?.partA?.note, LOW_IMPROVEMENT_NOTE, "low improvement is surfaced as a note");
assert.ok(!e.partA?.redFlags.some((f) => improvementFlag.test(f)), "low improvement is not a Part A red flag");
assert.ok(!(e.summary?.issues ?? []).some((i) => improvementFlag.test(i)), "low improvement is not a blocking issue");

// The candidate scores well in absolute WER (Part A 7.69%, Part B 0%, speakers 100%) and is
// therefore NOT auto-flagged purely on the low delta vs Whisper.
assert.equal(e.partB?.speakerSequenceAccuracy, 100);
assert.equal(e.summary?.overall, "Auto Pass", "must not be auto-flagged purely on low improvement");
// The informational note still reaches the operator via the summary reason.
assert.ok((e.summary?.reason ?? []).includes(LOW_IMPROVEMENT_NOTE), "note is shown to the operator");

// ---------------------------------------------------------------------------
// Defect #4 / key structure — a structurally valid long 2-speaker / 2-turn key (>80 words), e.g.
// two monologues in a debate clip (this is the shape of the real, audio-confirmed Part B key).
// It must NOT produce any speaker-turn red flag against the candidate, the removed "very few
// speaker turns" heuristic must not fire anywhere, and a 100%-speaker candidate stays Auto Pass.
// ---------------------------------------------------------------------------
const longTurn1 =
  "Mēs uzsveram cik svarīgi ir attīstīt dažādas infrastruktūras piemēram gāzes pārvades tīklus un atgāzošanas stacijas visā reģionā jo tas nodrošina drošību un stabilitāti ilgtermiņā un palīdz dalībvalstīm sasniegt kopējos enerģētikas mērķus arī tad kad apstākļi ir sarežģīti un tirgus svārstās diezgan strauji katru gadu.";
const longTurn2 =
  "Tagad es aicinu otro runātāju izteikties par šo jautājumu un viņš mums pastāstīs par tīklu piekļuves nosacījumiem un par to kā jaunie noteikumi ietekmēs patērētājus un uzņēmumus visā Eiropā kā arī par to kādas izmaiņas vēl ir gaidāmas tuvākajā nākotnē saskaņā ar pieņemto paketi.";
const twoMonologueKey = `[S1]: ${longTurn1}\n[S2]: ${longTurn2}`;

const perfectSpeakers = candidate({
  name: "PerfectSpeakers",
  partAKey: "Šis ir īss tīrs tests ar pareizām garumzīmēm un diakritiku.",
  partASubmission: "Šis ir īss tīrs tests ar pareizām garumzīmēm un diakritiku.",
  partAWhisperDraft: "sis ir iss tests bez garumzimem un kaut ko cits",
  partBKey: twoMonologueKey,
  partBSubmission: twoMonologueKey,
  partBWhisperDraft: "[S1]: pavisam cits teksts šeit.\n[S2]: vēl atšķirīgs teksts te."
});

const p = calculateCandidateScores(perfectSpeakers);

assert.equal(p.partB?.speakerSequenceAccuracy, 100);
const turnHeuristicRe = /very few speaker turns|under-segment/i;
// The weak turn-count heuristic is gone: it must not appear as a candidate red flag...
assert.ok(
  !(p.partB?.redFlags ?? []).some((f) => turnHeuristicRe.test(f)),
  "key turn structure is never a candidate red flag"
);
// ...nor as a key self-check warning (it false-alarmed on the audio-confirmed key, so it was removed).
assert.ok(
  !(p.selfCheck?.warnings ?? []).some((w) => turnHeuristicRe.test(w)),
  "the removed under-segmentation heuristic no longer fires on a valid key"
);
assert.equal(p.summary?.overall, "Auto Pass", "100% speaker accuracy on a valid key stays Auto Pass");

console.log("Regression grading tests passed.");

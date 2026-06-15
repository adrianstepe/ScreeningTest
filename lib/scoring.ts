import type { DiarizationScore, PartScore } from "@/lib/types";

const speakerLabelGlobalRe = /\[\s*(S\d+)\s*\]\s*(?::|-)?\s*/giu;
const bracketTagRe = /\[[^\]]*\]/gu;
const latvianDiacritics = new Set(
  "\u0101\u010d\u0113\u0123\u012b\u0137\u013c\u0146\u0161\u016b\u017e\u0100\u010c\u0112\u0122\u012a\u0136\u013b\u0145\u0160\u016a\u017d".split("")
);
const fillers = new Set([
  "\u0113",
  "\u0113\u0113",
  "\u0113\u0113\u0113",
  "\u0113\u0113\u0113\u0113",
  "\u0113h",
  "eh",
  "mm",
  "mmm",
  "mmmm",
  "m",
  "hmm",
  "hm",
  "\u0101\u0101",
  "\u0101",
  "uh",
  "uhm",
  "um"
]);

type EditResult = {
  substitutions: number;
  deletions: number;
  insertions: number;
  distance: number;
};

type ScoreOptions = {
  stripTags?: boolean;
  ignoreFillers?: boolean;
};

function normalize(text: string, stripTags = false) {
  let out = text.normalize("NFC");
  if (stripTags) out = out.replace(bracketTagRe, " ");
  out = out.toLowerCase();
  out = out.replace(/[^\p{L}\p{N}\s_]/gu, " ").replace(/_/g, " ");
  return out.replace(/\s+/g, " ").trim();
}

function stripSpeakerLabels(text: string) {
  return text.replace(speakerLabelGlobalRe, " ");
}

export function normalizeSpeakerLabel(label: string) {
  return label.trim().toUpperCase().replace(/\s+/g, "");
}

export function extractSpeakerTurns(text: string) {
  const turns: Array<{ speaker: string; text: string }> = [];
  const matches = Array.from(text.matchAll(speakerLabelGlobalRe));

  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const next = matches[index + 1];
    if (match.index === undefined) continue;
    turns.push({
      speaker: normalizeSpeakerLabel(match[1]),
      text: text.slice(match.index + match[0].length, next?.index ?? text.length).trim()
    });
  }

  return turns;
}

export function extractSpeakerSequence(text: string) {
  return extractSpeakerTurns(text).map((turn) => turn.speaker);
}

function editCounts<T>(ref: T[], hyp: T[]): EditResult {
  const dp: Array<Array<[number, number, number, number]>> = Array.from({ length: ref.length + 1 }, () =>
    Array.from({ length: hyp.length + 1 }, () => [0, 0, 0, 0])
  );

  for (let i = 1; i <= ref.length; i += 1) dp[i][0] = [i, 0, i, 0];
  for (let j = 1; j <= hyp.length; j += 1) dp[0][j] = [j, 0, 0, j];

  for (let i = 1; i <= ref.length; i += 1) {
    for (let j = 1; j <= hyp.length; j += 1) {
      if (ref[i - 1] === hyp[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1];
        continue;
      }
      const sub = dp[i - 1][j - 1];
      const del = dp[i - 1][j];
      const ins = dp[i][j - 1];
      const best = [sub, del, ins].reduce((a, b) => (a[0] <= b[0] ? a : b));
      if (best === sub) dp[i][j] = [sub[0] + 1, sub[1] + 1, sub[2], sub[3]];
      else if (best === del) dp[i][j] = [del[0] + 1, del[1], del[2] + 1, del[3]];
      else dp[i][j] = [ins[0] + 1, ins[1], ins[2], ins[3] + 1];
    }
  }

  const [distance, substitutions, deletions, insertions] = dp[ref.length][hyp.length];
  return { substitutions, deletions, insertions, distance };
}

function rate(distance: number, refLength: number) {
  return refLength ? (distance / refLength) * 100 : 0;
}

function wordCount(text: string) {
  return normalize(text).split(" ").filter(Boolean).length;
}

export function transcriptSimilarity(a: string, b: string, options: ScoreOptions = {}) {
  const aWords = normalize(stripSpeakerLabels(a), options.stripTags).split(" ").filter(Boolean);
  const bWords = normalize(stripSpeakerLabels(b), options.stripTags).split(" ").filter(Boolean);
  if (!aWords.length && !bWords.length) return 100;
  const edits = editCounts(aWords, bWords);
  return Number((Math.max(0, 1 - edits.distance / Math.max(aWords.length, bWords.length)) * 100).toFixed(2));
}

function strippedDiacritics(reference: string, candidate: string) {
  const refCount = [...reference].filter((char) => latvianDiacritics.has(char)).length;
  const candidateCount = [...candidate].filter((char) => latvianDiacritics.has(char)).length;
  return refCount >= 5 && candidateCount === 0;
}

export function scoreTranscript(reference: string, candidate: string, options: ScoreOptions = {}): PartScore {
  let refWords = normalize(stripSpeakerLabels(reference), options.stripTags).split(" ").filter(Boolean);
  let candidateWords = normalize(stripSpeakerLabels(candidate), options.stripTags).split(" ").filter(Boolean);

  // Fillers are ignored by default so every grade (past and future, Part A and Part B,
  // and the Whisper baselines) uses the same rule and candidates stay comparable.
  // Pass { ignoreFillers: false } only when you explicitly want fillers counted.
  const ignoreFillers = options.ignoreFillers ?? true;
  if (ignoreFillers) {
    refWords = refWords.filter((word) => !fillers.has(word));
    candidateWords = candidateWords.filter((word) => !fillers.has(word));
  }

  const wordEdits = editCounts(refWords, candidateWords);
  const charEdits = editCounts([...refWords.join("")], [...candidateWords.join("")]);
  const redFlags = strippedDiacritics(reference, candidate) ? ["Latvian diacritics appear to be stripped"] : [];

  if (candidateWords.length === 0 || (refWords.length >= 8 && candidateWords.length <= refWords.length * 0.15)) {
    redFlags.push("Empty or near-empty submission");
  }
  if (refWords.length >= 8 && wordEdits.deletions > refWords.length * 0.35) redFlags.push("Missing large sections");

  return {
    wer: Number(rate(wordEdits.distance, refWords.length).toFixed(2)),
    cer: Number(rate(charEdits.distance, refWords.join("").length).toFixed(2)),
    substitutions: wordEdits.substitutions,
    deletions: wordEdits.deletions,
    insertions: wordEdits.insertions,
    redFlags: Array.from(new Set(redFlags))
  };
}

export function scoreDiarization(reference: string, candidate: string, options: ScoreOptions = {}): DiarizationScore {
  const refTurns = extractSpeakerTurns(reference);
  const candidateTurns = extractSpeakerTurns(candidate);
  const refSeq = refTurns.map((turn) => turn.speaker);
  const candidateSeq = candidateTurns.map((turn) => turn.speaker);
  const sequenceEdits = editCounts(refSeq, candidateSeq);
  const base = scoreTranscript(stripSpeakerLabels(reference), stripSpeakerLabels(candidate), {
    ...options,
    stripTags: true
  });
  const referenceSpeakers = new Set(refSeq);
  const candidateSpeakers = new Set(candidateSeq);
  const referenceSpeakerCount = referenceSpeakers.size;
  const candidateSpeakerCount = candidateSpeakers.size;
  const missingSpeakers = [...referenceSpeakers].filter((speaker) => !candidateSpeakers.has(speaker)).sort();
  const extraSpeakers = [...candidateSpeakers].filter((speaker) => !referenceSpeakers.has(speaker)).sort();
  const candidateHasComparableText = wordCount(candidate) >= wordCount(reference) * 0.65;
  const possibleMergedTurns = candidateSeq.length < refSeq.length && candidateHasComparableText ? refSeq.length - candidateSeq.length : 0;
  const redFlags = [...base.redFlags];

  if (candidateSeq.length === 0) redFlags.push("No speaker labels used");
  if (missingSpeakers.length) redFlags.push(`Missing reference speakers: ${missingSpeakers.join(", ")}`);
  if (extraSpeakers.length) redFlags.push(`Extra candidate speakers: ${extraSpeakers.join(", ")}`);
  if (candidateSpeakerCount < referenceSpeakerCount) redFlags.push("Candidate found fewer speakers than the reference");
  if (candidateSpeakerCount > referenceSpeakerCount) redFlags.push("Candidate over-split speakers");
  if (possibleMergedTurns > 0) redFlags.push("Possible merged speaker turn");
  // NOTE: the "very few speaker turns for its length" check is a KEY-quality signal, not a
  // candidate defect, so it lives in selfCheck() (surfaced as a key warning) — never here, where
  // it would wrongly attach to a candidate's red flags and force their status to manual review.

  return {
    ...base,
    redFlags: Array.from(new Set(redFlags)),
    speakerSequenceAccuracy: Number((refSeq.length ? Math.max(0, 1 - sequenceEdits.distance / refSeq.length) * 100 : 100).toFixed(2)),
    referenceSpeakerCount,
    candidateSpeakerCount,
    referenceTurnCount: refSeq.length,
    candidateTurnCount: candidateSeq.length,
    missingSpeakers,
    extraSpeakers,
    possibleMergedTurns
  };
}

export function selfCheck(partAKey: string, partBKey: string) {
  const partA = scoreTranscript(partAKey, partAKey);
  const partB = scoreDiarization(partBKey, partBKey);
  const warnings: string[] = [];
  if (partA.wer !== 0) warnings.push("Part A key does not score 0% WER against itself");
  if (partB.wer !== 0) warnings.push("Part B key does not score 0% WER against itself");
  if (partB.speakerSequenceAccuracy !== 100) warnings.push("Part B key does not score 100% speaker sequence accuracy against itself");
  // Key-quality (NOT candidate) signal: a long Part B key that has only as many turns as it has
  // distinct speakers is likely under-segmented (e.g. two speakers merged into one turn). Surface
  // it here so the operator reviews/fixes the KEY against the audio, instead of charging it to
  // every candidate's red flags.
  if (partB.referenceTurnCount <= partB.referenceSpeakerCount && wordCount(stripSpeakerLabels(partBKey)) > 80) {
    warnings.push("Part B key has very few speaker turns for its length; the key may be under-segmented — review its diarization against the audio.");
  }
  return {
    partAOk: partA.wer === 0,
    partBTextOk: partB.wer === 0,
    partBSpeakersOk: partB.speakerSequenceAccuracy === 100,
    warnings
  };
}

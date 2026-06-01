import assert from "node:assert/strict";
import { scoreDiarization, scoreTranscript, selfCheck, transcriptSimilarity } from "@/lib/scoring";

const partA = "\u0160is ir \u012bss latvie\u0161u transkripcijas tests ar garumz\u012bm\u0113m.";
const partB = `[S1]: Labdien, \u0161is ir pirmais run\u0101t\u0101js.
[S2]: J\u0101, es esmu otrais run\u0101t\u0101js.`;

const a = scoreTranscript(partA, partA);
assert.equal(a.wer, 0);
assert.equal(a.cer, 0);

const b = scoreDiarization(partB, partB);
assert.equal(b.wer, 0);
assert.equal(b.speakerSequenceAccuracy, 100);
assert.equal(b.referenceSpeakerCount, 2);
assert.equal(b.candidateSpeakerCount, 2);

const speakerFormatting = scoreDiarization("[S1]: Labdien.", "[S1] Labdien.");
assert.equal(speakerFormatting.wer, 0);
assert.equal(speakerFormatting.cer, 0);

const whitespace = scoreDiarization("[S1]: Labdien.\n\n[S2]: Paldies.", "[S1] Labdien. [S2] Paldies.");
assert.equal(whitespace.wer, 0);
assert.equal(whitespace.cer, 0);
assert.equal(whitespace.speakerSequenceAccuracy, 100);

const missingDiacritics = scoreTranscript(partA, "Sis ir iss latviesu transkripcijas tests ar garumzimem.");
assert.ok(missingDiacritics.redFlags.some((flag) => flag.includes("diacritics")));

const noLabels = scoreDiarization(partB, "Labdien, \u0161is ir pirmais run\u0101t\u0101js.\nJ\u0101, es esmu otrais run\u0101t\u0101js.");
assert.ok(noLabels.redFlags.includes("No speaker labels used"));
assert.equal(noLabels.speakerSequenceAccuracy, 0);

const missingSpeaker = scoreDiarization("[S1]: Viens. [S2]: Divi. [S3]: Tr\u012bs.", "[S1]: Viens. [S2]: Divi. Tr\u012bs.");
assert.deepEqual(missingSpeaker.missingSpeakers, ["S3"]);
assert.equal(missingSpeaker.possibleMergedTurns, 1);
assert.ok(missingSpeaker.redFlags.includes("Possible merged speaker turn"));

const check = selfCheck(partA, partB);
assert.equal(check.partAOk, true);
assert.equal(check.partBTextOk, true);
assert.equal(check.partBSpeakersOk, true);

assert.equal(transcriptSimilarity("same transcript", "same transcript"), 100);
assert.ok(transcriptSimilarity("same transcript", "different words") < 50);

console.log("Scoring tests passed.");

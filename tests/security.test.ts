import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Guards the server-side rules that protect candidate submissions. The candidate UI hides
 * the form after submission and past the deadline, but the server action and the autosave
 * endpoint are directly callable by anyone holding the link, so these rules must hold in
 * the data layer regardless of what the browser does.
 */

function candidateFixture(overrides: Record<string, unknown>) {
  return {
    id: "security-candidate",
    name: "Security Test",
    email: "security@example.com",
    status: "Created",
    createdAt: new Date().toISOString(),
    partAKey: "Šis ir īss tests.",
    partBKey: "[S1]: Pirmais runātājs.\n[S2]: Otrais runātājs.",
    scores: {},
    scoreHistory: [],
    decision: "",
    tier: "",
    ...overrides
  };
}

async function main() {
  const tempDataDir = await mkdtemp(path.join(os.tmpdir(), "stepe-security-test-"));
  process.env.STEPE_DATA_DIR = tempDataDir;

  await writeFile(
    path.join(tempDataDir, "db.json"),
    JSON.stringify(
      {
        candidates: [
          candidateFixture({ id: "open", token: "opentoken1234" }),
          candidateFixture({ id: "expired", token: "expiredtoken1", deadlineAt: "2020-01-01T00:00:00.000Z" }),
          candidateFixture({
            id: "submitted",
            token: "submittedtok1",
            status: "Submitted",
            submittedAt: "2026-02-01T00:00:00.000Z",
            partASubmission: "already done",
            partBSubmission: "[S1]: already done"
          }),
          candidateFixture({ id: "future", token: "futuretoken12", deadlineAt: "2099-01-01T00:00:00.000Z" })
        ],
        files: []
      },
      null,
      2
    )
  );

  const { isPastDeadline, recordCandidateSubmission } = await import("@/lib/workflows");
  const { ValidationError, tokenSchema, reviewSchema, submissionSchema, draftSchema, limits } = await import("@/lib/validation");
  const { getCandidateByToken } = await import("@/lib/db");

  const partA = "Šis ir īss tests.";
  const partB = "[S1]: Pirmais runātājs.\n[S2]: Otrais runātājs.";

  // --- deadline -----------------------------------------------------------
  assert.equal(isPastDeadline({ deadlineAt: undefined }), false, "no deadline means never expired");
  assert.equal(isPastDeadline({ deadlineAt: "2020-01-01T00:00:00.000Z" }), true, "past deadline expires");
  assert.equal(isPastDeadline({ deadlineAt: "2099-01-01T00:00:00.000Z" }), false, "future deadline is open");
  assert.equal(isPastDeadline({ deadlineAt: "not-a-date" }), false, "unparseable deadline must not lock a candidate out");

  await assert.rejects(
    () => recordCandidateSubmission("expiredtoken1", partA, partB),
    (error: unknown) => error instanceof ValidationError && /deadline/i.test((error as Error).message),
    "submission after the deadline must be rejected"
  );

  // --- single submission --------------------------------------------------
  await assert.rejects(
    () => recordCandidateSubmission("submittedtok1", "overwritten", "[S1]: overwritten"),
    (error: unknown) => error instanceof ValidationError && /already been submitted/i.test((error as Error).message),
    "a submitted test must not be re-submitted"
  );

  const untouched = await getCandidateByToken("submittedtok1");
  assert.equal(untouched?.partASubmission, "already done", "original submission must survive a replay attempt");

  // --- empty / oversized submissions -------------------------------------
  await assert.rejects(
    () => recordCandidateSubmission("opentoken1234", "   ", partB),
    (error: unknown) => error instanceof ValidationError,
    "blank Part A must be rejected"
  );

  await assert.rejects(
    () => recordCandidateSubmission("opentoken1234", "x".repeat(limits.transcript + 1), partB),
    (error: unknown) => error instanceof ValidationError,
    "oversized transcript must be rejected"
  );

  // --- the happy path still works ----------------------------------------
  const saved = await recordCandidateSubmission("futuretoken12", partA, partB);
  assert.equal(saved.status, "Submitted", "a candidate inside their deadline can still submit");
  assert.equal(saved.partASubmission, partA, "submitted text is stored verbatim");
  assert.ok(saved.scores.partA, "submitting still triggers scoring");

  // --- token shape --------------------------------------------------------
  for (const good of ["a".repeat(64), "workflowtoken", "opentoken1234", "abc-DEF_123"]) {
    assert.equal(tokenSchema.safeParse(good).success, true, `token ${good} should be accepted`);
  }
  for (const bad of ["", "short", "../../etc/passwd", "' OR 1=1--", "tok en", "a".repeat(129), "tok/en"]) {
    assert.equal(tokenSchema.safeParse(bad).success, false, `token ${JSON.stringify(bad)} should be rejected`);
  }

  // --- review input -------------------------------------------------------
  // Number("abc") is NaN, which slips through a naive `< 0 || > 10` range check.
  for (const bad of ["abc", "-1", "11", "5.5", "1e9"]) {
    assert.equal(reviewSchema.safeParse({ formattingScore: bad }).success, false, `formattingScore ${bad} should be rejected`);
  }
  const okReview = reviewSchema.safeParse({ formattingScore: "7", decision: "Manual Pass", tier: "A" });
  assert.equal(okReview.success, true, "a valid review must pass");
  assert.equal(okReview.success && okReview.data.formattingScore, 7);

  // Unknown enum values are coerced to the safe empty default rather than stored raw.
  const coerced = reviewSchema.safeParse({ formattingScore: "", decision: "Hacked", tier: "Z" });
  assert.equal(coerced.success && coerced.data.decision, "", "unknown decision is coerced to empty");
  assert.equal(coerced.success && coerced.data.tier, "", "unknown tier is coerced to empty");
  assert.equal(coerced.success && coerced.data.formattingScore, undefined, "blank formatting score stays undefined");

  // --- submission + draft schemas ----------------------------------------
  assert.equal(submissionSchema.safeParse({ partA: "a", partB: "" }).success, false, "empty part is rejected");

  // Autosave must degrade by truncating, never by discarding a candidate's work.
  const longDraft = draftSchema.safeParse({ partA: "x".repeat(limits.transcript + 500), partB: "ok" });
  assert.equal(longDraft.success, true, "an over-long draft still saves");
  assert.equal(longDraft.success && longDraft.data.partA.length, limits.transcript, "over-long draft is truncated, not blanked");
  assert.equal(longDraft.success && longDraft.data.partB, "ok");

  const weirdDraft = draftSchema.safeParse({ partA: { nested: true }, partB: 42 });
  assert.equal(weirdDraft.success, true, "non-string draft fields are coerced rather than throwing");
  assert.equal(weirdDraft.success && weirdDraft.data.partA, "");

  console.log("Security tests passed.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

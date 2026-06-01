import { notFound } from "next/navigation";
import { deleteCandidateAction, regradeWithLatestKeys, rerunScoring, setCandidateStatus, updateKeys, updateReview } from "@/app/actions";
import { requireAdmin } from "@/lib/auth";
import { getCandidateByToken } from "@/lib/db";
import { wordDiff } from "@/lib/diff";
import { candidateLink } from "@/lib/links";
import { AdminChrome } from "@/components/AdminChrome";

export const dynamic = "force-dynamic";

function fmt(value?: string) {
  return value ? new Date(value).toLocaleString("lv-LV") : "-";
}

function scoreLine(label: string, value?: number) {
  return (
    <div>
      <strong>{label}:</strong> {value === undefined ? "-" : `${value}%`}
    </div>
  );
}

function improvementLine(label: string, value?: number) {
  return (
    <div>
      <strong>{label}:</strong> {value === undefined ? "-" : `${value} percentage points`}
    </div>
  );
}

const manualRedFlagOptions = [
  "Low improvement from Whisper draft",
  "Possible copied Whisper draft",
  "Missing speaker labels",
  "Possible merged speakers",
  "Stripped diacritics",
  "Many guessed words instead of unclear tags",
  "Formatting issue only",
  "Key mismatch suspected",
  "Needs audio relisten"
];

function DiffView({ title, reference, candidate, whisper }: { title: string; reference: string; candidate: string; whisper?: string }) {
  const candidateDiff = wordDiff(reference, candidate);
  const whisperDiff = whisper ? wordDiff(reference, whisper) : [];

  return (
    <details className="panel stack diff-panel">
      <summary>{title} diff</summary>
      <div className="diff-grid">
        <div>
          <h4>Reference key</h4>
          <pre className="diff-text">{reference || "-"}</pre>
        </div>
        <div>
          <h4>Candidate vs reference</h4>
          <div className="diff-text">
            {candidateDiff.map((part, index) => (
              <span key={`${part.type}-${index}`} className={`diff-token ${part.type}`}>
                {part.type === "substitution" ? `${part.ref} -> ${part.candidate}` : part.ref || part.candidate}{" "}
              </span>
            ))}
          </div>
        </div>
        <div>
          <h4>Whisper baseline</h4>
          {whisper ? (
            <div className="diff-text">
              {whisperDiff.map((part, index) => (
                <span key={`${part.type}-${index}`} className={`diff-token ${part.type}`}>
                  {part.type === "substitution" ? `${part.ref} -> ${part.candidate}` : part.ref || part.candidate}{" "}
                </span>
              ))}
            </div>
          ) : (
            <pre className="diff-text">-</pre>
          )}
        </div>
      </div>
    </details>
  );
}

function emailTemplate(name: string, link: string) {
  return `Subject: Stepe Digital transkripcijas tests

Labdien, ${name}!

Paldies par aizpildīto pieteikuma formu. Nākamais solis ir īss transkripcijas tests.

Testa saite:
${link}

Lūdzu aizpildiet abas daļas:

1. Part A — viena runātāja transkripcija.
2. Part B — vairāku runātāju transkripcija ar runātāju atzīmēm.

Lūdzu izmantojiet pilnas latviešu diakritiskās zīmes. Ja kaut ko pavisam nevar saprast, lietojiet [inaudible] - tas ir labāk nekā minēt

Termiņš: 48 stundu laikā.

Paldies!
Adrians Stepe
Stepe Digital SIA`;
}

export default async function CandidateAdminPage({ params }: { params: Promise<{ token: string }> }) {
  await requireAdmin();
  const { token } = await params;
  const candidate = await getCandidateByToken(token);
  if (!candidate) notFound();
  const link = candidateLink(candidate.token);

  return (
    <AdminChrome>
      <section className="stack">
        <div className="spread">
          <div>
            <h1>{candidate.name}</h1>
            <p className="muted">{candidate.email}</p>
          </div>
          <div className="row">
            <a className="button" href={`/admin/candidates/${candidate.token}/export`}>
              Export transcripts
            </a>
            <a className="button" href="/admin">
              Back
            </a>
          </div>
        </div>

        <div className="grid">
          <div className="panel stack">
            <h2>Private Link</h2>
            <input readOnly value={link} />
            <textarea readOnly value={emailTemplate(candidate.name, link)} style={{ minHeight: 320 }} />
          </div>

          <div className="panel stack">
            <h2>Status</h2>
            <div className="badge">{candidate.status}</div>
            <div className="small muted">
              Created: {fmt(candidate.createdAt)}
              <br />
              Opened: {fmt(candidate.openedAt)}
              <br />
              Submitted: {fmt(candidate.submittedAt)}
              <br />
              Reviewed: {fmt(candidate.reviewedAt)}
            </div>
            <form action={setCandidateStatus} className="row">
              <input type="hidden" name="token" value={candidate.token} />
              <button className="button" name="status" value="Reviewed">
                Mark reviewed
              </button>
              <button className="button" name="status" value="Passed">
                Mark pass
              </button>
              <button className="button danger" name="status" value="Rejected">
                Mark reject
              </button>
            </form>
          </div>
        </div>

        <div className="panel stack">
          <h2>Scoring</h2>
          <div className="row">
            <span className="badge">Key: {candidate.keyVersion || candidate.scores.keyVersion || "unversioned"}</span>
            <span className="badge">{candidate.keyStatus || "Draft key"}</span>
            {candidate.scores.isStale ? <span className="badge warning">Stale, regrade available</span> : null}
            <span className="small muted">Graded: {fmt(candidate.scores.gradedAt)}</span>
          </div>
          {candidate.scores.selfCheck?.warnings.length ? (
            <div className="panel warning">
              {candidate.scores.selfCheck.warnings.map((warning) => (
                <div key={warning}>{warning}</div>
              ))}
            </div>
          ) : (
            <div className="badge">Self-check OK: Part A 0% WER, Part B 0% WER, speakers 100%</div>
          )}
          {candidate.scores.summary ? (
            <div>
              <h3>Final suggested status</h3>
              <div>
                <strong>{candidate.scores.summary.overall}</strong> - {candidate.scores.summary.averageWer}% average WER shown for context only
              </div>
              {candidate.scores.summary.reason?.length ? (
                <div className="muted">{candidate.scores.summary.reason.join(" ")}</div>
              ) : (
                <div className="muted">No automatic scoring issues.</div>
              )}
              {candidate.scores.summary.issues.length ? <div className="danger">{candidate.scores.summary.issues.join(", ")}</div> : null}
            </div>
          ) : (
            <div className="muted">Overall auto summary appears after both parts are submitted and scored.</div>
          )}
          <div className="grid">
            <div>
              <h3>Part A</h3>
              {scoreLine("WER", candidate.scores.partA?.wer)}
              {scoreLine("CER", candidate.scores.partA?.cer)}
              {scoreLine("Whisper baseline WER", candidate.scores.whisperBaseline?.partA?.wer)}
              {scoreLine("Whisper baseline CER", candidate.scores.whisperBaseline?.partA?.cer)}
              {improvementLine("WER improvement", candidate.scores.improvement?.partA?.werPercentagePoints)}
              {improvementLine("CER improvement", candidate.scores.improvement?.partA?.cerPercentagePoints)}
              {scoreLine("Similarity to Whisper draft", candidate.scores.improvement?.partA?.draftSimilarity)}
              <div>Sub / Del / Ins: {candidate.scores.partA ? `${candidate.scores.partA.substitutions} / ${candidate.scores.partA.deletions} / ${candidate.scores.partA.insertions}` : "-"}</div>
              <div className="danger">{candidate.scores.partA?.redFlags.join(", ")}</div>
            </div>
            <div>
              <h3>Part B</h3>
              {scoreLine("WER", candidate.scores.partB?.wer)}
              {scoreLine("CER", candidate.scores.partB?.cer)}
              {scoreLine("Whisper baseline WER", candidate.scores.whisperBaseline?.partB?.wer)}
              {scoreLine("Whisper baseline CER", candidate.scores.whisperBaseline?.partB?.cer)}
              {improvementLine("WER improvement", candidate.scores.improvement?.partB?.werPercentagePoints)}
              {improvementLine("CER improvement", candidate.scores.improvement?.partB?.cerPercentagePoints)}
              {scoreLine("Similarity to Whisper draft", candidate.scores.improvement?.partB?.draftSimilarity)}
              {scoreLine("Speaker sequence accuracy", candidate.scores.partB?.speakerSequenceAccuracy)}
              <div>
                Speakers ref/candidate:{" "}
                {candidate.scores.partB ? `${candidate.scores.partB.referenceSpeakerCount} / ${candidate.scores.partB.candidateSpeakerCount}` : "-"}
              </div>
              <div>
                Turns ref/candidate: {candidate.scores.partB ? `${candidate.scores.partB.referenceTurnCount} / ${candidate.scores.partB.candidateTurnCount}` : "-"}
              </div>
              <div>Missing speakers: {candidate.scores.partB?.missingSpeakers?.join(", ") || "-"}</div>
              <div>Extra speakers: {candidate.scores.partB?.extraSpeakers?.join(", ") || "-"}</div>
              <div>Possible merged turns: {candidate.scores.partB?.possibleMergedTurns ?? "-"}</div>
              <div className="danger">{candidate.scores.partB?.redFlags.join(", ")}</div>
            </div>
          </div>
          <div className="row">
            <form action={rerunScoring}>
              <input type="hidden" name="token" value={candidate.token} />
              <button className="button" type="submit">
                Run/re-run scoring
              </button>
            </form>
            <form action={regradeWithLatestKeys}>
              <input type="hidden" name="token" value={candidate.token} />
              <button className="button primary" type="submit">
                Regrade with latest keys
              </button>
            </form>
          </div>
          {candidate.scoreHistory?.length ? (
            <details>
              <summary>Score history ({candidate.scoreHistory.length})</summary>
              <div className="stack">
                {candidate.scoreHistory
                  .slice()
                  .reverse()
                  .map((snapshot, index) => (
                    <div className="panel small" key={`${snapshot.keyVersion}-${snapshot.gradedAt}-${index}`}>
                      <strong>{snapshot.reason}</strong>
                      <br />
                      Key {snapshot.keyVersion || "unversioned"}; graded {fmt(snapshot.gradedAt)}; preserved {fmt(snapshot.staleAt)}
                      <br />
                      Summary: {snapshot.scores.summary?.overall || "-"}
                    </div>
                  ))}
              </div>
            </details>
          ) : null}
        </div>

        <div className="grid">
          <div className="panel stack">
            <h2>Submissions</h2>
            <label>
              Part A transcript
              <textarea readOnly value={candidate.partASubmission || candidate.partADraft || ""} />
            </label>
            <label>
              Part A Whisper baseline
              <textarea readOnly value={candidate.partAWhisperDraft || ""} />
            </label>
            <label>
              Part B transcript
              <textarea readOnly value={candidate.partBSubmission || candidate.partBDraft || ""} />
            </label>
            <label>
              Part B Whisper baseline
              <textarea readOnly value={candidate.partBWhisperDraft || ""} />
            </label>
          </div>

          <form action={updateReview} className="panel stack">
            <h2>Manual Review</h2>
            <input type="hidden" name="token" value={candidate.token} />
            <label>
              Manual formatting/diarization score /10
              <input name="formattingScore" type="number" min="0" max="10" step="1" defaultValue={candidate.formattingScore ?? ""} />
            </label>
            <p className="muted small">
              Covers speaker labels, turn breaks, overlap tags, merged speakers, dropped turns, and general style-guide compliance.
            </p>
            <label>
              Decision
              <select name="decision" defaultValue={candidate.decision}>
                <option value="">Unset</option>
                <option value="Manual Pass">Manual Pass</option>
                <option value="Manual Reject">Manual Reject</option>
                <option value="Needs second review">Needs second review</option>
                <option value="Regrade after key update">Regrade after key update</option>
              </select>
            </label>
            <label>
              Tier
              <select name="tier" defaultValue={candidate.tier}>
                <option value="">Unset</option>
                <option value="A">A</option>
                <option value="B">B</option>
                <option value="Reject">Reject</option>
                <option value="Hold">Hold</option>
              </select>
            </label>
            <label>
              Notes
              <textarea name="notes" defaultValue={candidate.notes || ""} />
            </label>
            <div className="stack">
              <strong>Red flags</strong>
              <div className="checkbox-grid">
                {manualRedFlagOptions.map((flag) => (
                  <label className="checkbox-label" key={flag}>
                    <input name="manualRedFlags" type="checkbox" value={flag} defaultChecked={candidate.manualRedFlags?.includes(flag)} />
                    <span>{flag}</span>
                  </label>
                ))}
              </div>
            </div>
            <label>
              Red flag notes
              <textarea name="redFlagNotes" defaultValue={candidate.redFlagNotes || ""} />
            </label>
            <input name="redFlags" type="hidden" value={candidate.redFlags || ""} />
            <button className="button primary" type="submit">
              Save review
            </button>
          </form>
        </div>

        <div className="stack">
          <h2>Diff Review</h2>
          <DiffView title="Part A" reference={candidate.partAKey} candidate={candidate.partASubmission || ""} whisper={candidate.partAWhisperDraft} />
          <DiffView title="Part B" reference={candidate.partBKey} candidate={candidate.partBSubmission || ""} whisper={candidate.partBWhisperDraft} />
        </div>

        <form action={updateKeys} className="panel stack">
          <h2>Final Answer Keys</h2>
          <p className="muted">These fields are admin-only and are used for grading. Candidate-facing Whisper drafts are not treated as answer keys.</p>
          <div className="grid">
            <label>
              Key quality
              <select name="keyStatus" defaultValue={candidate.keyStatus || "Adjudicated key"}>
                <option value="Draft key">Draft key</option>
                <option value="Adjudicated key">Adjudicated key</option>
              </select>
            </label>
            <label>
              Key version
              <input name="keyVersion" defaultValue={candidate.keyVersion || candidate.scores.keyVersion || "adjudicated-2026-06-02"} required />
            </label>
            <label>
              Last updated
              <input readOnly value={fmt(candidate.keyUpdatedAt)} />
            </label>
          </div>
          <label>
            Key notes
            <textarea name="keyNotes" defaultValue={candidate.keyNotes || ""} />
          </label>
          <label>
            Uncertain sections
            <textarea name="keyUncertainSections" defaultValue={candidate.keyUncertainSections || ""} />
          </label>
          <div className="grid">
            <label>
              Upload Part A key
              <input name="partAKeyFile" type="file" accept=".txt,text/plain" />
            </label>
            <label>
              Upload Part B key
              <input name="partBKeyFile" type="file" accept=".txt,text/plain" />
            </label>
          </div>
          <input type="hidden" name="token" value={candidate.token} />
          <label>
            Part A key
            <textarea name="partAKey" defaultValue={candidate.partAKey} required />
          </label>
          <label>
            Part B key
            <textarea name="partBKey" defaultValue={candidate.partBKey} required />
          </label>
          <button className="button" type="submit">
            Save keys and self-check
          </button>
        </form>

        <form action={deleteCandidateAction} className="panel stack">
          <h2>Delete Candidate</h2>
          <p className="muted">Deletes the candidate record and transcript submissions. Uploaded audio files may remain in object storage for manual retention cleanup.</p>
          <input type="hidden" name="token" value={candidate.token} />
          <button className="button danger" type="submit">
            Delete candidate
          </button>
        </form>
      </section>
    </AdminChrome>
  );
}

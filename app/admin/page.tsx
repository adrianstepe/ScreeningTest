import { requireAdmin } from "@/lib/auth";
import { listCandidates } from "@/lib/db";
import { candidateLink } from "@/lib/links";
import { AdminChrome } from "@/components/AdminChrome";

export const dynamic = "force-dynamic";

function fmt(value?: string) {
  return value ? new Date(value).toLocaleString("lv-LV") : "-";
}

function pct(value?: number) {
  return value === undefined ? "-" : `${value}%`;
}

function pp(value?: number) {
  return value === undefined ? "-" : `${value} pp`;
}

export default async function AdminDashboard() {
  await requireAdmin();
  let candidates: Awaited<ReturnType<typeof listCandidates>> = [];
  let loadError = false;

  try {
    candidates = await listCandidates();
  } catch (error) {
    loadError = true;
    console.error("Admin dashboard candidate load failed", error);
  }

  return (
    <AdminChrome>
      <section className="stack">
        <div className="spread">
          <div>
            <h1>Candidate Dashboard</h1>
            <p className="muted">Create private tests, review submissions, run scoring, and export transcripts.</p>
          </div>
          <a className="button primary" href="/admin/candidates/new">
            Create candidate
          </a>
        </div>

        {loadError ? (
          <div className="panel warning" role="alert">
            <strong>Candidate data could not be loaded.</strong>
            <p className="muted">
              Check the production database configuration, especially `DATABASE_URL`, and run the database migrations before using the admin dashboard.
            </p>
          </div>
        ) : null}

        <div className="table-scroll" role="region" aria-label="Candidate dashboard table" tabIndex={0}>
          <table className="candidate-table">
            <colgroup>
              <col className="col-name" />
              <col className="col-email" />
              <col className="col-status" />
              <col className="col-dates" />
              <col className="col-score" />
              <col className="col-baseline" />
              <col className="col-score" />
              <col className="col-baseline" />
              <col className="col-speaker" />
              <col className="col-suggested" />
              <col className="col-formatting" />
              <col className="col-red-flags" />
              <col className="col-decision" />
              <col className="col-notes" />
              <col className="col-actions" />
            </colgroup>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Status</th>
                <th>Created / Opened / Submitted</th>
                <th>Part A WER/CER</th>
                <th>Part A baseline / improvement</th>
                <th>Part B WER/CER</th>
                <th>Part B baseline / improvement</th>
                <th>Speaker accuracy</th>
                <th>Suggested status</th>
                <th>Formatting</th>
                <th>Red flags</th>
                <th>Decision</th>
                <th>Notes</th>
                <th className="actions-cell">Actions</th>
              </tr>
            </thead>
            <tbody>
              {candidates.map((candidate) => {
                const redFlags =
                  [
                    ...(candidate.scores.partA?.redFlags || []),
                    ...(candidate.scores.partB?.redFlags || []),
                    ...(candidate.manualRedFlags || []),
                    candidate.redFlagNotes || "",
                    candidate.redFlags || ""
                  ]
                    .filter(Boolean)
                    .join(", ") || "-";
                const privateLink = candidateLink(candidate.token);

                return (
                  <tr key={candidate.id}>
                    <td>{candidate.name}</td>
                    <td>{candidate.email}</td>
                    <td>
                      <span className="badge">{candidate.status}</span>
                    </td>
                    <td className="small">
                      {fmt(candidate.createdAt)}
                      <br />
                      {fmt(candidate.openedAt)}
                      <br />
                      {fmt(candidate.submittedAt)}
                    </td>
                    <td>
                      {pct(candidate.scores.partA?.wer)}
                      <br />
                      <span className="small">{pct(candidate.scores.partA?.cer)} CER</span>
                    </td>
                    <td>
                      {pct(candidate.scores.whisperBaseline?.partA?.wer)}
                      <br />
                      <span className="small">{pp(candidate.scores.improvement?.partA?.werPercentagePoints)}</span>
                    </td>
                    <td>
                      {pct(candidate.scores.partB?.wer)}
                      <br />
                      <span className="small">{pct(candidate.scores.partB?.cer)} CER</span>
                    </td>
                    <td>
                      {pct(candidate.scores.whisperBaseline?.partB?.wer)}
                      <br />
                      <span className="small">{pp(candidate.scores.improvement?.partB?.werPercentagePoints)}</span>
                    </td>
                    <td>{pct(candidate.scores.partB?.speakerSequenceAccuracy)}</td>
                    <td>
                      {candidate.scores.summary ? (
                        <>
                          <span className="badge">{candidate.scores.summary.overall}</span>
                          {candidate.scores.isStale ? (
                            <>
                              <br />
                              <span className="badge warning">Stale</span>
                            </>
                          ) : null}
                          <br />
                          <span className="small">{candidate.scores.summary.averageWer}% avg WER context</span>
                        </>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td>{candidate.formattingScore ?? "-"}</td>
                    <td className="small">
                      <span className="clamped-cell" title={redFlags}>
                        {redFlags}
                      </span>
                    </td>
                    <td>{candidate.decision || "-"}</td>
                    <td className="small">
                      <span className="clamped-cell" title={candidate.notes || "-"}>
                        {candidate.notes || "-"}
                      </span>
                    </td>
                    <td className="actions-cell">
                      <div className="action-stack">
                        <a className="button" href={`/admin/candidates/${candidate.token}`}>
                          View
                        </a>
                        <a className="small" href={privateLink}>
                          View submission
                        </a>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!candidates.length && (
                <tr>
                  <td colSpan={15} className="muted">
                    No candidates yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </AdminChrome>
  );
}

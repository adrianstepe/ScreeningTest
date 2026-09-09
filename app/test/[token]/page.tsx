import { notFound } from "next/navigation";
import { getCandidateByToken, getCandidateSubmissionStateByToken, saveCandidate } from "@/lib/db";
import { isPastDeadline } from "@/lib/workflows";
import { tokenSchema } from "@/lib/validation";
import { TestForm } from "@/components/TestForm";

export const dynamic = "force-dynamic";

export default async function CandidateTestPage({ params }: { params: Promise<{ token: string }> }) {
  const { token: rawToken } = await params;
  // Malformed tokens are indistinguishable from unknown ones: 404 before any lookup.
  const parsedToken = tokenSchema.safeParse(rawToken);
  if (!parsedToken.success) notFound();
  const token = parsedToken.data;

  const submissionState = await getCandidateSubmissionStateByToken(token);
  if (!submissionState) notFound();

  if (submissionState.submittedAt) {
    return (
      <main className="shell">
        <section className="panel stack">
          <p className="muted">
            Thank you — your test has been submitted. We will review both parts and contact you with the next step if your result matches our
            quality requirements.
          </p>
        </section>
      </main>
    );
  }

  const candidate = await getCandidateByToken(token);
  if (!candidate) notFound();

  // The deadline is enforced server-side on submit and on autosave; this is the matching UI.
  if (isPastDeadline(candidate)) {
    return (
      <main className="shell">
        <section className="panel stack">
          <p className="muted">
            The deadline for this test has passed, so it can no longer be opened or submitted. If you believe this is a
            mistake, contact <a href="mailto:adrians@stepedigital.com">adrians@stepedigital.com</a>.
          </p>
        </section>
      </main>
    );
  }

  if (!candidate.openedAt) {
    candidate.openedAt = new Date().toISOString();
    candidate.status = candidate.status === "Created" ? "Opened" : candidate.status;
    await saveCandidate(candidate);
  }

  return (
    <main className="shell">
      <TestForm
        token={candidate.token}
        name={candidate.name}
        partADraft={candidate.partADraft || candidate.partAWhisperDraft}
        partBDraft={candidate.partBDraft || candidate.partBWhisperDraft}
      />
    </main>
  );
}

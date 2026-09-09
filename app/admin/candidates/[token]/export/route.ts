import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getCandidateByToken } from "@/lib/db";
import { tokenSchema } from "@/lib/validation";

export async function GET(_: Request, { params }: { params: Promise<{ token: string }> }) {
  await requireAdmin();
  const { token: rawToken } = await params;
  const parsedToken = tokenSchema.safeParse(rawToken);
  if (!parsedToken.success) return new NextResponse("Not found", { status: 404 });
  const candidate = await getCandidateByToken(parsedToken.data);
  if (!candidate) return new NextResponse("Not found", { status: 404 });

  const body = [
    `Candidate: ${candidate.name} <${candidate.email}>`,
    `Status: ${candidate.status}`,
    `Submitted: ${candidate.submittedAt || ""}`,
    "",
    "Part A Transcript",
    "=================",
    candidate.partASubmission || "",
    "",
    "Part B Transcript",
    "=================",
    candidate.partBSubmission || "",
    "",
    "Scores",
    "======",
    JSON.stringify(candidate.scores, null, 2),
    "",
    "Review",
    "======",
    `Formatting: ${candidate.formattingScore ?? ""}`,
    `Decision: ${candidate.decision}`,
    `Tier: ${candidate.tier}`,
    `Notes: ${candidate.notes || ""}`,
    `Red flags: ${candidate.redFlags || ""}`
  ].join("\n");

  // This export contains candidate PII and full submissions: never cache it, never let a
  // browser sniff it into an active content type.
  return new NextResponse(body, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="${candidate.name.replace(/[^a-z0-9_-]/gi, "_").slice(0, 100) || "candidate"}-transcripts.txt"`
    }
  });
}

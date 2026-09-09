import { NextResponse } from "next/server";
import { getCandidateByToken, getFile } from "@/lib/db";
import { checkRateLimit, clientKey } from "@/lib/rateLimit";
import { readAudio } from "@/lib/storage";
import { tokenSchema } from "@/lib/validation";

function notFound() {
  return new NextResponse("Not found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" }
  });
}

export async function GET(request: Request, { params }: { params: Promise<{ token: string; part: string }> }) {
  const { token: rawToken, part } = await params;

  // Reject malformed tokens before any datastore lookup.
  const parsedToken = tokenSchema.safeParse(rawToken);
  if (!parsedToken.success) return notFound();
  const token = parsedToken.data;

  const normalizedPart = part.toLowerCase();
  if (normalizedPart !== "a" && normalizedPart !== "b") return notFound();

  // Confidential screening material: throttle so a leaked link cannot be used to bulk-pull audio.
  if (!checkRateLimit(`audio:${token}`, 300, 60_000)) {
    return new NextResponse("Too many requests", { status: 429, headers: { "x-content-type-options": "nosniff" } });
  }
  if (!checkRateLimit(`audio-ip:${clientKey(request)}`, 300, 60_000)) {
    return new NextResponse("Too many requests", { status: 429, headers: { "x-content-type-options": "nosniff" } });
  }

  const candidate = await getCandidateByToken(token);
  if (!candidate) return notFound();

  const file = await getFile(normalizedPart === "b" ? candidate.partBAudioFileId : candidate.partAAudioFileId);
  if (!file) return notFound();
  const bytes = await readAudio(file);

  return new NextResponse(bytes, {
    headers: {
      "content-type": file.mimeType,
      // The stored MIME type originates from a client-supplied upload header, so forbid
      // content sniffing and force a non-rendering disposition.
      "x-content-type-options": "nosniff",
      "content-disposition": "inline",
      // Private (never shared-cached) but still seekable without re-downloading on every scrub.
      "cache-control": "private, max-age=300",
      "content-length": String(bytes.length)
    }
  });
}

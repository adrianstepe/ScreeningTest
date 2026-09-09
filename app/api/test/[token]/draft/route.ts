import { NextResponse } from "next/server";
import { getCandidateByToken, saveCandidate } from "@/lib/db";
import { checkRateLimit, clientKey } from "@/lib/rateLimit";
import { isPastDeadline } from "@/lib/workflows";
import { draftSchema, tokenSchema } from "@/lib/validation";

// Two 200k-character parts of Latvian text (2-byte diacritics) plus JSON overhead.
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/**
 * Same-origin (CSRF) check. A browser sets Origin to the *attacker's* site on a
 * cross-site POST while Host stays the site actually being addressed, so comparing the
 * two is the reliable test. request.url is NOT usable here: Next normalises it to its
 * own configured hostname (localhost behind a proxy), which would reject legitimate
 * same-origin autosaves in production.
 */
function isSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return true; // same-origin fetches/navigations may omit Origin entirely

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }

  const allowedHosts = new Set<string>();
  const hostHeader = request.headers.get("host");
  if (hostHeader) allowedHosts.add(hostHeader);
  const forwardedHost = request.headers.get("x-forwarded-host");
  if (forwardedHost) allowedHosts.add(forwardedHost);
  for (const configured of [process.env.NEXTAUTH_URL, process.env.NEXT_PUBLIC_APP_URL]) {
    if (!configured) continue;
    try {
      allowedHosts.add(new URL(configured).host);
    } catch {
      // ignore malformed configuration
    }
  }

  return allowedHosts.has(originHost);
}

function deny(status: number, message: string) {
  return new NextResponse(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" }
  });
}

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token: rawToken } = await params;

  // Reject malformed tokens before touching the datastore.
  const parsedToken = tokenSchema.safeParse(rawToken);
  if (!parsedToken.success) return deny(404, "Not found");
  const token = parsedToken.data;

  if (!isSameOrigin(request)) return deny(403, "Forbidden");

  // Throttle per token and per client so a leaked link cannot be used to flood writes.
  if (!checkRateLimit(`draft:${token}`, 60, 60_000)) return deny(429, "Too many requests");
  if (!checkRateLimit(`draft-ip:${clientKey(request)}`, 240, 60_000)) return deny(429, "Too many requests");

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_BODY_BYTES) return deny(413, "Payload too large");

  const candidate = await getCandidateByToken(token);
  if (!candidate || candidate.submittedAt) return deny(404, "Not found");
  // Drafts must stop saving once the deadline passes, same as submissions.
  if (isPastDeadline(candidate)) return deny(403, "The deadline for this test has passed.");

  let raw: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return deny(413, "Payload too large");
    raw = JSON.parse(text);
  } catch {
    // Malformed JSON previously produced an unhandled rejection and a 500.
    return deny(400, "Invalid request body");
  }

  const parsed = draftSchema.safeParse(raw);
  if (!parsed.success) return deny(400, "Invalid request body");

  candidate.partADraft = parsed.data.partA;
  candidate.partBDraft = parsed.data.partB;
  candidate.status = candidate.status === "Created" || candidate.status === "Opened" ? "In progress" : candidate.status;
  await saveCandidate(candidate);

  return NextResponse.json({ ok: true }, { headers: { "x-content-type-options": "nosniff", "cache-control": "no-store" } });
}

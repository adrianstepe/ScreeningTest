import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Security headers for every HTML/document and API response.
 *
 * Why this exists:
 *  - Candidate test links carry a bearer token in the URL path. Without a strict
 *    Referrer-Policy that token leaks to any third-party origin the page links to.
 *  - The admin console performs destructive actions (delete candidate, set decision)
 *    through same-site POSTs, so it must not be framable (clickjacking).
 *  - A nonce-based CSP removes the value of any future HTML-injection bug.
 */

const isDev = process.env.NODE_ENV !== "production";

function buildCsp(nonce: string) {
  return [
    "default-src 'self'",
    // 'strict-dynamic' lets Next's nonced bootstrap load its own chunks.
    // Dev needs 'unsafe-eval' for React Fast Refresh; production does not.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${isDev ? "'unsafe-eval'" : ""}`.trim(),
    // Next injects inline <style> for CSS-in-JS/critical CSS; nonces are not applied to them.
    // globals.css @imports Google Fonts; the stylesheet host and its font host must be allowed.
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob:",
    "font-src 'self' data: https://fonts.gstatic.com",
    "media-src 'self' blob:",
    `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    // Google's OAuth endpoint is included so a form-driven sign-in flow cannot be
    // silently blocked; every other form target stays restricted to this origin.
    "form-action 'self' https://accounts.google.com",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "manifest-src 'self'",
    ...(isDev ? [] : ["upgrade-insecure-requests"])
  ].join("; ");
}

export function middleware(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp(nonce);

  // Next reads these request headers to nonce its own script tags.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });

  response.headers.set("content-security-policy", csp);
  response.headers.set("x-content-type-options", "nosniff");
  response.headers.set("x-frame-options", "DENY");
  // Keeps candidate tokens and admin paths out of the Referer header entirely.
  response.headers.set("referrer-policy", "no-referrer");
  response.headers.set("permissions-policy", "camera=(), microphone=(), geolocation=(), interest-cohort=()");
  response.headers.set("cross-origin-opener-policy", "same-origin");
  response.headers.set("x-dns-prefetch-control", "off");
  if (!isDev) {
    response.headers.set("strict-transport-security", "max-age=63072000; includeSubDomains; preload");
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except Next's static output and the static favicon asset.
    "/((?!_next/static|_next/image|favicon.ico).*)"
  ]
};

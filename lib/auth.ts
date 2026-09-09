import type { NextAuthOptions, Session } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authSecret, isApprovedAdmin } from "@/lib/env";

// Cookie hardening must follow the real scheme, not NODE_ENV: forcing Secure/__Host-
// on an http deployment would silently break sign-in.
const configuredUrl = process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_APP_URL || "";
const useSecureCookies = configuredUrl.startsWith("https://");

export const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID || "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
      // Never silently reuse a Google session; force account selection at the IdP.
      authorization: { params: { prompt: "select_account" } }
    })
  ],
  secret: authSecret(),
  session: {
    strategy: "jwt",
    // Short-lived admin sessions: this console exposes candidate PII and decisions.
    maxAge: 8 * 60 * 60,
    updateAge: 60 * 60
  },
  cookies: {
    sessionToken: {
      // __Host- additionally blocks cookie injection from a sibling subdomain.
      name: useSecureCookies ? "__Host-next-auth.session-token" : "next-auth.session-token",
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: useSecureCookies
      }
    }
  },
  callbacks: {
    async signIn({ profile }) {
      // Google normally returns a verified email, but federated/Workspace edge cases can
      // return email_verified=false. Requiring it prevents an unverified-email takeover
      // of an allow-listed address.
      const verified = (profile as { email_verified?: boolean } | undefined)?.email_verified;
      if (verified === false) return false;
      return isApprovedAdmin(profile?.email);
    },
    async jwt({ token }) {
      // Re-check the allow list on every token refresh so removing an address from
      // ADMIN_EMAILS revokes access without waiting for the session to expire.
      if (token?.email && !isApprovedAdmin(token.email)) return {};
      return token;
    },
    async session({ session }) {
      if (session.user?.email && !isApprovedAdmin(session.user.email)) {
        return { ...session, user: { ...session.user, email: undefined } };
      }
      return session;
    }
  },
  pages: {
    signIn: "/admin/login",
    error: "/admin/login"
  }
};

export async function requireAdmin() {
  let session: Session | null;
  try {
    session = await getServerSession(authOptions);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "digest" in error &&
      String((error as { digest?: unknown }).digest).includes("DYNAMIC_SERVER_USAGE")
    ) {
      throw error;
    }
    console.error("Admin session check failed", error);
    redirect("/admin/login?error=Configuration");
  }
  if (!isApprovedAdmin(session?.user?.email)) redirect("/admin/login");
  return session;
}

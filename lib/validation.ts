import { z } from "zod";
import { decisions, keyStatuses, statuses, tiers } from "@/lib/types";

/**
 * Error whose message is safe to render back to the user. Anything else thrown by an
 * action is treated as internal and replaced with a generic message, so database
 * connection strings, storage bucket names and filesystem paths never reach the browser.
 */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/** Upper bounds so a single request cannot pin memory or bloat the datastore. */
export const limits = {
  name: 200,
  email: 320,
  keyVersion: 120,
  notes: 5_000,
  transcript: 200_000,
  answerKey: 500_000
} as const;

const trimmed = z.string().trim();

/** Rejects C0/C1 control characters (including CR/LF) that corrupt exports, headers and logs. */
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/;
const noControlChars = (value: string) => !CONTROL_CHARS.test(value);

// Newly minted tokens are 64 hex chars (randomBytes(32)), but older links may use another
// format, so this validates shape rather than encoding: URL-safe characters only, bounded
// length. That is enough to keep path traversal, quotes and control characters out of
// datastore lookups without invalidating any live candidate link.
export const tokenSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{8,128}$/, "Invalid test link");

export const candidateCreateSchema = z.object({
  name: trimmed
    .min(1, "Candidate name is required")
    .max(limits.name, "Candidate name is too long")
    .refine(noControlChars, "Candidate name contains invalid characters"),
  email: trimmed
    .min(1, "Candidate email is required")
    .max(limits.email, "Candidate email is too long")
    .email("Enter a valid candidate email"),
  deadlineAt: z
    .string()
    .trim()
    .max(64)
    .refine((value) => !value || !Number.isNaN(Date.parse(value)), "Deadline is not a valid date/time")
    .transform((value) => (value ? new Date(value).toISOString() : undefined))
    .optional(),
  partAKey: trimmed.min(1, "partAKey is required").max(limits.answerKey, "Part A key is too large"),
  partBKey: trimmed.min(1, "partBKey is required").max(limits.answerKey, "Part B key is too large"),
  partADraft: z.string().max(limits.answerKey, "Part A draft is too large").optional(),
  partBDraft: z.string().max(limits.answerKey, "Part B draft is too large").optional()
});

export const keyUpdateSchema = z.object({
  partAKey: trimmed.min(1, "partAKey is required").max(limits.answerKey, "Part A key is too large"),
  partBKey: trimmed.min(1, "partBKey is required").max(limits.answerKey, "Part B key is too large"),
  keyStatus: z.enum(keyStatuses).catch("Adjudicated key"),
  keyVersion: trimmed.min(1, "keyVersion is required").max(limits.keyVersion, "Key version is too long"),
  keyNotes: z.string().max(limits.notes, "Key notes are too long").default(""),
  keyUncertainSections: z.string().max(limits.notes, "Uncertain sections text is too long").default("")
});

export const reviewSchema = z.object({
  // Number("") -> 0 and Number("abc") -> NaN both slip past a naive `< 0 || > 10` range
  // check, so parse strictly and require a finite integer in range.
  formattingScore: z
    .string()
    .trim()
    .transform((value) => (value === "" ? undefined : Number(value)))
    .refine(
      (value) => value === undefined || (Number.isInteger(value) && value >= 0 && value <= 10),
      "Formatting score must be a whole number from 0 to 10"
    )
    .optional(),
  decision: z.enum(decisions).catch(""),
  tier: z.enum(tiers).catch(""),
  notes: z.string().max(limits.notes, "Notes are too long").default(""),
  redFlagNotes: z.string().max(limits.notes, "Red flag notes are too long").default(""),
  redFlags: z.string().max(limits.notes, "Red flags text is too long").default(""),
  manualRedFlags: z.array(z.string().max(200)).max(50).default([])
});

export const statusSchema = z.enum(statuses);

export const submissionSchema = z.object({
  partA: trimmed.min(1, "Both parts are required").max(limits.transcript, "Part A transcript is too long"),
  partB: trimmed.min(1, "Both parts are required").max(limits.transcript, "Part B transcript is too long")
});

// Autosave is lossy-by-design rather than rejecting: an over-long draft is truncated to the
// cap (as the original .slice did) so a candidate never loses their work to a validation error.
const draftText = z
  .unknown()
  .transform((value) => (typeof value === "string" ? value.slice(0, limits.transcript) : ""));

export const draftSchema = z.object({
  partA: draftText,
  partB: draftText
});

/** Parses with a schema, converting the first zod issue into a user-safe ValidationError. */
export function parseOrThrow<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ValidationError(result.error.issues[0]?.message || "The submitted values are not valid");
  }
  return result.data;
}

/** Message safe to show a user: validation details pass through, everything else is generic. */
export function safeErrorMessage(error: unknown, fallback: string) {
  return error instanceof ValidationError ? error.message : fallback;
}

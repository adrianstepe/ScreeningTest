"use server";

import { randomBytes, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { createDataBackupSnapshot, deleteCandidate, getCandidateByToken, saveCandidate, saveFile } from "@/lib/db";
import { selfCheck } from "@/lib/scoring";
import { defaultAudioFiles, defaultKeyMetadata, loadScreeningTextDefaults } from "@/lib/screeningMaterials";
import { storeAudio } from "@/lib/storage";
import { checkRateLimit } from "@/lib/rateLimit";
import { calculateCandidateScores, markScoresStale, recordCandidateSubmission, snapshotCurrentScores } from "@/lib/workflows";
import type { Candidate } from "@/lib/types";
import {
  ValidationError,
  candidateCreateSchema,
  keyUpdateSchema,
  limits,
  parseOrThrow,
  reviewSchema,
  safeErrorMessage,
  statusSchema,
  tokenSchema
} from "@/lib/validation";

export type CreateCandidateState = {
  error?: string;
} | null;

async function textFromFormValue(value: FormDataEntryValue | null) {
  // Uploaded key/draft files are read into memory, so cap them before calling .text().
  if (value instanceof File && value.size > 0) {
    if (value.size > limits.answerKey) throw new ValidationError("Uploaded text file is too large");
    return value.text();
  }
  return typeof value === "string" ? value : "";
}

function optionalString(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

/** Every action is addressed by candidate token; validate its shape before any lookup. */
function tokenFrom(formData: FormData) {
  return parseOrThrow(tokenSchema, optionalString(formData, "token").trim());
}

/** Loads a candidate for an admin action, or fails with a user-safe message. */
async function requireCandidate(token: string) {
  const candidate = await getCandidateByToken(token);
  if (!candidate) throw new ValidationError("Candidate not found");
  return candidate;
}

async function uploadAudio(formData: FormData, key: string) {
  const value = formData.get(key);
  if (!(value instanceof File) || value.size === 0) return undefined;
  const stored = await storeAudio(value);
  await saveFile(stored);
  return stored.id;
}

async function uploadAudioOrDefault(formData: FormData, key: string, defaultFileId: "partA" | "partB") {
  const uploaded = await uploadAudio(formData, key);
  if (uploaded) return uploaded;

  const defaultFile = defaultAudioFiles[defaultFileId];
  await saveFile(defaultFile);
  return defaultFile.id;
}

export async function createCandidate(_: CreateCandidateState, formData: FormData): Promise<CreateCandidateState> {
  await requireAdmin();
  let token = "";

  try {
    const input = parseOrThrow(candidateCreateSchema, {
      name: optionalString(formData, "name"),
      email: optionalString(formData, "email"),
      deadlineAt: optionalString(formData, "deadlineAt"),
      partAKey: (await textFromFormValue(formData.get("partAKeyFile"))) || optionalString(formData, "partAKey"),
      partBKey: (await textFromFormValue(formData.get("partBKeyFile"))) || optionalString(formData, "partBKey"),
      partADraft: (await textFromFormValue(formData.get("partADraftFile"))) || optionalString(formData, "partADraft").trim(),
      partBDraft: (await textFromFormValue(formData.get("partBDraftFile"))) || optionalString(formData, "partBDraft").trim()
    });
    const partADraft = input.partADraft || undefined;
    const partBDraft = input.partBDraft || undefined;
    const partAAudioFileId = await uploadAudioOrDefault(formData, "partAAudio", "partA");
    const partBAudioFileId = await uploadAudioOrDefault(formData, "partBAudio", "partB");
    if (!partAAudioFileId || !partBAudioFileId) throw new ValidationError("Both audio files are required");

    const now = new Date().toISOString();
    const candidate: Candidate = {
      id: randomUUID(),
      token: randomBytes(32).toString("hex"),
      name: input.name,
      email: input.email,
      status: "Created",
      deadlineAt: input.deadlineAt,
      createdAt: now,
      partAAudioFileId,
      partBAudioFileId,
      partAKey: input.partAKey,
      partBKey: input.partBKey,
      keyStatus: defaultKeyMetadata.keyStatus,
      keyVersion: defaultKeyMetadata.keyVersion,
      keyUpdatedAt: defaultKeyMetadata.keyUpdatedAt,
      keyNotes: defaultKeyMetadata.keyNotes,
      keyUncertainSections: defaultKeyMetadata.keyUncertainSections,
      partAWhisperDraft: partADraft,
      partBWhisperDraft: partBDraft,
      partADraft,
      partBDraft,
      scores: { selfCheck: selfCheck(input.partAKey, input.partBKey) },
      decision: "",
      tier: ""
    };

    await saveCandidate(candidate);
    token = candidate.token;
  } catch (error) {
    console.error("createCandidate failed", error);
    // Never echo internal error text (DB URLs, bucket names, fs paths) to the browser.
    return {
      error: safeErrorMessage(error, "Could not create the candidate link. Check server configuration and try again.")
    };
  }

  revalidatePath("/admin");
  redirect(`/admin/candidates/${token}`);
}

export async function submitCandidate(formData: FormData) {
  const token = tokenFrom(formData);

  // Public action: it inherits the large serverActions body limit needed for admin audio
  // uploads, so throttle it per token and per client before doing any work.
  const requestHeaders = await headers();
  const clientIp = (requestHeaders.get("x-forwarded-for")?.split(",")[0] || requestHeaders.get("x-real-ip") || "unknown").trim().slice(0, 64);
  if (!checkRateLimit(`submit:${token}`, 10, 60_000) || !checkRateLimit(`submit-ip:${clientIp}`, 30, 60_000)) {
    throw new ValidationError("Too many submission attempts. Wait a moment and try again.");
  }

  // recordCandidateSubmission re-loads the candidate and enforces the deadline, the
  // single-submission rule and the length limits.
  await recordCandidateSubmission(token, optionalString(formData, "partA"), optionalString(formData, "partB"));
  revalidatePath(`/test/${token}`);
  redirect(`/test/${token}/submitted`);
}

export async function rerunScoring(formData: FormData) {
  await requireAdmin();
  const token = tokenFrom(formData);
  const candidate = await requireCandidate(token);
  snapshotCurrentScores(candidate, "Manual scoring rerun");
  candidate.scores = calculateCandidateScores(candidate);
  await saveCandidate(candidate);
  revalidatePath(`/admin/candidates/${token}`);
}

export async function regradeWithLatestKeys(formData: FormData) {
  await requireAdmin();
  const token = tokenFrom(formData);
  const candidate = await requireCandidate(token);
  // Label the snapshot with the internal id, not the live candidate token: backup
  // filenames are long-lived on disk and must not carry the test credential.
  await createDataBackupSnapshot(`before-regrade-${candidate.id}`);
  const defaults = await loadScreeningTextDefaults();
  snapshotCurrentScores(candidate, "Regraded with latest adjudicated keys");
  candidate.partAKey = defaults.partAKey;
  candidate.partBKey = defaults.partBKey;
  candidate.keyStatus = defaults.keyStatus;
  candidate.keyVersion = defaults.keyVersion;
  candidate.keyUpdatedAt = new Date().toISOString();
  candidate.keyNotes = defaults.keyNotes;
  candidate.keyUncertainSections = defaults.keyUncertainSections;
  candidate.scores = calculateCandidateScores(candidate);
  await saveCandidate(candidate);
  revalidatePath("/admin");
  revalidatePath(`/admin/candidates/${token}`);
}

export async function updateKeys(formData: FormData) {
  await requireAdmin();
  const token = tokenFrom(formData);
  const candidate = await requireCandidate(token);
  const input = parseOrThrow(keyUpdateSchema, {
    partAKey: (await textFromFormValue(formData.get("partAKeyFile"))) || optionalString(formData, "partAKey"),
    partBKey: (await textFromFormValue(formData.get("partBKeyFile"))) || optionalString(formData, "partBKey"),
    keyStatus: optionalString(formData, "keyStatus") || "Adjudicated key",
    keyVersion: optionalString(formData, "keyVersion"),
    keyNotes: optionalString(formData, "keyNotes"),
    keyUncertainSections: optionalString(formData, "keyUncertainSections")
  });
  await createDataBackupSnapshot(`before-key-update-${candidate.id}`);
  candidate.partAKey = input.partAKey;
  candidate.partBKey = input.partBKey;
  candidate.keyStatus = input.keyStatus;
  candidate.keyVersion = input.keyVersion;
  candidate.keyUpdatedAt = new Date().toISOString();
  candidate.keyNotes = input.keyNotes;
  candidate.keyUncertainSections = input.keyUncertainSections;
  if (candidate.submittedAt) markScoresStale(candidate, "Answer key edited");
  else candidate.scores = { ...candidate.scores, selfCheck: selfCheck(candidate.partAKey, candidate.partBKey), keyVersion: candidate.keyVersion };
  await saveCandidate(candidate);
  revalidatePath("/admin");
  revalidatePath(`/admin/candidates/${token}`);
}

export async function updateReview(formData: FormData) {
  await requireAdmin();
  const token = tokenFrom(formData);
  const candidate = await requireCandidate(token);

  const input = parseOrThrow(reviewSchema, {
    formattingScore: optionalString(formData, "formattingScore"),
    decision: optionalString(formData, "decision"),
    tier: optionalString(formData, "tier"),
    notes: optionalString(formData, "notes"),
    redFlagNotes: optionalString(formData, "redFlagNotes"),
    redFlags: optionalString(formData, "redFlags"),
    manualRedFlags: formData.getAll("manualRedFlags").filter((value): value is string => typeof value === "string")
  });

  candidate.formattingScore = input.formattingScore;
  candidate.decision = input.decision;
  candidate.tier = input.tier;
  candidate.notes = input.notes;
  candidate.manualRedFlags = input.manualRedFlags;
  candidate.redFlagNotes = input.redFlagNotes;
  candidate.redFlags = input.redFlags;
  candidate.reviewedAt = new Date().toISOString();
  candidate.status = candidate.decision === "Manual Pass" ? "Passed" : candidate.decision === "Manual Reject" ? "Rejected" : "Reviewed";
  await saveCandidate(candidate);
  revalidatePath("/admin");
  revalidatePath(`/admin/candidates/${token}`);
}

export async function setCandidateStatus(formData: FormData) {
  await requireAdmin();
  const token = tokenFrom(formData);
  const status = parseOrThrow(statusSchema, optionalString(formData, "status").trim());
  const candidate = await requireCandidate(token);
  candidate.status = status;
  if (["Reviewed", "Rejected", "Passed"].includes(status)) candidate.reviewedAt = new Date().toISOString();
  await saveCandidate(candidate);
  revalidatePath("/admin");
  revalidatePath(`/admin/candidates/${token}`);
}

export async function deleteCandidateAction(formData: FormData) {
  await requireAdmin();
  const token = tokenFrom(formData);
  const candidate = await requireCandidate(token);
  await deleteCandidate(candidate.id);
  revalidatePath("/admin");
  redirect("/admin");
}

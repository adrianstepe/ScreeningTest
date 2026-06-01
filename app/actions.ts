"use server";

import { randomBytes, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { createDataBackupSnapshot, deleteCandidate, getCandidateByToken, saveCandidate, saveFile } from "@/lib/db";
import { selfCheck } from "@/lib/scoring";
import { defaultAudioFiles, defaultKeyMetadata, loadScreeningTextDefaults } from "@/lib/screeningMaterials";
import { storeAudio } from "@/lib/storage";
import { calculateCandidateScores, markScoresStale, recordCandidateSubmission, snapshotCurrentScores } from "@/lib/workflows";
import type { Candidate, CandidateStatus, Decision, Tier } from "@/lib/types";

export type CreateCandidateState = {
  error?: string;
} | null;

async function textFromFormValue(value: FormDataEntryValue | null) {
  if (value instanceof File && value.size > 0) return value.text();
  return typeof value === "string" ? value : "";
}

function requiredString(formData: FormData, key: string) {
  const value = formData.get(key);
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} is required`);
  return value.trim();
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
    const partAKey = (await textFromFormValue(formData.get("partAKeyFile"))) || requiredString(formData, "partAKey");
    const partBKey = (await textFromFormValue(formData.get("partBKeyFile"))) || requiredString(formData, "partBKey");
    const partADraft = (await textFromFormValue(formData.get("partADraftFile"))) || ((formData.get("partADraft") as string | null)?.trim() || undefined);
    const partBDraft = (await textFromFormValue(formData.get("partBDraftFile"))) || ((formData.get("partBDraft") as string | null)?.trim() || undefined);
    const partAAudioFileId = await uploadAudioOrDefault(formData, "partAAudio", "partA");
    const partBAudioFileId = await uploadAudioOrDefault(formData, "partBAudio", "partB");
    if (!partAAudioFileId || !partBAudioFileId) throw new Error("Both audio files are required");

    const now = new Date().toISOString();
    const candidate: Candidate = {
      id: randomUUID(),
      token: randomBytes(32).toString("hex"),
      name: requiredString(formData, "name"),
      email: requiredString(formData, "email"),
      status: "Created",
      deadlineAt: (formData.get("deadlineAt") as string | null) || undefined,
      createdAt: now,
      partAAudioFileId,
      partBAudioFileId,
      partAKey,
      partBKey,
      keyStatus: defaultKeyMetadata.keyStatus,
      keyVersion: defaultKeyMetadata.keyVersion,
      keyUpdatedAt: defaultKeyMetadata.keyUpdatedAt,
      keyNotes: defaultKeyMetadata.keyNotes,
      keyUncertainSections: defaultKeyMetadata.keyUncertainSections,
      partAWhisperDraft: partADraft,
      partBWhisperDraft: partBDraft,
      partADraft,
      partBDraft,
      scores: { selfCheck: selfCheck(partAKey, partBKey) },
      decision: "",
      tier: ""
    };

    await saveCandidate(candidate);
    token = candidate.token;
  } catch (error) {
    console.error("createCandidate failed", error);
    return {
      error: error instanceof Error ? error.message : "Could not create the candidate link. Check server configuration and try again."
    };
  }

  revalidatePath("/admin");
  redirect(`/admin/candidates/${token}`);
}

export async function submitCandidate(formData: FormData) {
  const token = requiredString(formData, "token");
  const candidate = await getCandidateByToken(token);
  if (!candidate) throw new Error("Invalid test link");

  const partASubmission = requiredString(formData, "partA");
  const partBSubmission = requiredString(formData, "partB");
  await recordCandidateSubmission(candidate.token, partASubmission, partBSubmission);
  revalidatePath(`/test/${token}`);
  redirect(`/test/${token}/submitted`);
}

export async function rerunScoring(formData: FormData) {
  await requireAdmin();
  const token = requiredString(formData, "token");
  const candidate = await getCandidateByToken(token);
  if (!candidate) throw new Error("Candidate not found");
  snapshotCurrentScores(candidate, "Manual scoring rerun");
  candidate.scores = calculateCandidateScores(candidate);
  await saveCandidate(candidate);
  revalidatePath(`/admin/candidates/${token}`);
}

export async function regradeWithLatestKeys(formData: FormData) {
  await requireAdmin();
  const token = requiredString(formData, "token");
  const candidate = await getCandidateByToken(token);
  if (!candidate) throw new Error("Candidate not found");
  await createDataBackupSnapshot(`before-regrade-${candidate.token}`);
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
  const token = requiredString(formData, "token");
  const candidate = await getCandidateByToken(token);
  if (!candidate) throw new Error("Candidate not found");
  await createDataBackupSnapshot(`before-key-update-${candidate.token}`);
  candidate.partAKey = (await textFromFormValue(formData.get("partAKeyFile"))) || requiredString(formData, "partAKey");
  candidate.partBKey = (await textFromFormValue(formData.get("partBKeyFile"))) || requiredString(formData, "partBKey");
  candidate.keyStatus = ((formData.get("keyStatus") as Candidate["keyStatus"] | null) || "Adjudicated key") as Candidate["keyStatus"];
  candidate.keyVersion = requiredString(formData, "keyVersion");
  candidate.keyUpdatedAt = new Date().toISOString();
  candidate.keyNotes = (formData.get("keyNotes") as string | null) || "";
  candidate.keyUncertainSections = (formData.get("keyUncertainSections") as string | null) || "";
  if (candidate.submittedAt) markScoresStale(candidate, "Answer key edited");
  else candidate.scores = { ...candidate.scores, selfCheck: selfCheck(candidate.partAKey, candidate.partBKey), keyVersion: candidate.keyVersion };
  await saveCandidate(candidate);
  revalidatePath("/admin");
  revalidatePath(`/admin/candidates/${token}`);
}

export async function updateReview(formData: FormData) {
  await requireAdmin();
  const token = requiredString(formData, "token");
  const candidate = await getCandidateByToken(token);
  if (!candidate) throw new Error("Candidate not found");

  const formattingRaw = formData.get("formattingScore");
  const formattingScore = typeof formattingRaw === "string" && formattingRaw !== "" ? Number(formattingRaw) : undefined;
  if (formattingScore !== undefined && (formattingScore < 0 || formattingScore > 10)) throw new Error("Formatting score must be 0-10");

  candidate.formattingScore = formattingScore;
  candidate.decision = ((formData.get("decision") as Decision) || "") as Decision;
  candidate.tier = ((formData.get("tier") as Tier) || "") as Tier;
  candidate.notes = (formData.get("notes") as string | null) || "";
  candidate.manualRedFlags = formData.getAll("manualRedFlags").filter((value): value is string => typeof value === "string");
  candidate.redFlagNotes = (formData.get("redFlagNotes") as string | null) || "";
  candidate.redFlags = (formData.get("redFlags") as string | null) || "";
  candidate.reviewedAt = new Date().toISOString();
  candidate.status = candidate.decision === "Manual Pass" ? "Passed" : candidate.decision === "Manual Reject" ? "Rejected" : "Reviewed";
  await saveCandidate(candidate);
  revalidatePath("/admin");
  revalidatePath(`/admin/candidates/${token}`);
}

export async function setCandidateStatus(formData: FormData) {
  await requireAdmin();
  const token = requiredString(formData, "token");
  const status = requiredString(formData, "status") as CandidateStatus;
  const candidate = await getCandidateByToken(token);
  if (!candidate) throw new Error("Candidate not found");
  candidate.status = status;
  if (["Reviewed", "Rejected", "Passed"].includes(status)) candidate.reviewedAt = new Date().toISOString();
  await saveCandidate(candidate);
  revalidatePath("/admin");
  revalidatePath(`/admin/candidates/${token}`);
}

export async function deleteCandidateAction(formData: FormData) {
  await requireAdmin();
  const token = requiredString(formData, "token");
  const candidate = await getCandidateByToken(token);
  if (!candidate) throw new Error("Candidate not found");
  await deleteCandidate(candidate.id);
  revalidatePath("/admin");
  redirect("/admin");
}

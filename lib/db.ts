import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import type { AppDatabase, Candidate, Scores, UploadedFile } from "@/lib/types";
import { defaultAudioFileById } from "@/lib/screeningMaterials";

const dataDir = process.env.STEPE_DATA_DIR || path.join(process.cwd(), "data");
const jsonPath = path.join(dataDir, "db.json");
const databaseUrl = process.env.DATABASE_URL;
const usePostgres = Boolean(databaseUrl && /^postgres(ql)?:\/\//i.test(databaseUrl));

let pool: Pool | undefined;
let candidateSchemaReady: Promise<void> | undefined;

function pg() {
  if (!pool) pool = new Pool({ connectionString: databaseUrl });
  return pool;
}

async function ensureCandidateSchema() {
  candidateSchemaReady ??= pg().query(`
    alter table candidates add column if not exists part_a_whisper_draft text;
    alter table candidates add column if not exists part_b_whisper_draft text;
    alter table candidates add column if not exists key_status text;
    alter table candidates add column if not exists key_version text;
    alter table candidates add column if not exists key_updated_at text;
    alter table candidates add column if not exists key_notes text;
    alter table candidates add column if not exists key_uncertain_sections text;
    alter table candidates add column if not exists score_history jsonb not null default '[]'::jsonb;
    alter table candidates add column if not exists manual_red_flags jsonb not null default '[]'::jsonb;
    alter table candidates add column if not exists red_flag_notes text;
  `).then(() => undefined);
  return candidateSchemaReady;
}

async function readJson(): Promise<AppDatabase> {
  await mkdir(dataDir, { recursive: true });
  try {
    const raw = await readFile(jsonPath, "utf8");
    return JSON.parse(raw.replace(/^\uFEFF/, "")) as AppDatabase;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const empty: AppDatabase = { candidates: [], files: [] };
    await writeFile(jsonPath, JSON.stringify(empty, null, 2));
    return empty;
  }
}

async function writeJson(db: AppDatabase) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(jsonPath, JSON.stringify(db, null, 2));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRecord(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  if (typeof value !== "string" || !value.trim()) return {};

  try {
    const parsed = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value !== "string" || !value.trim()) return [];

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function normalizeScorePart(value: unknown) {
  if (!isRecord(value)) return undefined;
  return {
    ...value,
    redFlags: parseArray<string>(value.redFlags)
  };
}

function normalizeDiarizationScore(value: unknown) {
  const record = parseRecord(value);
  const part = normalizeScorePart(value);
  if (!part) return undefined;
  return {
    ...part,
    missingSpeakers: parseArray<string>(record.missingSpeakers),
    extraSpeakers: parseArray<string>(record.extraSpeakers)
  };
}

function normalizeScores(value: unknown): Scores {
  const scores = parseRecord(value);
  const whisperBaseline = isRecord(scores.whisperBaseline)
    ? {
        ...scores.whisperBaseline,
        partA: normalizeScorePart(scores.whisperBaseline.partA),
        partB: normalizeScorePart(scores.whisperBaseline.partB)
      }
    : undefined;
  const summary = isRecord(scores.summary)
    ? {
        ...scores.summary,
        issues: parseArray<string>(scores.summary.issues),
        reason: parseArray<string>(scores.summary.reason)
      }
    : undefined;
  const selfCheck = isRecord(scores.selfCheck)
    ? {
        ...scores.selfCheck,
        warnings: parseArray<string>(scores.selfCheck.warnings)
      }
    : undefined;

  return {
    ...scores,
    partA: normalizeScorePart(scores.partA),
    partB: normalizeDiarizationScore(scores.partB),
    whisperBaseline,
    summary,
    selfCheck
  } as Scores;
}

function normalizeCandidate(candidate: Candidate): Candidate {
  return {
    ...candidate,
    scores: normalizeScores(candidate.scores),
    scoreHistory: parseArray(candidate.scoreHistory).map((snapshot) => {
      if (!isRecord(snapshot)) return snapshot;
      return { ...snapshot, scores: normalizeScores(snapshot.scores) };
    }) as Candidate["scoreHistory"],
    manualRedFlags: parseArray<string>(candidate.manualRedFlags)
  };
}

export async function createDataBackupSnapshot(label = "backup") {
  await mkdir(dataDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safeLabel = label.replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 80) || "backup";
  const backupPath = path.join(dataDir, `${safeLabel}-${stamp}.json`);

  if (usePostgres) {
    const [candidates, files] = await Promise.all([pg().query("select * from candidates order by created_at desc"), pg().query("select * from uploaded_files order by created_at desc")]);
    await writeFile(backupPath, JSON.stringify({ candidates: candidates.rows, files: files.rows }, null, 2));
    return backupPath;
  }

  try {
    await copyFile(jsonPath, backupPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await writeFile(backupPath, JSON.stringify({ candidates: [], files: [] }, null, 2));
  }
  return backupPath;
}

function rowToCandidate(row: Record<string, unknown>): Candidate {
  return {
    id: String(row.id),
    token: String(row.token),
    name: String(row.name),
    email: String(row.email),
    status: row.status as Candidate["status"],
    deadlineAt: (row.deadline_at as string | null) || undefined,
    createdAt: String(row.created_at),
    openedAt: (row.opened_at as string | null) || undefined,
    submittedAt: (row.submitted_at as string | null) || undefined,
    reviewedAt: (row.reviewed_at as string | null) || undefined,
    partAAudioFileId: (row.part_a_audio_file_id as string | null) || undefined,
    partBAudioFileId: (row.part_b_audio_file_id as string | null) || undefined,
    partAKey: String(row.part_a_key || ""),
    partBKey: String(row.part_b_key || ""),
    keyStatus: (row.key_status as Candidate["keyStatus"] | null) || undefined,
    keyVersion: (row.key_version as string | null) || undefined,
    keyUpdatedAt: (row.key_updated_at as string | null) || undefined,
    keyNotes: (row.key_notes as string | null) || undefined,
    keyUncertainSections: (row.key_uncertain_sections as string | null) || undefined,
    partAWhisperDraft: (row.part_a_whisper_draft as string | null) || undefined,
    partBWhisperDraft: (row.part_b_whisper_draft as string | null) || undefined,
    partADraft: (row.part_a_draft as string | null) || undefined,
    partBDraft: (row.part_b_draft as string | null) || undefined,
    partASubmission: (row.part_a_submission as string | null) || undefined,
    partBSubmission: (row.part_b_submission as string | null) || undefined,
    scores: normalizeScores(row.scores),
    scoreHistory: parseArray(row.score_history).map((snapshot) => {
      if (!isRecord(snapshot)) return snapshot;
      return { ...snapshot, scores: normalizeScores(snapshot.scores) };
    }) as Candidate["scoreHistory"],
    formattingScore: typeof row.formatting_score === "number" ? row.formatting_score : undefined,
    decision: (row.decision as Candidate["decision"]) || "",
    tier: (row.tier as Candidate["tier"]) || "",
    notes: (row.notes as string | null) || undefined,
    redFlags: (row.red_flags as string | null) || undefined,
    manualRedFlags: parseArray<string>(row.manual_red_flags),
    redFlagNotes: (row.red_flag_notes as string | null) || undefined
  };
}

function rowToFile(row: Record<string, unknown>): UploadedFile {
  return {
    id: String(row.id),
    originalName: String(row.original_name),
    storageKey: String(row.storage_key),
    mimeType: String(row.mime_type),
    size: Number(row.size),
    createdAt: String(row.created_at)
  };
}

export async function listCandidates() {
  if (usePostgres) {
    const result = await pg().query("select * from candidates order by created_at desc");
    return result.rows.map(rowToCandidate);
  }
  return (await readJson()).candidates.map(normalizeCandidate).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getCandidateByToken(token: string) {
  if (usePostgres) {
    const result = await pg().query("select * from candidates where token = $1 limit 1", [token]);
    return result.rows[0] ? rowToCandidate(result.rows[0]) : undefined;
  }
  const candidate = (await readJson()).candidates.find((item) => item.token === token);
  return candidate ? normalizeCandidate(candidate) : undefined;
}

export async function getCandidateSubmissionStateByToken(token: string) {
  if (usePostgres) {
    const result = await pg().query("select submitted_at from candidates where token = $1 limit 1", [token]);
    if (!result.rows[0]) return undefined;
    return { submittedAt: (result.rows[0].submitted_at as string | null) || undefined };
  }

  const candidate = (await readJson()).candidates.find((item) => item.token === token);
  if (!candidate) return undefined;
  return { submittedAt: candidate.submittedAt };
}

export async function saveCandidate(candidate: Candidate) {
  if (usePostgres) {
    await ensureCandidateSchema();
    await pg().query(
      `insert into candidates (
        id, token, name, email, status, deadline_at, created_at, opened_at, submitted_at, reviewed_at,
        part_a_audio_file_id, part_b_audio_file_id, part_a_key, part_b_key, key_status, key_version,
        key_updated_at, key_notes, key_uncertain_sections, part_a_whisper_draft, part_b_whisper_draft,
        part_a_draft, part_b_draft, part_a_submission, part_b_submission, scores, score_history,
        formatting_score, decision, tier, notes, red_flags, manual_red_flags, red_flag_notes
      ) values (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34
      )
      on conflict (id) do update set
        token = excluded.token, name = excluded.name, email = excluded.email, status = excluded.status,
        deadline_at = excluded.deadline_at, opened_at = excluded.opened_at, submitted_at = excluded.submitted_at,
        reviewed_at = excluded.reviewed_at, part_a_audio_file_id = excluded.part_a_audio_file_id,
        part_b_audio_file_id = excluded.part_b_audio_file_id, part_a_key = excluded.part_a_key,
        part_b_key = excluded.part_b_key, key_status = excluded.key_status, key_version = excluded.key_version,
        key_updated_at = excluded.key_updated_at, key_notes = excluded.key_notes,
        key_uncertain_sections = excluded.key_uncertain_sections, part_a_whisper_draft = excluded.part_a_whisper_draft,
        part_b_whisper_draft = excluded.part_b_whisper_draft, part_a_draft = excluded.part_a_draft,
        part_b_draft = excluded.part_b_draft, part_a_submission = excluded.part_a_submission,
        part_b_submission = excluded.part_b_submission, scores = excluded.scores, score_history = excluded.score_history,
        formatting_score = excluded.formatting_score, decision = excluded.decision, tier = excluded.tier,
        notes = excluded.notes, red_flags = excluded.red_flags, manual_red_flags = excluded.manual_red_flags,
        red_flag_notes = excluded.red_flag_notes`,
      [
        candidate.id,
        candidate.token,
        candidate.name,
        candidate.email,
        candidate.status,
        candidate.deadlineAt || null,
        candidate.createdAt,
        candidate.openedAt || null,
        candidate.submittedAt || null,
        candidate.reviewedAt || null,
        candidate.partAAudioFileId || null,
        candidate.partBAudioFileId || null,
        candidate.partAKey,
        candidate.partBKey,
        candidate.keyStatus || null,
        candidate.keyVersion || null,
        candidate.keyUpdatedAt || null,
        candidate.keyNotes || null,
        candidate.keyUncertainSections || null,
        candidate.partAWhisperDraft || null,
        candidate.partBWhisperDraft || null,
        candidate.partADraft || null,
        candidate.partBDraft || null,
        candidate.partASubmission || null,
        candidate.partBSubmission || null,
        candidate.scores,
        candidate.scoreHistory || [],
        candidate.formattingScore ?? null,
        candidate.decision,
        candidate.tier,
        candidate.notes || null,
        candidate.redFlags || null,
        candidate.manualRedFlags || [],
        candidate.redFlagNotes || null
      ]
    );
    return;
  }
  const db = await readJson();
  const index = db.candidates.findIndex((item) => item.id === candidate.id);
  if (index >= 0) db.candidates[index] = candidate;
  else db.candidates.push(candidate);
  await writeJson(db);
}

export async function deleteCandidate(id: string) {
  if (usePostgres) {
    await pg().query("delete from candidates where id = $1", [id]);
    return;
  }
  const db = await readJson();
  db.candidates = db.candidates.filter((candidate) => candidate.id !== id);
  await writeJson(db);
}

export async function saveFile(file: UploadedFile) {
  if (usePostgres) {
    await pg().query(
      `insert into uploaded_files (id, original_name, storage_key, mime_type, size, created_at)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (id) do update set original_name = excluded.original_name, storage_key = excluded.storage_key,
       mime_type = excluded.mime_type, size = excluded.size`,
      [file.id, file.originalName, file.storageKey, file.mimeType, file.size, file.createdAt]
    );
    return;
  }
  const db = await readJson();
  db.files = db.files.filter((item) => item.id !== file.id);
  db.files.push(file);
  await writeJson(db);
}

export async function getFile(id?: string) {
  if (!id) return undefined;
  const defaultAudioFile = defaultAudioFileById(id);
  if (defaultAudioFile) return defaultAudioFile;

  if (usePostgres) {
    const result = await pg().query("select * from uploaded_files where id = $1 limit 1", [id]);
    return result.rows[0] ? rowToFile(result.rows[0]) : undefined;
  }
  return (await readJson()).files.find((file) => file.id === id);
}

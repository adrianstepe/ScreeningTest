export const statuses = [
  "Created",
  "Opened",
  "In progress",
  "Submitted",
  "Reviewed",
  "Rejected",
  "Passed"
] as const;

export const decisions = ["", "Manual Pass", "Manual Reject", "Needs second review", "Regrade after key update"] as const;
export const tiers = ["", "A", "B", "Reject", "Hold"] as const;
export const keyStatuses = ["Draft key", "Adjudicated key"] as const;

export type CandidateStatus = (typeof statuses)[number];
export type Decision = (typeof decisions)[number];
export type Tier = (typeof tiers)[number];
export type KeyStatus = (typeof keyStatuses)[number];

export type UploadedFile = {
  id: string;
  originalName: string;
  storageKey: string;
  mimeType: string;
  size: number;
  createdAt: string;
};

export type PartScore = {
  wer: number;
  cer: number;
  substitutions: number;
  deletions: number;
  insertions: number;
  redFlags: string[];
};

export type DiarizationScore = PartScore & {
  speakerSequenceAccuracy: number;
  referenceSpeakerCount: number;
  candidateSpeakerCount: number;
  referenceTurnCount: number;
  candidateTurnCount: number;
  missingSpeakers: string[];
  extraSpeakers: string[];
  possibleMergedTurns: number;
};

export type ScoreImprovement = {
  werPercentagePoints: number;
  cerPercentagePoints: number;
  draftSimilarity: number;
  // Informational only. Holds the "low measured improvement over Whisper" message when it
  // applies. This is NOT a red flag and never drives the suggested status (see workflows.ts).
  note?: string;
};

export type Scores = {
  keyVersion?: string;
  gradedAt?: string;
  isStale?: boolean;
  partA?: PartScore;
  partB?: DiarizationScore;
  whisperBaseline?: {
    partA?: PartScore;
    partB?: PartScore;
  };
  improvement?: {
    partA?: ScoreImprovement;
    partB?: ScoreImprovement;
  };
  summary?: {
    overall: "Auto Pass" | "Needs Manual Review" | "Auto Fail";
    averageWer: number;
    issues: string[];
    reason: string[];
  };
  selfCheck?: {
    partAOk: boolean;
    partBTextOk: boolean;
    partBSpeakersOk: boolean;
    warnings: string[];
  };
};

export type ScoreSnapshot = {
  keyVersion?: string;
  gradedAt?: string;
  staleAt?: string;
  reason: string;
  scores: Scores;
};

export type Candidate = {
  id: string;
  token: string;
  name: string;
  email: string;
  status: CandidateStatus;
  deadlineAt?: string;
  createdAt: string;
  openedAt?: string;
  submittedAt?: string;
  reviewedAt?: string;
  partAAudioFileId?: string;
  partBAudioFileId?: string;
  partAKey: string;
  partBKey: string;
  keyStatus?: KeyStatus;
  keyVersion?: string;
  keyUpdatedAt?: string;
  keyNotes?: string;
  keyUncertainSections?: string;
  partAWhisperDraft?: string;
  partBWhisperDraft?: string;
  partADraft?: string;
  partBDraft?: string;
  partASubmission?: string;
  partBSubmission?: string;
  scores: Scores;
  scoreHistory?: ScoreSnapshot[];
  formattingScore?: number;
  decision: Decision;
  tier: Tier;
  notes?: string;
  redFlags?: string;
  manualRedFlags?: string[];
  redFlagNotes?: string;
};

export type AppDatabase = {
  candidates: Candidate[];
  files: UploadedFile[];
};

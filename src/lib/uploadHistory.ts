// Recent upload history, persisted in localStorage so users can track
// past import batches and their results across reloads.
// Kept small (max 50 entries, oldest trimmed automatically).

import type { ImportResult } from "./uploadProgress";

export interface UploadHistoryEntry {
  id: string;
  startedAt: string; // ISO timestamp
  fileCount: number;
  fileNames: string[]; // first few names, for display
  matches: number;
  innings: number;
  balls: number;
  failedFiles: number;
  skippedFiles: number;
  status: "success" | "partial" | "failed";
  errorMessage: string | null;
}

const STORAGE_KEY = "crickdata_upload_history";
const MAX_ENTRIES = 50;
const MAX_FILE_NAMES = 5;

function safeParse(raw: string | null): UploadHistoryEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (e): e is UploadHistoryEntry =>
          e && typeof e === "object" && typeof e.id === "string" && typeof e.startedAt === "string"
      )
      .map((entry) => {
        const hasFailures = entry.failedFiles > 0 || entry.skippedFiles > 0;
        if (!hasFailures) return entry;
        const hasSavedData = entry.matches > 0 || entry.balls > 0;
        return { ...entry, status: hasSavedData ? "partial" : "failed" };
      });
  } catch {
    return [];
  }
}

export function getUploadHistory(): UploadHistoryEntry[] {
  if (typeof localStorage === "undefined") return [];
  return safeParse(localStorage.getItem(STORAGE_KEY));
}

export function addUploadHistoryEntry(
  entry: Omit<UploadHistoryEntry, "id" | "startedAt">
): UploadHistoryEntry {
  const full: UploadHistoryEntry = {
    ...entry,
    id: crypto.randomUUID(),
    startedAt: new Date().toISOString(),
  };
  const existing = getUploadHistory();
  const next = [full, ...existing].slice(0, MAX_ENTRIES);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // localStorage full or unavailable — drop silently, history is non-critical
  }
  return full;
}

export function clearUploadHistory(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function recordImportResult(
  fileNames: string[],
  result: ImportResult | null,
  errorMessage: string | null
): UploadHistoryEntry | null {
  const totalSaved = (result?.importedMatches ?? 0) + (result?.importedBalls ?? 0);
  const status: UploadHistoryEntry["status"] = errorMessage
    ? totalSaved > 0
      ? "partial"
      : "failed"
    : "success";
  if (!result && !errorMessage) return null;
  return addUploadHistoryEntry({
    fileCount: result?.filesProcessed ?? fileNames.length,
    fileNames: fileNames.slice(0, MAX_FILE_NAMES),
    matches: result?.importedMatches ?? 0,
    innings: result?.importedInnings ?? 0,
    balls: result?.importedBalls ?? 0,
    failedFiles: result?.failedFiles ?? 0,
    skippedFiles: result?.skippedFiles ?? 0,
    status,
    errorMessage: errorMessage ? errorMessage.slice(0, 300) : null,
  });
}

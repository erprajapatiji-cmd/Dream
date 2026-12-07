// Hugging Face dataset sync — streams the daily-refreshed IPL + international
// ball-by-ball CSVs published by amarharolikar (built from Cricsheet) and maps
// their columns onto the app's ParsedMatchRow shape so the existing
// importMatchesBatch / importBallsBatch pipeline can consume them directly.

import { getField, type ParsedMatchRow } from "@/lib/csv";
import { normalizeMatchFormat } from "@/lib/csvImport";

export interface HfDataset {
  key: string;
  label: string;
  file: string;
  description: string;
}

export const HF_DATASETS: HfDataset[] = [
  { key: "ball_by_ball_ipl", label: "IPL", file: "ball_by_ball_ipl.csv", description: "IPL matches" },
  { key: "ball_by_ball_t20_men", label: "T20 Men", file: "ball_by_ball_t20_men.csv", description: "Men's T20 international" },
  { key: "ball_by_ball_t20_women", label: "T20 Women", file: "ball_by_ball_t20_women.csv", description: "Women's T20 international" },
  { key: "ball_by_ball_odi_men", label: "ODI Men", file: "ball_by_ball_odi_men.csv", description: "Men's ODI" },
  { key: "ball_by_ball_odi_women", label: "ODI Women", file: "ball_by_ball_odi_women.csv", description: "Women's ODI" },
  { key: "ball_by_ball_test_men", label: "Test Men", file: "ball_by_ball_test_men.csv", description: "Men's Test" },
  { key: "ball_by_ball_test_women", label: "Test Women", file: "ball_by_ball_test_women.csv", description: "Women's Test" },
];

export const HF_MATCH_INFO_FILE = "match_info.csv";

const HF_BASE = "https://huggingface.co/datasets/amarharolikar/ipl-international-cricket-ball-by-ball/resolve/main";

export function hfFileUrl(file: string): string {
  return `${HF_BASE}/${file}`;
}

// Map one HF ball_by_ball row to the app's ball row shape.
// over_no is the over; actual_delivery is the legal delivery within it —
// the same convention the Cricsheet CSV parser uses.
export function hfBallRow(row: ParsedMatchRow): ParsedMatchRow | null {
  const matchId = getField(row, "match_id").trim();
  const striker = getField(row, "striker").trim();
  const bowler = getField(row, "bowler").trim();
  if (!matchId || !striker || !bowler) return null;
  return {
    match_id: matchId,
    innings_no: getField(row, "innings"),
    // Keep Cricsheet's original ball notation (0.1, 0.2, 0.7 for an extra).
    // The shared importer derives the integer over and delivery from this value.
    ball: getField(row, "ball"),
    batter: striker,
    non_striker: getField(row, "non_striker"),
    bowler,
    batsman_runs: getField(row, "runs_off_bat"),
    extra_runs: getField(row, "extras"),
    extras_type: hfExtrasType(row),
    dismissal_kind: getField(row, "wicket_type"),
    player_dismissed: getField(row, "player_dismissed"),
    fielder: getField(row, "fielder_1"),
    batting_team: getField(row, "batting_team"),
    bowling_team: getField(row, "bowling_team"),
  };
}

function hfExtrasType(row: ParsedMatchRow): string {
  if (getField(row, "wides")) return "wides";
  if (getField(row, "noballs")) return "noballs";
  if (getField(row, "byes")) return "byes";
  if (getField(row, "legbyes")) return "legbyes";
  if (getField(row, "penalty")) return "penalty";
  return "";
}

// Map one HF match_info row to the app's match summary row shape.
export function hfMatchRow(row: ParsedMatchRow): ParsedMatchRow | null {
  const matchId = getField(row, "match_id").trim();
  const team1 = getField(row, "team1").trim();
  const team2 = getField(row, "team2").trim();
  if (!matchId || (!team1 && !team2)) return null;
  const winner = getField(row, "winner").trim();
  const winnerRuns = getField(row, "winner_runs").trim();
  const winnerWickets = getField(row, "winner_wickets").trim();
  let result = winner;
  if (winner && winnerRuns) result = `${winner} won by ${winnerRuns} runs`;
  else if (winner && winnerWickets) result = `${winner} won by ${winnerWickets} wickets`;
  else if (!winner) result = getField(row, "outcome").trim() || result;
  return {
    match_id: matchId,
    match_type: normalizeMatchFormat(getField(row, "match_type") || getField(row, "event")),
    team1,
    team2,
    season: getField(row, "season"),
    date: getField(row, "start_date"),
    city: getField(row, "city"),
    venue: getField(row, "venue"),
    toss_winner: getField(row, "toss_winner"),
    toss_decision: getField(row, "toss_decision"),
    result,
    player_of_match: getField(row, "player_of_match1") || getField(row, "player_of_match2"),
    umpire1: getField(row, "umpire1") || getField(row, "umpire3") || getField(row, "umpire4"),
    umpire2: getField(row, "umpire2"),
  };
}

export interface HfStreamHandlers {
  onMatches: (rows: ParsedMatchRow[]) => void | Promise<void>;
  onBalls: (rows: ParsedMatchRow[], matchId: string) => void | Promise<void>;
  onProgress?: (rowsProcessed: number, bytes: number, totalBytes: number) => void;
}

// Fetch one HF CSV and stream it in batches. cache: "force-cache" keeps the
// ~50-800MB response in the browser cache so a re-run doesn't re-download it.
// Rows are grouped by match_id before being handed to onBalls.
export async function streamHfCsv(
  file: string,
  handlers: HfStreamHandlers,
  signal?: AbortSignal,
  batchSize = 2000
): Promise<{ rows: number; matches: number }> {
  const response = await fetch(hfFileUrl(file), { cache: "force-cache", signal });
  if (!response.ok) {
    throw new Error(`Hugging Face se file download nahi hui (HTTP ${response.status}). Kuch der baad try karein.`);
  }
  if (!response.body) throw new Error("Download stream unavailable in this browser.");

  const totalBytes = Number(response.headers.get("content-length") ?? 0);
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");

  let headers: string[] | null = null;
  let delimiter = ",";
  let buffer = "";
  let rowsProcessed = 0;
  let matchesSeen = 0;
  let ballBatch: ParsedMatchRow[] = [];
  let ballBatchMatchId = "";

  const flushBallBatch = async () => {
    if (ballBatch.length === 0) return;
    await handlers.onBalls(ballBatch, ballBatchMatchId);
    ballBatch = [];
    ballBatchMatchId = "";
  };

  const handleRow = async (row: ParsedMatchRow) => {
    rowsProcessed += 1;
    if (getField(row, "match_type") && getField(row, "overs") && getField(row, "balls_per_over")) {
      const mapped = hfMatchRow(row);
      if (mapped) {
        matchesSeen += 1;
        await flushBallBatch();
        await handlers.onMatches([mapped]);
      }
      return;
    }
    const mapped = hfBallRow(row);
    if (!mapped) return;
    const matchId = mapped.match_id ?? "";
    if (matchId !== ballBatchMatchId && ballBatch.length > 0) {
      await flushBallBatch();
    }
    if (ballBatch.length === 0) ballBatchMatchId = matchId;
    ballBatch.push(mapped);
    if (ballBatch.length >= batchSize) {
      await flushBallBatch();
    }
  };

  const handleLine = async (line: string, isFinal: boolean) => {
    if (!headers) {
      delimiter = detectDelimiter(line);
      headers = parseCsvLine(line, delimiter);
      return;
    }
    const values = parseCsvLine(line, delimiter);
    const row: ParsedMatchRow = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]] = values[j] ?? "";
    }
    await handleRow(row);
    if (isFinal) await flushBallBatch();
  };

  try {
    while (true) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
        buffer = buffer.slice(newlineIndex + 1);
        if (line.trim().length > 0) await handleLine(line, false);
      }
      handlers.onProgress?.(rowsProcessed, 0, totalBytes);
    }
    if (buffer.trim().length > 0) await handleLine(buffer, true);
  } finally {
    reader.releaseLock();
  }

  return { rows: rowsProcessed, matches: matchesSeen };
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') { current += '"'; i++; }
      else { inQuotes = !inQuotes; }
    } else if (char === delimiter && !inQuotes) {
      result.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

function detectDelimiter(headerLine: string): string {
  const candidates = [",", "\t", ";", "|"];
  return candidates
    .map((d) => ({ d, count: headerLine.split(d).length }))
    .sort((a, b) => b.count - a.count)[0].d;
}

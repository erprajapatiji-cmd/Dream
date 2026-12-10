// Server-side Hugging Face dataset backfill.
// Pulls a whitelisted HF CSV in byte-range chunks (cursor passed by the caller),
// maps rows to match/ball payloads, and upserts them directly with the service
// role. Each invocation processes a bounded byte budget and returns the next
// cursor so the browser never streams or times out on large files.

import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const ALLOWED_EMAIL = "erprajapatiji@gmail.com";

const HF_BASE = "https://huggingface.co/datasets/amarharolikar/ipl-international-cricket-ball-by-ball/resolve/main";
const ALLOWED_FILES = new Set([
  "match_info.csv",
  "ball_by_ball_ipl.csv",
  "ball_by_ball_t20_men.csv",
  "ball_by_ball_t20_women.csv",
  "ball_by_ball_odi_men.csv",
  "ball_by_ball_odi_women.csv",
  "ball_by_ball_test_men.csv",
  "ball_by_ball_test_women.csv",
]);

const BYTE_BUDGET = 2 * 1024 * 1024; // process at most 2MB per invocation
const TIME_BUDGET_MS = 60_000; // stop early if wall clock is eating up
const DB_BATCH = 500;

async function verifyUser(req: Request): Promise<boolean> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return false;
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token || token.length < 20) return false;
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) return false;
  const client = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user }, error } = await client.auth.getUser(token);
  if (error || !user) return false;
  const email = user.email ?? "";
  return email.toLowerCase() === ALLOWED_EMAIL;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// ─── CSV line parsing (quoted fields) ───────────────────────────────────────

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') { current += '"'; i++; }
      else { inQuotes = !inQuotes; }
    } else if (char === "," && !inQuotes) {
      result.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

// ─── Row mapping (mirrors src/lib/hfSync.ts) ────────────────────────────────

type Row = Record<string, string>;

function getField(row: Row, ...names: string[]): string {
  for (const n of names) {
    const v = row[n];
    if (v !== undefined && v !== null && String(v).length) return String(v);
  }
  return "";
}

function normalizeMatchFormat(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[._-]+/g, " ").replace(/\s+/g, " ");
  if (!normalized) return "Unknown";
  if (/^(t20|t20i|twenty20|twenty 20|20 overs?)$/.test(normalized)) return "T20";
  if (/^(t10|ten10|ten 10|10 overs?)$/.test(normalized)) return "T10";
  if (/^(odi|one day|one day international|50 overs?)$/.test(normalized)) return "ODI";
  if (/^(test|test match|five day|five day test)$/.test(normalized)) return "Test";
  if (/^(first class|first-class)$/.test(normalized)) return "First Class";
  if (/^(list a|list-a)$/.test(normalized)) return "List A";
  if (/\b(t20|twenty20)\b/.test(normalized) || /\b(ipl|bbl|psl|cpl|t20 world cup)\b/.test(normalized)) return "T20";
  if (/\b(odi|one day)\b/.test(normalized)) return "ODI";
  if (/\b(test|first class)\b/.test(normalized)) return normalized.includes("first class") ? "First Class" : "Test";
  if (/\blist a\b/.test(normalized)) return "List A";
  if (/\bt10\b/.test(normalized)) return "T10";
  return "Unknown";
}

function optionalField(row: Row, ...names: string[]): string | null {
  const value = getField(row, ...names).trim();
  if (!value || /^(tbd|unknown|n\/a|na|null|undefined)$/i.test(value)) return null;
  return value;
}

function hfExtrasType(row: Row): string {
  if (getField(row, "wides")) return "wides";
  if (getField(row, "noballs")) return "noballs";
  if (getField(row, "byes")) return "byes";
  if (getField(row, "legbyes")) return "legbyes";
  if (getField(row, "penalty")) return "penalty";
  return "";
}

interface MatchRow {
  match_id: string;
  match_format: string;
  season: string | null;
  city: string | null;
  date: string | null;
  team1: string | null;
  team2: string | null;
  toss_winner: string | null;
  toss_decision: string | null;
  result: string | null;
  player_of_match: string | null;
  venue: string | null;
  umpire1: string | null;
  umpire2: string | null;
}

function hfMatchRow(row: Row): MatchRow | null {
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
    match_format: normalizeMatchFormat(getField(row, "match_type") || getField(row, "event")),
    season: optionalField(row, "season"),
    city: optionalField(row, "city"),
    date: optionalField(row, "start_date"),
    team1: team1 || null,
    team2: team2 || null,
    toss_winner: optionalField(row, "toss_winner"),
    toss_decision: optionalField(row, "toss_decision"),
    result: result || null,
    player_of_match: optionalField(row, "player_of_match1") ?? optionalField(row, "player_of_match2"),
    venue: optionalField(row, "venue"),
    umpire1: optionalField(row, "umpire1", "umpire3", "umpire4"),
    umpire2: optionalField(row, "umpire2"),
  };
}

interface BallRow {
  match_id: string;
  innings_no: number;
  over: number;
  ball: number;
  batter: string | null;
  bowler: string | null;
  non_striker: string | null;
  runs_batter: number;
  runs_extra: number;
  runs_total: number;
  extras_type: string | null;
  is_wicket: boolean;
  wicket_type: string | null;
  player_out: string | null;
  fielder: string | null;
  batting_team: string | null;
  bowling_team: string | null;
}

function numericField(row: Row, ...names: string[]): number {
  const value = Number.parseFloat(getField(row, ...names));
  return Number.isFinite(value) ? value : 0;
}

function hfBallRow(row: Row): BallRow | null {
  const matchId = getField(row, "match_id").trim();
  const striker = getField(row, "striker").trim();
  const bowler = getField(row, "bowler").trim();
  const ballValue = getField(row, "ball").trim();
  const inningsValue = getField(row, "innings").trim();
  const deliveryNumber = Number.parseFloat(ballValue);
  const inningsNumber = Number.parseInt(inningsValue, 10);
  if (
    !matchId ||
    !striker ||
    !bowler ||
    !ballValue ||
    !Number.isFinite(deliveryNumber) ||
    deliveryNumber < 0 ||
    !Number.isFinite(inningsNumber) ||
    inningsNumber < 1
  ) return null;
  // Keep Cricsheet's original ball notation (0.1, 0.2, 0.7 for an extra) and
  // derive the integer over/delivery from it, same as the browser importer.
  const deliveryFraction = Math.round((deliveryNumber - Math.floor(deliveryNumber)) * 10);
  const wicketType = getField(row, "wicket_type");
  const playerOut = getField(row, "player_dismissed");
  const runsBatter = numericField(row, "runs_off_bat");
  const runsExtra = numericField(row, "extras");
  return {
    match_id: matchId,
    innings_no: inningsNumber,
    over: Math.floor(deliveryNumber),
    ball: Math.max(0, deliveryFraction - 1),
    batter: striker || null,
    bowler: bowler || null,
    non_striker: getField(row, "non_striker") || null,
    runs_batter: runsBatter,
    runs_extra: runsExtra,
    runs_total: runsBatter + runsExtra,
    extras_type: hfExtrasType(row) || null,
    is_wicket: Boolean(wicketType || playerOut),
    wicket_type: wicketType || null,
    player_out: playerOut || null,
    fielder: getField(row, "fielder_1") || null,
    batting_team: getField(row, "batting_team") || null,
    bowling_team: getField(row, "bowling_team") || null,
  };
}

function isMatchInfoRow(row: Row): boolean {
  return Boolean(getField(row, "match_type") && getField(row, "overs") && getField(row, "balls_per_over"));
}

// ─── HF fetch with byte cursor (handles the resolve→CDN redirect) ───────────

async function fetchChunk(file: string, offset: number): Promise<{ body: ReadableStream<Uint8Array> | null; status: number }> {
  let url = `${HF_BASE}/${file}`;
  const rangeHeader = offset > 0 ? { Range: `bytes=${offset}-` } : {};
  let response = await fetch(url, { headers: rangeHeader, redirect: "manual" });
  // resolve URLs 302 to a signed CDN URL — follow manually so the Range
  // header is guaranteed to reach the CDN.
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("Location");
    if (!location) return { body: null, status: response.status };
    // Hugging Face can return a relative /api/resolve-cache redirect.
    // Resolve it against the original HF URL before calling fetch again.
    const redirectUrl = new URL(location, url).toString();
    response = await fetch(redirectUrl, { headers: rangeHeader });
  }
  if (!response.ok && response.status !== 206) return { body: null, status: response.status };
  return { body: response.body, status: response.status };
}

// Header row of a file. For offset > 0 calls the chunk response starts
// mid-file, so fetch the first bytes just for the header line.
const headerCache = new Map<string, string[]>();
async function getHeaders(file: string): Promise<string[]> {
  const cached = headerCache.get(file);
  if (cached) return cached;
  const { body, status } = await fetchChunk(file, 0);
  if (!body) throw new Error(`Hugging Face returned ${status} while reading header`);
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let text = "";
  while (text.indexOf("\n") === -1) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  try { await reader.cancel(); } catch { /* stream already closed */ }
  const firstLine = text.split("\n")[0] ?? "";
  const headers = parseCsvLine(firstLine.replace(/\r$/, ""));
  headerCache.set(file, headers);
  return headers;
}

// ─── Ball insertion (stub → innings → balls, mirrors csv-import) ────────────

async function insertBalls(admin: ReturnType<typeof createClient>, rows: BallRow[]): Promise<number> {
  const stubs = [...new Set(rows.map((b) => b.match_id).filter(Boolean))];
  const matchMap = new Map<string, string>();

  for (const batch of chunks(stubs.map((match_id) => ({ match_id, match_format: "Unknown" })), DB_BATCH)) {
    const { error } = await admin.from("matches").upsert(batch, { onConflict: "match_id", ignoreDuplicates: true });
    if (error) throw new Error(`match stub upsert: ${error.message}`);
  }
  for (const batch of chunks(stubs, 500)) {
    const { data, error } = await admin.from("matches").select("id, match_id").in("match_id", batch);
    if (error) throw new Error(`match resolve: ${error.message}`);
    for (const m of data ?? []) matchMap.set(m.match_id, m.id);
  }
  // Fail-stop: agar koi match id resolve nahi hua to us file ke rows save
  // nahi hue — aage badhne se pehle error do, retry wahi cursor se hoga.
  const unresolvedMatches = stubs.filter((id) => !matchMap.has(id));
  if (unresolvedMatches.length > 0) {
    throw new Error(`Rows save nahi hui — match ID resolve nahi hua: ${unresolvedMatches.slice(0, 5).join(", ")}`);
  }

  // Innings upsert keyed by uuid:innings_no with team info from ball rows.
  const inningsTeamMap = new Map<string, { match_uuid: string; innings_no: number; batting_team?: string; bowling_team?: string }>();
  for (const b of rows) {
    const uuid = matchMap.get(b.match_id);
    if (!uuid) continue;
    const key = `${uuid}:${b.innings_no}`;
    const existing = inningsTeamMap.get(key) ?? { match_uuid: uuid, innings_no: b.innings_no };
    if (b.batting_team && !existing.batting_team) existing.batting_team = b.batting_team;
    if (b.bowling_team && !existing.bowling_team) existing.bowling_team = b.bowling_team;
    inningsTeamMap.set(key, existing);
  }
  const inningsRows = [...inningsTeamMap.values()].map(({ match_uuid, innings_no, ...teams }) => ({
    match_id: match_uuid, innings_no, ...teams,
  }));
  for (const batch of chunks(inningsRows, DB_BATCH)) {
    const { error } = await admin.from("innings").upsert(batch, { onConflict: "match_id,innings_no", ignoreDuplicates: true });
    if (error) throw new Error(`innings upsert: ${error.message}`);
  }

  const allUuids = [...new Set(inningsRows.map((i) => i.match_id))];
  const inningsMap = new Map<string, string>();
  for (const batch of chunks(allUuids, 300)) {
    const { data, error } = await admin.from("innings").select("id, match_id, innings_no").in("match_id", batch);
    if (error) throw new Error(`innings resolve: ${error.message}`);
    for (const i of data ?? []) inningsMap.set(`${i.match_id}:${i.innings_no}`, i.id);
  }
  const unresolvedInnings = inningsRows.filter((i) => !inningsMap.has(`${i.match_id}:${i.innings_no}`));
  if (unresolvedInnings.length > 0) {
    throw new Error(`Rows save nahi hui — innings resolve nahi hua (match ${unresolvedInnings[0].match_uuid} innings ${unresolvedInnings[0].innings_no})`);
  }

  const records = rows.flatMap((b) => {
    const uuid = matchMap.get(b.match_id);
    const inningsId = uuid && inningsMap.get(`${uuid}:${b.innings_no}`);
    if (!uuid || !inningsId) return [];
    return [{
      innings_id: inningsId,
      match_id: uuid,
      over: b.over,
      ball: b.ball,
      batter: b.batter,
      bowler: b.bowler,
      non_striker: b.non_striker,
      runs_batter: b.runs_batter,
      runs_extra: b.runs_extra,
      runs_total: b.runs_total,
      extras_type: b.extras_type,
      is_wicket: b.is_wicket,
      wicket_type: b.wicket_type,
      player_out: b.player_out,
      fielder: b.fielder,
    }];
  });

  let committed = 0;
  for (const batch of chunks(records, DB_BATCH)) {
    const { data, error } = await admin
      .from("ball_by_balls")
      .upsert(batch, { onConflict: "match_id,innings_id,over,ball", ignoreDuplicates: true })
      .select("id");
    if (error) throw new Error(`balls upsert: ${error.message}`);
    committed += data?.length ?? 0;
  }
  const inningsToRefresh = [...new Set(records.map((r) => r.innings_id))];
  for (const batch of chunks(inningsToRefresh, 100)) {
    const { error } = await admin.rpc("refresh_innings_totals", { p_innings_ids: batch });
    if (error) throw new Error(`refresh totals: ${error.message}`);
  }
  return committed;
}

// ─── Main handler ───────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });

  if (!(await verifyUser(req))) {
    return json({ error: "Authentication required" }, 401);
  }

  const url = new URL(req.url);
  const file = url.searchParams.get("file") ?? "";
  const offset = Math.max(0, Number.parseInt(url.searchParams.get("offset") ?? "0", 10) || 0);

  if (!ALLOWED_FILES.has(file)) return json({ error: "Unknown dataset file" }, 400);

  const started = Date.now();
  try {
    const admin = createClient(
      Deno.env.get("SUPABASE_URL") as string,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") as string,
      { auth: { persistSession: false, autoRefreshToken: false } }
    );

    const { body, status } = await fetchChunk(file, offset);
    if (!body) {
      // 416 = offset at/past EOF → this cursor is finished
      if (status === 416) return json({ nextOffset: offset, done: true, rowsRead: 0, rowsSkipped: 0, matchesCommitted: 0, ballsCommitted: 0 });
      return json({ error: `Hugging Face returned ${status}` }, 502);
    }

    const headers = await getHeaders(file);

    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8");
    const encoder = new TextEncoder();

    let buffer = "";
    let bytesRead = 0;
    let processedBytes = 0; // bytes of complete lines processed (within this call)
    let rowsRead = 0;

    const matchBatch: MatchRow[] = [];
    const ballBatch: BallRow[] = [];
    let matchesCommitted = 0;
    let ballsCommitted = 0;
    let rowsSkipped = 0;

    const flushMatches = async () => {
      if (matchBatch.length === 0) return;
      for (const batch of chunks(matchBatch, DB_BATCH)) {
        const { error } = await admin.from("matches").upsert(batch, { onConflict: "match_id", ignoreDuplicates: false });
        if (error) throw new Error(`match upsert: ${error.message}`);
        matchesCommitted += batch.length;
      }
      matchBatch.length = 0;
    };

    const flushBalls = async () => {
      if (ballBatch.length === 0) return;
      ballsCommitted += await insertBalls(admin, ballBatch);
      ballBatch.length = 0;
    };

    const handleRow = async (row: Row) => {
      rowsRead++;
      if (isMatchInfoRow(row)) {
        const mapped = hfMatchRow(row);
        if (mapped) {
          matchBatch.push(mapped);
          if (matchBatch.length >= DB_BATCH) await flushMatches();
        } else {
          rowsSkipped++;
        }
        return;
      }
      const mapped = hfBallRow(row);
      if (mapped) {
        ballBatch.push(mapped);
        if (ballBatch.length >= DB_BATCH) await flushBalls();
      } else {
        rowsSkipped++;
      }
    };

    const handleLine = async (line: string) => {
      if (line.trim().length === 0) return;
      const values = parseCsvLine(line);
      const row: Row = {};
      for (let j = 0; j < headers.length; j++) row[headers[j]] = values[j] ?? "";
      await handleRow(row);
    };

    let done = false;
    let skipHeader = offset === 0;
    while (true) {
      const { done: streamDone, value } = await reader.read();
      if (value) {
        bytesRead += value.length;
        buffer += decoder.decode(value, { stream: true });
      }
      const lastNewline = buffer.lastIndexOf("\n");
      if (lastNewline !== -1) {
        const completePart = buffer.slice(0, lastNewline + 1);
        processedBytes += encoder.encode(completePart).length;
        buffer = buffer.slice(lastNewline + 1);
        for (const rawLine of completePart.split("\n")) {
          if (skipHeader) {
            skipHeader = false;
            continue;
          }
          await handleLine(rawLine.replace(/\r$/, ""));
        }
      }
      if (streamDone) { done = true; break; }
      if (bytesRead >= BYTE_BUDGET || Date.now() - started > TIME_BUDGET_MS) break;
    }

    if (done && buffer.trim().length > 0) {
      await handleLine(buffer.replace(/\r$/, ""));
      processedBytes += encoder.encode(buffer).length;
      buffer = "";
    }

    await flushMatches();
    await flushBalls();

    return json({
      nextOffset: offset + processedBytes,
      done,
      rowsRead,
      rowsSkipped,
      matchesCommitted,
      ballsCommitted,
      elapsedMs: Date.now() - started,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("hf-backfill failed", err);
    return json({ error: message }, 500);
  }
});

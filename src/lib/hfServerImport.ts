import { supabase } from "./supabase";

// Drives the hf-backfill edge function cursor-by-cursor. The server downloads
// the HF CSV in bounded chunks and upserts rows itself, so the browser never
// streams a 50-800MB file (which is what made large imports stall).
export interface ServerBackfillProgress {
  rows: number;
  matches: number;
  balls: number;
  done: boolean;
}

const MAX_CHUNKS = 5000;
const CHUNK_RETRIES = 5;

interface ServerBackfillChunk {
  nextOffset?: number;
  done?: boolean;
  rowsRead?: number;
  rowsSkipped?: number;
  matchesCommitted?: number;
  ballsCommitted?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function runServerBackfill(
  file: string,
  onProgress?: (p: ServerBackfillProgress) => void,
): Promise<ServerBackfillProgress> {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  if (!token) throw new Error("Authentication required. Please sign in to import data.");

  const totals = { rows: 0, matches: 0, balls: 0, done: false };
  let offset = 0;

  for (let i = 0; i < MAX_CHUNKS; i++) {
    const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/hf-backfill?file=${encodeURIComponent(file)}&offset=${offset}`;

    // Ek chunk fail hona pura import cancel nahi karta — cursor wahi rehta hai
    // aur server dedupe karta hai, isliye retry bilkul safe hai.
    let data: ServerBackfillChunk | null = null;
    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= CHUNK_RETRIES; attempt++) {
      if (attempt > 0) await sleep(1000 * 2 ** (attempt - 1));
      try {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        if (res.status >= 500 || res.status === 429) {
          lastError = new Error(`Import service returned ${res.status}`);
          continue;
        }
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || `Import service returned ${res.status}`);
        }
        const parsed = await res.json();
        if (!parsed || typeof parsed !== "object" || parsed.error) {
          throw new Error(String(parsed?.error ?? "Invalid response from import service"));
        }
        data = parsed as ServerBackfillChunk;
        break;
      } catch (err) {
        // TypeError "Failed to fetch" (network flap) ya JSON parse — dono retry-able.
        if (err instanceof Error && err.message.startsWith("Import service returned 4")) throw err;
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }
    if (!data) {
      throw lastError ?? new Error("Import chunk failed after retries");
    }
    totals.rows += Number(data.rowsRead ?? 0);
    totals.matches += Number(data.matchesCommitted ?? 0);
    totals.balls += Number(data.ballsCommitted ?? 0);
    totals.done = Boolean(data.done);
    // Fail-stop: koi row bina save hue skip hui to aage processing nahi —
    // error dikhao, user dobara click karega to wahi cursor se hoga.
    const skipped = Number(data.rowsSkipped ?? 0);
    if (skipped > 0) {
      throw new Error(
        `${skipped} rows save nahi hui (invalid/blank data). Import wahi ruka hai — ` +
        `dobara click karne par isi jagah se retry hoga. Agar baar-baar aaye to mujhe bataiye.`
      );
    }
    onProgress?.({ ...totals });

    const nextOffset = Number(data.nextOffset ?? offset);
    if (totals.done) return { ...totals, done: true };
    if (nextOffset <= offset) throw new Error("Import stalled — cursor did not advance. Dobara try karein.");
    offset = nextOffset;
  }
  throw new Error("Import loop limit reached — file bahut badi lag rahi hai. Dobara try karein.");
}

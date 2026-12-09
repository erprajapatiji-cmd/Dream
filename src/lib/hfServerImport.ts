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
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `Import service returned ${res.status}`);
    }
    const data = await res.json();
    if (!data || typeof data !== "object" || data.error) {
      throw new Error(String(data?.error ?? "Invalid response from import service"));
    }
    totals.rows += Number(data.rowsRead ?? 0);
    totals.matches += Number(data.matchesCommitted ?? 0);
    totals.balls += Number(data.ballsCommitted ?? 0);
    totals.done = Boolean(data.done);
    onProgress?.({ ...totals });

    const nextOffset = Number(data.nextOffset ?? offset);
    if (totals.done) return { ...totals, done: true };
    if (nextOffset <= offset) throw new Error("Import stalled — cursor did not advance. Dobara try karein.");
    offset = nextOffset;
  }
  throw new Error("Import loop limit reached — file bahut badi lag rahi hai. Dobara try karein.");
}

import { supabase } from "./supabase";
import type { BowlerAttribute } from "./types";

export async function listBowlerAttributes(): Promise<BowlerAttribute[]> {
  const { data, error } = await supabase
    .from("bowler_attributes")
    .select("id, name, bowl_type, bowl_arm, updated_at")
    .order("name", { ascending: true });
  if (error) throw error;
  return (data ?? []) as BowlerAttribute[];
}

export async function saveBowlerAttribute(name: string, bowlType: string, bowlArm: string): Promise<void> {
  const { error } = await supabase
    .from("bowler_attributes")
    .upsert({ name, bowl_type: bowlType, bowl_arm: bowlArm }, { onConflict: "name_lower" });
  if (error) throw error;
}

export async function deleteBowlerAttribute(id: string): Promise<void> {
  const { error } = await supabase.from("bowler_attributes").delete().eq("id", id);
  if (error) throw error;
}

export async function fetchUntaggedBowlers(limit = 500): Promise<string[]> {
  const { data, error } = await supabase.rpc("untagged_bowler_names", { p_limit: limit });
  if (error) throw error;
  return ((data ?? []) as { bowler: string }[]).map((r) => r.bowler);
}

export async function fetchBowlerBallCounts(names: string[]): Promise<Record<string, number>> {
  if (names.length === 0) return {};
  const { data, error } = await supabase.rpc("bowler_ball_counts", { p_names: names });
  if (error) throw error;
  const counts: Record<string, number> = {};
  for (const row of (data ?? []) as { bowler: string; balls: number }[]) {
    counts[row.bowler] = row.balls;
  }
  return counts;
}

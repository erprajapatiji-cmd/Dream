/*
# Create bowler_attributes table and matchup_stats function

1. New Tables
- `bowler_attributes`
  - `id` (uuid, primary key)
  - `name` (text, unique, not null) — bowler name matching ball_by_balls.bowler
  - `name_lower` (text, unique, not null) — lowercased name for case-insensitive joins
  - `bowl_type` (text, not null) — 'pace' or 'spin', default 'unknown'
  - `bowl_arm` (text, not null) — 'left' or 'right', default 'unknown'
  - `created_at` (timestamptz)
  - `updated_at` (timestamptz)

2. New Indexes
- Unique index on `name_lower` for fast case-insensitive joins
- Index on `bowl_type` and `bowl_arm` for filter queries

3. New Functions
- `player_matchup_stats(p_name text, p_vs_bowl_type text, p_vs_bowl_arm text, p_match_id text, p_format text, p_season text, p_team text, p_date_from date, p_date_to date)`
  - Aggregates batting stats (runs, balls, outs, six_count, average, strike_rate) for a batter
  - Filters by bowler type (pace/spin) and bowler arm (left/right) via JOIN to bowler_attributes
  - Also applies existing filters (match_id, format, season, team, date range)
  - Returns a JSON-like row with batting stats

4. Security
- Enable RLS on bowler_attributes
- Grant SELECT to anon, authenticated (data is public reference data)
- Grant CRUD to authenticated (so the owner can manage bowler attributes)
- service_role grant for edge function access
- Revoke EXECUTE on player_matchup_stats from PUBLIC, anon; grant to anon, authenticated (public RPC)

5. Important Notes
- bowler_attributes.name must match ball_by_balls.bowler text exactly (case-insensitive via name_lower)
- The player_matchup_stats function uses a LEFT JOIN so balls with unknown bowlers are excluded when filtering by type/arm
- When p_vs_bowl_type or p_vs_bowl_arm is NULL, no filter is applied for that dimension
- The function returns batting-only stats (not bowling) since matchup splits are about batting vs bowling type
*/

CREATE TABLE IF NOT EXISTS bowler_attributes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  name_lower text GENERATED ALWAYS AS (lower(name)) STORED,
  bowl_type text NOT NULL DEFAULT 'unknown' CHECK (bowl_type IN ('pace', 'spin', 'unknown')),
  bowl_arm text NOT NULL DEFAULT 'unknown' CHECK (bowl_arm IN ('left', 'right', 'unknown')),
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  UNIQUE(name_lower)
);

CREATE INDEX IF NOT EXISTS idx_bowler_attributes_bowl_type ON bowler_attributes(bowl_type);
CREATE INDEX IF NOT EXISTS idx_bowler_attributes_bowl_arm ON bowler_attributes(bowl_arm);

ALTER TABLE bowler_attributes ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON bowler_attributes TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON bowler_attributes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON bowler_attributes TO service_role;

DROP POLICY IF EXISTS "anon_select_bowler_attributes" ON bowler_attributes;
CREATE POLICY "anon_select_bowler_attributes"
ON bowler_attributes FOR SELECT
TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "auth_insert_bowler_attributes" ON bowler_attributes;
CREATE POLICY "auth_insert_bowler_attributes"
ON bowler_attributes FOR INSERT
TO authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "auth_update_bowler_attributes" ON bowler_attributes;
CREATE POLICY "auth_update_bowler_attributes"
ON bowler_attributes FOR UPDATE
TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "auth_delete_bowler_attributes" ON bowler_attributes;
CREATE POLICY "auth_delete_bowler_attributes"
ON bowler_attributes FOR DELETE
TO authenticated USING (true);

-- Function: player_matchup_stats
-- Aggregates batting stats for a player against specific bowler types/arms.
-- Uses a JOIN between ball_by_balls and bowler_attributes on lower(bowler) = name_lower.
DROP FUNCTION IF EXISTS player_matchup_stats(
  p_name text, p_vs_bowl_type text, p_vs_bowl_arm text,
  p_match_id text, p_format text, p_season text, p_team text,
  p_date_from date, p_date_to date
);

CREATE OR REPLACE FUNCTION player_matchup_stats(
  p_name text,
  p_vs_bowl_type text DEFAULT NULL,
  p_vs_bowl_arm text DEFAULT NULL,
  p_match_id text DEFAULT NULL,
  p_format text DEFAULT NULL,
  p_season text DEFAULT NULL,
  p_team text DEFAULT NULL,
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL
)
RETURNS TABLE(
  player text,
  matches integer,
  runs integer,
  balls integer,
  outs integer,
  six_count integer,
  average numeric,
  strike_rate numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  RETURN QUERY
  SELECT
    p_name AS player,
    COUNT(DISTINCT b.match_id)::integer AS matches,
    COALESCE(SUM(CASE WHEN lower(b.batter) = lower(p_name) THEN b.runs_batter ELSE 0 END), 0)::integer AS runs,
    COUNT(*) FILTER (WHERE lower(b.batter) = lower(p_name))::integer AS balls,
    COUNT(*) FILTER (WHERE lower(b.player_out) = lower(p_name))::integer AS outs,
    COUNT(*) FILTER (WHERE lower(b.batter) = lower(p_name) AND b.runs_batter = 6)::integer AS six_count,
    CASE WHEN COUNT(*) FILTER (WHERE lower(b.player_out) = lower(p_name)) > 0
      THEN ROUND(SUM(CASE WHEN lower(b.batter) = lower(p_name) THEN b.runs_batter ELSE 0 END)::numeric /
        COUNT(*) FILTER (WHERE lower(b.player_out) = lower(p_name)), 2)
      ELSE NULL END AS average,
    CASE WHEN COUNT(*) FILTER (WHERE lower(b.batter) = lower(p_name)) > 0
      THEN ROUND(SUM(CASE WHEN lower(b.batter) = lower(p_name) THEN b.runs_batter ELSE 0 END)::numeric * 100 /
        COUNT(*) FILTER (WHERE lower(b.batter) = lower(p_name)), 2)
      ELSE NULL END AS strike_rate
  FROM ball_by_balls b
  JOIN matches m ON b.match_id = m.id
  LEFT JOIN bowler_attributes ba ON lower(b.bowler) = ba.name_lower
  WHERE lower(b.batter) = lower(p_name)
    -- Bowler type filter
    AND (p_vs_bowl_type IS NULL OR ba.bowl_type = p_vs_bowl_type)
    -- Bowler arm filter
    AND (p_vs_bowl_arm IS NULL OR ba.bowl_arm = p_vs_bowl_arm)
    -- Standard match filters
    AND (p_match_id IS NULL OR m.match_id = p_match_id)
    AND (p_format IS NULL OR m.match_format = p_format)
    AND (p_season IS NULL OR m.season = p_season)
    AND (
      p_team IS NULL OR
      m.team1 ILIKE '%' || p_team || '%' OR
      m.team2 ILIKE '%' || p_team || '%'
    )
    AND (p_date_from IS NULL OR m.date >= p_date_from)
    AND (p_date_to IS NULL OR m.date <= p_date_to);
END;
$$;

-- Revoke default EXECUTE from PUBLIC and anon, then grant to anon+authenticated
REVOKE EXECUTE ON FUNCTION player_matchup_stats(text, text, text, text, text, text, text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION player_matchup_stats(text, text, text, text, text, text, text, date, date) TO anon, authenticated;

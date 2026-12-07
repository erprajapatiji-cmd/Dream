/*
# Add bowler tagging helper functions

1. New Functions
- `untagged_bowler_names(p_limit integer, default 500)`
  - Returns the most frequently-bowled player names from `ball_by_balls`
    that have NO row in `bowler_attributes` (matched case-insensitively on `name_lower`).
  - Ordered by ball count descending so the most relevant bowlers surface first.
  - Used by the Bowler Tags page to suggest bowlers still needing pace/spin + arm tags.
- `bowler_ball_counts(p_names text[])`
  - Given a list of bowler names, returns each name with its total ball count
    from `ball_by_balls` (case-insensitive match on `lower(bowler)`).
  - Used to show "has delivered N balls" next to each tag in the UI.

2. Security
- Both functions are SECURITY DEFINER (they read `ball_by_balls` volume data directly).
- `REVOKE EXECUTE` from `PUBLIC` and `anon`; `GRANT EXECUTE` to `authenticated` only,
  since these support the admin-only Bowler Tags page.
- No table grants are changed; RLS on `bowler_attributes` and `ball_by_balls` is untouched.

3. Important Notes
- `untagged_bowler_names` excludes any name whose lowercase form already exists in
  `bowler_attributes.name_lower`, so the suggestion list stays relevant as tagging progresses.
- Both use `lower()` normalization consistent with the existing
  `player_matchup_stats` join on `lower(bowler) = name_lower`.
*/

CREATE OR REPLACE FUNCTION untagged_bowler_names(p_limit integer DEFAULT 500)
RETURNS TABLE (bowler text, balls integer)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.bowler, COUNT(*)::integer AS balls
  FROM ball_by_balls b
  WHERE b.bowler IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM bowler_attributes ba
      WHERE ba.name_lower = lower(b.bowler)
    )
  GROUP BY b.bowler
  ORDER BY COUNT(*) DESC
  LIMIT GREATEST(p_limit, 1);
$$;

CREATE OR REPLACE FUNCTION bowler_ball_counts(p_names text[])
RETURNS TABLE (bowler text, balls integer)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.bowler, COUNT(*)::integer AS balls
  FROM ball_by_balls b
  WHERE b.bowler IS NOT NULL
    AND lower(b.bowler) = ANY (SELECT lower(x) FROM unnest(p_names) AS x)
  GROUP BY b.bowler
  ORDER BY COUNT(*) DESC;
$$;

REVOKE EXECUTE ON FUNCTION untagged_bowler_names(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION untagged_bowler_names(integer) TO authenticated;

REVOKE EXECUTE ON FUNCTION bowler_ball_counts(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION bowler_ball_counts(text[]) TO authenticated;

# Project memory

## Product intent & audience

- Ball by Ball Data API Pipeline: ingests Kaggle cricket datasets and transmits ball-by-ball records via an authenticated API key.
- Framework: Vite + React.
- Audience: developers/data engineers consuming cricket ball-by-ball data; app includes a bulk file import/upload UI.

## Brand personality & voice

- Production-grade, not cookie-cutter. Beautiful, intentional design.
- User-facing copy uses Hindi/Hinglish when the user writes in Hindi, explaining technical steps clearly (e.g., problem → fix → next-step structure).

## Visual design & UX direction

- File/import flow: selection count, prominent bulk import button ("Import All N Files"), import progress with "File X of Y processed", current filename, and per-file row counter.
- Upload page: "Hugging Face se direct import" section with 7 dataset buttons (IPL, T20 Men/Women, ODI Men/Women, Test Men/Women), live progress ("X rows downloaded...") and result summary (matches/balls saved).
- Each dataset also has a blue **"Server se import"** button in a recommended section — positioned as more reliable than browser-side buttons.
- Matchup splits (vs pace/spin, vs left/right-arm) surface in UI; missing data shows a clear note instead of empty-looking filters.
- Bowler Tags page pattern: add form (name + Pace/Spin + Left/Right-arm selects), untagged bowlers suggested by ball count (one-click name fill), tagged list with search, arm filter, edit/delete actions. Entry point is a "Bowler Tags" card on Settings; wired into App.tsx navigation.
- Built with JSX + Tailwind; lucide-react icons; `@/` alias for `src/` imports.

## Decisions, constraints & rationale

- Kaggle datasets are the source; API key required to transmit records.
- HF direct sync: streaming CSV reader maps HF columns to cricsheet-compatible over/ball format; match details imported alongside balls. No CSV download; results go to Recent Uploads history. Cricsheet-sourced, daily refreshed.
- IPL dataset: 2007/08–2026, 1,243 matches, ~295,732 balls — complete already; no new dataset needed, just server-import once.
- Browser-side IPL (49MB) streaming bug: match details saved but ball rows truncated mid-file; no match was complete. Fixed via **server-side import**: server streams directly from HF to DB in small chunks, avoiding browser timeouts; recommended for all datasets.
- Re-clicking a dataset's import reconciles incomplete imports with automatic dedupe — no duplicate rows.
- Earlier stall (~500 matches) was per-match DB requests; fixed with batched/grouped inserts.
- Matchup splits were empty because `bowler_attributes` had no pace/spin/arm data (HF dataset lacks it). Resolved via manual bowler tags + two helper RPCs joining tags against `player_matchup_stats`. Tags are name-keyed (same name updates, no duplicates); frontend + RPC only, no schema change.
- Tagging ~50 top bowlers covers most matches; suggestions ranked by balls bowled.
- Large datasets (Test Men ~268MB) slow on first browser-side stream; browser cache avoids re-download; browser chunks ~500 rows.
- Verify changes with typecheck, test suite (~87 tests), production build, and a quick live check (authed endpoint should return 401 without auth, not 404) before responding.
- Avoid extra UI packages unless absolutely necessary or requested.

## Open questions & assumptions

- Where the API key is stored/used; how Kaggle data is obtained server-side.
- Server-import timeout/reliability for largest datasets (Test Men) in constrained environments.
- Bowler name matching between manual tags and `player_matchup_stats` (exact-name join) — dataset naming-variant mismatches unverified.
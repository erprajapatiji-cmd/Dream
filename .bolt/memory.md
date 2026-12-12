# Project memory

## Product intent & audience

- Ball by Ball Data API Pipeline: ingests Kaggle cricket datasets and transmits ball-by-ball records via an authenticated API key. Vite + React.
- Audience: developers/data engineers consuming cricket ball-by-ball data; app includes a bulk file import/upload UI.

## Brand personality & voice

- Production-grade, not cookie-cutter. Beautiful, intentional design.
- User-facing copy in Hindi/Hinglish when the user writes in Hindi, explaining problem → fix → next-step structure clearly.

## Visual design & UX direction

- File/import flow: selection count, prominent bulk import button ("Import All N Files"), import progress with "File X of Y processed", current filename, per-file row counter.
- Upload page: "Hugging Face se direct import" section with 7 dataset buttons (IPL, T20 Men/Women, ODI Men/Women, Test Men/Women), live progress ("X rows downloaded...") and result summary (matches/balls saved, skipped rows).
- Each dataset also has a blue **"Server se import"** button in a recommended section — positioned as more reliable than browser-side buttons.
- Matchup splits (vs pace/spin, vs left/right-arm) surface in UI; missing data shows a clear note instead of empty-looking filters.
- Bowler Tags page pattern: add form (name + Pace/Spin + Left/Right-arm selects), untagged bowlers suggested by ball count, tagged list with search, arm filter, edit/delete. Entry via "Bowler Tags" card on Settings; wired into App.tsx navigation.
- Built with JSX + Tailwind; lucide-react icons; `@/` alias for `src/` imports.

## Decisions, constraints & rationale

- Kaggle datasets are the source; API key required to transmit records.
- HF direct sync: streaming CSV reader maps HF columns to cricsheet-compatible over/ball format; match details imported alongside balls. No CSV download; results go to Recent Uploads history. Cricsheet-sourced, daily refreshed.
- IPL dataset: 2007/08–2026, 1,243 matches, ~295,732 balls — complete already; server-import once suffices.
- **Row error policy:** blank/invalid rows are counted and **skipped**, with import continuing (no fail-stop on data issues). Counters show processed rows, saved balls, and skipped invalid/blank rows separately. However, a **valid row that fails to save in DB** halts the import (no silent loss); network failures after chunk retry (5 attempts, 1s→16s backoff) block further processing. Re-click resumes from cursor; server dedupe keeps retries safe.
- Earlier stall (~500 matches) was per-match DB requests; fixed with batched/grouped inserts.
- Matchup splits were empty because `bowler_attributes` had no pace/spin/arm data (HF dataset lacks it). Resolved via manual bowler tags + two helper RPCs joining tags against `player_matchup_stats`. Tags are name-keyed; frontend + RPC only, no schema change.
- Re-clicking a dataset's import reconciles incomplete imports with automatic dedupe.
- Large datasets (Test Men ~268MB) slow on first browser-side stream; browser cache avoids re-download; browser chunks ~2MB (~500 rows). Server-side import preferred for all datasets.
- **"0 matches" in import result means match details already existed (dedupe), not a failure** — ball rows may still have been inserted. Some matches legitimately have no ball records in the source dataset; these remain permanently without balls (e.g. T20: 7,165 matches total, 1,400 without ball data after successful imports). Communicate this distinction to the user when they question missing ball data.
- Verify changes with typecheck, test suite (~87 tests), production build, and a quick live check (authed endpoint should return 401 without auth, not 404) before responding.
- Avoid extra UI packages unless absolutely necessary or requested.

## Open questions & assumptions

- Where the API key is stored/used; how Kaggle data is obtained server-side.
- Bowler name matching between manual tags and `player_matchup_stats` (exact-name join) — dataset naming-variant mismatches unverified.
- Whether skip-invalid behavior produces reasonable skip counts across datasets (no data-quality threshold defined).
- Source datasets appear to genuinely lack ball records for some matches (T20 Men: ~1,400 of 7,165) — not yet independently verified whether coverage gaps are in source data or an import mapping issue.
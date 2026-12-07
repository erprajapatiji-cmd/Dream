# Project memory

## Product intent & audience

- Ball by Ball Data API Pipeline: ingests Kaggle cricket datasets and transmits ball-by-ball records via an authenticated API key.
- Framework: Vite + React.
- Audience: developers/data engineers consuming cricket ball-by-ball data; app includes a bulk file import/upload UI.

## Brand personality & voice

- Production-grade, not cookie-cutter. Beautiful, intentional design.
- User-facing copy uses Hindi/Hinglish when the user writes in Hindi, explaining technical steps clearly.

## Visual design & UX direction

- File/import flow: selection count, prominent bulk import button ("Import All N Files"), import progress with "File X of Y processed", current filename, and per-file row counter.
- Upload page has a "Hugging Face se direct import" section: 7 dataset buttons (IPL, T20 Men/Women, ODI Men/Women, Test Men/Women) under supported-formats area, with live progress ("X rows downloaded...") and result summary (matches/balls saved).
- Matchup splits (vs pace/spin, vs left/right-arm) surface in UI; missing data shows a clear note instead of empty-looking filters.
- Bowler Tags page pattern: add form (name + Pace/Spin + Left/Right-arm selects), untagged bowlers suggested by ball count (one-click name fill), tagged list with search, arm filter, edit (pencil) and delete (dustbin) actions. Entry point is a "Bowler Tags" card on the Settings page; wired into App.tsx navigation.
- Built with JSX + Tailwind; lucide-react icons; `@/` alias for `src/` imports.

## Decisions, constraints & rationale

- Kaggle datasets are the source; API key required to transmit records.
- HF direct sync: streaming CSV reader maps HF columns to cricsheet-compatible over/ball format; match details (teams, venue, toss, result, umpires) imported alongside balls. No CSV download; results go to Recent Uploads history. Data is Cricsheet-sourced, daily refreshed.
- IPL dataset: 1,243 unique matches, 295,732 ball rows; only one IPL CSV exists (parquet is the same data compressed).
- Imports previously stalled ~500 matches due to per-match DB requests; fixed with batched/grouped inserts. Re-clicking IPL re-import reconciles incomplete imports.
- Matchup splits were previously unfilled because `bowler_attributes` was empty; HF dataset lacks pace/spin and arm info. Resolved via manual tagging: bowler tags stored (table + RLS already existed) plus two helper RPC functions that join tags against `player_matchup_stats`. Tags are name-keyed; saving the same name updates rather than duplicates. Tagging is pure frontend + RPC (no schema change needed).
- Tagging ~50 top bowlers covers most matches; suggestion list ranks by balls bowled (e.g. B Lee ~11,001 balls in test data).
- Large datasets (Test Men ~268MB) slow on first browser-side stream; IPL (~49MB) fastest; browser cache avoids re-download. Browser processes in chunks (~500); total shown equals what the browser actually delivered.
- Verify changes with typecheck, test suite (~87 tests), and production build before responding.
- Avoid extra UI packages unless absolutely necessary or requested.

## Open questions & assumptions

- Whether server-side processing or a backend exists for the API pipeline, or if this is frontend-only scaffolding.
- How Kaggle data is obtained and where the API key is stored/used.
- Whether other datasets (T20/ODI/Test) hit the old per-match request bottleneck or all use the batched flow.
- HF sync performance/timeout behavior for the largest datasets in constrained environments.
- Bowler name matching between manual tags and `player_matchup_stats` (exact-name join) — possible mismatches from dataset naming variants unverified.
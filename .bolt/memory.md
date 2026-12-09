# Project memory

## Product intent & audience

- Ball by Ball Data API Pipeline: ingests Kaggle cricket datasets and transmits ball-by-ball records via an authenticated API key. Vite + React.
- Audience: developers/data engineers consuming cricket ball-by-ball data; app includes a bulk file import/upload UI.

## Brand personality & voice

- Production-grade, not cookie-cutter. Beautiful, intentional design.
- User-facing copy in Hindi/Hinglish when the user writes in Hindi, explaining problem → fix → next-step structure clearly.

## Visual design & UX direction

- File/import flow: selection count, prominent bulk import button ("Import All N Files"), import progress with "File X of Y processed", current filename, per-file row counter.
- Upload page: "Hugging Face se direct import" section with 7 dataset buttons (IPL, T20 Men/Women, ODI Men/Women, Test Men/Women), live progress ("X rows downloaded...") and result summary (matches/balls saved).
- Each dataset also has a blue **"Server se import"** button in a recommended section — positioned as more reliable than browser-side buttons.
- Matchup splits (vs pace/spin, vs left/right-arm) surface in UI; missing data shows a clear note instead of empty-looking filters.
- Bowler Tags page pattern: add form (name + Pace/Spin + Left/Right-arm selects), untagged bowlers suggested by ball count, tagged list with search, arm filter, edit/delete. Entry via "Bowler Tags" card on Settings; wired into App.tsx navigation.
- Built with JSX + Tailwind; lucide-react icons; `@/` alias for `src/` imports.

## Decisions, constraints & rationale

- Kaggle datasets are the source; API key required to transmit records.
- HF direct sync: streaming CSV reader maps HF columns to cricsheet-compatible over/ball format; match details imported alongside balls. No CSV download; results go to Recent Uploads history. Cricsheet-sourced, daily refreshed.
- IPL dataset: 2007/08–2026, 1,243 matches, ~295,732 balls — complete already; server-import once suffices.
- **Server-import chunking + retry fix (latest):** browser streams in ~2MB chunks (~26+ requests for IPL); a single network hiccup or ~60s server timeout cancelled the whole import — balls saved aadhe but errors, and re-click reprocessed match info from scratch. Fixed with per-chunk retry (5 attempts, 1s→16s exponential backoff). Dedupe on server makes retries safe (no duplicate balls). "Complete" green message now only shows when file reaches end-of-rows; live balls-saved counter during import. User instructed: keep page open until green success, then DB verification (~295,732 balls).
- Earlier stall (~500 matches) was per-match DB requests; fixed with batched/grouped inserts.
- Matchup splits were empty because `bowler_attributes` had no pace/spin/arm data (HF dataset lacks it). Resolved via manual bowler tags + two helper RPCs joining tags against `player_matchup_stats`. Tags are name-keyed (same name updates, no duplicates); frontend + RPC only, no schema change. Tagging ~50 top bowlers covers most matches; suggestions ranked by balls bowled.
- Re-clicking a dataset's import reconciles incomplete imports with automatic dedupe.
- Large datasets (Test Men ~268MB) slow on first browser-side stream; browser cache avoids re-download; browser chunks ~500 rows. Server-side import preferred for all datasets.
- Verify changes with typecheck, test suite (~87 tests), production build, and a quick live check (authed endpoint should return 401 without auth, not 404) before responding.
- Avoid extra UI packages unless absolutely necessary or requested.

## Open questions & assumptions

- Where the API key is stored/used; how Kaggle data is obtained server-side.
- Server-import reliability for largest datasets (Test Men) under the new retry logic — pending user's IPL re-import result and DB verification.
- Bowler name matching between manual tags and `player_matchup_stats` (exact-name join) — dataset naming-variant mismatches unverified.
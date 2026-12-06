# Project memory

## Product intent & audience

- Ball by Ball Data API Pipeline: ingests Kaggle cricket datasets and transmits ball-by-ball records via an authenticated API key.
- Framework: Vite + React.
- Audience: developers/data engineers consuming cricket ball-by-ball data through an API; user-facing app includes a bulk file import/upload UI.

## Brand personality & voice

- Production-grade, not cookie-cutter. Beautiful, intentional design.
- User-facing copy uses Hindi/Hinglish when the user writes in Hindi, explaining technical steps clearly and simply.

## Visual design & UX direction

- File/import flow: selection count, prominent bulk import button ("Import All N Files"), and import progress.
- Progress UI should show "File X of Y processed", the current filename, and a separate per-file row counter — not just the current file's name.
- Upload page now has a "Hugging Face se direct import" section: 7 dataset buttons (IPL, T20 Men/Women, ODI Men/Women, Test Men/Women) placed under the supported-formats area, with live progress ("X rows downloaded...") and a result summary (matches/balls saved).
- Built with JSX + Tailwind; lucide-react icons; `@/` alias for `src/` imports.

## Decisions, constraints & rationale

- Kaggle datasets are the source; API key required to transmit records.
- HF direct sync: streaming CSV reader library maps HF columns to app's cricsheet-compatible over/ball format; match details (teams, venue, toss, result, umpires) imported alongside balls. No CSV download needed; results appear in Recent Uploads history. Data is Cricsheet-sourced, daily refreshed.
- Large datasets (Test Men ~268MB) are slow on first browser-side stream; IPL (~49MB) fastest; browser cache avoids re-download afterward.
- Browser processes files in chunks (observed ~500 per chunk); earlier UI showed only the current filename, causing users to think the total was 500. Fixed with explicit `File X of Y` counter reflecting the full queued total.
- If browser only delivers a subset of selected files, the total shown equals what the browser actually sent.
- Changes verified with typecheck, test suite (~86 tests), and production build before responding.
- Avoid extra UI packages unless absolutely necessary or requested.

## Open questions & assumptions

- Whether server-side processing or a backend exists for the API pipeline, or if this is frontend-only scaffolding.
- How Kaggle data is obtained (manual download/upload vs. automated fetch) and where the API key is stored/used.
- Data format/schema of ball-by-ball records (columns, match linkage) not yet defined.
- Why the browser sometimes delivers fewer files than selected (e.g., 500 of 2,300) — may relate to file-access permissions or chunking.
- HF sync performance/timeout behavior for the largest datasets (Test Men/Women) in constrained environments.
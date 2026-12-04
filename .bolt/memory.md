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
- Built with JSX + Tailwind; lucide-react icons; `@/` alias for `src/` imports.

## Decisions, constraints & rationale

- Kaggle datasets are the source; API key required to transmit records.
- Browser processes files in chunks (observed ~500 per chunk); the UI previously showed only the current filename, causing users to think the total was 500. Fixed by adding explicit `File X of Y` counter reflecting the full queued total.
- If browser only delivers a subset of selected files, the total shown equals what the browser actually sent.
- Changes verified with typecheck, test suite (~86 tests), and build before responding.
- Avoid extra UI packages unless absolutely necessary or requested.

## Open questions & assumptions

- Whether server-side processing or a backend exists for the API pipeline, or if this is frontend-only scaffolding.
- How Kaggle data is obtained (manual download/upload vs. automated fetch) and where the API key is stored/used.
- Data format/schema of ball-by-ball records (columns, match linkage) not yet defined.
- Why the browser sometimes delivers fewer files than selected (e.g., 500 of 2,300) — may relate to file-access permissions or chunking.
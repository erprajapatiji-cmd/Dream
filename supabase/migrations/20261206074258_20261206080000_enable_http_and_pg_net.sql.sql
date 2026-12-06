/*
# Enable http extension for outbound requests

1. Extensions
- Installs `http` (sync HTTP client inside Postgres) so data can be pushed to an HTTP endpoint from SQL.

2. Security
- No table or policy changes in this migration.
*/

CREATE EXTENSION IF NOT EXISTS http WITH SCHEMA extensions;

/*
# Enable dblink extension

1. Extensions
- Installs `dblink` so SQL inside this database can open connections to other Postgres databases.

2. Security
- No table or policy changes in this migration.
*/

CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;

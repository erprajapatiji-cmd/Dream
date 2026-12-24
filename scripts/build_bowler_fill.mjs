import { readFile, writeFile } from "node:fs/promises";
import { parse } from "csv-parse/sync";

const csvText = await readFile("scripts/hf/players-data-updated.csv", "utf8");
const playerRows = parse(csvText, { columns: true, skip_empty_lines: true, trim: true });

function mapBowlStyle(style) {
  if (!style) return null;
  const s = String(style).trim();
  if (!s || s === "NULL") return null;
  const arm = /left arm/i.test(s) ? "left" : /right arm/i.test(s) ? "right" : null;
  const isPace = /\b(fast|medium)\b/i.test(s) && !/wrist spin/i.test(s);
  const isSpin = /(orthodox|offbreak|legbreak|googly|chinaman|wrist spin|slow)/i.test(s);
  let type = null;
  if (isPace && !isSpin) type = "pace";
  else if (isSpin) type = "spin";
  else if (/bowler/i.test(s)) type = "unknown";
  if (!type) return null;
  return { bowl_type: type, bowl_arm: arm ?? "unknown" };
}

// Multi-style rows ("Right arm Medium, Right arm Offbreak") -> spin wins if any part is spin.
function mapBowlStyleAll(style) {
  if (!style) return null;
  const parts = String(style).split(",").map((p) => p.trim()).filter(Boolean);
  const mapped = parts.map(mapBowlStyle).filter(Boolean);
  if (mapped.length === 0) return null;
  return mapped.find((m) => m.bowl_type === "spin") ?? mapped[0];
}

const out = [];
for (const p of playerRows) {
  const name = (p.player_name ?? "").trim();
  if (!name) continue;
  const m = mapBowlStyleAll(p.bowl_style);
  if (m) out.push({ name, ...m, source_style: p.bowl_style });
}

console.log("CSV rows with parsable bowl_style:", out.length);
await writeFile("scripts/bowler_fill.json", JSON.stringify(out, null, 2));

const sqlValues = out
  .map((r) => `('${r.name.replace(/'/g, "''")}','${r.bowl_type}','${r.bowl_arm}')`)
  .join(",\n");
const sql = `INSERT INTO bowler_attributes (name, bowl_type, bowl_arm)
SELECT v.name, v.bowl_type, v.bowl_arm
FROM (VALUES
${sqlValues}
) AS v(name, bowl_type, bowl_arm)
WHERE EXISTS (
  SELECT 1 FROM ball_by_balls b WHERE lower(b.bowler) = lower(v.name)
)
ON CONFLICT (name_lower) DO NOTHING;`;
await writeFile("scripts/bowler_fill.sql", sql);
console.log("SQL written:", out.length, "candidate rows");

import { readFile, writeFile } from "node:fs/promises";
import { parquetReadObjects } from "hyparquet";
import { compressors } from "hyparquet-compressors";

const buf = await readFile("scripts/hf/people.parquet");
const view = new Uint8Array(buf);
const file = {
  byteLength: view.byteLength,
  slice: (start, end) => Promise.resolve(view.slice(start, end).buffer),
};
const rows = await parquetReadObjects({ file, compressors });
console.log("total rows:", rows.length);
console.log("columns:", Object.keys(rows[0] ?? {}));
console.log(JSON.stringify(rows.slice(0, 5), null, 2));
await writeFile("scripts/people_rows.json", JSON.stringify(rows));

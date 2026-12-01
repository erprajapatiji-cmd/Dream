import { describe, it, expect } from "vitest";
import { parseCricsheetCsv, parseCricsheetInfo } from "@/lib/cricsheetCsv";
import { classifyAndPair } from "@/lib/filePairing";
import { readFileSync } from "fs";

// Regression tests against a REAL Cricsheet CSV file (all_csv.zip from cricsheet.org).
// This reproduces the user's failed import.

const SAMPLE = "/tmp/all_csv/1478411.csv";
const available = (() => {
  try {
    readFileSync(SAMPLE);
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!available)("real cricsheet CSV (1478411)", () => {
  it("parses match info and deliveries", () => {
    const text = readFileSync(SAMPLE, "utf-8");
    const parsed = parseCricsheetCsv(text, "1478411");

    // Match row should have teams, format, date, venue
    expect(parsed.matchRow.team1).toBe("Portugal");
    expect(parsed.matchRow.team2).toBe("Norway");
    expect(parsed.matchRow.season).toBe("2025");
    expect(parsed.matchRow.date).toBe("2025-04-07");
    expect(parsed.matchRow.match_type).toBe("T20");
    expect(parsed.matchRow.venue).toBe("Santarem Cricket Ground");
    expect(parsed.matchRow.toss_winner).toBe("Portugal");
    expect(parsed.matchRow.result).toBe("Portugal");
    expect(parsed.matchRow.result_margin).toBe("16 runs");

    // Deliveries should exist
    expect(parsed.deliveries.length).toBeGreaterThan(0);
    const first = parsed.deliveries[0];
    expect(first.batter).toBe("SV Collyer");
    expect(first.bowler).toBe("Alina Aslam");
    expect(first.match_id).toBe("1478411");
  });

  it("parseCricsheetInfo extracts all info rows", () => {
    const text = readFileSync(SAMPLE, "utf-8");
    const info = parseCricsheetInfo(text, "1478411");
    expect(info.team1).toBe("Portugal");
    expect(info.team2).toBe("Norway");
  });

  it("classifyAndPair recognizes real cricsheet combined file", async () => {
    // Build a File object like the browser upload would
    const buffer = readFileSync(SAMPLE);
    const file = new File([buffer], "1478411.csv", { type: "text/csv" });
    const result = await classifyAndPair([file]);
    expect(result.combined).toHaveLength(1);
    expect(result.unknownFiles).toHaveLength(0);
  });
});

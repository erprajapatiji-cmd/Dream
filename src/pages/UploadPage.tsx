import { useState, useRef, useCallback, useEffect } from "react";
import { Upload, CheckCircle, AlertCircle, Loader2, ArrowLeft, Database, FilePlus2, FolderOpen, Info, AlertTriangle, History, Download, RotateCcw, ListFilter, CloudDownload, Server } from "lucide-react";
import { parseCSVStream, parseCSV, normalizeHeader } from "@/lib/csv";
import { importMatchesBatch, importBallsBatch } from "@/lib/csvImport";
import { HF_DATASETS, HF_MATCH_INFO_FILE, streamHfCsv } from "@/lib/hfSync";
import { runServerBackfill } from "@/lib/hfServerImport";
import { parseCricsheetJson, type ParsedCricsheetMatch } from "@/lib/cricsheetJson";
import { parseCricsheetCsv, parseCricsheetInfo } from "@/lib/cricsheetCsv";
import { classifyAndPair, emptyImportSummary, type PairingResult } from "@/lib/filePairing";
import {
  setUploadImporting,
  setUploadProgress,
  setUploadResult,
  setUploadError,
  resetUpload,
  useUploadProgress,
} from "@/lib/uploadProgress";
import { getUploadHistory, recordImportResult, clearUploadHistory, type UploadHistoryEntry } from "@/lib/uploadHistory";

interface UploadPageProps {
  onNavigate: (page: string, params?: Record<string, string>) => void;
}

const MAX_FILES_PER_SELECTION = 25000;
const isMobile = typeof window !== "undefined" && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

interface ProgressState {
  phase: string;
  total: number;
  current: number;
  committedRows: number;
  fileCurrent?: number;
  fileTotal?: number;
  fileName?: string;
  batchSize?: number;
  rowsSent?: number;
  retries?: number;
}

export default function UploadPage({ onNavigate }: UploadPageProps) {
  const seenFilesRef = useRef<Set<string>>(new Set());
  const [importedFileCount, setImportedFileCount] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const { importing, progress, result, error } = useUploadProgress();
  const [history, setHistory] = useState<UploadHistoryEntry[]>(() => getUploadHistory());
  const [failedFilesForRetry, setFailedFilesForRetry] = useState<File[]>([]);
  const [showFailedFiles, setShowFailedFiles] = useState(false);
  const [hfSyncing, setHfSyncing] = useState<string | null>(null);
  const [hfProgress, setHfProgress] = useState<{ rows: number; done: boolean; error?: string } | null>(null);
  const [hfServerSyncing, setHfServerSyncing] = useState<string | null>(null);
  const [hfServerProgress, setHfServerProgress] = useState<{ rows: number; matches: number; balls: number; skipped: number; done: boolean; error?: string } | null>(null);

  const refreshHistory = useCallback(() => {
    setHistory(getUploadHistory());
  }, []);

  const importingRef = useRef(importing);
  useEffect(() => {
    importingRef.current = importing;
  }, [importing]);

  useEffect(() => {
    return () => {
      if (!importingRef.current) resetUpload();
    };
  }, []);

  const setProgress = useCallback((state: ProgressState) => {
    setUploadProgress({
      total: state.total,
      current: state.current,
      phase: state.phase,
      committedRows: state.committedRows,
      fileCurrent: state.fileCurrent,
      fileTotal: state.fileTotal,
      fileName: state.fileName,
      batchSize: state.batchSize,
      rowsSent: state.rowsSent,
      retries: state.retries,
    });
  }, []);

  const streamImport = useCallback(async (f: File, matchId: string, basePhase: string, fileProgress?: { current: number; total: number }): Promise<{ matches: number; innings: number; balls: number }> => {
    let totalRows = Math.max(1, Math.floor(f.size / 80));
    let processed = 0;
    let committedRows = 0;
    let matchesCount = 0;
    let inningsCount = 0;
    let ballsCount = 0;
    let determinedTotal = false;
    let useRowMatchId = false;

    setProgress({ total: totalRows, current: 0, phase: `${basePhase} — reading ${f.name}...`, committedRows: 0, fileCurrent: fileProgress?.current, fileTotal: fileProgress?.total, fileName: f.name });

    for await (const batch of parseCSVStream(f)) {
      if (batch.rows.length === 0 && batch.headers.length === 0) continue;

      if (!determinedTotal && batch.rows.length > 0) {
        const approxRowsPerByte = batch.rows.length / Math.min(f.size, 1024 * 1024);
        totalRows = Math.max(batch.rows.length, Math.floor(f.size * approxRowsPerByte));
        determinedTotal = true;
        // Check if rows have their own match_id column with varying values (multi-match CSV)
        const hasMatchIdCol = batch.headers.some((h) => normalizeHeader(h) === "matchid" || normalizeHeader(h) === "id");
        if (hasMatchIdCol) {
          const distinctIds = new Set(batch.rows.slice(0, 100).map((r) => r[batch.headers.find((h) => normalizeHeader(h) === "matchid" || normalizeHeader(h) === "id") ?? "match_id"]));
          useRowMatchId = distinctIds.size > 1;
        }
      }

      const res = await importBallsBatch(batch.rows, (c) => {
        setProgress({ total: totalRows, current: processed + batch.rows.length, phase: `${basePhase} — saving rows from ${f.name}...`, committedRows: committedRows + c, fileCurrent: fileProgress?.current, fileTotal: fileProgress?.total, fileName: f.name });
      }, useRowMatchId ? undefined : matchId);
      // Update with batch metrics after each batch completes
      processed += batch.rows.length;
      matchesCount += res.matches;
      inningsCount += res.innings;
      ballsCount += res.balls;
      committedRows += res.committed;

      setProgress({ total: totalRows, current: processed, phase: `${basePhase} — saving rows from ${f.name}...`, committedRows, fileCurrent: fileProgress?.current, fileTotal: fileProgress?.total, fileName: f.name });
    }

    return { matches: matchesCount, innings: inningsCount, balls: ballsCount };
  }, [setProgress]);

  const importCricsheetMatch = useCallback(async (fileName: string, parsed: ParsedCricsheetMatch, matchId: string, fileProgress?: { current: number; total: number }): Promise<{ matches: number; innings: number; balls: number }> => {
    if (parsed.deliveries.length === 0) return { matches: 0, innings: 0, balls: 0 };
    setProgress({ total: parsed.deliveries.length, current: 0, phase: `Saving match details from ${fileName}...`, committedRows: 0, fileCurrent: fileProgress?.current, fileTotal: fileProgress?.total, fileName });
    const matches = await importMatchesBatch([parsed.matchRow]);

    const res = await importBallsBatch(parsed.deliveries, (c) => {
      setProgress({ total: parsed.deliveries.length, current: c, phase: `Saving ball-by-ball rows from ${fileName}...`, committedRows: c, fileCurrent: fileProgress?.current, fileTotal: fileProgress?.total, fileName });
    }, matchId);

    return { matches, innings: res.innings, balls: res.balls };
  }, [setProgress]);

  const importInfoFile = useCallback(async (file: File, matchId: string): Promise<number> => {
    const text = await file.text();
    const matchRow = parseCricsheetInfo(text, matchId);
    if (!matchRow.team1 && !matchRow.team2) return 0;
    const committed = await importMatchesBatch([matchRow]);
    return committed;
  }, []);

  const importSummaryFile = useCallback(async (file: File): Promise<number> => {
    const text = await file.text();
    const { headers, rows } = parseCSV(text);
    if (rows.length === 0) return 0;
    const hasMatchId = headers.some((h) => normalizeHeader(h) === "matchid" || normalizeHeader(h) === "id");
    if (!hasMatchId) return 0;
    return importMatchesBatch(rows);
  }, []);

  const importFiles = useCallback(async (selectedFiles: File[]) => {
    setUploadError(null);
    setUploadResult(null);
    setUploadImporting(true);
    setFailedFilesForRetry([]);
    setShowFailedFiles(false);

    const summary = emptyImportSummary();
    const warnings: string[] = [];
    const failedMessages: string[] = [];
    const retryFiles: File[] = [];
    const rememberFailedFiles = (...files: Array<File | undefined>) => {
      for (const file of files) {
        if (!file) continue;
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        if (!retryFiles.some((item) => `${item.name}:${item.size}:${item.lastModified}` === key)) {
          retryFiles.push(file);
        }
      }
    };

    try {
      // Phase 1: Classify and pair all files
      setProgress({ total: selectedFiles.length, current: 0, phase: `Classifying ${selectedFiles.length.toLocaleString()} files...`, committedRows: 0 });
      const pairing: PairingResult = await classifyAndPair(selectedFiles);

      summary.pairedGroups = pairing.pairs.filter((p) => p.info && p.balls).length;
      summary.combinedFiles = pairing.combined.length;
      summary.infoOnlyFiles = pairing.infoOnly.length;
      summary.ballOnlyFiles = pairing.ballOnly.length;
      summary.summaryFiles = pairing.summaryFiles.length;
      summary.jsonFiles = pairing.jsonFiles.length;

      // Unsupported files the app could not classify — always tell the user
      if (pairing.unknownFiles.length > 0) {
        const names = pairing.unknownFiles.slice(0, 5).map((f) => f.name).join(", ");
        const more = pairing.unknownFiles.length > 5 ? ` aur ${pairing.unknownFiles.length - 5} aur` : "";
        warnings.push(`${pairing.unknownFiles.length} file support nahi hui (format samajh nahi aaya): ${names}${more}. Sirf Cricsheet CSV/JSON, paired info+balls files, ya summary CSV (match_id column ke saath) import hoti hain.`);
      }

      // Generate warnings for info-only and ball-only files
      for (const { file, matchId } of pairing.infoOnly) {
        warnings.push(`${file.name} mila, lekin ${matchId}.csv ball-by-ball file nahi mili.`);
      }
      for (const { file, matchId } of pairing.ballOnly) {
        warnings.push(`${file.name} import ho gaya, lekin ${matchId}_info.csv match information file nahi mili.`);
      }

      const totalUnits =
        pairing.pairs.length +
        pairing.combined.length +
        pairing.jsonFiles.length +
        pairing.infoOnly.length;
      let completedUnits = 0;

      const tickProgress = (phase: string, committed: number) => {
        setProgress({ total: totalUnits, current: completedUnits, phase, committedRows: committed, fileCurrent: completedUnits, fileTotal: totalUnits });
      };

      // Phase 2: Process paired groups sequentially (CONCURRENCY=1 to avoid parallel large requests)
      const processPair = async (group: { matchId: string; info?: File; balls?: File; summary?: File; combined?: File; json?: File }) => {
        const fileProgress = { current: completedUnits + 1, total: totalUnits };
        setProgress({ total: totalUnits, current: completedUnits, phase: `Preparing file ${fileProgress.current}/${fileProgress.total}...`, committedRows: summary.importedBalls, fileCurrent: fileProgress.current, fileTotal: fileProgress.total, fileName: group.balls?.name ?? group.info?.name ?? group.summary?.name });
        try {
          if (group.info) {
            await importInfoFile(group.info, group.matchId);
            summary.importedMatches += 1;
          }
          if (group.balls) {
            if (group.info) {
              // Paired: parse info, upsert match, then stream balls
              const infoText = await group.info.text();
              const matchRow = parseCricsheetInfo(infoText, group.matchId);
              if (matchRow.team1 || matchRow.team2) {
                await importMatchesBatch([matchRow]);
              }
            }
            // Check if it's a cricsheet-format ball file (header starts with "version" or "ball")
            const headers = await readCSVHeadersSafe(group.balls);
            if (normalizeHeader(headers[0]) === "ball") {
              // Cricsheet separate ball file — parse and import as cricsheet match
              const parsed = parseCricsheetCsv(await group.balls.text(), group.matchId);
              const counts = await importCricsheetMatch(group.balls.name, parsed, group.matchId, fileProgress);
              summary.importedInnings += counts.innings;
              summary.importedBalls += counts.balls;
              if (counts.matches > 0) summary.importedMatches += counts.matches;
            } else {
              // Tabular ball file — stream import
              const counts = await streamImport(group.balls, group.matchId, `Paired import ${group.matchId}`, fileProgress);
              summary.importedMatches += counts.matches;
              summary.importedInnings += counts.innings;
              summary.importedBalls += counts.balls;
            }
          }
          if (group.summary && !group.info && !group.balls) {
            const committed = await importSummaryFile(group.summary);
            summary.importedMatches += committed;
          }
        } catch (err) {
          console.error(`Import failed for pair ${group.matchId}`, err);
          rememberFailedFiles(group.info, group.balls, group.summary);
          summary.failedFiles += 1;
          const errMsg = err instanceof Error ? err.message : String(err);
          failedMessages.push(`${group.matchId}: ${errMsg.slice(0, 120)}`);
        } finally {
          completedUnits += 1;
          tickProgress(`Processed ${completedUnits}/${totalUnits} groups`, summary.importedBalls);
        }
      };

      // Phase 3: Process combined cricsheet CSV files
      const processCombined = async (file: File) => {
        const fileProgress = { current: completedUnits + 1, total: totalUnits };
        setProgress({ total: totalUnits, current: completedUnits, phase: `Preparing file ${fileProgress.current}/${fileProgress.total}...`, committedRows: summary.importedBalls, fileCurrent: fileProgress.current, fileTotal: fileProgress.total, fileName: file.name });
        try {
          const matchId = file.name.replace(/\.csv$/i, "");
          const parsed = parseCricsheetCsv(await file.text(), matchId);
          const counts = await importCricsheetMatch(file.name, parsed, matchId, fileProgress);
          summary.importedMatches += counts.matches;
          summary.importedInnings += counts.innings;
          summary.importedBalls += counts.balls;
          if (parsed.deliveries.length === 0) summary.skippedFiles += 1;
        } catch (err) {
          console.error(`Import failed for ${file.name}`, err);
          rememberFailedFiles(file);
          summary.failedFiles += 1;
          const errMsg = err instanceof Error ? err.message : String(err);
          failedMessages.push(`${file.name}: ${errMsg.slice(0, 120)}`);
        } finally {
          completedUnits += 1;
          tickProgress(`Processed ${completedUnits}/${totalUnits} files`, summary.importedBalls);
        }
      };

      // Phase 4: Process JSON files
      const processJson = async (file: File) => {
        const fileProgress = { current: completedUnits + 1, total: totalUnits };
        setProgress({ total: totalUnits, current: completedUnits, phase: `Preparing file ${fileProgress.current}/${fileProgress.total}...`, committedRows: summary.importedBalls, fileCurrent: fileProgress.current, fileTotal: totalUnits, fileName: file.name });
        try {
          const matchId = file.name.replace(/\.json$/i, "");
          const parsed = parseCricsheetJson(await file.text(), matchId);
          const counts = await importCricsheetMatch(file.name, parsed, matchId, fileProgress);
          summary.importedMatches += counts.matches;
          summary.importedInnings += counts.innings;
          summary.importedBalls += counts.balls;
          if (parsed.deliveries.length === 0) summary.skippedFiles += 1;
        } catch (err) {
          console.error(`Import failed for ${file.name}`, err);
          rememberFailedFiles(file);
          summary.failedFiles += 1;
          const errMsg = err instanceof Error ? err.message : String(err);
          failedMessages.push(`${file.name}: ${errMsg.slice(0, 120)}`);
        } finally {
          completedUnits += 1;
          tickProgress(`Processed ${completedUnits}/${totalUnits} files`, summary.importedBalls);
        }
      };

      // Phase 5: Process info-only files (save match info without balls)
      const processInfoOnly = async ({ file, matchId }: { file: File; matchId: string }) => {
        const fileProgress = { current: completedUnits + 1, total: totalUnits };
        setProgress({ total: totalUnits, current: completedUnits, phase: `Processing file ${fileProgress.current}/${fileProgress.total}...`, committedRows: summary.importedBalls, fileCurrent: fileProgress.current, fileTotal: fileProgress.total, fileName: file.name });
        try {
          const committed = await importInfoFile(file, matchId);
          if (committed > 0) summary.importedMatches += committed;
          else summary.skippedFiles += 1;
        } catch (err) {
          console.error(`Import failed for ${file.name}`, err);
          rememberFailedFiles(file);
          summary.failedFiles += 1;
          const errMsg = err instanceof Error ? err.message : String(err);
          failedMessages.push(`${file.name}: ${errMsg.slice(0, 120)}`);
        } finally {
          completedUnits += 1;
          tickProgress(`Processed ${completedUnits}/${totalUnits} files`, summary.importedBalls);
        }
      };

      // Run all phases sequentially — one group/file at a time
      for (const group of pairing.pairs) {
        await processPair(group);
      }
      for (const file of pairing.combined) {
        await processCombined(file);
      }
      for (const file of pairing.jsonFiles) {
        await processJson(file);
      }
      for (const entry of pairing.infoOnly) {
        await processInfoOnly(entry);
      }

      if (summary.importedMatches === 0 && summary.importedBalls === 0) {
        const detail = failedMessages.length > 0 ? ` Errors: ${failedMessages.slice(0, 3).join("; ")}` : "";
        throw new Error(
          `Koi ball-by-ball data save nahi hua. Yeh check karein: (1) File CSV ya JSON hai — ZIP file pehle extract karni padti hai. (2) Cricsheet file mein 'info' ya 'ball' rows hain. (3) Summary CSV mein match_id column hai.${detail}`
        );
      }

      const allNotices: string[] = [...warnings];
      if (summary.failedFiles > 0) {
        allNotices.push(`${summary.failedFiles} file(s) could not be imported: ${failedMessages.slice(0, 5).join("; ")}`);
      }
      if (summary.skippedFiles > 0) {
        allNotices.push(`${summary.skippedFiles} file(s) were skipped because they have no ball-by-ball data.`);
      }
      const historyMessage = allNotices.length > 0 ? `${allNotices.join(" ")} All other files were saved.` : null;
      if (historyMessage) {
        setUploadError(historyMessage);
      }

      setFailedFilesForRetry(retryFiles);
      setUploadResult({
        ...summary,
        matches: summary.importedMatches,
        innings: summary.importedInnings,
        balls: summary.importedBalls,
        filesProcessed: selectedFiles.length,
      });
      setImportedFileCount((n) => n + selectedFiles.length);
      recordImportResult(selectedFiles.map((f) => f.name), {
        ...summary,
        matches: summary.importedMatches,
        innings: summary.importedInnings,
        balls: summary.importedBalls,
      }, historyMessage);
      refreshHistory();
    } catch (err) {
      console.error("CSV import failed", err);
      const msg = err instanceof Error && err.message ? err.message : "Could not import the selected CSV files.";
      const finalMsg = msg.includes("Import service returned") ? `Backend error: ${msg}` : msg;
      setUploadError(finalMsg);
      setFailedFilesForRetry(retryFiles);
      recordImportResult(selectedFiles.map((f) => f.name), summary.importedMatches > 0 || summary.importedBalls > 0 ? {
        ...summary,
        matches: summary.importedMatches,
        innings: summary.importedInnings,
        balls: summary.importedBalls,
        filesProcessed: selectedFiles.length,
      } : null, finalMsg);
      refreshHistory();
    } finally {
      setUploadImporting(false);
      setUploadProgress(null);
    }
  }, [streamImport, importCricsheetMatch, importInfoFile, importSummaryFile, setProgress, refreshHistory]);

  const addFiles = useCallback(async (newFiles: File[]) => {
    setUploadError(null);

    // ZIP files cannot be read — tell the user immediately instead of silently skipping.
    const zipFiles = newFiles.filter((f) => /\.zip$/i.test(f.name));
    const nonZip = newFiles.filter((f) => !/\.zip$/i.test(f.name));
    if (zipFiles.length > 0) {
      const onlyZip = nonZip.length === 0;
      setUploadError(
        onlyZip
          ? `Aapne ${zipFiles.length} ZIP file select ki hai. ZIP file app mein nahi khul sakti — cricsheet.org se mili ZIP ko pehle extract karein (right-click → Extract All), phir andar wali CSV/JSON files yahan drop karein.`
          : `${zipFiles.length} ZIP file skip kar di gayi (ZIP support nahi hai — pehle extract karein). Baaki files process ho rahi hain.`
      );
    }
    if (nonZip.length === 0) return;

    const seen = seenFilesRef.current;
    const fresh: File[] = [];
    const CHUNK = 500;
    for (let i = 0; i < nonZip.length; i += CHUNK) {
      for (const f of nonZip.slice(i, i + CHUNK)) {
        const key = f.name + f.size;
        if (!seen.has(key)) {
          seen.add(key);
          fresh.push(f);
        }
      }
      if (i + CHUNK < nonZip.length) {
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    }

    if (fresh.length === 0) return;
    await importFiles(fresh);
  }, [importFiles]);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const droppedFiles = Array.from(e.dataTransfer.files);
    if (droppedFiles.length > 0) {
      await addFiles(droppedFiles);
    } else {
      setUploadError("Could not read the dropped files.");
    }
  };

  const handleFileSelection = async (e: React.ChangeEvent<HTMLInputElement>, folderOnly: boolean) => {
    const input = e.currentTarget;
    const fileList = input.files;
    if (!fileList || fileList.length === 0) return;

    if (fileList.length > MAX_FILES_PER_SELECTION) {
      setUploadError(
        `You selected ${fileList.length.toLocaleString()} files. For reliability, please select up to ${MAX_FILES_PER_SELECTION.toLocaleString()} files at a time. You can add more files in multiple batches.`
      );
      input.value = "";
      return;
    }

    const allSelected: File[] = [];
    for (let i = 0; i < fileList.length; i++) {
      allSelected.push(fileList[i]);
    }

    if (folderOnly) {
      const filtered: File[] = [];
      for (let i = 0; i < allSelected.length; i++) {
        if (/\.(csv|tsv|txt|json)$/i.test(allSelected[i].name)) {
          filtered.push(allSelected[i]);
        }
      }
      if (filtered.length > 0) {
        await addFiles(filtered);
      } else if (allSelected.length > 0) {
        const zipCount = allSelected.filter((f) => /\.zip$/i.test(f.name)).length;
        setUploadError(
          zipCount > 0
            ? `Selected folder mein ${zipCount} ZIP file mili par koi CSV/JSON nahi. ZIP app mein nahi khul sakti — pehle extract karein (right-click → Extract All), phir andar wali CSV/JSON files select karein.`
            : `Selected folder mein koi CSV/TSV/TXT/JSON file nahi mili (${allSelected.length} files dusre type ki thin).`
        );
      }
    } else {
      await addFiles(allSelected);
    }
  };

  const reset = () => {
    seenFilesRef.current = new Set();
    setImportedFileCount(0);
    resetUpload();
    setFailedFilesForRetry([]);
    setShowFailedFiles(false);
    if (inputRef.current) inputRef.current.value = "";
    if (folderInputRef.current) folderInputRef.current.value = "";
  };

  const handleClearHistory = () => {
    clearUploadHistory();
    refreshHistory();
  };

  const handleRetryFailedFiles = () => {
    if (failedFilesForRetry.length === 0) return;
    void importFiles(failedFilesForRetry);
  };

  const handleDownloadFailedFiles = () => {
    for (const file of failedFilesForRetry) {
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name;
      link.click();
      URL.revokeObjectURL(url);
    }
  };

  const handleHfSync = useCallback(async (datasetKey: string, label: string) => {
    if (hfSyncing) return;
    setHfSyncing(datasetKey);
    setHfProgress({ rows: 0, done: false });
    setUploadError(null);
    setUploadResult(null);
    setUploadImporting(true);
    let totalRows = 0;
    let savedBalls = 0;
    let savedMatches = 0;
    try {
      // Match info first so matches carry full details, not just stubs.
      await streamHfCsv(HF_MATCH_INFO_FILE, {
        onMatches: async (rows) => {
          const committed = await importMatchesBatch(rows);
          savedMatches += committed;
        },
        onBalls: async () => {},
      }, undefined, 5000);

      await streamHfCsv(datasetKey === "info" ? HF_MATCH_INFO_FILE : `${datasetKey}.csv`, {
        onMatches: async (rows) => {
          const committed = await importMatchesBatch(rows);
          savedMatches += committed;
        },
        onBalls: async (rows) => {
          const res = await importBallsBatch(rows);
          savedBalls += res.balls;
          savedMatches += res.matches;
          totalRows += rows.length;
          setHfProgress({ rows: totalRows, done: false });
          setUploadProgress({
            total: 0, current: totalRows, phase: `Hugging Face: ${label} — ${totalRows.toLocaleString()} rows downloaded`,
            committedRows: savedBalls, fileName: `${datasetKey}.csv`,
          });
        },
      });
      if (totalRows === 0) {
        throw new Error(`${label} dataset se koi ball-by-ball row read nahi hui. Dataset file ya connection check karke dobara try karein.`);
      }
      setHfProgress({ rows: totalRows, done: true });
      setUploadResult({
        matches: savedMatches, innings: 0, balls: savedBalls,
        pairedGroups: 0, combinedFiles: 0, infoOnlyFiles: 0, ballOnlyFiles: 0,
        summaryFiles: 0, jsonFiles: 0,
        importedMatches: savedMatches, importedInnings: 0, importedBalls: savedBalls,
        failedFiles: 0, skippedFiles: 0, filesProcessed: 0,
      });
      setImportedFileCount((n) => n + 1);
      recordImportResult([`Hugging Face — ${label}`], {
        matches: savedMatches, innings: 0, balls: savedBalls,
        importedMatches: savedMatches, importedInnings: 0, importedBalls: savedBalls,
        failedFiles: 0, skippedFiles: 0, filesProcessed: 1,
      }, null);
      refreshHistory();
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "Hugging Face sync failed.";
      setHfProgress({ rows: totalRows, done: true, error: msg });
      setUploadError(msg);
    } finally {
      setHfSyncing(null);
      setUploadImporting(false);
      setUploadProgress(null);
    }
  }, [hfSyncing, importMatchesBatch, importBallsBatch, refreshHistory]);

  // Server-side import: edge function downloads the HF CSV and upserts rows
  // itself — browser never streams the file, so large datasets don't stall.
  const handleHfServerSync = useCallback(async (datasetKey: string, label: string) => {
    if (hfServerSyncing) return;
    setHfServerSyncing(datasetKey);
    setHfServerProgress({ rows: 0, matches: 0, balls: 0, skipped: 0, done: false });
    setUploadError(null);
    setUploadResult(null);
    try {
      // Match details first so matches carry full info, not just stubs.
      await runServerBackfill(HF_MATCH_INFO_FILE);
      const totals = await runServerBackfill(`${datasetKey}.csv`, (p) => {
        setHfServerProgress({ ...p, done: false });
        setUploadProgress({
          total: 0, current: p.rows, phase: `Hugging Face (server): ${label} — ${p.rows.toLocaleString()} rows processed`,
          committedRows: p.balls, fileName: `${datasetKey}.csv`,
        });
      });
      if (totals.rows === 0) {
        throw new Error(`${label} dataset se koi row read nahi hui. Dobara try karein.`);
      }
      setHfServerProgress({ ...totals, done: true });
      setUploadResult({
        matches: totals.matches, innings: 0, balls: totals.balls,
        pairedGroups: 0, combinedFiles: 0, infoOnlyFiles: 0, ballOnlyFiles: 0,
        summaryFiles: 0, jsonFiles: 0,
        importedMatches: totals.matches, importedInnings: 0, importedBalls: totals.balls,
        skippedRows: totals.skipped, failedFiles: 0, skippedFiles: 0, filesProcessed: 1,
      });
      recordImportResult([`Hugging Face (server) — ${label}`], {
        matches: totals.matches, innings: 0, balls: totals.balls,
        importedMatches: totals.matches, importedInnings: 0, importedBalls: totals.balls,
        skippedRows: totals.skipped, failedFiles: 0, skippedFiles: 0, filesProcessed: 1,
      }, null);
      refreshHistory();
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "Server import failed.";
      setHfServerProgress((prev) => prev ? { ...prev, done: true, error: msg } : { rows: 0, matches: 0, balls: 0, skipped: 0, done: true, error: msg });
      setUploadError(msg);
    } finally {
      setHfServerSyncing(null);
      setUploadProgress(null);
    }
  }, [hfServerSyncing, refreshHistory]);


  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
        <button
          onClick={() => onNavigate("matches")}
          className="mb-6 inline-flex items-center gap-2 text-sm text-slate-400 hover:text-slate-200 transition-colors"
        >
          <ArrowLeft size={16} />
          Back to Matches
        </button>

        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Upload CSV Data</h1>
        <p className="mt-2 text-slate-400">
          Pick your CSV or JSON files and they are imported automatically — paired info+balls, combined Cricsheet, JSON, or summary CSV.
        </p>

      {result ? (
        <div className="mt-8 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <CheckCircle className="text-emerald-400" size={28} />
              <div>
                <h2 className="text-lg font-semibold text-emerald-300">Import Complete</h2>
                <p className="mt-1 text-sm text-emerald-200/70">{result.filesProcessed ?? importedFileCount} file{(result.filesProcessed ?? importedFileCount) !== 1 ? "s" : ""} processed</p>
              </div>
            </div>
            <span className="inline-flex w-fit items-center rounded-full border border-emerald-400/30 bg-emerald-400/10 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-emerald-300">
              Completed
            </span>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-4">
            <div className="rounded-lg bg-slate-900/60 p-4 text-center">
              <p className="text-2xl font-bold">{result.importedMatches}</p>
              <p className="text-sm text-slate-400">Matches</p>
            </div>
            <div className="rounded-lg bg-slate-900/60 p-4 text-center">
              <p className="text-2xl font-bold">{result.importedInnings}</p>
              <p className="text-sm text-slate-400">Innings</p>
            </div>
            <div className="rounded-lg bg-slate-900/60 p-4 text-center">
              <p className="text-2xl font-bold">{(result.importedBalls ?? 0).toLocaleString()}</p>
              <p className="text-sm text-slate-400">New balls saved</p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 text-sm text-slate-400 sm:grid-cols-3">
            <div className="rounded-lg bg-slate-900/40 px-3 py-2">Paired groups: <span className="font-semibold text-slate-200">{result.pairedGroups}</span></div>
            <div className="rounded-lg bg-slate-900/40 px-3 py-2">Combined files: <span className="font-semibold text-slate-200">{result.combinedFiles}</span></div>
            <div className="rounded-lg bg-slate-900/40 px-3 py-2">JSON files: <span className="font-semibold text-slate-200">{result.jsonFiles}</span></div>
            <div className="rounded-lg bg-slate-900/40 px-3 py-2">Info-only: <span className="font-semibold text-slate-200">{result.infoOnlyFiles}</span></div>
            <div className="rounded-lg bg-slate-900/40 px-3 py-2">Ball-only: <span className="font-semibold text-slate-200">{result.ballOnlyFiles}</span></div>
            <div className="rounded-lg bg-slate-900/40 px-3 py-2">Summary: <span className="font-semibold text-slate-200">{result.summaryFiles}</span></div>
            {(result.failedFiles ?? 0) > 0 && <div className="rounded-lg bg-red-500/10 px-3 py-2 text-red-300">Failed: {result.failedFiles}</div>}
            {(result.skippedFiles ?? 0) > 0 && <div className="rounded-lg bg-amber-500/10 px-3 py-2 text-amber-300">Skipped files: {result.skippedFiles}</div>}
            {(result.skippedRows ?? 0) > 0 && <div className="rounded-lg bg-amber-500/10 px-3 py-2 text-amber-300">Invalid/blank rows skipped: {(result.skippedRows ?? 0).toLocaleString()}</div>}
          </div>

          {error && (
            <div className="mt-4 flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4">
              <AlertTriangle className="mt-0.5 shrink-0 text-amber-400" size={20} />
              <p className="text-sm text-amber-300">{error}</p>
            </div>
          )}

          {(result.failedFiles ?? 0) > 0 && (
            <div className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-red-200">
                  <ListFilter size={18} />
                  <p className="font-semibold">Failed files only</p>
                  <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-xs text-red-300">{failedFilesForRetry.length} files</span>
                </div>
                <button
                  onClick={() => setShowFailedFiles((visible) => !visible)}
                  className="text-sm font-medium text-red-200 underline decoration-red-400/50 underline-offset-4 hover:text-white"
                >
                  {showFailedFiles ? "Hide list" : "View failed files"}
                </button>
              </div>

              {showFailedFiles && (
                <>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      onClick={handleRetryFailedFiles}
                      disabled={failedFilesForRetry.length === 0}
                      className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <RotateCcw size={16} />
                      Retry Failed Files
                    </button>
                    <button
                      onClick={handleDownloadFailedFiles}
                      disabled={failedFilesForRetry.length === 0}
                      className="inline-flex items-center gap-2 rounded-lg border border-red-400/30 px-3 py-2 text-sm font-medium text-red-200 transition-colors hover:bg-red-500/15 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Download size={16} />
                      Download Failed Files
                    </button>
                  </div>
                  <div className="mt-3 max-h-56 overflow-y-auto rounded-lg border border-red-500/20 bg-slate-950/50 p-3">
                    {failedFilesForRetry.length > 0 ? (
                      <ul className="space-y-1 text-xs text-red-200/80">
                        {failedFilesForRetry.map((file) => (
                          <li key={`${file.name}:${file.size}:${file.lastModified}`} className="truncate" title={file.name}>
                            {file.name}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-red-200/70">Retry ke liye original files is page session mein available nahi hain. Files ko dobara select karein.</p>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          <div className="mt-6 flex gap-3">
            <button
              onClick={() => onNavigate("matches")}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 transition-colors"
            >
              View Matches
            </button>
            <button
              onClick={reset}
              className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Upload More
            </button>
          </div>
        </div>
      ) : importing ? (
        <div className="mt-8 rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center">
          <Loader2 className="mx-auto animate-spin text-blue-400" size={32} />
          {progress && (
            <>
              <p className="mt-4 text-slate-300">{progress.phase}</p>
              {progress.fileTotal != null && progress.fileCurrent != null && progress.fileTotal > 0 && (
                <p className="mt-1 text-sm font-medium text-blue-300">
                  File {progress.fileCurrent.toLocaleString()} of {progress.fileTotal.toLocaleString()} processed
                </p>
              )}
              {progress.fileName && (
                <p className="mt-1 truncate text-xs text-slate-500" title={progress.fileName}>
                  Current file: {progress.fileName}
                </p>
              )}
              {progress.total > 1 && (
                <>
                  <p className="mt-1 text-sm text-slate-500">
                    {progress.current.toLocaleString()} / {progress.total.toLocaleString()} rows in current file
                  </p>
                  <div className="mt-4 h-2 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-blue-500 transition-all"
                      style={{ width: `${progress.total > 0 ? (progress.current / progress.total) * 100 : 0}%` }}
                    />
                  </div>
                </>
              )}
              <div className="mt-5 inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2">
                <Database className="text-emerald-400" size={18} />
                <span className="text-sm text-emerald-300">
                  <span className="font-bold">{progress.committedRows.toLocaleString()}</span> rows saved to database
                </span>
              </div>
              {progress.batchSize != null && (
                <div className="mt-3 flex flex-wrap justify-center gap-3 text-xs text-slate-400">
                  <span className="rounded-lg bg-slate-800/60 px-3 py-1.5">
                    Batch size: <span className="font-semibold text-slate-200">{progress.batchSize.toLocaleString()}</span>
                  </span>
                  {progress.rowsSent != null && (
                    <span className="rounded-lg bg-slate-800/60 px-3 py-1.5">
                      Rows sent: <span className="font-semibold text-slate-200">{progress.rowsSent.toLocaleString()}</span>
                    </span>
                  )}
                  {progress.retries != null && progress.retries > 0 && (
                    <span className="rounded-lg bg-amber-500/10 px-3 py-1.5 text-amber-300">
                      Retries: <span className="font-semibold">{progress.retries}</span>
                    </span>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            onClick={(e) => {
              if (e.target === e.currentTarget) inputRef.current?.click();
            }}
            className={`mt-8 cursor-pointer rounded-xl border-2 border-dashed p-12 text-center transition-colors ${
              dragOver ? "border-blue-500 bg-blue-500/5" : "border-slate-700 hover:border-slate-600"
            }`}
          >
            <Upload className="mx-auto text-slate-500" size={40} />
            <p className="mt-4 text-slate-300 font-medium">Drop CSV or JSON files here or click to browse</p>
            <p className="mt-1 text-sm text-slate-500">Select up to {MAX_FILES_PER_SELECTION.toLocaleString()} files at a time — import starts automatically</p>
            <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:justify-center">
              <div className="relative">
                <input
                  id="csv-file-picker"
                  ref={inputRef}
                  type="file"
                  accept=".csv,.tsv,.txt,.json"
                  multiple
                  onClick={(e) => {
                    e.stopPropagation();
                    e.currentTarget.value = "";
                  }}
                  onChange={(e) => handleFileSelection(e, false)}
                  className="absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                />
                <div className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800/60 px-5 py-2.5 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-800">
                  <FilePlus2 size={18} />
                  Select Files
                </div>
              </div>
              {!isMobile && (
              <div className="relative">
                <input
                  id="csv-folder-picker"
                  ref={folderInputRef}
                  type="file"
                  multiple
                  {...({ webkitdirectory: "" } as unknown as React.InputHTMLAttributes<HTMLInputElement>)}
                  onClick={(e) => {
                    e.stopPropagation();
                    e.currentTarget.value = "";
                  }}
                  onChange={(e) => handleFileSelection(e, true)}
                  className="absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                />
                <div className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800/60 px-5 py-2.5 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-800">
                  <FolderOpen size={18} />
                  Select Entire Folder
                </div>
              </div>
              )}
            </div>
          </div>

          {error && (
            <div className="mt-4 flex items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/10 p-4">
              <AlertCircle className="mt-0.5 shrink-0 text-red-400" size={20} />
              <p className="text-sm text-red-300">{error}</p>
            </div>
          )}

          {history.length > 0 && (
            <div className="mt-6 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-slate-300">
                  <History size={16} className="text-blue-400" />
                  <h3 className="text-sm font-semibold">Recent Uploads ({history.length})</h3>
                </div>
                <button
                  onClick={handleClearHistory}
                  className="text-xs text-slate-500 hover:text-slate-300 transition-colors"
                >
                  Clear History
                </button>
              </div>
              <ul className="mt-3 divide-y divide-slate-800/60">
                {history.slice(0, 10).map((entry) => (
                  <li key={entry.id} className="flex items-start justify-between gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${
                            entry.status === "success"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : entry.status === "partial"
                                ? "bg-amber-500/15 text-amber-300"
                                : "bg-red-500/15 text-red-300"
                          }`}
                        >
                          {entry.status === "success" ? <CheckCircle size={12} /> : entry.status === "partial" ? <AlertTriangle size={12} /> : <AlertCircle size={12} />}
                          {entry.status === "success" ? "Success" : entry.status === "partial" ? "Partial" : "Failed"}
                        </span>
                        <span className="text-xs text-slate-500">
                          {new Date(entry.startedAt).toLocaleString()} · {entry.fileCount} file{entry.fileCount !== 1 ? "s" : ""}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-sm text-slate-300">
                        {entry.fileNames.length > 0 ? entry.fileNames.join(", ") : "—"}
                        {entry.fileCount > entry.fileNames.length ? ` +${entry.fileCount - entry.fileNames.length} more` : ""}
                      </p>
                      {(entry.matches > 0 || entry.balls > 0) && (
                        <p className="mt-0.5 text-xs text-slate-500">
                          {entry.matches.toLocaleString()} matches · {entry.balls.toLocaleString()} balls saved
                          {entry.failedFiles > 0 ? ` · ${entry.failedFiles} failed` : ""}
                          {entry.skippedFiles > 0 ? ` · ${entry.skippedFiles} skipped` : ""}
                        </p>
                      )}
                      {entry.errorMessage && (
                        <p className="mt-0.5 line-clamp-2 text-xs text-amber-300/80">{entry.errorMessage}</p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-6 rounded-xl border border-slate-800 bg-slate-900/40 p-5">
            <div className="flex items-center gap-2 text-slate-300">
              <CloudDownload size={16} className="text-sky-400" />
              <h3 className="text-sm font-semibold">Hugging Face se direct import</h3>
            </div>
            <p className="mt-2 text-sm text-slate-400">
              Daily-updated ball-by-ball data (IPL + international) seedha Hugging Face se stream hota hai — koi file download karne ki zaroorat nahi.
            </p>
            {hfProgress && !hfProgress.done && (
              <div className="mt-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-sm text-sky-200">
                <Loader2 size={14} className="mr-2 inline animate-spin" />
                {hfProgress.rows.toLocaleString()} rows downloaded... (import background mein ho raha hai)
              </div>
            )}
            {hfProgress?.done && !hfProgress.error && (
              <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
                Ho gaya — {hfProgress.rows.toLocaleString()} rows process hui.
              </div>
            )}
            {hfProgress?.error && (
              <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">{hfProgress.error}</div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {HF_DATASETS.map((ds) => (
                <button
                  key={ds.key}
                  onClick={() => void handleHfSync(ds.key, ds.label)}
                  disabled={hfSyncing !== null || hfServerSyncing !== null}
                  title={ds.description}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {hfSyncing === ds.key ? <Loader2 size={14} className="animate-spin" /> : <CloudDownload size={14} />}
                  {ds.label}
                </button>
              ))}
            </div>

            <div className="mt-5 rounded-lg border border-blue-500/25 bg-blue-500/5 p-4">
              <div className="flex items-center gap-2">
                <Server size={15} className="text-blue-400" />
                <h4 className="text-sm font-semibold text-slate-200">Server se import (bade datasets ke liye recommended)</h4>
              </div>
              <p className="mt-1.5 text-xs text-slate-400">
                Browser aapki taraf se file download nahi karta — server seedha Hugging Face se data le kar database mein save karta hai. IPL jaisi badi files bhi bina ruke import hoti hain.
              </p>
              {hfServerProgress && !hfServerProgress.done && (
                <div className="mt-3 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-sm text-blue-200">
                  <Loader2 size={14} className="mr-2 inline animate-spin" />
                  {hfServerProgress.rows.toLocaleString()} rows processed · {hfServerProgress.balls.toLocaleString()} balls saved...
                  {hfServerProgress.skipped > 0 && <span className="ml-1 text-amber-200">{hfServerProgress.skipped.toLocaleString()} invalid/blank skipped</span>}
                </div>
              )}
              {hfServerProgress?.done && !hfServerProgress.error && (
                <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
                  Ho gaya — {hfServerProgress.matches.toLocaleString()} matches · {hfServerProgress.balls.toLocaleString()} balls saved.
                  {hfServerProgress.skipped > 0 && ` ${hfServerProgress.skipped.toLocaleString()} invalid/blank rows skipped.`}
                </div>
              )}
              {hfServerProgress?.error && (
                <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">{hfServerProgress.error}</div>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                {HF_DATASETS.map((ds) => (
                  <button
                    key={ds.key}
                    onClick={() => void handleHfServerSync(ds.key, ds.label)}
                    disabled={hfSyncing !== null || hfServerSyncing !== null}
                    title={ds.description}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600/80 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {hfServerSyncing === ds.key ? <Loader2 size={14} className="animate-spin" /> : <Server size={14} />}
                    {ds.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="mt-6 rounded-xl border border-slate-800 bg-slate-900/40 p-5">
            <div className="flex items-center gap-2 text-slate-300">
              <Info size={16} className="text-blue-400" />
              <h3 className="text-sm font-semibold">Supported file formats</h3>
            </div>
            <ul className="mt-3 space-y-2 text-sm text-slate-400">
              <li><span className="text-slate-200 font-medium">Paired CSV</span> — <code className="text-blue-300">63963_info.csv</code> + <code className="text-blue-300">63963.csv</code> are automatically paired into one match</li>
              <li><span className="text-slate-200 font-medium">Combined Cricsheet CSV</span> — info and ball rows in a single file</li>
              <li><span className="text-slate-200 font-medium">Cricsheet JSON</span> — <code className="text-blue-300">.json</code> match files</li>
              <li><span className="text-slate-200 font-medium">Summary CSV</span> — match summary rows are upserted into the matches table</li>
              <li className="flex items-start gap-2 text-amber-300/90"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><span><span className="font-medium">ZIP file support nahi hai</span> — cricsheet.org ya GitHub se mili ZIP ko pehle extract karein, phir andar wali CSV/JSON files upload karein</span></li>
            </ul>
          </div>
        </>
      )}
      </div>
    </div>
  );
}

async function readCSVHeadersSafe(file: File): Promise<string[]> {
  const slice = file.slice(0, Math.min(65536, file.size));
  const text = await slice.text();
  const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const firstLine = cleaned.split(/\r?\n/)[0] ?? "";
  if (firstLine.length === 0) return [];
  const delimiter = (function detectDelimiter(line: string) {
    const candidates = [",", "\t", ";", "|"];
    return candidates.map((d) => ({ d, count: line.split(d).length })).sort((a, b) => b.count - a.count)[0].d;
  })(firstLine);
  return (function parseCSVLine(line: string, delimiter: string): string[] {
    const result: string[] = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') { current += '"'; i++; }
        else { inQuotes = !inQuotes; }
      } else if (char === delimiter && !inQuotes) {
        result.push(current.trim()); current = "";
      } else { current += char; }
    }
    result.push(current.trim());
    return result;
  })(firstLine, delimiter);
}

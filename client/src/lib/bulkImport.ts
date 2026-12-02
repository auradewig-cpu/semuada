// Bulk upload: turning a folder of numbered videos plus a caption sheet (CSV or
// Excel, typically exported straight from Qwen) into rows that can be sent.
//
// Pure -- no DOM, no network -- so scripts/verify-bulk-import.ts can exercise
// exactly what the dialog runs.

import Papa from "papaparse";
import { splitCaptionAndHashtags, REQUIRED_HASHTAGS, captionBudget } from "@root/lib/postText";
import { isTooSimilar } from "@root/lib/content-generator/captionRegen";

export type Cell = string | number | boolean | Date | null | undefined;
export type SheetRows = Cell[][];

export function cellText(cell: Cell): string {
  if (cell === null || cell === undefined) return "";
  if (cell instanceof Date) return cell.toISOString();
  return String(cell).trim();
}

// Excel in an Indonesian locale saves CSV with ";" -- delimiter left to
// papaparse's detection. A UTF-8 BOM (Excel's "CSV UTF-8") is dropped first,
// or it glues itself onto the first header and "no" stops being recognised.
export function parseCsvText(text: string): SheetRows {
  const clean = text.replace(/^﻿/, "");
  const result = Papa.parse<string[]>(clean, { skipEmptyLines: "greedy" });
  return result.data;
}

function normHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Header names seen for each role. "angle" is deliberately NOT a number
// header: in Qwen's recap that column holds the angle's name ("Before-After"),
// and reading it as the number would mismatch every row.
const NUMBER_HEADERS = new Set(["no", "nomor", "number", "num", "urutan", "novideo", "nomorvideo", "noangle", "nomorangle", "kode", "kodeangle"]);

function isCaptionHeader(h: string): boolean {
  const n = normHeader(h);
  return n.includes("caption") || ["keterangan", "deskripsi", "description", "teks", "text"].includes(n);
}

function isHashtagHeader(h: string): boolean {
  const n = normHeader(h);
  return !n.includes("caption") && (n.includes("hashtag") || n.includes("tagar") || n === "tags" || n === "tag");
}

export interface ColumnMapping {
  no: number | null;
  caption: number | null;
  hashtags: number | null;
}

export interface SheetLayout {
  /** True when the first non-empty row is a header row. */
  hasHeader: boolean;
  /** Column labels for the mapping dropdowns: the header text, or "Kolom A". */
  columns: string[];
  mapping: ColumnMapping;
}

function columnLetter(i: number): string {
  let s = "";
  let n = i;
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/** Number taken from a sheet cell: "10", "AGL-010", "Angle 10", "10." -> 10.
 *  Two separate digit runs ("Video 3 v2") are ambiguous and give null. */
export function parseEntryNumber(raw: string): number | null {
  const runs = raw.match(/\d+/g);
  if (!runs || runs.length !== 1) return null;
  const n = Number(runs[0]);
  return Number.isInteger(n) && n >= 1 && n <= 999 ? n : null;
}

/** Number taken from a video file name: only "7.mp4", "07.mp4", "007.mp4". */
export function parseFileNumber(name: string): number | null {
  const base = name.replace(/\.[^.]+$/, "").trim();
  if (!/^\d{1,3}$/.test(base)) return null;
  const n = Number(base);
  return n >= 1 ? n : null;
}

// A header is a short label. Without this, a headerless file whose first
// caption happens to say "Caption pertama ..." was taken for a header row and
// its first video silently lost its caption.
function looksLikeHeaderCell(text: string): boolean {
  return text.length > 0 && text.length <= 40 && !text.includes("#") && !/^\d+$/.test(text);
}

export function detectLayout(rows: SheetRows): SheetLayout {
  const first = rows.find((r) => r.some((c) => cellText(c) !== "")) ?? [];
  const width = Math.max(0, ...rows.map((r) => r.length));
  const headers = Array.from({ length: width }, (_, i) => cellText(first[i]));
  const label = (h: string) => looksLikeHeaderCell(h);

  const no = headers.findIndex((h) => label(h) && NUMBER_HEADERS.has(normHeader(h)));
  const caption = headers.findIndex((h) => label(h) && isCaptionHeader(h));
  const hashtags = headers.findIndex((h) => label(h) && isHashtagHeader(h));
  const hasHeader = no !== -1 || caption !== -1;

  if (hasHeader) {
    return {
      hasHeader,
      columns: headers.map((h, i) => h || `Kolom ${columnLetter(i)}`),
      mapping: { no: no === -1 ? null : no, caption: caption === -1 ? null : caption, hashtags: hashtags === -1 ? null : hashtags },
    };
  }

  // No recognisable header: the admin picks the columns. Pre-select the first
  // column that is mostly numbers as "no", and the longest-text column as caption.
  const dataRows = rows.filter((r) => r.some((c) => cellText(c) !== ""));
  let guessNo: number | null = null;
  let guessCaption: number | null = null;
  let longest = 0;
  for (let i = 0; i < width; i++) {
    const values = dataRows.map((r) => cellText(r[i])).filter(Boolean);
    if (values.length === 0) continue;
    const numeric = values.filter((v) => parseEntryNumber(v) !== null && v.length <= 10).length;
    if (guessNo === null && numeric / values.length >= 0.8) guessNo = i;
    const avg = values.reduce((s, v) => s + v.length, 0) / values.length;
    if (i !== guessNo && avg > longest) {
      longest = avg;
      guessCaption = i;
    }
  }
  return {
    hasHeader: false,
    columns: Array.from({ length: width }, (_, i) => `Kolom ${columnLetter(i)}`),
    mapping: { no: guessNo, caption: guessCaption, hashtags: null },
  };
}

// A hashtag cell may be "#a #b #c" or "a, b, c" -- either way it becomes "#a #b #c".
function normalizeHashtagCell(text: string): string {
  return text
    .split(/[\s,;]+/)
    .map((t) => t.replace(/^#+/, "").trim())
    .filter(Boolean)
    .map((t) => `#${t}`)
    .join(" ");
}

// The app writes the buy line itself. If the sheet already carries one (Qwen
// sometimes adds "Beli Disini : [Link]"), drop it rather than post two.
function stripLinkLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/https?:\/\/|\[\s*link/i.test(line))
    .join("\n")
    .trim();
}

export interface SheetEntry {
  /** Parsed number, or null when the cell has none -- shown as unmatched. */
  no: number | null;
  rawNo: string;
  /** Caption + hashtags as one editable text. */
  text: string;
}

export function extractEntries(rows: SheetRows, layout: SheetLayout): SheetEntry[] {
  const { mapping } = layout;
  if (mapping.no === null || mapping.caption === null) return [];
  const firstIndex = rows.findIndex((r) => r.some((c) => cellText(c) !== ""));
  const body = rows.slice(layout.hasHeader ? firstIndex + 1 : Math.max(firstIndex, 0));

  const entries: SheetEntry[] = [];
  for (const row of body) {
    const rawNo = cellText(row[mapping.no]);
    const caption = cellText(row[mapping.caption]);
    const tags = mapping.hashtags !== null ? normalizeHashtagCell(cellText(row[mapping.hashtags])) : "";
    if (!rawNo && !caption && !tags) continue;
    const text = [stripLinkLines(caption), tags].filter(Boolean).join("\n\n");
    entries.push({ no: parseEntryNumber(rawNo), rawNo, text });
  }
  return entries;
}

export interface BulkRow<F> {
  no: number;
  file: F | null;
  text: string | null;
  /** Problems that keep this row from being sent. */
  blocking: string[];
  /** Worth a look, but sendable. */
  warnings: string[];
}

export interface BulkMatch<F> {
  rows: BulkRow<F>[];
  /** Video files whose name is not a plain number. */
  unrecognizedFiles: F[];
  /** Sheet rows whose number cell held no usable number. */
  unnumberedEntries: SheetEntry[];
}

export interface CaptionCheckOptions {
  affiliateUrl: string;
  /** The angle code prefixed to the caption, when the admin chose to show it.
   *  Its length counts against the Threads budget. */
  angleCodeFor: ((no: number) => string) | null;
}

/** Caption + hashtags exactly as they will be stored for this row. */
export function captionForRow(text: string, angleCode: string | null): { caption: string; hashtags: string[] } {
  const { caption, hashtags } = splitCaptionAndHashtags(text);
  return { caption: angleCode && caption ? `${angleCode} ${caption}` : caption, hashtags };
}

function blockLength(caption: string, hashtags: string[]): number {
  const tags = hashtags.map((h) => `#${h}`).join(" ");
  return caption.length + 2 + tags.length;
}

/** Problems with one caption on its own: hashtag count, emptiness, length. */
export function captionProblems(text: string, angleCode: string | null, affiliateUrl: string): string[] {
  const { caption, hashtags } = captionForRow(text, angleCode);
  const problems: string[] = [];
  if (!caption.replace(angleCode ?? "", "").trim()) problems.push("Caption kosong");
  if (hashtags.length !== REQUIRED_HASHTAGS) problems.push(`Hashtag ${hashtags.length}/${REQUIRED_HASHTAGS}`);
  const budget = captionBudget(affiliateUrl);
  const len = blockLength(caption, hashtags);
  if (len > budget) problems.push(`Terlalu panjang untuk Threads (${len}/${budget})`);
  return problems;
}

export function matchBulk<F extends { name: string }>(files: F[], entries: SheetEntry[], options: CaptionCheckOptions): BulkMatch<F> {
  const filesByNo = new Map<number, F[]>();
  const unrecognizedFiles: F[] = [];
  for (const f of files) {
    const n = parseFileNumber(f.name);
    if (n === null) unrecognizedFiles.push(f);
    else filesByNo.set(n, [...(filesByNo.get(n) ?? []), f]);
  }

  const entriesByNo = new Map<number, SheetEntry[]>();
  const unnumberedEntries: SheetEntry[] = [];
  for (const e of entries) {
    if (e.no === null) unnumberedEntries.push(e);
    else entriesByNo.set(e.no, [...(entriesByNo.get(e.no) ?? []), e]);
  }

  const numbers = Array.from(new Set([...filesByNo.keys(), ...entriesByNo.keys()])).sort((a, b) => a - b);
  const rows: BulkRow<F>[] = [];
  const accepted: { no: number; caption: string; hashtags: string[] }[] = [];

  for (const no of numbers) {
    const fs = filesByNo.get(no) ?? [];
    const es = entriesByNo.get(no) ?? [];
    const blocking: string[] = [];
    const warnings: string[] = [];

    if (fs.length === 0) blocking.push("Video tidak ada");
    if (fs.length > 1) blocking.push(`Nomor video ganda (${fs.map((f) => f.name).join(", ")})`);
    if (es.length === 0) blocking.push("Caption tidak ada");
    if (es.length > 1) blocking.push("Nomor caption ganda di file");

    const text = es[0]?.text ?? null;
    if (text !== null) {
      const code = options.angleCodeFor ? options.angleCodeFor(no) : null;
      blocking.push(...captionProblems(text, code, options.affiliateUrl));

      // Similar captions are a warning, not a block: 50 angles of one product
      // share vocabulary by nature, and the admin wrote them on purpose.
      const own = splitCaptionAndHashtags(text);
      const twin = accepted.find((a) => isTooSimilar(own, [a]).tooSimilar);
      if (twin) warnings.push(`Mirip caption No ${twin.no}`);
      accepted.push({ no, ...own });
    }

    rows.push({ no, file: fs[0] ?? null, text, blocking, warnings });
  }

  return { rows, unrecognizedFiles, unnumberedEntries };
}

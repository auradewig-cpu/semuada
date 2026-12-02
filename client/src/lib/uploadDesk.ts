// Browser-side helpers shared by the upload desk's single cards and its bulk
// dialog.

import { createTermBag } from "@root/lib/postText";
import { parseCsvText, type SheetRows } from "@/lib/bulkImport";

// ONE bag for the whole page, so single cards and bulk uploads draw from the
// same rotation: every term is used before any repeats, never twice in a row.
export const linkTermBag = createTermBag();

// Uploads run three at a time: enough to keep a home connection busy, few
// enough that one stalled file can't starve the rest, and each one already
// streams straight to Cloudinary, never through our server.
export const UPLOAD_CONCURRENCY = 3;

export async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await worker(item);
    }
  });
  await Promise.all(lanes);
}

// apiRequest throws "400: {\"error\":\"...\"}" -- show the sentence, not the JSON.
export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const match = message.match(/^\d{3}: ([\s\S]*)$/);
  if (match) {
    try {
      const parsed = JSON.parse(match[1]);
      if (typeof parsed?.error === "string") return parsed.error;
    } catch {
      // Not JSON -- fall through to the raw text.
    }
    return match[1];
  }
  return message;
}

export function isSheetFile(file: File): boolean {
  return /\.(csv|xlsx)$/i.test(file.name);
}

// CSV goes through papaparse (already in the bundle). Excel's reader is loaded
// only here, the first time an .xlsx is dropped, so no other page pays for it.
export async function readSheetFile(file: File): Promise<SheetRows> {
  if (/\.csv$/i.test(file.name)) return parseCsvText(await file.text());
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import("read-excel-file/browser");
    return (await readSheet(file)) as SheetRows;
  }
  throw new Error("Format file tidak didukung. Pakai .csv atau .xlsx (.xls lama tidak didukung).");
}

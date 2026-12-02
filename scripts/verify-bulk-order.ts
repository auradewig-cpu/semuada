// Bulk upload publish order, against the REAL database.
//
//   node --env-file=.env ./node_modules/tsx/dist/cli.mjs scripts/verify-bulk-order.ts
//
// A bulk upload saves each video the moment its own upload finishes, three at
// a time, so rows reach the database out of angle order. The property under
// test: the nightly build still claims them 1..N, because created_at comes from
// parseUploadDeskFields() (batch start + angle_no ms) -- the same function the
// API route runs -- and claimNextVideos() is the same function the build runs.
//
// claimNextVideos MUTATES, so this only ever touches throwaway rows in a
// category no scheduler account builds for, deleted in `finally`. Needs the
// link_line/angle_code/upload_batch_id migration to have run.

import { eq, like } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db } from "@root/lib/db";
import { schedulerAccounts, videoContents } from "@shared/schema";
import { claimNextVideos } from "@root/lib/scheduler/videoPool";
import { parseUploadDeskFields } from "@root/lib/uploadDeskFields";

const TEST_CATEGORY = "__BULK_ORDER_TEST__";
const MARKER = "BULK-ORDER-TEST-";

let failed = false;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `\n        ${detail}`}`);
  if (!cond) failed = true;
}

async function cleanup() {
  await db.delete(videoContents).where(like(videoContents.cloudinaryPublicId, `${MARKER}%`));
}

const N = 12;

try {
  await cleanup();

  const [account] = await db.select().from(schedulerAccounts).where(eq(schedulerAccounts.isActive, true)).limit(1);
  if (!account) throw new Error("Butuh minimal 1 akun aktif sebagai pemilik wadah uji.");

  const batchId = randomUUID();
  const startedAt = new Date(Date.now() - 60_000).toISOString();

  // Finish order of a real bulk upload: deliberately scrambled.
  const finishOrder = [7, 2, 12, 1, 9, 4, 11, 3, 10, 6, 5, 8];
  check("urutan selesai upload memang acak", finishOrder.join() !== [...finishOrder].sort((a, b) => a - b).join());

  for (const no of finishOrder) {
    const fields = parseUploadDeskFields({
      link_line: "Beli Disini : https://s.shopee.co.id/test",
      angle_code: `AGL-${String(no).padStart(3, "0")}`,
      upload_batch_id: batchId,
      angle_no: no,
      batch_started_at: startedAt,
    });
    if ("error" in fields) throw new Error(fields.error);
    // One insert per row, like the API: each its own statement, its own moment.
    await db.insert(videoContents).values({
      category: TEST_CATEGORY,
      videoUrl: `https://example.invalid/${no}.mp4`,
      cloudinaryPublicId: `${MARKER}${no}`,
      schedulerAccountId: account.id,
      status: "uploaded",
      linkLine: fields.linkLine,
      angleCode: fields.angleCode,
      uploadBatchId: fields.uploadBatchId,
      ...(fields.createdAt ? { createdAt: fields.createdAt } : {}),
    });
  }

  const stored = await db.select().from(videoContents).where(like(videoContents.cloudinaryPublicId, `${MARKER}%`));
  check(`${N} baris tersimpan dengan kolom baru terisi`, stored.length === N && stored.every((r) => r.linkLine && r.angleCode && r.uploadBatchId === batchId));

  // Claim in two nightly builds' worth, the way a 5-per-day account would.
  const first = await claimNextVideos(account.id, TEST_CATEGORY, 5);
  const rest = await claimNextVideos(account.id, TEST_CATEGORY, N);
  const order = [...first, ...rest].map((v) => Number(v.cloudinaryPublicId.replace(MARKER, "")));
  check("diklaim berurutan 1..N walau tersimpan acak", order.join() === Array.from({ length: N }, (_, i) => i + 1).join(), `dapat: ${order.join(",")}`);

  // Boundary checks on the route's own validation.
  const now = Date.now();
  const stale = parseUploadDeskFields({ angle_no: 1, batch_started_at: new Date(now - 25 * 3600_000).toISOString() }, now);
  const future = parseUploadDeskFields({ angle_no: 1, batch_started_at: new Date(now + 10 * 60_000).toISOString() }, now);
  const badCode = parseUploadDeskFields({ angle_code: "agl-1" }, now);
  const noLink = parseUploadDeskFields({ link_line: "Beli Disini : s.shopee.co.id/x" }, now);
  check("batch lebih dari 24 jam ditolak", "error" in stale);
  check("batch di masa depan ditolak", "error" in future);
  check("kode angle salah format ditolak", "error" in badCode);
  check("baris link tanpa https:// ditolak", "error" in noLink);
  const manual = parseUploadDeskFields({}, now);
  check("upload manual (tanpa field baru) tetap lolos, created_at default", !("error" in manual) && manual.createdAt === null);
} finally {
  await cleanup();
  const left = await db.select().from(videoContents).where(like(videoContents.cloudinaryPublicId, `${MARKER}%`));
  check("baris uji sudah dibersihkan", left.length === 0, `${left.length} tertinggal`);
}

if (failed) {
  console.log("\nADA YANG GAGAL");
  process.exit(1);
}
console.log("\nSemua lulus.");

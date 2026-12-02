// Validation for the upload desk's extra fields on POST /api/video-content.
// Its own module so scripts/verify-bulk-order.ts can prove the ordering rule
// against the real database with the very function the route runs.

import { isValidAngleCode } from "@root/lib/postText";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINK_LINE_MAX = 600;
const BATCH_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// A little slack for the admin's clock running ahead of the server's.
const BATCH_CLOCK_SKEW_MS = 5 * 60 * 1000;

export type UploadDeskFields =
  | { linkLine: string | null; angleCode: string | null; uploadBatchId: string | null; createdAt: Date | null }
  | { error: string };

// The upload desk's extra fields, all optional so the manual-upload dialog
// keeps working unchanged.
//
// angle_no + batch_started_at exist for one reason: publish order. The
// scheduler claims a lane oldest-first by created_at, and a bulk upload saves
// each video the moment ITS upload finishes -- three run in parallel, so 7 can
// land before 5. Pinning created_at to batch start + angle_no milliseconds
// makes angle 1..N go out as 1..N regardless of which file finished first.
export function parseUploadDeskFields(body: Record<string, unknown>, now: number = Date.now()): UploadDeskFields {
  const linkLine = typeof body.link_line === "string" && body.link_line.trim() ? body.link_line.trim() : null;
  if (linkLine && (linkLine.length > LINK_LINE_MAX || !/https?:\/\//.test(linkLine))) {
    return { error: "link_line tidak valid." };
  }

  const angleCode = typeof body.angle_code === "string" && body.angle_code ? body.angle_code : null;
  if (angleCode && !isValidAngleCode(angleCode)) {
    return { error: "angle_code harus berformat ABC-001." };
  }

  const uploadBatchId = typeof body.upload_batch_id === "string" && body.upload_batch_id ? body.upload_batch_id : null;
  if (uploadBatchId && !UUID_PATTERN.test(uploadBatchId)) {
    return { error: "upload_batch_id harus uuid." };
  }

  let createdAt: Date | null = null;
  if (body.angle_no !== undefined || body.batch_started_at !== undefined) {
    const angleNo = Number(body.angle_no);
    const started = new Date(typeof body.batch_started_at === "string" ? body.batch_started_at : NaN);
    if (!Number.isInteger(angleNo) || angleNo < 1 || angleNo > 999) {
      return { error: "angle_no harus 1-999." };
    }
    if (Number.isNaN(started.getTime()) || started.getTime() > now + BATCH_CLOCK_SKEW_MS || started.getTime() < now - BATCH_MAX_AGE_MS) {
      return { error: "batch_started_at tidak valid." };
    }
    createdAt = new Date(started.getTime() + angleNo);
  }

  return { linkLine, angleCode, uploadBatchId, createdAt };
}

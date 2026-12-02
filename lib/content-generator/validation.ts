import { z } from "zod";

// Runtime validation at the API boundary, so a malformed body fails with a
// clear 400 at the door instead of somewhere deep inside prompt-building.

export const captionRequestSchema = z.object({
  productId: z.string().uuid(),
  // What is in the caption box right now, so the new caption must differ from
  // it as well as from the product's earlier videos. Both optional: the first
  // generate for a card starts from an empty box.
  currentCaption: z.string().max(5000).default(""),
  currentHashtags: z.array(z.string().max(100)).max(30).default([]),
});

export function formatZodError(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
}

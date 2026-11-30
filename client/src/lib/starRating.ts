export type StarFill = "full" | "half" | "empty";

/**
 * Turns a product's rating (Shopee's 1-decimal value, stored as a numeric
 * string) into five star states, rounded to the NEAREST half -- what the user
 * chose: 4.8-5.0 show five full stars, 4.3-4.7 four and a half, 3.8-4.2 four.
 * That also matches how Shopee itself reads at a glance (its 4.9 looks full).
 *
 * null = no rating to show (0, empty, not a number): the caller renders
 * nothing -- no "belum ada rating" text, by the user's choice.
 */
export function starFills(rating: number | string | null | undefined): StarFill[] | null {
  const value = typeof rating === "number" ? rating : parseFloat(rating ?? "");
  if (!Number.isFinite(value) || value <= 0) return null;

  const halves = Math.round(Math.min(value, 5) * 2); // 0..10
  return Array.from({ length: 5 }, (_, i): StarFill => {
    const left = halves - i * 2;
    return left >= 2 ? "full" : left === 1 ? "half" : "empty";
  });
}

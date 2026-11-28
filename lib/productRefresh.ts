// Validation for POST /api/products/refresh-scraped -- the scraper's
// "Perbarui produk yang sudah ada" mode. Pure, so it can be checked without a
// database or a login.
//
// Only the four fields the scraper re-reads from a live Shopee page can be
// touched, and absent means "leave as it is". That is the point of a separate
// route: the general PUT /api/products/[id] writes every column it is given
// and turns several absent ones into "" (item, video_url), so a partial
// update through it would silently wipe a product's other data.
//
// The bounds match the scraper's own (scraper/parsers.py), so a value the
// scraper would reject can't arrive here by another path either.

export const MIN_VALID_PRICE = 1_000;

export interface ScrapedFieldUpdates {
  price?: string;
  originalPrice?: string | null;
  rating?: string;
  sales?: number;
}

export type RefreshParseResult =
  | { ok: true; productId: string; updates: ScrapedFieldUpdates }
  | { ok: false; error: string };

const isWholeNumber = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

// `currentPrice` is the product's stored price, used to check a new original
// price when the request does not also carry a new price.
export function parseRefreshBody(body: unknown, currentPrice: number): RefreshParseResult {
  if (!body || typeof body !== "object") return { ok: false, error: "Body harus berupa objek JSON." };
  const b = body as Record<string, unknown>;

  const productId = typeof b.product_id === "string" ? b.product_id.trim() : "";
  if (!productId) return { ok: false, error: "product_id wajib diisi." };

  const updates: ScrapedFieldUpdates = {};

  if (b.price !== undefined) {
    if (!isWholeNumber(b.price) || b.price < MIN_VALID_PRICE) {
      return { ok: false, error: `price harus bilangan bulat minimal ${MIN_VALID_PRICE}.` };
    }
    updates.price = String(b.price);
  }

  // Explicit null clears it: a real page whose price block has no
  // struck-through amount means the discount is over.
  if (b.original_price !== undefined) {
    if (b.original_price === null) {
      updates.originalPrice = null;
    } else {
      const price = updates.price !== undefined ? Number(updates.price) : currentPrice;
      if (!isWholeNumber(b.original_price) || b.original_price <= price) {
        return { ok: false, error: "original_price harus bilangan bulat yang lebih tinggi dari harga." };
      }
      updates.originalPrice = String(b.original_price);
    }
  }

  if (b.rating !== undefined) {
    if (typeof b.rating !== "number" || !Number.isFinite(b.rating) || b.rating < 1 || b.rating > 5) {
      return { ok: false, error: "rating harus angka 1 sampai 5." };
    }
    updates.rating = String(b.rating);
  }

  if (b.sales !== undefined) {
    if (!isWholeNumber(b.sales) || b.sales < 0) {
      return { ok: false, error: "sales harus bilangan bulat 0 atau lebih." };
    }
    updates.sales = b.sales;
  }

  if (Object.keys(updates).length === 0) {
    return { ok: false, error: "Tidak ada field yang diperbarui (price, original_price, rating, sales)." };
  }
  return { ok: true, productId, updates };
}

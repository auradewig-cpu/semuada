import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@root/lib/db";
import { products } from "@shared/schema";
import { requireAuth } from "@root/lib/apiAuth";
import { parseRefreshBody } from "@root/lib/productRefresh";

// Used by the local scraper panel's "Perbarui produk yang sudah ada" mode to
// write back the price, original price, rating and sold count it re-read from
// a product's live Shopee page. Touches nothing else -- see
// lib/productRefresh.ts for why this is not the general PUT route.
export async function POST(request: NextRequest) {
  const unauthorized = await requireAuth();
  if (unauthorized) return unauthorized;

  const body = await request.json().catch(() => null);
  const productId = typeof body?.product_id === "string" ? body.product_id.trim() : "";
  if (!productId) {
    return NextResponse.json({ error: "product_id wajib diisi." }, { status: 400 });
  }

  const [existing] = await db
    .select({ price: products.price })
    .from(products)
    .where(eq(products.productId, productId))
    .limit(1);
  if (!existing) {
    return NextResponse.json({ error: `Produk ${productId} tidak ditemukan.` }, { status: 404 });
  }

  const parsed = parseRefreshBody(body, Number(existing.price));
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const updated = await db
    .update(products)
    .set(parsed.updates)
    .where(eq(products.productId, productId))
    .returning({ price: products.price, originalPrice: products.originalPrice, rating: products.rating, sales: products.sales });

  return NextResponse.json({
    ok: true,
    product_id: productId,
    rows: updated.length,
    fields: Object.keys(parsed.updates),
    price: updated[0]?.price ?? null,
    original_price: updated[0]?.originalPrice ?? null,
    rating: updated[0]?.rating ?? null,
    sales: updated[0]?.sales ?? null,
  });
}

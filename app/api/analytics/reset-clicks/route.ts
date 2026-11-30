import { NextResponse } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@root/lib/db";
import { products, productAnalytics, clickResets } from "@shared/schema";
import { requireAuth } from "@root/lib/apiAuth";

// "Reset Total Klik" (POST) and "Batalkan reset terakhir" (DELETE) for the
// admin Analytics tab. Neither deletes a click: product_analytics keeps every
// event, and the Analytics tab counts from the latest click_resets.reset_at.
//
// products.clicks (the storefront's "Populer" sort) is kept equal to the
// clicks since that same cutoff, so it resets and restores along with the
// tab. Each action is one db.batch -- neon-http's atomic multi-statement
// request -- and its statements run in order, so a later one sees the
// earlier one's row.

// The cutoff as SQL, read inside the batch so it reflects the batch's own
// insert/delete. '-infinity' = no reset yet, count from the first click.
const currentCutoff = sql`coalesce((select max(${clickResets.resetAt}) from ${clickResets}), '-infinity'::timestamptz)`;

const clicksSinceCutoff = and(
  eq(productAnalytics.eventType, "click"),
  sql`${productAnalytics.createdAt} >= ${currentCutoff}`,
);

export async function POST() {
  const unauthorized = await requireAuth();
  if (unauthorized) return unauthorized;

  const [inserted] = await db.batch([
    db
      .insert(clickResets)
      .values({
        clicksBefore: sql`(select count(*)::int from ${productAnalytics} where ${clicksSinceCutoff})`,
      })
      .returning({ resetAt: clickResets.resetAt, clicksBefore: clickResets.clicksBefore }),
    db
      .update(products)
      .set({ clicks: 0 })
      .where(sql`${products.clicks} is distinct from 0`),
  ]);

  const row = inserted[0];
  return NextResponse.json({
    ok: true,
    reset_at: row.resetAt.toISOString(),
    clicks_before: row.clicksBefore,
  });
}

export async function DELETE() {
  const unauthorized = await requireAuth();
  if (unauthorized) return unauthorized;

  const [latest] = await db
    .select({ id: clickResets.id })
    .from(clickResets)
    .orderBy(desc(clickResets.resetAt))
    .limit(1);
  if (!latest) {
    return NextResponse.json({ error: "Belum ada reset yang bisa dibatalkan." }, { status: 409 });
  }

  // Per-product click counts since the cutoff that applies AFTER the delete.
  const counts = db
    .select({
      productId: productAnalytics.productId,
      n: sql<number>`count(*)::int`.as("n"),
    })
    .from(productAnalytics)
    .where(clicksSinceCutoff)
    .groupBy(productAnalytics.productId)
    .as("counts");

  // Zero every counter, then write the counts back: rebuilt from the events
  // themselves rather than assumed, so a counter that had drifted is fixed too.
  await db.batch([
    db.delete(clickResets).where(eq(clickResets.id, latest.id)),
    db
      .update(products)
      .set({ clicks: 0 })
      .where(sql`${products.clicks} is distinct from 0`),
    db
      .update(products)
      .set({ clicks: sql`${counts.n}` })
      .from(counts)
      .where(sql`${products.id}::text = ${counts.productId}`),
  ]);

  return NextResponse.json({ ok: true });
}

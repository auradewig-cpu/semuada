import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@root/lib/db";
import { products, productAnalytics, clickResets } from "@shared/schema";
import { requireAuth } from "@root/lib/apiAuth";
import { effectiveClickStart, getPeriodStart, isPeriod, type Period } from "@root/lib/analyticsClicks";

export async function GET(request: NextRequest) {
  const unauthorized = await requireAuth();
  if (unauthorized) return unauthorized;

  const periodParam = request.nextUrl.searchParams.get("period");
  const period: Period = isPeriod(periodParam) ? periodParam : "all";
  const periodStart = getPeriodStart(period);

  // The two latest resets: the newest is the counting cutoff, the one before
  // it is what "Batalkan reset terakhir" would fall back to.
  const [[totalProductsRow], resets] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(products)
      .where(periodStart ? gte(products.createdAt, periodStart) : undefined),
    db
      .select({ resetAt: clickResets.resetAt, clicksBefore: clickResets.clicksBefore })
      .from(clickResets)
      .orderBy(desc(clickResets.resetAt))
      .limit(2),
  ]);

  const lastReset = resets[0] ?? null;
  const clickStart = effectiveClickStart(periodStart, lastReset?.resetAt ?? null);
  const clickWhere = clickStart
    ? and(eq(productAnalytics.eventType, "click"), gte(productAnalytics.createdAt, clickStart))
    : eq(productAnalytics.eventType, "click");

  const [[totalClicksRow], topProducts] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(productAnalytics)
      .where(clickWhere),
    db
      .select({
        product_id: productAnalytics.productId,
        product_name: products.productName,
        click_count: sql<number>`count(*)::int`,
      })
      .from(productAnalytics)
      .innerJoin(products, sql`${products.id}::text = ${productAnalytics.productId}`)
      .where(clickWhere)
      .groupBy(productAnalytics.productId, products.productName)
      .orderBy(sql`count(*) desc`)
      .limit(10),
  ]);

  return NextResponse.json({
    totalProducts: totalProductsRow?.count ?? 0,
    totalClicks: totalClicksRow?.count ?? 0,
    topProducts,
    // Set only when the reset is what limits this period's count -- a reset
    // older than the period start doesn't change these numbers.
    clicksSince: lastReset && clickStart === lastReset.resetAt ? lastReset.resetAt.toISOString() : null,
    lastReset: lastReset
      ? {
          reset_at: lastReset.resetAt.toISOString(),
          clicks_before: lastReset.clicksBefore,
          previous_reset_at: resets[1]?.resetAt.toISOString() ?? null,
        }
      : null,
  });
}

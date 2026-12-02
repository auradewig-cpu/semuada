import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "@root/lib/db";
import { products, aiSettings, videoContents } from "@shared/schema";
import { requireAuth } from "@root/lib/apiAuth";
import { generateWithFallback } from "@root/lib/content-generator/providers";
import { checkCaptionPolicy, formatPolicyViolations } from "@root/lib/content-generator/policyCheck";
import { buildProductFacts } from "@root/lib/content-generator/productFacts";
import { captionRequestSchema, formatZodError } from "@root/lib/content-generator/validation";
import {
  compileCaptionPrompt,
  parseCaptionAndHashtags,
  enforceCaptionContract,
  isTooSimilar,
  buildCaptionRephrasePrompt,
  parseCaptionResponse,
  captionBlockLength,
  type CaptionCandidate,
} from "@root/lib/content-generator/captionRegen";
import { captionBudget } from "@root/lib/postText";
import type { AiProvider } from "@root/lib/content-generator/types";

const AI_SETTINGS_ID = "2c8e5c1a-9f3d-4b7e-8a2c-6d1f4e9b0a3c";

// Capped deliberately. Each attempt is one provider call, and the Gemini free
// tier allows 20 generateContent requests per day PER MODEL -- a runaway retry
// loop here would eat a whole day's budget on one click. Three is enough for
// the model to find a genuinely different angle; beyond that it is usually
// stuck, and the user can decide whether to click again.
const MAX_ATTEMPTS = 3;

// How far back the "must differ" check reaches. The rotation the user asked
// for is per product, and a bulk upload alone can add 50 captions for one
// product -- a window of a handful would let caption 51 echo caption 1.
const HISTORY_LIMIT = 50;

// One caption + five hashtags for one product, different from everything this
// product has already been posted with. Used by the upload desk's "Generate AI"
// button; nothing is saved here -- the caption only lands in the database when
// the admin sends the video.
export async function POST(request: NextRequest) {
  const unauthorized = await requireAuth();
  if (unauthorized) return unauthorized;

  const parsed = captionRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: formatZodError(parsed.error) }, { status: 400 });
  }
  const { productId, currentCaption, currentHashtags } = parsed.data;

  const [product] = await db.select().from(products).where(eq(products.id, productId));
  if (!product) {
    return NextResponse.json({ error: "Produk tidak ditemukan." }, { status: 404 });
  }
  // The buy line is mandatory on every upload, so a product without a link can
  // never be sent -- and its caption budget can't be computed either.
  const affiliateUrl = product.affiliateUrl?.trim() ?? "";
  if (!/^https?:\/\/\S+$/i.test(affiliateUrl)) {
    return NextResponse.json({ error: "Link affiliate produk ini belum ada atau tidak valid." }, { status: 400 });
  }

  const [settingsRow] = await db.select().from(aiSettings).where(eq(aiSettings.id, AI_SETTINGS_ID));
  if (!settingsRow) {
    return NextResponse.json({ error: "Belum ada API key AI tersimpan. Isi dulu di tab Settings." }, { status: 400 });
  }

  const providerOrder = (settingsRow.providerOrder || ["gemini", "groq", "openrouter", "deepseek"]) as AiProvider[];
  const keys = {
    geminiApiKey: settingsRow.geminiApiKey,
    geminiModel: settingsRow.geminiModel,
    groqApiKey: settingsRow.groqApiKey,
    openrouterApiKey: settingsRow.openrouterApiKey,
    deepseekApiKey: settingsRow.deepseekApiKey,
  };

  const facts = buildProductFacts(
    {
      productName: product.productName,
      price: product.price,
      sales: product.sales,
      rating: product.rating,
      category: product.category,
      subcategory: product.subcategory,
      toko: product.toko,
      dikirim_dari: product.dikirim_dari,
    },
    true
  );

  // Room left beside the longest possible buy line, so the caption fits
  // Threads' 500 characters whichever term the rotation hands out.
  const maxBlockChars = captionBudget(affiliateUrl);

  // What the new caption must differ from: the box's current content, then this
  // product's videos newest first (bulk uploads included). Read from
  // video_contents -- that is where every posted caption lives now.
  const history = await db
    .select({ caption: videoContents.caption, hashtags: videoContents.hashtags })
    .from(videoContents)
    .where(and(eq(videoContents.productId, productId), isNotNull(videoContents.caption)))
    .orderBy(desc(videoContents.createdAt))
    .limit(HISTORY_LIMIT);

  const avoid: CaptionCandidate[] = [];
  if (currentCaption.trim()) avoid.push({ caption: currentCaption, hashtags: currentHashtags });
  for (const row of history) {
    if (row.caption?.trim()) avoid.push({ caption: row.caption, hashtags: row.hashtags ?? [] });
  }

  try {
    let accepted: CaptionCandidate | null = null;
    let lastCandidate: CaptionCandidate | null = null;
    let lastReason: string | null = null;
    // Rejected attempts go to the front of the prompt's avoid list: without
    // them, the next attempt is blind to what just failed and tends to repeat it.
    const rejectedThisRun: CaptionCandidate[] = [];

    for (let attempt = 0; attempt < MAX_ATTEMPTS && !accepted; attempt++) {
      const prompt = compileCaptionPrompt({
        productName: product.productName,
        category: product.category,
        productFactsLine: facts.promptLine,
        avoid: [...rejectedThisRun, ...avoid],
        maxBlockChars,
      });

      // 0.9: lexical variety is the whole objective here.
      const response = await generateWithFallback(providerOrder, keys, prompt, [], 0.9);
      const raw = parseCaptionAndHashtags(response.text);
      if (!raw) continue;

      const contract = enforceCaptionContract(raw, maxBlockChars);
      if (!contract.value) {
        lastReason = contract.problem;
        continue;
      }

      const verdict = isTooSimilar(contract.value, avoid);
      lastCandidate = contract.value;
      if (!verdict.tooSimilar) {
        accepted = contract.value;
      } else {
        lastReason = verdict.reason;
        rejectedThisRun.unshift(contract.value);
      }
    }

    if (!accepted && !lastCandidate) {
      return NextResponse.json(
        { error: `AI tidak mengembalikan caption yang bisa dipakai${lastReason ? ` (${lastReason})` : ""}. Coba lagi.` },
        { status: 502 }
      );
    }

    // Attempts ran out but there is a candidate: hand it over flagged rather
    // than discard a call that already spent quota.
    const stillSimilar = !accepted;
    let result = (accepted ?? lastCandidate)!;

    // Check, then try once to rephrase: a fresh caption can smuggle in a banned
    // claim or an invented number, and nothing else screens it.
    let violations = checkCaptionPolicy(result.caption, facts.knownNumbers);
    if (violations.length > 0) {
      try {
        const rephrased = await generateWithFallback(providerOrder, keys, buildCaptionRephrasePrompt(result.caption, violations), []);
        const newCaption = parseCaptionResponse(rephrased.text);
        const candidate = newCaption ? { ...result, caption: newCaption.replace(/#[\p{L}\p{N}_]+/gu, "").replace(/\s+/g, " ").trim() } : null;
        // A rephrase that blows the length budget would trade a warning for a
        // Threads post that can never publish -- keep the original then.
        if (candidate?.caption && captionBlockLength(candidate) <= maxBlockChars) {
          result = candidate;
          violations = checkCaptionPolicy(result.caption, facts.knownNumbers);
        }
      } catch {
        // Best-effort: keep the caption and surface the violation as a warning.
      }
    }

    const warnings = [
      ...formatPolicyViolations(violations),
      ...(stillSimilar && lastReason ? [`${lastReason} Klik Generate lagi kalau mau versi yang lebih berbeda.`] : []),
    ];

    return NextResponse.json({ caption: result.caption, hashtags: result.hashtags, warnings, stillSimilar });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Gagal generate caption." },
      { status: 502 }
    );
  }
}

import type { PolicyViolation } from "./policyCheck";
import { REQUIRED_HASHTAGS } from "@root/lib/postText";

export interface CaptionCandidate {
  caption: string;
  hashtags: string[];
}

// Exactly 5 unique hashtags, and the caption itself must carry none. The upload
// desk enforces the same count on hand-written captions (lib/postText.ts), so
// the two paths can never disagree about what a valid caption is.
export const REQUIRED_HASHTAG_COUNT = REQUIRED_HASHTAGS;

// Word overlap above this counts as "the same caption reworded". Deliberately
// not 1.0: an exact-match-only rule is trivially satisfied by adding an
// exclamation mark or swapping one synonym, which is exactly the evasion the
// user asked to prevent. 0.7 leaves room for a genuinely different sentence
// about the same product to share connective words.
const CAPTION_OVERLAP_LIMIT = 0.7;

// Sharing this many of five hashtags means the combination was not really
// rebuilt. Overlap of 1-2 is fine (the most relevant tags recur naturally), so
// 4 is the first count that reads as a copy.
const HASHTAG_OVERLAP_LIMIT = 4;

export function normalizeHashtag(tag: string): string {
  return tag.replace(/^#+/, "").trim().toLowerCase();
}

// Lowercase, strip punctuation, collapse whitespace. Everything the similarity
// check compares runs through this first, so "Keren!!" and "keren" are the same
// string rather than two "different" captions.
export function normalizeCaption(caption: string): string {
  return caption
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function wordSet(caption: string): Set<string> {
  return new Set(normalizeCaption(caption).split(" ").filter(Boolean));
}

// Jaccard over word sets: shared words / total distinct words. Symmetric, so
// padding a caption with filler can't sneak past by making one side longer.
function captionOverlap(a: string, b: string): number {
  const setA = wordSet(a);
  const setB = wordSet(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let shared = 0;
  for (const word of setA) if (setB.has(word)) shared++;
  const union = setA.size + setB.size - shared;
  return union === 0 ? 0 : shared / union;
}

function hashtagOverlap(a: string[], b: string[]): number {
  const setB = new Set(b.map(normalizeHashtag));
  return a.map(normalizeHashtag).filter((t) => setB.has(t)).length;
}

export interface SimilarityVerdict {
  tooSimilar: boolean;
  /** Human-readable reason, surfaced to the user when every attempt fails. */
  reason: string | null;
}

// THE enforcement point for "must be different from before" -- the rotation
// the user asked for on generated captions.
//
// The prompt asks the AI for variety and lists what to avoid, but an
// instruction is a request, not a guarantee -- the model can and does return
// near-copies. This function is what actually holds the rule, so the route
// must reject on it rather than trusting the prompt.
export function isTooSimilar(candidate: CaptionCandidate, previous: CaptionCandidate[]): SimilarityVerdict {
  for (const prev of previous) {
    if (normalizeCaption(candidate.caption) === normalizeCaption(prev.caption)) {
      return { tooSimilar: true, reason: "Caption sama persis dengan versi sebelumnya." };
    }

    const overlap = captionOverlap(candidate.caption, prev.caption);
    if (overlap > CAPTION_OVERLAP_LIMIT) {
      return {
        tooSimilar: true,
        reason: `Caption terlalu mirip versi sebelumnya (${Math.round(overlap * 100)}% kata sama).`,
      };
    }

    const shared = hashtagOverlap(candidate.hashtags, prev.hashtags);
    if (shared >= HASHTAG_OVERLAP_LIMIT) {
      return {
        tooSimilar: true,
        reason: `Kombinasi hashtag hampir sama (${shared} dari ${candidate.hashtags.length} hashtag berulang).`,
      };
    }
  }
  return { tooSimilar: false, reason: null };
}

function tryParse(raw: string): CaptionCandidate | null {
  try {
    const parsed = JSON.parse(raw);
    const caption = typeof parsed?.caption === "string" ? parsed.caption.trim() : "";
    const hashtags = Array.isArray(parsed?.hashtags)
      ? parsed.hashtags.filter((h: unknown): h is string => typeof h === "string")
      : [];
    if (!caption || hashtags.length === 0) return null;
    return { caption, hashtags };
  } catch {
    return null;
  }
}

// Providers wrap JSON in prose often enough that a salvage step pays for
// itself: take the outermost {...} and try again.
export function parseCaptionAndHashtags(rawText: string): CaptionCandidate | null {
  const direct = tryParse(rawText);
  if (direct) return direct;

  const first = rawText.indexOf("{");
  const last = rawText.lastIndexOf("}");
  if (first !== -1 && last > first) return tryParse(rawText.slice(first, last + 1));

  return null;
}

export interface CaptionContractResult {
  value: CaptionCandidate | null;
  problem: string | null;
}

/** Characters the caption + hashtag block takes in the posted text. */
export function captionBlockLength(candidate: CaptionCandidate): number {
  const tags = candidate.hashtags.map((h) => `#${normalizeHashtag(h)}`).join(" ");
  return candidate.caption.length + 2 + tags.length;
}

// Normalises what the AI returned into the shape the rest of the app assumes,
// or explains why it can't. Deduplicates and strips leading '#' rather than
// rejecting outright -- those are cosmetic slips the model makes constantly,
// and a repair here is cheaper than another request against a 20/day quota.
// A wrong hashtag COUNT, or a caption too long to fit Threads beside the buy
// line, is not repairable, so those are rejected.
export function enforceCaptionContract(candidate: CaptionCandidate, maxBlockChars?: number): CaptionContractResult {
  const seen = new Set<string>();
  const hashtags: string[] = [];
  for (const raw of candidate.hashtags) {
    const tag = normalizeHashtag(raw);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    hashtags.push(tag);
  }

  if (hashtags.length !== REQUIRED_HASHTAG_COUNT) {
    return {
      value: null,
      problem: `AI mengembalikan ${hashtags.length} hashtag unik, seharusnya tepat ${REQUIRED_HASHTAG_COUNT}.`,
    };
  }

  // Hashtags inside the caption text would show twice -- keep the stored value clean.
  const caption = candidate.caption.replace(/#[\p{L}\p{N}_]+/gu, "").replace(/\s+/g, " ").trim();
  if (!caption) {
    return { value: null, problem: "Caption kosong setelah hashtag dibersihkan dari teksnya." };
  }

  const value = { caption, hashtags };
  if (maxBlockChars !== undefined && captionBlockLength(value) > maxBlockChars) {
    return {
      value: null,
      problem: `Caption terlalu panjang (${captionBlockLength(value)} karakter, maksimal ${maxBlockChars} agar muat di Threads).`,
    };
  }

  return { value, problem: null };
}

export interface CaptionPromptInput {
  productName: string;
  category: string;
  /** FAKTA PRODUK line from buildProductFacts() -- the only figures the AI may cite. */
  productFactsLine: string;
  /** Captions to steer away from: what is on screen plus this product's recent videos. */
  avoid: CaptionCandidate[];
  /** Hard ceiling for caption + hashtags, from captionBudget() in lib/postText.ts. */
  maxBlockChars: number;
}

// How many past captions are written into the prompt. The similarity check
// itself runs against far more (see the caption route) -- the prompt only
// needs enough to show the model what "already used" looks like, and every
// line here is paid for on each of up to three attempts.
export const PROMPT_AVOID_LIMIT = 10;

// One small prompt for one caption + five hashtags for a product video that
// goes out on TikTok, Instagram, YouTube Shorts, Threads and Facebook.
export function compileCaptionPrompt(input: CaptionPromptInput): string {
  const avoidList = input.avoid
    .slice(0, PROMPT_AVOID_LIMIT)
    .map((a, i) => `${i + 1}. Caption: "${a.caption}" | Hashtag: ${a.hashtags.map((h) => `#${normalizeHashtag(h)}`).join(" ")}`)
    .join("\n");

  const avoidBlock = avoidList
    ? `\nCAPTION YANG SUDAH DIPAKAI UNTUK PRODUK INI -- DILARANG MENGULANG. Caption baru WAJIB berbeda nyata (bukan sekadar tukar satu kata atau tambah tanda baca), dan kombinasi hashtag WAJIB berbeda -- boleh overlap maksimal 2 hashtag paling relevan, sisanya harus baru:\n${avoidList}\n`
    : "";

  return `Tulis SATU caption baru dan TEPAT ${REQUIRED_HASHTAG_COUNT} hashtag untuk video jualan produk berikut. Video ini diposting di TikTok, Instagram, YouTube Shorts, Threads, dan Facebook.

PRODUK: ${input.productName}
KATEGORI: ${input.category}
${input.productFactsLine || "TIDAK ADA fakta terverifikasi untuk produk ini -- jangan sebut angka apa pun (harga, jumlah terjual, rating, ukuran)."}

TUJUAN: bikin penonton tertarik lalu membeli, dengan ajakan yang wajar.
Baris link beli SUDAH ditambahkan otomatis di atas caption -- JANGAN menulis link, URL, "link di bio", "klik link", atau "cek keranjang" di caption.
GAYA BAHASA: gaul/kekinian -- bahasa anak muda Indonesia terkini, ekspresif dan hidup. Slang secukupnya sesuai konteks, jangan dipaksakan di tiap kalimat.
${avoidBlock}
ATURAN WAJIB:
- Bahasa Indonesia, singkat, catchy, menarik.
- Sertakan 2-4 emoji yang relevan dengan produk, menyatu dengan kalimat.
- Caption + ${REQUIRED_HASHTAG_COUNT} hashtag totalnya MAKSIMAL ${input.maxBlockChars} karakter.
- Field "caption" HANYA teks caption. JANGAN menaruh hashtag apa pun di dalamnya.
- Tepat ${REQUIRED_HASHTAG_COUNT} hashtag unik yang relevan dengan produk dan kategorinya, huruf kecil, tanpa spasi, tanpa tanda # ganda.
- Jangan mengarang angka (harga, diskon, jumlah terjual, rating, ukuran) di luar FAKTA PRODUK.

Balas HANYA JSON valid, tanpa penjelasan apa pun:
{"caption": string, "hashtags": string[]}`;
}

// Same targeted-fix shape the old generate flow used: name the offending
// phrases, ask for the minimum rewrite.
export function buildCaptionRephrasePrompt(caption: string, violations: PolicyViolation[]): string {
  const list = violations.map((v) => `- "${v.match}" (${v.category}): ${v.suggestion}`).join("\n");
  return `
Caption berikut punya frasa yang melanggar kebijakan compliance:
"${caption}"

PELANGGARAN YANG WAJIB DIPERBAIKI:
${list}

Tulis ulang caption ini, perbaiki HANYA frasa yang melanggar, pertahankan nada, emoji, dan pesan lain apa adanya. Jangan sertakan hashtag di dalamnya. Balas HANYA dengan JSON berbentuk {"caption": "..."} berisi caption baru, tidak ada teks lain di luar JSON itu.
`.trim();
}

function tryCaptionOnly(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed?.caption === "string" && parsed.caption.trim() ? parsed.caption.trim() : null;
  } catch {
    return null;
  }
}

// The provider layer forces JSON mode on every call (see providers.ts), so a
// rephrase comes back as {"caption": "..."}. Salvage the outermost {...} when
// the model wraps it in prose; a bare string is accepted as a last resort.
export function parseCaptionResponse(rawText: string): string | null {
  const direct = tryCaptionOnly(rawText);
  if (direct) return direct;

  const first = rawText.indexOf("{");
  const last = rawText.lastIndexOf("}");
  if (first !== -1 && last > first) {
    const extracted = tryCaptionOnly(rawText.slice(first, last + 1));
    if (extracted) return extracted;
  }

  const trimmed = rawText.trim().replace(/^["']|["']$/g, "");
  return trimmed || null;
}

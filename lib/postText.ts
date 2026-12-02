// The text a video is posted with, per platform -- shared by the posting
// providers (server) and the upload desk (browser preview, copy, length check),
// so what the admin sees before sending is exactly what gets published.
//
// Pure and dependency-free on purpose: it is imported by the client bundle.

import type { SchedulerPlatform } from "@root/lib/scheduler/types";

// The rotated lead-ins for the buy line. Approved by the user 2026-12-02.
// Deliberately free of promises not every product can keep ("Stok Terbatas",
// "Diskon 50%", "Gratis Ongkir").
export const LINK_TERMS = [
  "Beli Disini",
  "Checkout Murah",
  "Promo Diskon",
  "Cek Harga Promo",
  "Order Sekarang",
  "Link Belanja",
  "Klik Untuk Beli",
  "Dapatkan Disini",
  "Belanja Hemat",
  "Cek Produknya",
  "Langsung Checkout",
  "Lihat Detail",
] as const;

// What TikTok, Instagram and YouTube get instead of the link: a URL in their
// captions is dead text (not clickable, not copyable), and links to another
// marketplace are widely reported to cost reach.
export const BIO_LINE = "Link di bio 🔗";

// Only these platforms make a caption link clickable, so only they get it.
const LINK_PLATFORMS: ReadonlySet<SchedulerPlatform> = new Set<SchedulerPlatform>(["threads", "facebook_page"]);

// Threads rejects a post over 500 characters, and nothing would retry it into
// success -- the binding limit of the five (TikTok/IG 2,200, YouTube 5,000).
export const THREADS_MAX_CHARS = 500;

export const REQUIRED_HASHTAGS = 5;

export function buildLinkLine(term: string, url: string): string {
  return `${term} : ${url.trim()}`;
}

export interface PostTextSource {
  caption: string | null;
  hashtags: string[] | null;
  /** Null for every video uploaded before the upload desk existed. */
  linkLine: string | null;
}

function formatHashtags(hashtags: string[] | null): string {
  return (hashtags ?? [])
    .map((h) => h.replace(/^#+/, "").trim())
    .filter(Boolean)
    .map((h) => `#${h}`)
    .join(" ");
}

export function composePostText(video: PostTextSource, platform: SchedulerPlatform): string {
  // Legacy rows: exactly what the providers always sent, byte for byte --
  // including each hashtag as its own paragraph. Changing how hundreds of
  // already-queued videos read was not part of this change.
  if (!video.linkLine) {
    return [video.caption, ...(video.hashtags ?? []).map((h) => `#${h}`)].filter(Boolean).join("\n\n");
  }
  const head = LINK_PLATFORMS.has(platform) ? video.linkLine : BIO_LINE;
  return [head, video.caption?.trim(), formatHashtags(video.hashtags)].filter(Boolean).join("\n\n");
}

/** Length as Threads will see it -- the longest of the five variants. UTF-16
 *  length over-counts emoji, which errs on the side of never being rejected. */
export function threadsLength(video: PostTextSource): number {
  return composePostText(video, "threads").length;
}

/** The longest possible buy line for this URL, whichever term the bag hands
 *  out -- what a caption must leave room for before the term is known. */
export function maxLinkLineLength(url: string): number {
  const longestTerm = Math.max(...LINK_TERMS.map((t) => t.length));
  return buildLinkLine("x".repeat(longestTerm), url).length;
}

/** Characters left for caption + hashtags (incl. the blank line between them)
 *  so that every term still fits Threads with this URL. */
export function captionBudget(url: string): number {
  return THREADS_MAX_CHARS - maxLinkLineLength(url) - 2;
}

// Splits what the admin typed into caption and hashtags. Hashtags may sit
// anywhere in the text; they are lifted out and de-duplicated
// case-insensitively. Line breaks the admin chose are kept -- only spaces left
// behind by a removed tag are tidied.
export function splitCaptionAndHashtags(text: string): { caption: string; hashtags: string[] } {
  const seen = new Set<string>();
  const hashtags: string[] = [];
  for (const m of text.matchAll(/#([\p{L}\p{N}_]+)/gu)) {
    const key = m[1].toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    hashtags.push(m[1]);
  }
  const caption = text
    .replace(/#[\p{L}\p{N}_]+/gu, "")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { caption, hashtags };
}

/** The inverse, for putting an AI result back into the editable box. */
export function joinCaptionAndHashtags(caption: string, hashtags: string[]): string {
  const tags = formatHashtags(hashtags);
  return [caption.trim(), tags].filter(Boolean).join("\n\n");
}

const ANGLE_CODE_PATTERN = /^[A-Z0-9]{2,5}-\d{3}$/;

export function isValidAngleCode(code: string): boolean {
  return ANGLE_CODE_PATTERN.test(code);
}

/** "agl", 7 -> "AGL-007". Returns null when the initials are not 2-5 letters/digits. */
export function buildAngleCode(initials: string, angleNo: number): string | null {
  const prefix = initials.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,5}$/.test(prefix)) return null;
  if (!Number.isInteger(angleNo) || angleNo < 1 || angleNo > 999) return null;
  return `${prefix}-${String(angleNo).padStart(3, "0")}`;
}

/** Caption without a leading angle code -- for places a viewer reads first,
 *  like the YouTube title. */
export function stripAngleCode(caption: string, angleCode: string | null): string {
  if (!angleCode) return caption;
  const trimmed = caption.trimStart();
  return trimmed.startsWith(angleCode) ? trimmed.slice(angleCode.length).trimStart() : caption;
}

// A shuffled bag: every term is handed out once before any repeats, and the
// same term never comes twice in a row -- not even across the boundary where
// the bag is refilled. In a bulk upload consecutive videos land on the same
// account one after another, so a repeat there is exactly what a viewer
// scrolling the profile would notice.
export function createTermBag(random: () => number = Math.random) {
  let bag: string[] = [];
  let last: string | null = null;

  const refill = () => {
    bag = [...LINK_TERMS];
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    if (bag[0] === last && bag.length > 1) {
      const j = 1 + Math.floor(random() * (bag.length - 1));
      [bag[0], bag[j]] = [bag[j], bag[0]];
    }
  };

  return {
    next(): string {
      if (bag.length === 0) refill();
      const term = bag.shift()!;
      last = term;
      return term;
    },
  };
}

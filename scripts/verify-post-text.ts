// Post text per platform + buy-line rotation + caption contract.
//
//   node ./node_modules/tsx/dist/cli.mjs scripts/verify-post-text.ts
//
// Pure: no database, no network, no AI quota. Exercises the REAL functions the
// posting providers and the upload desk call -- composePostText(),
// youtubeTitle(), createTermBag(), captionBudget(), enforceCaptionContract(),
// checkCaptionPolicy() -- not reimplementations of them.

import type { VideoContent } from "@shared/schema";
import {
  BIO_LINE,
  LINK_TERMS,
  THREADS_MAX_CHARS,
  buildAngleCode,
  buildLinkLine,
  captionBudget,
  composePostText,
  createTermBag,
  joinCaptionAndHashtags,
  splitCaptionAndHashtags,
  stripAngleCode,
  threadsLength,
} from "@root/lib/postText";
import { youtubeTitle } from "@root/lib/scheduler/providers/buffer";
import { enforceCaptionContract } from "@root/lib/content-generator/captionRegen";
import { checkCaptionPolicy } from "@root/lib/content-generator/policyCheck";
import type { SchedulerPlatform } from "@root/lib/scheduler/types";

let failed = false;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `\n        ${detail}`}`);
  if (!cond) failed = true;
}

const PLATFORMS: SchedulerPlatform[] = ["tiktok", "instagram", "youtube", "threads", "facebook_page"];
const URL = "https://s.shopee.co.id/AbCdEf1234";

// The exact function both providers used before this change, copied verbatim
// from git history -- the reference legacy output must match byte for byte.
function legacyCaptionText(video: { caption: string | null; hashtags: string[] | null }): string {
  return [video.caption, ...(video.hashtags ?? []).map((h) => `#${h}`)].filter(Boolean).join("\n\n");
}

console.log("Video lama (link_line kosong) -- teks tidak berubah:\n");
const legacyFixtures = [
  { caption: "Serum ringan banget, cepat meresap ✨", hashtags: ["serum", "skincare", "glowing", "racun", "kulit"] },
  { caption: "Baris satu\nbaris dua", hashtags: [] },
  { caption: null, hashtags: ["a", "b"] },
  { caption: "", hashtags: null },
];
for (const [i, f] of legacyFixtures.entries()) {
  const same = PLATFORMS.every((p) => composePostText({ ...f, linkLine: null }, p) === legacyCaptionText(f));
  check(`fixture ${i + 1}: identik di kelima platform`, same);
}

console.log("\nVideo baru (dengan baris link):\n");
const linkLine = buildLinkLine("Checkout Murah", URL);
const fresh = { caption: "AGL-007 Serumnya ringan banget 😍✨", hashtags: ["serum", "#skincare", "glowing", "racunshopee", "kulitsehat"], linkLine };
const expectedTail = "AGL-007 Serumnya ringan banget 😍✨\n\n#serum #skincare #glowing #racunshopee #kulitsehat";
check("Threads = link + caption + hashtag", composePostText(fresh, "threads") === `${linkLine}\n\n${expectedTail}`, JSON.stringify(composePostText(fresh, "threads")));
check("Facebook = link + caption + hashtag", composePostText(fresh, "facebook_page") === `${linkLine}\n\n${expectedTail}`);
for (const p of ["tiktok", "instagram", "youtube"] as const) {
  const text = composePostText(fresh, p);
  check(`${p}: baris "${BIO_LINE}", tanpa URL`, text === `${BIO_LINE}\n\n${expectedTail}` && !text.includes("http"), JSON.stringify(text));
}
check("format baris link = 'Istilah : URL'", linkLine === `Checkout Murah : ${URL}`);

console.log("\nJudul YouTube:\n");
const asVideo = (v: Partial<VideoContent>) => ({ caption: null, angleCode: null, linkLine: null, ...v }) as VideoContent;
const title = youtubeTitle(asVideo({ caption: fresh.caption, angleCode: "AGL-007", linkLine }));
check("tanpa kode angle di depan", title === "Serumnya ringan banget 😍✨", JSON.stringify(title));
check("tanpa link", !title.includes("http") && !title.includes("Checkout"));
check("video lama: judul tetap dari caption apa adanya", youtubeTitle(asVideo({ caption: "Halo\ndunia" })) === "Halo dunia");
check("kode yang bukan di depan tidak disentuh", stripAngleCode("Lihat AGL-007 ini", "AGL-007") === "Lihat AGL-007 ini");

console.log("\nRotasi istilah:\n");
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
for (const [label, random] of [["seeded", seeded(42)], ["Math.random", Math.random]] as const) {
  const bag = createTermBag(random);
  const draws = Array.from({ length: 10_000 }, () => bag.next());
  let adjacent = 0;
  for (let i = 1; i < draws.length; i++) if (draws[i] === draws[i - 1]) adjacent++;
  let fullCycles = true;
  for (let i = 0; i + LINK_TERMS.length <= draws.length; i += LINK_TERMS.length) {
    if (new Set(draws.slice(i, i + LINK_TERMS.length)).size !== LINK_TERMS.length) fullCycles = false;
  }
  check(`${label}: 0 istilah berulang berurutan dalam 10.000 tarikan`, adjacent === 0, `${adjacent} kali`);
  check(`${label}: tiap putaran memakai ke-${LINK_TERMS.length} istilah`, fullCycles);
}

console.log("\nBatas Threads:\n");
const budget = captionBudget(URL);
const tags = ["aaaa", "bbbb", "cccc", "dddd", "eeee"];
const tagLen = tags.map((t) => `#${t}`).join(" ").length;
const atBudget = "x".repeat(budget - tagLen - 2);
const everyTermFits = LINK_TERMS.every((t) => threadsLength({ caption: atBudget, hashtags: tags, linkLine: buildLinkLine(t, URL) }) <= THREADS_MAX_CHARS);
check(`caption tepat di batas (${budget}) muat dengan istilah apa pun`, everyTermFits);
const longest = LINK_TERMS.reduce((a, b) => (b.length > a.length ? b : a));
check(
  "satu karakter lebih -> istilah terpanjang melewati 500",
  threadsLength({ caption: atBudget + "x", hashtags: tags, linkLine: buildLinkLine(longest, URL) }) > THREADS_MAX_CHARS
);
check(
  "kontrak AI menolak caption yang melewati batas",
  enforceCaptionContract({ caption: atBudget + "x", hashtags: tags }, budget).value === null &&
    enforceCaptionContract({ caption: atBudget, hashtags: tags }, budget).value !== null
);

console.log("\nCaption yang diketik admin:\n");
const typed = splitCaptionAndHashtags("Baris satu #Serum\nbaris dua #skincare #serum\n\n\n#a #b #c");
check("hashtag diangkat dari mana saja + duplikat (beda huruf besar) dibuang", typed.hashtags.join(",") === "Serum,skincare,a,b,c", typed.hashtags.join(","));
check("baris baru pilihan admin dipertahankan", typed.caption === "Baris satu\nbaris dua", JSON.stringify(typed.caption));
const round = splitCaptionAndHashtags(joinCaptionAndHashtags("Halo 😍", ["a", "b", "c", "d", "e"]));
check("hasil AI -> kotak -> kirim tetap sama", round.caption === "Halo 😍" && round.hashtags.length === 5);

console.log("\nKode angle:\n");
check("'agl', 7 -> AGL-007", buildAngleCode("agl", 7) === "AGL-007");
check("inisial 1 huruf ditolak", buildAngleCode("A", 1) === null);
check("inisial 6 huruf ditolak", buildAngleCode("ABCDEF", 1) === null);
check("nomor 1000 ditolak", buildAngleCode("AGL", 1000) === null);

console.log("\nCek kebijakan caption:\n");
const known = ["45000"];
check("angka karangan di caption tertangkap", checkCaptionPolicy("Udah terjual 12.500 pcs lho 😍", known).some((v) => v.category === "Statistik tak terverifikasi"));
check("harga asli tidak ditandai", checkCaptionPolicy("Cuma 45.000 aja 😍", known).length === 0);
check("klaim absolut tertangkap", checkCaptionPolicy("Dijamin glowing!", known).some((v) => v.category === "Klaim absolut"));

if (failed) {
  console.log("\nADA YANG GAGAL");
  process.exit(1);
}
console.log("\nSemua lulus.");

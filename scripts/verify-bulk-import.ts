// Bulk upload: reading the caption sheet and matching it to numbered videos.
//
//   node ./node_modules/tsx/dist/cli.mjs scripts/verify-bulk-import.ts
//
// Pure: no database, no network. Runs the REAL parsing/matching the dialog
// runs (client/src/lib/bulkImport.ts), against CSV text shaped like what Excel
// and Qwen actually produce, and a real .xlsx built in memory.

import JSZip from "jszip";
import { readSheet } from "read-excel-file/node";
import {
  captionForRow,
  detectLayout,
  extractEntries,
  matchBulk,
  parseCsvText,
  parseEntryNumber,
  parseFileNumber,
  type SheetRows,
} from "@root/client/src/lib/bulkImport";
import { buildAngleCode } from "@root/lib/postText";

let failed = false;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `\n        ${detail}`}`);
  if (!cond) failed = true;
}

const URL = "https://s.shopee.co.id/AbCdEf1234";
const TAGS = "#serum #skincare #glowing #racunshopee #kulitsehat";
const file = (name: string) => ({ name });

console.log("Nomor dari nama file:\n");
check("1.mp4 / 01.mp4 / 001.MOV -> 1", [parseFileNumber("1.mp4"), parseFileNumber("01.mp4"), parseFileNumber("001.MOV")].every((n) => n === 1));
check("50.mp4 -> 50", parseFileNumber("50.mp4") === 50);
check("'video 1.mp4' ditolak", parseFileNumber("video 1.mp4") === null);
check("'1 (1).mp4' ditolak (salinan Windows)", parseFileNumber("1 (1).mp4") === null);
check("'0.mp4' ditolak", parseFileNumber("0.mp4") === null);

console.log("\nNomor dari sel:\n");
check("'AGL-010' -> 10", parseEntryNumber("AGL-010") === 10);
check("'Angle 10' -> 10", parseEntryNumber("Angle 10") === 10);
check("'10' -> 10", parseEntryNumber("10") === 10);
check("'Video 3 v2' ambigu -> null", parseEntryNumber("Video 3 v2") === null);

console.log("\nCSV:\n");
const qwenCsv = `﻿No,Angle,Prompt Google Flow,Caption\n1,Before-After,"A woman...","Kulit kusam? Coba ini 😍✨ ${TAGS}"\n2,Demo,"Close-up...","Teksturnya kayak air,\nlangsung meresap 💧 ${TAGS}"\n`;
const qwenRows = parseCsvText(qwenCsv);
const qwenLayout = detectLayout(qwenRows);
check("BOM dibuang, kolom 'No' dikenali", qwenLayout.mapping.no === 0, JSON.stringify(qwenLayout));
check("kolom 'Angle' (nama angle) TIDAK dipakai sebagai nomor", qwenLayout.mapping.no !== 1);
check("kolom Caption dikenali", qwenLayout.mapping.caption === 3);
const qwenEntries = extractEntries(qwenRows, qwenLayout);
check("2 baris terbaca", qwenEntries.length === 2, JSON.stringify(qwenEntries));
check("emoji utuh", qwenEntries[0]?.text.includes("😍✨") ?? false);
check("baris baru di dalam tanda kutip utuh", qwenEntries[1]?.text.startsWith("Teksturnya kayak air,\nlangsung") ?? false, JSON.stringify(qwenEntries[1]?.text));

const excelSemicolon = `Nomor;Caption;Hashtag\n1;Ringan banget 😍;serum, skincare, glowing, racunshopee, kulitsehat\n2;"Pakai pagi; malam ✨";#a #b #c #d #e\n`;
const semiRows = parseCsvText(excelSemicolon);
const semiLayout = detectLayout(semiRows);
check("pemisah ';' (Excel Indonesia) terdeteksi", semiLayout.mapping.no === 0 && semiLayout.mapping.caption === 1 && semiLayout.mapping.hashtags === 2, JSON.stringify(semiLayout));
const semiEntries = extractEntries(semiRows, semiLayout);
check("kolom hashtag 'a, b, c' digabung jadi #a #b #c", semiEntries[0]?.text === "Ringan banget 😍\n\n#serum #skincare #glowing #racunshopee #kulitsehat", JSON.stringify(semiEntries[0]?.text));
check("';' di dalam tanda kutip tidak memotong kolom", semiEntries[1]?.text.startsWith("Pakai pagi; malam ✨") ?? false);

const noHeader = parseCsvText(`1,"Caption pertama ${TAGS}"\n2,"Caption kedua ${TAGS}"\n`);
const noHeaderLayout = detectLayout(noHeader);
check("tanpa judul kolom: kolom angka ditebak sebagai nomor", !noHeaderLayout.hasHeader && noHeaderLayout.mapping.no === 0 && noHeaderLayout.mapping.caption === 1, JSON.stringify(noHeaderLayout));
check("tanpa judul kolom: baris pertama ikut terbaca", extractEntries(noHeader, noHeaderLayout).length === 2);
const captionWordFirst = parseCsvText(`1,"Caption pertama ini bukan judul ${TAGS}"\n2,"Kedua ${TAGS}"\n`);
check("caption yang memuat kata 'Caption' tidak disangka baris judul", !detectLayout(captionWordFirst).hasHeader);

const withLink = parseCsvText(`no,caption\n1,"Beli Disini : [Link Affiliate]\nKulit kusam? 😍 ${TAGS}"\n2,"Checkout : https://shopee.co.id/x\nMantap ${TAGS}"\n`);
const linkEntries = extractEntries(withLink, detectLayout(withLink));
check("baris link bawaan Qwen dibuang (aplikasi menulisnya sendiri)", linkEntries.every((e) => !/link|http/i.test(e.text)), JSON.stringify(linkEntries));

console.log("\nPencocokan:\n");
const entries = [
  { no: 1, rawNo: "1", text: `Caption satu soal tekstur 😍 ${TAGS}` },
  { no: 2, rawNo: "2", text: `Rahasia kulit cerah tiap pagi ✨ #a #b #c #d #e` },
  { no: 3, rawNo: "3", text: `Caption tiga ${TAGS}` },
  { no: 3, rawNo: "AGL-003", text: `Caption tiga lagi ${TAGS}` },
  { no: 4, rawNo: "4", text: "Hashtag kurang #a #b #c #d" },
  { no: 6, rawNo: "6", text: `Caption enam ${TAGS}` },
  { no: null, rawNo: "x", text: "tanpa nomor" },
];
const files = [file("1.mp4"), file("2.mp4"), file("03.mp4"), file("4.mp4"), file("5.mp4"), file("klip.mp4")];
const m = matchBulk(files, entries, { affiliateUrl: URL, angleCodeFor: null });
const row = (no: number) => m.rows.find((r) => r.no === no)!;
check("1 siap", row(1).blocking.length === 0, row(1).blocking.join());
check("2 siap", row(2).blocking.length === 0, row(2).blocking.join());
check("03.mp4 cocok dengan nomor 3, tapi caption ganda diblokir", row(3).file?.name === "03.mp4" && row(3).blocking.some((b) => b.includes("ganda")));
check("4: hashtag 4/5 diblokir", row(4).blocking.includes("Hashtag 4/5"), row(4).blocking.join());
check("5: video tanpa caption diblokir", row(5).blocking.includes("Caption tidak ada"));
check("6: caption tanpa video diblokir", row(6).blocking.includes("Video tidak ada"));
check("klip.mp4 dilaporkan tidak dikenali", m.unrecognizedFiles.map((f) => f.name).join() === "klip.mp4");
check("baris tanpa nomor dilaporkan", m.unnumberedEntries.length === 1);
check("urut 1..6", m.rows.map((r) => r.no).join() === "1,2,3,4,5,6");

const twins = matchBulk([file("1.mp4"), file("2.mp4")], [
  { no: 1, rawNo: "1", text: `Serum ini ringan banget buat kulit kusam ${TAGS}` },
  { no: 2, rawNo: "2", text: `Serum ini ringan banget buat kulit kusam! #a #b #c #d #e` },
], { affiliateUrl: URL, angleCodeFor: null });
check("caption kembar = peringatan, bukan blokir", twins.rows[1].blocking.length === 0 && twins.rows[1].warnings.some((w) => w.includes("No 1")), JSON.stringify(twins.rows[1]));

// Budget for this URL is 445 (caption + blank line + hashtags): 390 + 2 + 50
// fits, and "AGL-001 " adds the 8 that push it over.
const long = "x".repeat(390);
const codeFor = (no: number) => buildAngleCode("AGL", no)!;
const fits = matchBulk([file("1.mp4")], [{ no: 1, rawNo: "1", text: `${long} ${TAGS}` }], { affiliateUrl: URL, angleCodeFor: null });
const withCode = matchBulk([file("1.mp4")], [{ no: 1, rawNo: "1", text: `${long} ${TAGS}` }], { affiliateUrl: URL, angleCodeFor: codeFor });
check("caption 390 huruf muat tanpa kode angle",fits.rows[0].blocking.length === 0, fits.rows[0].blocking.join());
check("... tapi kode angle ikut dihitung dan bisa membuatnya terlalu panjang", withCode.rows[0].blocking.some((b) => b.startsWith("Terlalu panjang")), withCode.rows[0].blocking.join());
const stored = captionForRow(`Halo 😍 ${TAGS}`, "AGL-007");
check("kode angle ditaruh di depan caption yang disimpan", stored.caption === "AGL-007 Halo 😍" && stored.hashtags.length === 5, JSON.stringify(stored));

console.log("\nExcel (.xlsx asli, dibuat di memori):\n");
async function buildXlsx(rows: (string | number)[][]): Promise<Buffer> {
  const strings: string[] = [];
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const sheetRows = rows
    .map((r, ri) => {
      const cells = r
        .map((v, ci) => {
          const ref = `${String.fromCharCode(65 + ci)}${ri + 1}`;
          if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
          strings.push(v);
          return `<c r="${ref}" t="s"><v>${strings.length - 1}</v></c>`;
        })
        .join("");
      return `<row r="${ri + 1}">${cells}</row>`;
    })
    .join("");
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`);
  zip.file("xl/worksheets/sheet1.xml", `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`);
  zip.file("xl/sharedStrings.xml", `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join("")}</sst>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

const xlsx = await buildXlsx([
  ["No", "Angle", "Caption + Hashtag"],
  [1, "Before-After", `Kulit kusam? Coba ini 😍✨ ${TAGS}`],
  [2, "Demo", `Teksturnya kayak air 💧 #a #b #c #d #e`],
]);
const xlsxRows = (await readSheet(xlsx)) as SheetRows;
const xlsxLayout = detectLayout(xlsxRows);
const xlsxEntries = extractEntries(xlsxRows, xlsxLayout);
check("judul 'Caption + Hashtag' dikenali sebagai caption", xlsxLayout.mapping.caption === 2 && xlsxLayout.mapping.no === 0, JSON.stringify(xlsxLayout));
check("nomor numerik Excel terbaca", xlsxEntries.map((e) => e.no).join() === "1,2", JSON.stringify(xlsxEntries));
check("emoji dari Excel utuh", xlsxEntries[0]?.text.includes("😍✨") ?? false);
const xlsxMatch = matchBulk([file("1.mp4"), file("2.mp4")], xlsxEntries, { affiliateUrl: URL, angleCodeFor: null });
check("Excel -> 2 baris siap kirim", xlsxMatch.rows.every((r) => r.blocking.length === 0), JSON.stringify(xlsxMatch.rows));

if (failed) {
  console.log("\nADA YANG GAGAL");
  process.exit(1);
}
console.log("\nSemua lulus.");

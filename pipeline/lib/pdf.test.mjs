import { test } from "node:test";
import assert from "node:assert/strict";
import { findPdfLink, extractPdfText } from "./pdf.js";

/** Minimal PDF with one text line per page (offsets computed, so it's valid). */
function makePdf(pages) {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  pages.forEach((t, i) => {
    const s = `BT /F1 12 Tf 72 720 Td (${t}) Tj ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${s.length} >>\nstream\n${s}\nendstream`);
  });
  let out = "%PDF-1.4\n";
  const at = objs.map((o, i) => {
    const pos = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return pos;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}

test("extractPdfText reads every page in order", async () => {
  const text = await extractPdfText(makePdf(["Guidance on responsible AI adoption", "Second page"]));
  assert.equal(text, "Guidance on responsible AI adoption\nSecond page");
});

test("extractPdfText returns nothing for bytes that aren't a PDF", async () => {
  assert.equal(await extractPdfText(new TextEncoder().encode("<html>Not found</html>")), "");
});

test("findPdfLink takes the first matching link on the page's own host", () => {
  const page = "https://brdr.hkma.gov.hk/eng/doc-ldg/current/20261015-4-EN";
  const html = `<body>
    <a href="/scripts/viewer.html?file=IR-1.pdf">viewer</a>
    <a href="https://evil.example/doc-ldg/docId/getPdf/x.pdf">elsewhere</a>
    <a href="/eng/doc-ldg/docId/getPdf/20261015-4-EN/20261015-4-EN.pdf">PDF</a></body>`;
  assert.equal(findPdfLink(html, page, "/doc-ldg/docId/getPdf/"), "https://brdr.hkma.gov.hk/eng/doc-ldg/docId/getPdf/20261015-4-EN/20261015-4-EN.pdf");
  assert.equal(findPdfLink("<p>none</p>", page, "/getPdf/"), null);
});

// Text from a PDF linked on an item's page, for sources whose pages hold only
// the title and date (sources.yaml `pdf_link`, e.g. HKMA circulars, #64).

import { parseHTML } from "linkedom";
import { extractText } from "unpdf";

/** First link on the page matching `pattern` (URL regex string), on the page's own host; else null. */
export function findPdfLink(html, pageUrl, pattern) {
  const re = new RegExp(pattern);
  const { document } = parseHTML(html);
  for (const a of document.querySelectorAll("a[href]")) {
    let u;
    try {
      u = new URL(a.getAttribute("href"), pageUrl);
    } catch {
      continue;
    }
    if (u.host === new URL(pageUrl).host && re.test(u.href)) return u.href;
  }
  return null;
}

/** Text of the whole PDF, or "" when it can't be parsed or holds only scans. */
export async function extractPdfText(bytes) {
  try {
    const { text } = await extractText(bytes, { mergePages: false });
    return text
      .join("\n")
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/ ?\n ?/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  } catch {
    return "";
  }
}

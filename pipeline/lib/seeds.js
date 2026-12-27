// Seed URLs and re-checks (#31) — pure. Tested by seeds.test.mjs.
//
// Seeds: landmark pages on allow-listed sources that sit outside rolling
// feed/sitemap windows, curated in data/seed-urls.yaml. A seed must belong to
// a listed, non-blocked source and be on that source's own host (its homepage
// host, or one of its `hosts`), so seeding can never widen the allow-list.
//
// Re-checks: items stored under an older prompt, re-fetched and re-analysed a
// few at a time (within the daily Gemini budget): "irrelevant" ones so items
// the v3 Financial Services scope now accepts aren't lost, and published ones
// so new fields (v4 risks, #55) are backfilled without ever downgrading them.

import { canonicalUrl, itemId } from "./text-pure.js";

const hostOf = (u) => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); // as canonicalUrl does
  } catch {
    return null;
  }
};

/** Hosts a source's content may come from: its homepage host plus any `hosts`. */
export const sourceHosts = (src) => new Set([hostOf(src.homepage), ...[].concat(src.hosts || []).map((h) => String(h).toLowerCase().replace(/^www\./, ""))].filter(Boolean));

/**
 * Validate seed entries against the allow-list. Returns { seeds, rejected }:
 * seeds = [{ id, url, sourceId, title?, publishedAt? }] not yet stored; rejected = [{ url, reason }].
 */
export function planSeeds(entries, sources, knownIds = new Set()) {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const seeds = [];
  const rejected = [];
  const seen = new Set();
  for (const e of entries || []) {
    const url = e?.url;
    const src = byId.get(e?.source);
    if (!url || !src) {
      rejected.push({ url, reason: `unknown source ${e?.source}` });
      continue;
    }
    if (src.status === "blocked" || src.status === "pending") {
      rejected.push({ url, reason: `source ${src.id} is ${src.status}` });
      continue;
    }
    let canon;
    try {
      canon = canonicalUrl(url);
    } catch {
      rejected.push({ url, reason: "bad url" });
      continue;
    }
    if (!sourceHosts(src).has(hostOf(canon))) {
      rejected.push({ url, reason: `host not on source ${src.id}` });
      continue;
    }
    const id = itemId(canon);
    if (knownIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    // Fetched as written; id from the canonical URL. A curated `published`
    // date (YYYY-MM-DD) wins over the page's, for pages with no usable date;
    // a curated `title` likewise, for pages whose <title> is only the site name.
    const pub = e.published instanceof Date ? e.published.toISOString().slice(0, 10) : String(e.published || "");
    const published = /^\d{4}-\d{2}-\d{2}$/.test(pub) ? `${pub}T00:00:00.000Z` : null;
    seeds.push({ id, url: String(url).trim(), sourceId: src.id, ...(e.title ? { title: String(e.title).trim() } : {}), ...(published ? { publishedAt: published } : {}) });
  }
  return { seeds, rejected };
}

const PUBLISHED = new Set(["summarised", "headline-only"]);
// The last prompt version that changed what counts as relevant (v3, FS scope, #31).
export const SCOPE_VERSION = 3;
// Re-check order: published without risk tags, other published, irrelevant.
const group = (i) => (PUBLISHED.has(i.status) ? (Array.isArray(i.classification?.risks) ? 1 : 0) : 2);

/**
 * Stored items to re-analyse under a newer `promptVersion`, at most `limit`:
 * published items (summarised, headline-only) from any unblocked source, so a
 * new prompt field such as risks (#55) is backfilled; then "irrelevant" items
 * from news, industry or vendor sources or a financial-services source (#31),
 * but only those analysed before SCOPE_VERSION, since later prompts didn't
 * change what counts as relevant (#61). Published items with no risk tags come
 * first, then other published items, then irrelevant ones; newest first within
 * each group. Each keeps its id, title and dates so the record is replaced in place.
 */
export function pickRechecks(items, sources, { limit = 0, promptVersion }) {
  if (!limit) return [];
  const byId = new Map(sources.map((s) => [s.id, s]));
  return items
    .filter((i) => (i.provenance?.promptVersion ?? 0) < (PUBLISHED.has(i.status) ? promptVersion : i.status === "irrelevant" ? Math.min(promptVersion, SCOPE_VERSION) : 0))
    .filter((i) => !((i.recheck?.promptVersion ?? 0) >= promptVersion)) // already tried (page unavailable, or kept on re-check)
    .filter((i) => {
      const s = byId.get(i.sourceId);
      return s && s.status !== "blocked" && (PUBLISHED.has(i.status) || ["news", "industry", "vendor"].includes(s.authority) || s.sector === "financial-services");
    })
    .sort((a, b) => group(a) - group(b) || String(b.publishedAt || b.fetchedAt).localeCompare(String(a.publishedAt || a.fetchedAt)))
    .slice(0, limit)
    .map((i) => ({ id: i.id, url: i.url, sourceId: i.sourceId, title: i.title, publishedAt: i.publishedAt ?? null, fetchedAt: i.fetchedAt, recheck: true }));
}

const RANK = { summarised: 2, "headline-only": 1 };

/**
 * The record to store for a re-check. A re-check never downgrades a published
 * item: when the new analysis ranks lower (summarised > headline-only > the
 * rest), the stored item is kept as it was, with only the new risks tags (#55)
 * and subject jurisdictions (v5) added, and `recheck` marking it done for this
 * prompt version.
 */
export function mergeRecheck(prev, next, { promptVersion, now = new Date().toISOString() }) {
  if (!prev || (RANK[next.status] ?? 0) >= (RANK[prev.status] ?? 0)) return next;
  const risks = next.classification?.risks ?? prev.classification?.risks ?? [];
  const jurisdictions = next.classification?.jurisdictions ?? prev.classification?.jurisdictions;
  return { ...prev, classification: { ...prev.classification, risks, ...(jurisdictions ? { jurisdictions } : {}) }, recheck: { promptVersion, keptOver: next.status, at: now } };
}

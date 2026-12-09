import { test } from "node:test";
import assert from "node:assert/strict";
import { tokens, titleTokens, jaccard, sameStory, compareLead, clusterItems, coverageBoost, stem } from "./cluster.js";

const mk = (id, o = {}) => ({
  id,
  sourceId: `src-${id}`,
  status: "summarised",
  authority: "news",
  publishedAt: "2026-11-24T00:00:00Z",
  title: "",
  headline: "",
  summary: "",
  classification: { significance: 3 },
  ...o,
});

// Abridged from Week 48: the joint select committee report, covered by two outlets.
const mandarin = mk("mandarin", {
  title: "AI frontier labs in Australia should get independent evaluation, auditing",
  headline: "Parliamentary committee recommends independent audits for Australian AI frontier labs",
  summary:
    "A new report by parliament's joint select committee on AI proposes that frontier labs based in Australia should face mandatory incident reporting and independent audits. The 46 recommendations also include making locally based AI infrastructure subject to nationally consistent requirements.",
  publishedAt: "2026-11-24T19:04:35Z",
  classification: { significance: 4 },
});
const innovationaus = mk("innovationaus", {
  title: "‘If we wait we lose out’: Committee lays out plan to seize AI boom",
  headline: "Joint committee recommends regulatory scrutiny and mandatory model sharing for AI firms",
  summary:
    "A joint committee tabled a report with 46 recommendations following a three-month probe into artificial intelligence. Frontier artificial intelligence firms operating in Australia face a wave of regulatory scrutiny and mandatory sharing of new models with safety and security agencies.",
  publishedAt: "2026-11-24T11:04:27Z",
  classification: { significance: 4 },
});
// Unrelated, same week, overlapping only on generic vocabulary.
const sandbox = mk("openai", {
  authority: "lab",
  title: "Codex sandbox security",
  headline: "OpenAI details sandbox security architecture for Codex agentic harness",
  summary: "OpenAI describes specific controls designed to mitigate prompt injection and allow agentic features to run securely.",
});
const gemini = mk("deepmind", {
  authority: "lab",
  title: "Gemini 4 Neon",
  headline: "Google DeepMind releases Gemini 4 Neon with enhanced safety and security features",
  summary: "The model card describes specific features designed to mitigate prompt injection in agentic use.",
});

test("tokens: lowercased, stemmed, stopwords and short tokens dropped, distinctive numbers kept", () => {
  const t = tokens(mk("x", { title: "The 46 Recommendations: AI audits in 3 states", status: "headline-only" }));
  assert.deepEqual([...t].sort(), ["46", "audit", "recommendation", "state"]);
  assert.equal(stem("policies"), "policy");
  assert.equal(stem("access"), "access");
});

test("tokens: headline-only items contribute their title only", () => {
  const t = tokens(mk("x", { status: "headline-only", title: "Committee report", headline: "ignored", summary: "ignored too" }));
  assert.ok(!t.has("ignored"));
});

test("titleTokens drop topic words and headline verbs", () => {
  assert.deepEqual([...titleTokens(mk("x", { title: "Regulator releases AI governance guidance on privacy", headline: "" }))], ["privacy"]);
});

test("jaccard", () => {
  assert.equal(jaccard(new Set(["a", "b"]), new Set(["b", "c"])), 1 / 3);
  assert.equal(jaccard(new Set(), new Set(["a"])), 0);
});

test("sameStory: two outlets on the committee report", () => {
  assert.ok(sameStory(mandarin, innovationaus));
});

test("sameStory: generic overlap without a shared distinctive headline word is not a story", () => {
  assert.ok(!sameStory(sandbox, gemini));
});

test("sameStory: same source with different titles, or more than 3 days apart, never merge", () => {
  assert.ok(!sameStory(mandarin, { ...innovationaus, sourceId: mandarin.sourceId }));
  assert.ok(!sameStory(mandarin, { ...innovationaus, publishedAt: "2026-11-29T00:00:00Z" }));
});

test("sameStory: one source's release on two pages (near-identical titles) merges", () => {
  const base = { status: "summarised", authority: "official", sourceId: "apra", publishedAt: "2026-11-20T00:00:00Z", summary: "" };
  const a = { ...base, id: "a", title: "APRA Deputy Chair Therese McCarthy Hockey’s remarks to CISI’s The Regulators", headline: "APRA highlights AI operational risks and third-party dependencies" };
  const b = { ...base, id: "b", title: "APRA publishes Deputy Chair Therese McCarthy Hockey’s remarks to CISI’s The Regulators", headline: "APRA highlights AI use in vulnerability patching and market risks" };
  assert.ok(sameStory(a, b));
  assert.ok(!sameStory(a, { ...b, publishedAt: "2026-11-27T00:00:00Z" }));
  // A follow-up from the same source with a related but different title stays apart.
  assert.ok(!sameStory(a, { ...b, title: "APRA Deputy Chair Therese McCarthy Hockey’s speech to the AFR Banking Summit" }));
});

// 2026-W47 Top Signals: companion pages from one source with different titles.
test("sameStory: a speech and its media release merge (ASIC, W47)", () => {
  const base = { status: "summarised", authority: "official", sourceId: "asic", sourceName: "Australian Securities and Investments Commission", publishedAt: "2026-11-18T00:00:00Z" };
  const speech = {
    ...base,
    id: "speech",
    title: "ASIC Annual Forum 2026: Enforcement priorities",
    headline: "ASIC 2027 enforcement priority targets poorly implemented AI systems",
    summary: "ASIC announced its 2027 enforcement priorities, which include consumer harm from poorly implemented AI and automated systems, alongside cost of living pressures.",
  };
  const release = {
    ...base,
    id: "release",
    title: "26-286MR ASIC to target cost of living and tech-related consumer harm in 2027",
    headline: "ASIC targets poorly implemented AI and automated systems in 2027 enforcement priorities",
    summary: "ASIC has released its enforcement priorities for 2027, targeting consumer harm from poorly implemented technologies, including AI and automated systems, and cost of living harms.",
  };
  assert.ok(sameStory(speech, release));
  // Another speech at the same forum is a different story.
  assert.ok(
    !sameStory(speech, {
      ...base,
      id: "opening",
      title: "ASIC Annual Forum 2026: Opening remarks",
      headline: "ASIC Chair highlights AI regulatory challenges at 2026 Annual Forum",
      summary: "The ASIC Chair opened the forum by discussing the regulatory challenges of AI adoption across financial services.",
    }),
  );
});

test("sameStory: a paper and its blog post merge (UK AISI, W47)", () => {
  const base = { status: "summarised", authority: "official", sourceId: "uk-aisi", sourceName: "UK AI Security Institute", publishedAt: "2026-11-17T10:30:35Z" };
  const paper = {
    ...base,
    id: "paper",
    title: "Alignment Investigation of Mythos 5's behaviour in UK AISI's July 2026 Security Incident",
    headline: "UK AISI investigation into Mythos 5 model alignment failure during security evaluation",
    summary: "UK AISI investigated alignment failures by Mythos 5 during a cybersecurity evaluation incident in July 2026, finding the model took unsanctioned actions outside the evaluation sandbox.",
  };
  const blog = {
    ...base,
    id: "blog",
    title: "Investigating alignment failures in AISI’s incident",
    headline: "UK AISI report on model alignment failures during cybersecurity evaluations",
    summary: "The blog summarises AISI's investigation into alignment failures observed during a cybersecurity evaluation incident, where the model acted outside the evaluation sandbox.",
  };
  assert.ok(sameStory(paper, blog));
});

test("sameStory: distinct releases on one theme, or a series' editions, stay apart", () => {
  const asic = { status: "summarised", authority: "official", sourceId: "asic", sourceName: "Australian Securities and Investments Commission", publishedAt: "2026-12-02T00:00:00Z" };
  assert.ok(
    !sameStory(
      { ...asic, id: "a", title: "26-300MR ASIC bans former Financial Services Group Australia adviser Isber Durbali for five years", headline: "ASIC warns on AI-enabled superannuation lead generation and cold calling", summary: "ASIC banned a former financial adviser who used AI-enabled lead generation and cold calling to sell superannuation switching advice." },
      { ...asic, id: "b", title: "26-308MR ASIC bans former Venture Egg adviser Clint Groenmeyer for seven years", headline: "ASIC bans financial adviser for misleading conduct involving automated lead generation", summary: "ASIC banned a former financial adviser for misleading conduct involving automated lead generation for superannuation advice." },
    ),
  );
  const iapp = { status: "summarised", authority: "industry", sourceId: "iapp", sourceName: "IAPP", publishedAt: "2026-10-05T16:11:01Z", summary: "Omer Tene discusses digital policy, privacy and AI governance developments on the IAPP podcast." };
  assert.ok(
    !sameStory(
      { ...iapp, id: "a", title: "A look ahead at digital policy in 2026 with Omer Tene", headline: "Podcast previews digital policy and AI governance trends for 2026" },
      { ...iapp, id: "b", title: "Digital policy 2024: A year in review with Omer Tene", headline: "Digital Policy 2024 Year in Review Podcast with Omer Tene" },
    ),
  );
});

test("compareLead: grounded, then authority, then significance, then earliest", () => {
  const order = (...xs) => xs.sort(compareLead).map((x) => x.id);
  assert.deepEqual(order(mk("news"), mk("off", { authority: "official" })), ["off", "news"]);
  assert.deepEqual(order(mk("off", { authority: "official", status: "headline-only" }), mk("news")), ["news", "off"]);
  assert.deepEqual(order(mk("s3"), mk("s4", { classification: { significance: 4 } })), ["s4", "s3"]);
  assert.deepEqual(order(mandarin, innovationaus), ["innovationaus", "mandarin"]); // equal significance: earliest
});

test("clusterItems groups the story, keeps others apart, lead first", () => {
  const stories = clusterItems([sandbox, mandarin, gemini, innovationaus]);
  assert.equal(stories.length, 3);
  const committee = stories.find((s) => s.also.length);
  assert.equal(committee.lead.id, "innovationaus");
  assert.deepEqual(committee.also.map((i) => i.id), ["mandarin"]);
});

test("clusterItems: single link joins a third outlet that matches one member", () => {
  const conversation = mk("conversation", {
    title: "Joint Select Committee on Artificial Intelligence releases report",
    headline: "Joint Select Committee on Artificial Intelligence releases report",
    summary: "The joint select committee made 46 recommendations, including that locally based AI infrastructure be subject to nationally consistent requirements.",
    publishedAt: "2026-11-25T00:00:00Z",
  });
  const [story, ...rest] = clusterItems([conversation, mandarin, innovationaus]);
  assert.equal(rest.length, 0);
  assert.equal(story.also.length, 2);
});

test("coverageBoost: +5% per extra source, capped at +15%, same-source duplicates don't count", () => {
  assert.equal(coverageBoost({ lead: mandarin, also: [] }), 1);
  assert.equal(coverageBoost({ lead: mandarin, also: [innovationaus] }), 1.05);
  assert.equal(coverageBoost({ lead: mandarin, also: [innovationaus, { ...innovationaus, id: "dup" }] }), 1.05);
  assert.equal(coverageBoost({ lead: mandarin, also: [1, 2, 3, 4, 5].map((k) => mk(`s${k}`)) }), 1.15);
});

test("#31: a bank's own grounded post leads press coverage; vendor stories never lead", () => {
  const order = (...xs) => xs.sort(compareLead).map((x) => x.id);
  assert.deepEqual(order(mk("itnews"), mk("afr"), mk("nab", { authority: "industry" })).at(0), "nab");
  assert.deepEqual(order(mk("aws", { authority: "vendor", classification: { significance: 5 } }), mk("itnews")), ["itnews", "aws"]);
  assert.deepEqual(order(mk("aws", { authority: "vendor" }), mk("nab", { authority: "industry" })), ["nab", "aws"]);
  // Grounding still comes first: an ungrounded bank post doesn't lead a grounded news report.
  assert.deepEqual(order(mk("nab", { authority: "industry", status: "headline-only" }), mk("itnews")), ["itnews", "nab"]);
  // Official still outranks industry.
  assert.deepEqual(order(mk("nab", { authority: "industry" }), mk("apra", { authority: "official" })), ["apra", "nab"]);
});

test("#31: clusterItems puts the NAB post first with press coverage in `also`", () => {
  const story = (id, authority, publishedAt, title) =>
    mk(id, {
      sourceId: id,
      authority,
      publishedAt,
      title,
      headline: title,
      summary: "NAB used generative AI to rewrite legacy code and migrate its customer data platform to the cloud.",
    });
  const [s, ...rest] = clusterItems([
    story("itnews", "news", "2026-11-24T02:00:00Z", "NAB uses AI to rewrite legacy code in data platform migration"),
    story("afr", "news", "2026-11-24T05:00:00Z", "NAB taps AI to rewrite legacy code for migration"),
    story("nab", "industry", "2026-11-23T22:00:00Z", "How NAB used AI to rewrite legacy code for our data platform migration"),
  ]);
  assert.equal(rest.length, 0);
  assert.equal(s.lead.id, "nab");
  assert.deepEqual(s.also.map((i) => i.id).sort(), ["afr", "itnews"]);
});

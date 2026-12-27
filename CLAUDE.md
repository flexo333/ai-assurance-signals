# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

**AI Assurance Signals** (`aisignals.willbright.link`) is a weekly, fully automated, source-grounded digest of AI assurance and governance developments, with Australia first. Readers are risk & compliance professionals, AI practitioners, and execs/boards. The full plan is in `docs/PLAN.md`; decisions go in `docs/DECISIONS.md`; deferred work in `docs/BACKLOG.md`.

The site is static with no runtime backend. GitHub Actions collects and summarises items daily and publishes an edition each Friday afternoon (AEST/AEDT). Git is the data store (`data/`, from Phase 2).

Sibling project with shared patterns: `flexo333/yt2txt` (Gemini free tier via `@google/genai`, structured output, quota-aware model fallback, pure modules tested with `node --test`).

## Layout

- `site/`: Astro (static, `build.format: directory`, `trailingSlash: always`). `src/layouts/Base.astro` holds the masthead, the AI-generated disclaimer banner (keep it on every page) and the footer. `src/styles/global.css` holds the design tokens (minimal, typographic, system font stacks, one navy accent, dark mode via `prefers-color-scheme`, print styles).
- `sources.yaml`: the allow-list, the only places content can come from.
- `data/`: `items/YYYY/MM/<id>.json` (bot-committed daily), `editions/<YYYY-Www>.json` (bot-committed Fridays by `publish.yml` → `pipeline/edition.mjs`; coverage of one story is grouped by `lib/cluster.js` into the lead entry's `also: [ids]`), `key-dates.yaml` (curated by hand; every entry needs a verified source), and `seed-urls.yaml` (curated landmark URLs on active sources' own hosts, fetched once through the normal pipeline).
- `site/` pages: `/` (latest edition), `/editions/`, `/editions/<id>/`, `/items/<id>/` (the only pages Pagefind indexes), `/search/`, `/financial-services/` (FS stories: flag, theme or `sector: financial-services` source), `/consultations/` (open = grounded closing date ≥ build date), `/key-dates/` (curated + grounded dates from official items), `/risks/` (the `data/risk-register.yaml` register grouped by MIT domain, with tagged-signal counts) and `/risks/<slug>/` (slug is the id with dots as dashes, e.g. `2-2`: MIT definition, APRA mapping, open consultations and stories whose items carry the id in `classification.risks`), `/jurisdictions/` and `/jurisdictions/<code>/` (lowercase code, e.g. `au`: stories by subject jurisdiction, grouped by kind of development), `/sources/`, `/methodology/`, `/about/`. `npm run build` runs `astro build && pagefind --site dist`.
- Schedules: `collect.yml` daily at 06:41 AEDT (collect → commit → redeploy); `publish.yml` Fridays at 15:17 AEDT (edition → commit → redeploy). Both call `deploy.yml` via `workflow_call`, because bot commits don't trigger push workflows.
- `pipeline/`: Node 22 ESM. The data flow is: `collect.yml` (daily) → `build-collect-event.mjs` → the Sydney Lambda (`lambda/handler.mjs`, `action: "collect"` → `collect.mjs`: resolve feed, keyword pre-filter, Readability extract; sources with `method: sitemap` (ASIC, APRA, OIA, Standards Australia, Anthropic, UK AISI, OECD.AI, IAPP, Digital NSW, CSIRO, AICD, NAB, Westpac, Macquarie, ABA, Aware Super) or `method: listing` (Treasury, CommBank, ANZ, AusPayNet, AFR Banking & Finance: links from HTML listing pages) go through the page adapter instead, which fetches each page, dates it from the page itself (with paywalled sources strictly extracting standfirst only) and runs the keyword check on the **body**/standfirst — rejected pages are recorded in `data/seen/sitemap.json` so they aren't re-fetched; sources with `method: citizen-space` (AGD, ACCC, TGA, Health consultation hubs) query Delib Citizen Space's `/api/2.4/json_search_results` JSON API; sources with `pdf_link` (HKMA) read the item's text from the PDF its page links to (`lib/pdf.js`); `method: legislation` queries OPC's OData v4 `/v1/Titles` API and reads static Explanatory Statement / primary EPUB XHTML on `www.legislation.gov.au`) → `process.mjs` (Gemini via `lib/analyse-item.js` → `lib/ground.js` gate) → `data/items/YYYY/MM/<id>.json` committed by the bot. Item `status` is `summarised` (grounded, publishable), `headline-only` (relevant, ungrounded; show title/link/badge only) or `irrelevant`; `classification.risks` holds 0–3 ids from `data/risk-register.yaml`; `classification.jurisdictions` holds 1–3 codes for the jurisdictions the item is *about* (prompt v5), while `item.jurisdiction` is the source's. `rank.js` `subjectJurisdictions` falls back to the source's for untagged items and drives AU sectioning and the AU boost. Bump `PROMPT_VERSION` in `lib/prompt.js` on any prompt or schema change.
- `pipeline/` general: `lib/*.js` are pure modules (mostly dependency-free; `extract.js` uses `linkedom`) with `*.test.mjs` tests (run `cd pipeline && npm ci && node --test` with no path arguments). The site's build-time helpers in `site/src/lib/data.js` are tested the same way (`cd site && npm ci && npm test`; CI runs it in `deploy.yml`). `source-check.mjs` probes every source (robots, feeds, sitemaps) and runs in `.github/workflows/source-check.yml`, both on the runner and via the Sydney Lambda (`lambda/source-check-handler.mjs`). `source-check.mjs` is also imported by the Lambda, so it must have no import-time side effects.
- `infra/pulumi/`: Python Pulumi, static site only, via `flexo333/pulumi-static-site` (pinned to tag v0.4.0: `price_class="PriceClass_All"` (the only class with Australian edges), `error_page_path="/404.html"`) with `spa_mode=False` (a CloudFront Function rewrites `/path/` to `/path/index.html`).
- `.github/workflows/deploy.yml`: the `infra` job (preview on PR, `up` with `upsert` on main) then the `site` job (build; on main also sync to S3 and invalidate CloudFront).

## Infra gotchas

- **The shared ingress stack** `flexo333/flexo333-ingress/prod` (source: `flexo333/my-blog`, `infra/pulumi-ingress/`) owns the `willbright.link` Route53 zone and the GitHub OIDC roles. `infra_role_arn` trusts any branch; `deploy_role_arn` trusts `main` only. Both trust the legacy and the immutable (`owner@id/repo@id`) OIDC `sub` formats.
- **Every AWS resource name must start with `flexo333-`.** The ingress roles' IAM policies are scoped to that prefix. `__main__.py` enforces it for the bucket.
- **GitHub-hosted runners are IP-blocked by many `.gov.au` sites** (govCMS/Akamai resets; 403 from OAIC and AHRC). Changing the User-Agent doesn't help, and we don't spoof it. Fetches of Australian government sources go through `flexo333-aisignals-fetch`, a Lambda in ap-southeast-2 packaged from `pipeline/`. `deploy.yml` runs `npm ci` in `pipeline/` before Pulumi so the package includes `node_modules`.
- The Pulumi stack is `flexo333/prod` in project `flexo333-ai-assurance-signals`, in region `us-east-1` (needed for the CloudFront ACM cert).
- Repo secrets: `PULUMI_ACCESS_TOKEN`, `GEMINI_API_KEY`.

## Tracking

Work items, open questions and follow-ups are **GitHub issues** (labels: `enhancement`, `sources`, `editorial`, `infra`, `follow-up`, `question`). Raise a question as an issue labelled `question` and state the default you chose, so work never blocks. `docs/QUESTIONS.md` and `docs/BACKLOG.md` are historical indexes; decisions still go in `docs/DECISIONS.md`.

## Dev sandbox network

Cloud dev sessions for this repo use the **AI Assurance Signals** environment, which allows every host in `sources.yaml` and `data/seed-urls.yaml` (as of 2026-11-25) except these news hosts, which the environments service refused: `www.afr.com`, `www.reuters.com`, `www.technologyreview.com`, `www.euractiv.com`, `theconversation.com`, `itwire.com` and `www.capitalbrief.com`. Since 2026-11-29 it also allows research and controls hosts for the risk register (#54, #57): MIT AI Risk Repository, arXiv, OWASP GenAI, MITRE ATLAS, CSA, NIST AIRC/CSRC, ISACA, IIA, FSB, BIS, Bank of England, MAS, HKMA, METR and Apollo Research. `brdr.hkma.gov.hk` (HKMA circulars, #64) was added on 2026-12-27. Some sites still block the sandbox themselves (e.g. OAIC and IOSCO return 403; cyber.gov.au resets the connection; airtable.com redirects to the unlisted www.airtable.com). Sources not yet verified are `status: pending` (probed by source-check, never collected). When you add a source on a new host, add the host to the environment too. Node's `fetch` needs `NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt` to go through the proxy. `pipeline/probe-source.mjs` shows a site's sitemaps, listing links and feeds, to help configure adapters.

## Commands

All local commands run through Docker via `make`, so you don't need Node or Python installed: `make dev`, `make build`, `make infra-preview`, `make infra-up`, `make infra-outputs`. In a cloud session you can also run `cd site && npm ci && npm run build` directly.

## Content rules (apply from Phase 2)

- Ingest only from the allow-list in `sources.yaml`. Never from open web search.
- Every LLM summary must carry verbatim quotes that `ground.js` verifies against the source text. If grounding fails, show a headline-only card. Never publish an ungrounded summary.
- Every item carries an authority badge: official, standards, lab, research, industry (banks, insurers, super funds, FS peak bodies), news or vendor (vendor customer stories; never lead a story or Top Signals).
- The site is anonymous: no author attribution.
- Respect robots.txt. Paywalled outlets get headline and standfirst only.

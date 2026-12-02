# housam-honda — project rules (FRONTEND-STANDARD-V1.0)

Standard: Reporting99/devops `frontend-standard/FRONTEND-STANDARD-V1.0.md`.

Engineering system: Reporting99/devops `ENGINEERING.md` (start there; registry id `housam-honda`). Follow its change-impact protocol.

- Routes `app/[lang]/` (exception: root `app/`, no `src/app`); components `src/components/`; page data `src/shared/data/`; config `src/config.js`; locale redirect in `middleware.ts`.
- SEO: `src/lib/{page-metadata,page-jsonld,schema,schema-refs,canonical-url,hreflang-validation,seo-content}.ts`; guards `npm run validate:seo`, `validate:sitemap-url-invariants`. No CMS.
- Lockfile `package-lock.json` is committed (it was gitignored; production installed from an untracked copy).
- Runtime and release are managed outside this repository; do not change process management here.
- Commands (Node 24.22.3 per `.nvmrc`/`engines`, npm): `npm run typecheck` · `npm run lint` · `npm test` · `npm run build` (`--webpack`).
- Never: redesign, change URLs/metadata/JSON-LD/hreflang, expose env values, claim done without command output.

Compliance: `node <devops checkout>/frontend-standard/check.mjs .` from this directory: every mandatory rule (M1–M9) expected, or only the exceptions listed above.

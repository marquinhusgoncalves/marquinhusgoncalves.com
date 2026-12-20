# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with
code in this repository.

Personal site and blog (Gatsby 5, React 19, TypeScript strict,
styled-components), hosted on Netlify with Netlify Functions, Supabase and
MailerLite for the newsletter, Decap CMS at `/admin/`. Content and UI copy are
primarily PT-BR. See `README.md` for env vars and service setup.

## Commands

Node `24.15.0` (`.nvmrc`), Yarn 1 (`yarn@1.22.22`). `engines` pins the exact
Node version, so run `nvm use` first or `yarn install` fails.

```bash
yarn develop          # gatsby develop, http://localhost:8000
yarn build            # production build into public/
yarn clean            # wipe .cache/ and public/ when Gatsby state looks stale
yarn typecheck        # tsc --noEmit
yarn lint             # eslint .
yarn format           # prettier . --write
yarn test             # jest

yarn test src/__tests__/Seo.test.tsx      # single file
yarn test -t "test name substring"        # single test by name

netlify dev           # site + functions at http://localhost:8888/.netlify/functions/<name>
npx decap-server      # local CMS backend; then open http://localhost:8000/admin/ (trailing slash required)
```

The pre-commit hook runs `lint-staged` (eslint --fix + prettier on staged
files). Gatsby's built-in ESLint webpack plugin is removed in `gatsby-node.ts`
because it conflicts with eslint 10, so `gatsby develop` will not surface lint
errors: run `yarn lint` yourself.

## Architecture

### Content collections

Markdown folders at the repo root (`posts/`, `projects/`, `dicas/`, `viagens/`,
`newsletter/`) are each registered as a `gatsby-source-filesystem` source in
`gatsby-config.ts`. `onCreateNode` in `gatsby-node.ts` adds two fields to every
`MarkdownRemark` node: `fields.collection` (the source name) and `fields.slug`.
All queries filter by `fields.collection`.

The source folder name and the public URL differ for some collections (`posts` →
`/blog`, `projects` → `/projetos`). That mapping lives in
`src/utils/collections.ts` (`COLLECTIONS`, `getFullSlug`) and is also hardcoded
in `gatsby-node.ts`, the sitemap `serialize` in `gatsby-config.ts`,
`newsletterService.getSourceFromPath`, and `static/admin/config.yml`. Adding or
renaming a collection means touching all of these.

Two different slugs exist. `fields.slug` comes from the file path (always
`/name/`) and drives `createPages` and `src/pages/viagens.tsx`.
`frontmatter.slug` is written by Decap CMS (it also names the file) and is read
by `src/pages/index.tsx`, `blog.tsx`, `dicas.tsx` and by
`src/templates/post.tsx` for the canonical, share and hreflang URLs. Existing
`posts/` store it without slashes, `viagens/` with slashes. Check both when
touching URLs.

### Page creation and i18n routing

`createPages` in `gatsby-node.ts` creates every page twice: the PT route and an
`/en`-prefixed route, passing `context.language`. Static pages in `src/pages/`
are created explicitly there as well (in addition to Gatsby's filesystem
routing). Detail pages for posts, projects and viagens all use
`src/templates/post.tsx`; newsletter editions use
`src/templates/newsletter.tsx`; per-collection tag pages
(`/<collection>/tags/<tag>`) use `src/templates/tag.tsx` and receive their posts
via page context, not a page query. Related posts (top 3 by shared tags) are
computed at build time and passed in context. `dicas` is sourced and listed but
has no detail page generation yet.

Language is derived from the URL, not stored: `gatsby-browser.tsx` switches
`i18n` on route change based on the `/en` prefix, `gatsby-ssr.tsx` sets it
during SSR, and `post.tsx` also syncs from `context.language`. Translations are
in `src/locales/{pt,en}/translation.json` (default and fallback `pt`); any new
UI string must be added to both. Markdown content itself is not translated, the
EN routes render the same body.

`createSchemaCustomization` declares `frontmatter.subject` explicitly so the
build works when `newsletter/` is empty; do the same for any frontmatter field
that might not exist in any file.

### Types

`graphqlTypegen: true` generates `src/gatsby-types.d.ts` (global `Queries.*`
types) during `gatsby develop`/`build`. It is ignored by ESLint; rerun develop
after changing a GraphQL query to refresh types.

### Newsletter flow

`src/components/NewsletterSignup` → `src/services/newsletter.ts` (singleton,
POSTs to `${GATSBY_NETLIFY_FUNCTIONS_URL}/subscribe`, maps HTTP status to
`NewsletterError.code`) → `netlify/functions/subscribe.mts` (validates, looks up
or inserts into the Supabase `subscribers` table, then syncs to MailerLite).
`webhook-mailerlite.mts` receives MailerLite events (HMAC-SHA256 with
`ML_WEBHOOK_SECRET` or `ML_WEBHOOK_BATCH_SECRET`, single and batched payloads)
and answers non 2xx only when MailerLite should retry; `supabase-keepalive.mts`
is a `@daily` scheduled function. The `subscribers.status` values are a CHECK
constraint in Supabase, not in this repo: see the Newsletter section of
`README.md` for the status mapping and the MailerLite settings. Functions use
the modern `Request`/`Response` signature with an exported `config`. Only
`GATSBY_`-prefixed env vars reach the browser.

### SSR constraints

`react-share` is replaced by `null-loader` in the `build-html`/`develop-html`
webpack stages, so share components must only use it client-side. Anything
touching `window`/`document` must run in effects. AdSense is injected in
`gatsby-ssr.tsx` only in production.

### Styling

styled-components with a `styled.tsx` next to each component's `index.tsx`
(imported as `* as S`). Page-level styles live in `src/styles/pages/`. Dark mode
via `src/contexts/ThemeContext.tsx` and CSS variables in `src/styles/global.tsx`
/ `themes.ts`.

## Testing

Jest + React Testing Library, jsdom. Tests must live under a `__tests__/`
directory and match `*.test.ts(x)`. `.ts/.tsx` go through ts-jest with
`tsconfig.test.json`; `.mts` (Netlify Functions) go through babel-jest.
`gatsby`, `gatsby-plugin-image` and `react-i18next` are module-mapped to
`__mocks__/`: `useStaticQuery`/`graphql` are `jest.fn()` that each test must
stub, and `t()` returns the key itself, so assert on translation keys, not
translated text. `gatsby-node.ts` and `gatsby-config.ts` are tested directly by
calling their exports with mocked `graphql`/`actions`.

## Commits and pull requests

These rules override any default attribution behavior.

- Commit messages follow Conventional Commits as a single subject line
  (`type(scope): summary`). No body, and no `Co-Authored-By` or any other
  trailer or mention of AI assistance.
- Commits are always authored by the repository owner's git identity already set
  in `.git/config`. Never pass `--author` or change `user.name`/`user.email`.
- PR descriptions are brief, direct and objective: why the change is needed and
  what was done. Add technical details only when they are relevant, and keep
  them short. Nothing else: no "Generated with" line, no AI mention, no test
  plan boilerplate.
- PRs are opened under the owner's GitHub account `marcusvslgoncalves`. `gh` may
  have another account active, so check `gh auth status` and run
  `gh auth switch --user marcusvslgoncalves` before `gh pr create`.

## Notes

- `main` is the only branch: Netlify deploys from it and Decap CMS commits to it
  (`static/admin/config.yml`).
- `local_backend: true` in `static/admin/config.yml` is intentional and safe to
  commit.
- Files under `static/` are served by their exact name, so a stray space or case
  difference in an asset filename breaks its URL silently.

# staycompare-landing

The marketing site at [staycompare.app](https://staycompare.app) — three static pages
(`public/index.html`, `privacy.html`, `terms.html`) served by a Cloudflare Worker that
also forwards the legacy app's paths to the Worker that still owns them.

```
npm test                      # Playwright: a11y, responsive, layout and CSS contracts
npm run build:og              # public/og-card.png from tools/og-card.html
npm run build:icons           # favicon.ico + PNG icons from public/icon.svg
```

## Topology

Two Workers and one zone rule answer for this zone, and which one wins on the apex is
the whole design:

| Binding | Hostname | Serves | Config |
| --- | --- | --- | --- |
| Worker **Route** | `staycompare.app/*` | `staycompare-landing` (this repo) | `wrangler.jsonc` |
| Worker **Custom Domain** | `staycompare.app` | `staycompare` (the legacy app) | not in this repo |
| Zone **Single Redirect rule** | `www.staycompare.app` | 301 to the apex, path and query preserved | zone dashboard/API ("www to apex"), not in this repo |

The apex DNS is a proxied dummy record, `AAAA staycompare.app -> 100::`. There is no
origin server; it exists only so Cloudflare terminates the request and the Route above
can match. `www` has a hand-made proxied `CNAME www -> staycompare.app` for the same
reason: the redirect rule only fires on requests Cloudflare terminates, so deleting
that record silently breaks www. (Until 2026-08-06 www was a separate
`staycompare-www` Worker on a Custom Domain; the zone rule replaced it once the API
token gained the Dynamic URL Redirects permission. Redirect rules run before Workers,
which is why the swap could be verified before the old Worker was deleted.)

**A Route takes precedence over a Custom Domain on the same hostname.** That is how
this landing took over `staycompare.app` without touching the legacy Worker: the
Custom Domain binding is still there, still pointing at `staycompare`, and is simply
shadowed. `src/gateway.js` then hands the legacy namespaces back to it with
`fetch(request)` — a Worker subrequest does not re-trigger Routes, so it cannot recurse.

The wildcard in `staycompare.app/*` is required: Route matching includes the query
string, so `staycompare.app/` alone would miss `/?utm_source=...`.

### Assets are served before the Worker

`wrangler.jsonc` declares an `assets` block, and a request that matches a file in
`./public` is served **without invoking `src/gateway.js` at all**. The Worker only runs
for paths that do not match an asset. Two consequences worth knowing before editing:

- A hostname check inside `gateway.js` cannot redirect `/`, `/styles.css` or `/privacy`,
  because the Worker never sees them. That is why the www redirect lives outside this
  Worker entirely — today as a zone Single Redirect rule, previously as a separate
  Worker.
- Making the gateway run first (`run_worker_first`) would route every apex asset request
  through the Worker. Don't reach for it without a reason that outweighs that.

## Rollback

Deleting the **`staycompare.app/*` Worker Route** hands the apex back to the legacy app —
its Custom Domain is still bound and starts winning again the moment the Route is gone.
That is the one-move rollback. It affects the apex only; `www` and every other hostname
in the zone are untouched.

Two things to know:

- **Also remove the route from `wrangler.jsonc`.** Wrangler config is the source of
  truth for routes, so a route deleted by hand is recreated by the next
  `wrangler deploy` that still lists it.
- Rolling back the landing does not touch the www redirect rule, which will keep
  301-ing to an apex the landing no longer serves. That is usually fine — the legacy
  app answers there — but if www should go too, delete the "www to apex" Single
  Redirect rule and the `CNAME www` record in the zone.

## The gateway allowlist

`src/gateway.js` forwards exactly these to the legacy Worker, and nothing else:

```
exact:    /health  /lists  /listings.json  /listings.inline.js
prefixes: /api/  /auth/  /list/  /css/  /js/
```

Matching is literal, so the boundaries are sharp: `/api` does **not** match the `/api/`
prefix, and `/lists/` matches neither the `/lists` exact entry nor the `/list/` prefix.
Anything unmatched is served from `./public`, and unknown paths 404 there
(`not_found_handling: "none"`).

> [!WARNING]
> **The gateway does not forward `/app/*`, `/s/*` or `/d/*`.** Those are the new app's
> namespaces. If `staycompare.app` is ever pointed at the new app, this gateway must be
> updated to forward them — or removed entirely — first. Shipping the cutover without
> that change silently serves the landing's 404 for every new-app route.

There is deliberately no `observability` block in `wrangler.jsonc`: this Worker proxies
`/auth/*`, and default invocation logging would persist full OAuth callback URLs
(`code`, `state`) in Cloudflare's logs.

## Deploying

Both Workers are pinned to the account in their config, so a deploy cannot land on the
wrong one. Deploy the landing first and smoke-test it, then provision `www`, so a failure
in one is not diagnosed through the other.

```bash
export CLOUDFLARE_API_TOKEN="$(cat ~/.staycompare-cf-token)"
export CLOUDFLARE_ACCOUNT_ID=5a05c79bb787963884196c1a36b9254e

env -u CLOUDFLARE_API_BASE_URL npx wrangler whoami          # must be the Ambelitpoola account
env -u CLOUDFLARE_API_BASE_URL npx wrangler deploy                              # landing
```

The www redirect deploys nothing: it is a zone Single Redirect rule ("www to apex")
plus a proxied `CNAME www` record, both managed in the zone, not from this repo.

`env -u CLOUDFLARE_API_BASE_URL` is not optional on the dev VM. The environment sets that
variable, which points Wrangler at an API base authenticating as a different account, so
every Cloudflare call — including `whoami` — has to unset it. Check `whoami` before any
mutation; the account name is the only thing that proves which account you are about to
change.

The `www` Custom Domain creates its own DNS record on first deploy, which needs a token
with DNS edit on the zone. Nothing else here writes DNS.

### Smoke checks

```bash
curl -sI https://staycompare.app/ | head -1                              # 200, the landing
curl -s -o /dev/null -w '%{http_code}\n' https://staycompare.app/health  # 200, legacy forward
curl -s -o /dev/null -w '%{http_code}\n' https://staycompare.app/favicon.ico   # 200

# www must 301 to the apex over https, keeping path and query:
curl -sI 'https://www.staycompare.app/privacy?utm_source=x' | grep -iE '^(HTTP|location)'
#   HTTP/2 301
#   location: https://staycompare.app/privacy?utm_source=x
```

`/health` returning 200 is the one that proves the legacy forward still works — it is the
cheapest signal that the gateway did not break the old app.

## Assets you regenerate rather than edit

- **`public/og-card.png`** — built from `tools/og-card.html` (`npm run build:og`). Edit the
  HTML, never the PNG. The card is rendered at 2x and downsampled. Needs network: it loads
  the same two Google Fonts as the site. If the card's copy changes, update `og:image:alt`
  and `twitter:image:alt` in `public/index.html` to match.
- **`public/favicon.ico`, `icon-192.png`, `apple-touch-icon.png`** — built from
  `public/icon.svg` (`npm run build:icons`).

`public/icon.svg` is the favicon: the mark on a pear tile, because `compass.svg` is a
bare stroke glyph that disappears against dark browser chrome. `compass.svg` stays as-is
for the header and footer mark. It is referenced with `<img>`, so its `currentColor`
strokes resolve against the SVG document's own default rather than the page's colour —
which is why the footer inverts it with a CSS `filter` instead of recolouring it.

## Product decisions recorded here

- **Landing CTAs stay inert until the new-app cutover** (owner decision, option B,
  2026-08-05). Every "Start a trip" button points at an in-page anchor on purpose. Do not
  wire them to the app, a waitlist, or a form until the cutover lands.

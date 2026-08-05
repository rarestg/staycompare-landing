// Landing gateway.
//
// A Worker Route on `staycompare.app/*` takes precedence over the Custom Domain
// that still binds the same hostname to the legacy `staycompare` Worker. Static
// assets in ./public are matched first; anything the landing does not own and
// that belongs to the legacy app is forwarded to it with the original Request.
//
// `fetch(request)` reaches the Worker bound to the Custom Domain. Routes do not
// re-trigger on Worker subrequests, so this cannot recurse.

const LEGACY_EXACT = new Set([
  "/health",
  "/lists",
  "/listings.json",
  "/listings.inline.js",
]);

const LEGACY_PREFIXES = ["/api/", "/auth/", "/list/", "/css/", "/js/"];

function isLegacy(pathname) {
  return (
    LEGACY_EXACT.has(pathname) ||
    LEGACY_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (isLegacy(pathname)) {
      return fetch(request);
    }

    return env.ASSETS.fetch(request);
  },
};

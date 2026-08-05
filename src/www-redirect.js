// www.staycompare.app -> https://staycompare.app (301, path and query preserved).
//
// This is a Worker of its own rather than a hostname check inside `gateway.js`.
// The landing Worker serves ./public through the `assets` binding, and a request
// that matches a static asset is served *before* the Worker runs — so
// `www.staycompare.app/`, `/styles.css`, `/privacy` and friends would return the
// landing page instead of redirecting. Making the gateway run first
// (`run_worker_first`) would put every apex asset request through the Worker to
// fix a hostname the apex never serves; a 10-line Worker on its own route does
// not touch the apex at all.
//
// Rollback: remove the `www.staycompare.app/*` route below and redeploy (or
// delete the Worker). Leaving the DNS record without this route would serve a
// Cloudflare error, so remove the record too.

export default {
  fetch(request) {
    const url = new URL(request.url);

    url.protocol = "https:";
    url.hostname = "staycompare.app";
    url.port = "";

    return Response.redirect(url.toString(), 301);
  },
};

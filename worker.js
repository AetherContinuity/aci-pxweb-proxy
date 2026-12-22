// aci-pxweb-proxy
// Proxy for PxWeb APIs (Tilastokeskus StatFin, Verohallinto Vero,
// Luonnonvarakeskus LUKE).
//
// PxWeb needs POST with a JSON body to return data; GET on the same URL
// returns table metadata. This worker forwards both verbatim.
//
// Usage:
//   GET  /?up=statfin&p=StatFin/klv/14lj.px          -> table metadata
//   POST /?up=statfin&p=StatFin/klv/14lj.px          -> data (body = PxWeb query JSON)
//   POST /?up=vero&p=Vero/Vero__Valmistevero/vvt_010.px
//   GET  /?up=luke&p=LUKE/maa/kanmun/0100_kanmun.px
//
// Optional: &fmt=csv  overrides response.format in the body.

const UPSTREAMS = {
  // Tilastokeskus. Note capitalisation: PxWeb
  statfin: "https://pxdata.stat.fi/PxWeb/api/v1/fi/",
  // Verohallinto. Note capitalisation: PXWeb
  vero: "https://vero2.stat.fi/PXWeb/api/v1/fi/",
  // Luonnonvarakeskus. Agriculture, forestry, fisheries, game.
  // Current path format is short codes like StatFin (LUKE/maa/kanmun/...).
  // Older published links use long folder names containing spaces
  // ("LUKE/02 Maatalous/..."); those are encoded below and still resolve.
  luke: "https://statdb.luke.fi/PxWeb/api/v1/fi/",
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function err(msg, status = 400) {
  return new Response(JSON.stringify({ error: msg }), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }

    const url = new URL(request.url);
    const up = url.searchParams.get("up") || "statfin";
    const p = url.searchParams.get("p");
    const fmt = url.searchParams.get("fmt");

    if (!UPSTREAMS[up]) {
      return err(`Unknown upstream: ${up}. Use: ${Object.keys(UPSTREAMS).join(", ")}`);
    }
    if (!p) {
      return err("Missing parameter: p (e.g. p=StatFin/klv/14lj.px)");
    }
    // Space is allowed because LUKE's older table paths contain folder names
    // such as "02 Maatalous". Traversal and absolute paths stay blocked.
    if (p.includes("..") || p.startsWith("/") || !/^[A-Za-z0-9_ ./-]+$/.test(p)) {
      return err("Invalid path in p");
    }

    // Encode each segment so spaces become %20. Unreserved characters
    // (letters, digits, _ . - ) pass through unchanged, so existing StatFin
    // and Vero paths are byte-identical to before.
    const target =
      UPSTREAMS[up] + p.split("/").map(encodeURIComponent).join("/");

    let init;
    if (request.method === "POST") {
      let body;
      try {
        body = await request.json();
      } catch {
        return err("Body is not valid JSON");
      }

      // An empty query means "select all" and PxWeb rejects it once the cell
      // count exceeds 300 000. Fail fast instead of forwarding a request that
      // is guaranteed to error.
      if (!Array.isArray(body.query) || body.query.length === 0) {
        return err(
          "Empty query. PxWeb reads this as select-all and rejects it over " +
          "the 300 000 cell limit. GET the same path first to list variable " +
          "codes, then select values."
        );
      }

      if (fmt) {
        body.response = { ...(body.response || {}), format: fmt };
      } else if (!body.response) {
        body.response = { format: "json-stat2" };
      }

      init = {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // PxWeb rejects some default agents — same trap as Fingrid.
          "User-Agent": "curl/8.5.0",
          Accept: "application/json",
        },
        body: JSON.stringify(body),
      };
    } else {
      init = {
        method: "GET",
        headers: { "User-Agent": "curl/8.5.0", Accept: "application/json" },
      };
    }

    let upstream;
    try {
      upstream = await fetch(target, init);
    } catch (e) {
      return err(`Upstream fetch failed: ${e.message}`, 502);
    }

    const text = await upstream.text();

    const headers = new Headers(CORS);
    headers.set(
      "Content-Type",
      upstream.headers.get("Content-Type") || "application/json"
    );
    headers.set("X-PxWeb-Status", String(upstream.status));
    headers.set("X-PxWeb-Target", target);

    return new Response(text, { status: upstream.status, headers });
  },
};

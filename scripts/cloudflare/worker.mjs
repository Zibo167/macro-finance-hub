const MAX_BODY_BYTES = 16384;
const ALLOWED_HOST = "macro.zibo-zhou.top";
const ALLOWED_ORIGIN = "https://" + ALLOWED_HOST;

function jsonError(status, message) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store, max-age=0",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/private/")) {
      return env.ASSETS.fetch(request);
    }
    if (url.protocol !== "https:" || url.hostname !== ALLOWED_HOST) {
      return jsonError(403, "invalid_origin");
    }
    if (request.method !== "GET" && request.method !== "POST") {
      return jsonError(405, "method_not_allowed");
    }
    if (!env.TUNNEL_ORIGIN || !env.TUNNEL_PROXY_SECRET) {
      return jsonError(503, "unavailable");
    }

    let bodyBytes;
    if (request.method === "POST") {
      if (request.headers.get("Origin") !== ALLOWED_ORIGIN) {
        return jsonError(403, "invalid_origin");
      }
      const lenHeader = request.headers.get("Content-Length");
      if (lenHeader && (!/^\d+$/.test(lenHeader) || Number(lenHeader) > MAX_BODY_BYTES)) {
        return jsonError(413, "payload_too_large");
      }
      const buf = await request.arrayBuffer();
      if (buf.byteLength > MAX_BODY_BYTES) {
        return jsonError(413, "payload_too_large");
      }
      bodyBytes = buf;
    }

    const upstreamUrl = new URL(url.pathname + url.search, env.TUNNEL_ORIGIN);
    const headers = new Headers();
    for (const name of ["Accept", "Content-Type", "Cookie", "Origin", "Sec-Fetch-Site", "X-Private-CSRF"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    headers.set("X-Forwarded-Proto", "https");
    headers.set("X-Macro-Tunnel-Secret", env.TUNNEL_PROXY_SECRET);
    if (bodyBytes !== undefined) {
      headers.set("Content-Length", String(bodyBytes.byteLength));
    }

    try {
      const upstream = await fetch(upstreamUrl.toString(), {
        method: request.method,
        headers,
        body: bodyBytes,
        redirect: "manual",
        cf: { cacheTtl: 0, cacheEverything: false },
      });
      const contentType = upstream.headers.get("Content-Type") || "";
      if (upstream.status >= 520 || (upstream.status === 502 && !contentType.includes("application/json"))) {
        return jsonError(503, "unavailable");
      }

      const outHeaders = new Headers();
      for (const name of ["Content-Type", "Content-Disposition", "Retry-After"]) {
        const value = upstream.headers.get(name);
        if (value) outHeaders.set(name, value);
      }
      if (typeof upstream.headers.getSetCookie === "function") {
        for (const cookie of upstream.headers.getSetCookie()) {
          outHeaders.append("Set-Cookie", cookie);
        }
      }
      outHeaders.set("Cache-Control", "private, no-store, max-age=0");
      outHeaders.set("Pragma", "no-cache");
      outHeaders.set("X-Content-Type-Options", "nosniff");
      outHeaders.set("X-Frame-Options", "DENY");
      outHeaders.set("Referrer-Policy", "no-referrer");
      outHeaders.set("Cross-Origin-Resource-Policy", "same-origin");
      outHeaders.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      outHeaders.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");

      return new Response(upstream.status === 204 ? null : upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    } catch {
      return jsonError(503, "unavailable");
    }
  },
};

var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// football-api.js
var HOST = "football-live-streaming-api.p.rapidapi.com";
var CACHE_KEY = "matches:v1";
var WIB = "Asia/Jakarta";
var json = /* @__PURE__ */ __name((body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Admin-Token",
    "Cache-Control": "public, max-age=30, s-maxage=30"
  }
}), "json");
function getKeys(env) {
  return [...new Set([...(env.RAPIDAPI_KEYS || "").split(","), env.RAPIDAPI_KEY || ""].map((v) => v.trim()).filter(Boolean))];
}
__name(getKeys, "getKeys");
function wibDateParts(date = /* @__PURE__ */ new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: WIB,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}
__name(wibDateParts, "wibDateParts");
function updatedAtWib(date = /* @__PURE__ */ new Date()) {
  const parts = wibDateParts(date);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00+07:00`;
}
__name(updatedAtWib, "updatedAtWib");
function rowsOf(payload) {
  if (Array.isArray(payload)) return payload;
  for (const key of ["matches", "data", "results", "response"]) if (Array.isArray(payload?.[key])) return payload[key];
  return [];
}
__name(rowsOf, "rowsOf");
function normalize(row, index, fallbackStatus) {
  const home = row.homeTeam || row.home_team || row.home || row.team1 || {};
  const away = row.awayTeam || row.away_team || row.away || row.team2 || {};
  const homeName = typeof home === "string" ? home : home.name || home.name_en || row.home_team_name || "TBD";
  const awayName = typeof away === "string" ? away : away.name || away.name_en || row.away_team_name || "TBD";
  const league = row.league || row.competition || {};
  const rawStatus = String(row.status || row.match_status || fallbackStatus).toLowerCase();
  const status = /live|in.?play|playing/.test(rawStatus) ? "live" : /finish|ended|full.?time|ft/.test(rawStatus) ? "finished" : "upcoming";
  const score = row.score || row.result || (row.goals ? `${row.goals.home ?? ""} - ${row.goals.away ?? ""}` : void 0) || (row.homeTeamScore != null || row.awayTeamScore != null ? `${row.homeTeamScore ?? 0} - ${row.awayTeamScore ?? 0}` : void 0);
  const rawTime = row.time || row.kickoff || row.start_time || row.match_time || row.date || "";
  const timestamp = /^\d{9,13}$/.test(String(rawTime)) ? new Date(Number(rawTime) * (String(rawTime).length === 10 ? 1e3 : 1)) : new Date(rawTime);
  const date = rawTime && !Number.isNaN(timestamp.getTime()) ? timestamp.toISOString() : String(rawTime);
  const kickoffLabel = rawTime && !Number.isNaN(timestamp.getTime()) ? new Intl.DateTimeFormat("id-ID", { timeZone: WIB, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(timestamp) : String(rawTime);
  return {
    id: String(row.id || row.match_id || row.match_id_external || `${rawTime}-${homeName}-${awayName}-${index}`),
    homeTeam: { name: homeName, logo: typeof home === "object" && (home.logo || home.image) || row.home_team_logo || row.home_logo || "" },
    awayTeam: { name: awayName, logo: typeof away === "object" && (away.logo || away.image) || row.away_team_logo || row.away_logo || "" },
    league: { name: typeof league === "string" ? league : league.name || row.league_name || "Football", logo: league.logo || row.league_logo || "" },
    time: kickoffLabel,
    date,
    status,
    ...score ? { score: typeof score === "string" ? score : `${score.home ?? ""} - ${score.away ?? ""}` } : {},
    ...row.minute || row.elapsed ? { liveMinute: String(row.minute || row.elapsed) } : {}
  };
}
__name(normalize, "normalize");
async function readMatches(env) {
  const cached = await env.FOOTBALL_CACHE.get(CACHE_KEY, "json");
  return cached || { matches: [], updatedAt: null };
}
__name(readMatches, "readMatches");
async function refreshMatches(env) {
  if (!env.FOOTBALL_CACHE) throw new Error("FOOTBALL_CACHE KV binding belum dikonfigurasi");
  const keys = getKeys(env);
  if (!keys.length) throw new Error("RAPIDAPI_KEY atau RAPIDAPI_KEYS belum dikonfigurasi");
  const now = /* @__PURE__ */ new Date();
  const p = wibDateParts(now);
  const date = `${p.day}${p.month}${p.year}`;
  const paths = ["/matches?status=live&page=1", `/matches?date=${date}&page=1`];
  const results = [];
  for (const path of paths) {
    let result;
    for (const key of keys) {
      const response = await fetch(`https://${HOST}${path}`, {
        headers: { "X-RapidAPI-Key": key, "X-RapidAPI-Host": HOST }
      });
      if (response.status === 429) continue;
      if (!response.ok) throw new Error(`RapidAPI HTTP ${response.status}`);
      result = await response.json();
      break;
    }
    if (result === void 0) throw new Error("Semua key RapidAPI terkena HTTP 429");
    results.push(result);
  }
  const live = rowsOf(results[0]).map((row, i) => normalize(row, i, "live"));
  const today = rowsOf(results[1]).map((row, i) => normalize(row, i, "upcoming"));
  const byId = /* @__PURE__ */ new Map();
  for (const match of [...today, ...live]) byId.set(match.id, match);
  const payload = { matches: [...byId.values()], updatedAt: updatedAtWib(now), source: "rapidapi" };
  await env.FOOTBALL_CACHE.put(CACHE_KEY, JSON.stringify(payload));
  return payload;
}
__name(refreshMatches, "refreshMatches");
async function handleFootballRequest(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return json({ ok: true });
  if (url.pathname === "/api/matches" && request.method === "GET") return json(await readMatches(env));
  if (url.pathname === "/api/refresh" && request.method === "POST") {
    const expected = env.ADMIN_REFRESH_TOKEN;
    if (!expected || request.headers.get("X-Admin-Token") !== expected) return json({ error: "Unauthorized" }, 401);
    try {
      return json(await refreshMatches(env));
    } catch (error) {
      return json({ error: error.message, ...await readMatches(env) }, 502);
    }
  }
  return null;
}
__name(handleFootballRequest, "handleFootballRequest");
async function scheduledFootball(event, env) {
  const p = wibDateParts(new Date(event.scheduledTime));
  const hour = Number(p.hour);
  const minute = Number(p.minute);
  if (hour >= 4 && hour < 6) return;
  const eligible = hour >= 6 && hour < 18 && hour % 3 === 0 && minute === 0 || hour >= 18 && minute % 30 === 0 || hour < 4 && (hour * 60 + minute) % 45 === 0;
  if (!eligible) return;
  const lockKey = `refresh-lock:${p.year}${p.month}${p.day}-${p.hour}${p.minute}`;
  if (await env.FOOTBALL_CACHE.get(lockKey)) return;
  await env.FOOTBALL_CACHE.put(lockKey, "1", { expirationTtl: 1800 });
  try {
    await refreshMatches(env);
  } catch (error) {
    console.error("[football cron] Refresh gagal; KV lama dipertahankan:", error.message);
  }
}
__name(scheduledFootball, "scheduledFootball");

// worker.js
var CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "*"
};
var DIRECT_EXT = /\.(ts|m4s|mp4|m4v|aac|mp3|m4a|fmp4|cmfv|cmfa)(\?.*)?$/i;
var PROXY_EXT = /\.(m3u8|mpd|key|bin)(\?.*)?$/i;
var getWorkerBaseUrl = /* @__PURE__ */ __name((reqUrl) => reqUrl.pathname.startsWith("/api/proxy/") ? `${reqUrl.origin}/api/proxy` : reqUrl.origin, "getWorkerBaseUrl");
var toProxyPath = /* @__PURE__ */ __name((absoluteUrl, workerBaseUrl) => {
  const clean = absoluteUrl.replace(/^(https?):\/\//, "$1/");
  return `${workerBaseUrl}/${clean}`;
}, "toProxyPath");
var worker_default = {
  async fetch(request, env, ctx) {
    const footballResponse = await handleFootballRequest(request, env);
    if (footballResponse) return footballResponse;
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 200, headers: CORS_HEADERS });
    }
    const reqUrl = new URL(request.url);
    const path = reqUrl.pathname;
    const normalized = path.replace(/^\/api\/proxy\//, "/").replace(/^\/(https?):\/\//, "/$1/");
    const match = normalized.match(/^\/(https?)\/(.+)$/);
    if (!match) {
      return new Response(
        "Invalid proxy URL. Use: /https/domain.com/path?query",
        { status: 400, headers: CORS_HEADERS }
      );
    }
    const protocol = match[1];
    let rest = match[2];
    rest = rest.replace("d12l1ahplmeugs.cloudfront.net", "d1211whpimeups.cloudfront.net");
    rest = rest.replace("smil:rtbg/", "smil:rtbgo/");
    const targetUrlStr = `${protocol}://${rest}${reqUrl.search}`;
    let targetUrl;
    try {
      targetUrl = new URL(targetUrlStr);
    } catch {
      return new Response("Malformed target URL", { status: 400, headers: CORS_HEADERS });
    }
    let referer = targetUrl.origin + "/";
    let origin = targetUrl.origin;
    if (targetUrl.hostname.includes("cloudfront.net") || targetUrlStr.includes("rtbgo")) {
      referer = "https://www.rtbgo.bn/";
      origin = "https://www.rtbgo.bn";
    }
    const upstreamHeaders = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Referer": referer,
      "Origin": origin,
      "Accept-Encoding": "identity"
      // don't compress video — it's already encoded
    };
    const range = request.headers.get("Range");
    if (range) upstreamHeaders["Range"] = range;
    const isM3U8 = targetUrl.pathname.endsWith(".m3u8") || targetUrlStr.includes(".m3u8");
    const isMPD = targetUrl.pathname.endsWith(".mpd") || targetUrlStr.includes(".mpd");
    const isManifest = isM3U8 || isMPD;
    const isBypassCompatible = targetUrl.hostname.includes("cloudfront.net") || targetUrlStr.includes("rtbgo");
    const isBypassExcluded = !isBypassCompatible;
    if (DIRECT_EXT.test(targetUrl.pathname) && !isBypassExcluded) {
      console.log(`[BYPASS] Redirecting segment request to CDN: ${targetUrlStr}`);
      return Response.redirect(targetUrlStr, 307);
    }
    if (isManifest) {
      const cache = caches.default;
      const cacheKey = new Request(targetUrlStr);
      const cached = await cache.match(cacheKey);
      if (cached) {
        const res = new Response(cached.body, {
          status: cached.status,
          headers: { ...Object.fromEntries(cached.headers), ...CORS_HEADERS, "X-Cache": "HIT" }
        });
        return res;
      }
    }
    let upstream;
    try {
      upstream = await fetch(targetUrlStr, {
        method: request.method,
        headers: upstreamHeaders,
        body: ["POST", "PUT", "PATCH"].includes(request.method) ? request.body : void 0,
        // CF-specific: don't follow redirects blindly for manifests
        redirect: "follow"
      });
    } catch (err) {
      return new Response(`Proxy fetch error: ${err.message}`, { status: 502, headers: CORS_HEADERS });
    }
    if (upstream.status >= 400) {
      return new Response(
        `Upstream error ${upstream.status}`,
        { status: upstream.status, headers: CORS_HEADERS }
      );
    }
    if (isM3U8) {
      const body = await upstream.text();
      const finalUrl = upstream.url || targetUrlStr;
      const workerBaseUrl = getWorkerBaseUrl(reqUrl);
      const proxyPrefix = `${workerBaseUrl}/`;
      if (body.includes("#EXTINF") && !body.includes("#EXT-X-TARGETDURATION") && !body.includes("#EXT-X-STREAM-INF")) {
        const targetLine = body.split("\n").find((l) => {
          const t = l.trim();
          return t && !t.startsWith("#") && (t.startsWith("http") || t.includes(".m3u8") || t.includes(".ts"));
        });
        if (targetLine) {
          const resolved = new URL(targetLine.trim(), finalUrl).toString();
          const clean = resolved.replace(/^(https?):\/\//, "$1/");
          return Response.redirect(`${proxyPrefix}${clean}`, 302);
        }
      }
      const rewritten = body.split("\n").map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith("#")) {
          return line.replace(/URI="([^"]+)"/g, (_, p1) => {
            const resolved2 = new URL(p1, finalUrl).toString();
            if (isBypassExcluded || PROXY_EXT.test(resolved2) || resolved2.includes("key") || resolved2.includes("init")) {
              return `URI="${toProxyPath(resolved2, workerBaseUrl)}"`;
            }
            return `URI="${resolved2}"`;
          });
        }
        const resolved = new URL(trimmed, finalUrl).toString();
        if (DIRECT_EXT.test(resolved) && !isBypassExcluded) {
          return resolved;
        }
        return toProxyPath(resolved, workerBaseUrl);
      }).join("\n");
      const contentType = upstream.headers.get("content-type") || "application/vnd.apple.mpegurl";
      const response = new Response(rewritten, {
        status: upstream.status,
        headers: {
          ...CORS_HEADERS,
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=2, s-maxage=2",
          "X-Cache": "MISS"
        }
      });
      ctx.waitUntil(caches.default.put(new Request(targetUrlStr), response.clone()));
      return response;
    }
    if (isMPD) {
      const body = await upstream.text();
      const finalUrl = upstream.url || targetUrlStr;
      const contentType = upstream.headers.get("content-type") || "application/dash+xml";
      const originBaseUrl = (() => {
        try {
          const u = new URL(finalUrl);
          const dir = u.pathname.replace(/\/[^/]+$/, "/");
          return `${u.origin}${dir}`;
        } catch {
          return null;
        }
      })();
      let rewrittenBody = body;
      if (originBaseUrl && !isBypassExcluded) {
        if (!body.includes("<BaseURL>")) {
          rewrittenBody = body.replace(
            /(<Period[^>]*>)/,
            `$1
    <BaseURL>${originBaseUrl}</BaseURL>`
          );
          if (rewrittenBody === body) {
            rewrittenBody = body.replace(
              /(<MPD[^>]*>)/,
              `$1
  <BaseURL>${originBaseUrl}</BaseURL>`
            );
          }
        }
      } else if (isBypassExcluded) {
        const workerBaseUrl = getWorkerBaseUrl(reqUrl);
        rewrittenBody = rewrittenBody.replace(/(>)(https?:\/\/[^<\s]+)(<)/g, (_match, open, absoluteUrl, close) => `${open}${toProxyPath(absoluteUrl, workerBaseUrl)}${close}`).replace(/(\b(?:sourceURL|media|initialization|index|href)=["'])(https?:\/\/[^"']+)(["'])/gi, (_match, prefix, absoluteUrl, suffix) => `${prefix}${toProxyPath(absoluteUrl, workerBaseUrl)}${suffix}`);
      }
      const response = new Response(rewrittenBody, {
        status: upstream.status,
        headers: {
          ...CORS_HEADERS,
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=3, s-maxage=3",
          "X-Cache": "MISS"
        }
      });
      ctx.waitUntil(caches.default.put(new Request(targetUrlStr), response.clone()));
      return response;
    }
    const resHeaders = new Headers(CORS_HEADERS);
    for (const key of ["content-type", "content-length", "content-range", "accept-ranges"]) {
      const val = upstream.headers.get(key);
      if (val) resHeaders.set(key, val);
    }
    return new Response(upstream.body, {
      status: upstream.status,
      headers: resHeaders
    });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(scheduledFootball(event, env));
  }
};
export {
  worker_default as default
};
//# sourceMappingURL=worker.js.map

const HOST = 'football-live-stream-api.p.rapidapi.com';
const CACHE_KEY = 'matches:v1';
const WIB = 'Asia/Jakarta';
// Budget: 22 scheduled match-list calls + 25 unique link calls + 3 admin
// refreshes = 50 upstream requests per key on a normal day.
const DAILY_LINK_REQUEST_LIMIT = 25;
const DAILY_MANUAL_REFRESH_LIMIT = 3;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Token',
    'Cache-Control': 'public, max-age=30, s-maxage=30',
  },
});

function getKeys(env) {
  return [...new Set([...(env.RAPIDAPI_KEYS || '').split(','), env.RAPIDAPI_KEY || ''].map((v) => v.trim()).filter(Boolean))];
}

function wibDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: WIB, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}

function updatedAtWib(date = new Date()) {
  const parts = wibDateParts(date);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00+07:00`;
}

// Normalize to the Match shape already consumed by MatchCard.
function rowsOf(payload) {
  if (Array.isArray(payload)) return payload;
  for (const key of ['result', 'matches', 'data', 'results', 'response']) if (Array.isArray(payload?.[key])) return payload[key];
  return [];
}

function normalize(row, index, fallbackStatus) {
  const home = row.homeTeam || row.home_team || row.home || row.team1 || {};
  const away = row.awayTeam || row.away_team || row.away || row.team2 || {};
  const homeName = typeof home === 'string' ? home : home.name || home.name_en || row.home_name || row.home_team_name || 'TBD';
  const awayName = typeof away === 'string' ? away : away.name || away.name_en || row.away_name || row.away_team_name || 'TBD';
  const league = row.league || row.competition || {};
  const rawStatus = String(row.status || row.match_status || fallbackStatus).toLowerCase();
  let status = /live|in.?play|playing/.test(rawStatus) ? 'live' : /finish|ended|full.?time|ft/.test(rawStatus) ? 'finished' : 'upcoming';
  let score = row.score || row.result || (row.goals ? `${row.goals.home ?? ''} - ${row.goals.away ?? ''}` : undefined)
    || (row.homeTeamScore != null || row.awayTeamScore != null ? `${row.homeTeamScore ?? 0} - ${row.awayTeamScore ?? 0}` : undefined);
  // This provider can send kickoff at midnight while `time` has the actual
  // kickoff clock. Preserve the kickoff's WIB calendar date and combine both.
  const baseTime = row.kickoff || row.match_time || row.start_time || row.date || row.time || '';
  let timestamp = /^\d{9,13}$/.test(String(baseTime))
    ? new Date(Number(baseTime) * (String(baseTime).length === 10 ? 1000 : 1))
    : new Date(baseTime);
  const clockMatch = String(row.time || '').match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (clockMatch && !Number.isNaN(timestamp.getTime())) {
    const dateParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: WIB, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(timestamp);
    const part = Object.fromEntries(dateParts.map(({ type, value }) => [type, value]));
    const wibDate = `${part.year}-${part.month}-${part.day}`;
    timestamp = new Date(`${wibDate}T${clockMatch[1].padStart(2, '0')}:${clockMatch[2]}:00+07:00`);
  }
  const hasTimestamp = !Number.isNaN(timestamp.getTime());
  const elapsedSinceKickoff = hasTimestamp ? Date.now() - timestamp.getTime() : -1;
  let inferredFinished = false;
  if (status === 'upcoming' && elapsedSinceKickoff > 0) {
    // API statuses may remain "Upcoming" after kickoff; treat a recent kickoff
    // as live for up to 3 hours, then move it to finished.
    if (elapsedSinceKickoff <= 3 * 60 * 60 * 1000) status = 'live';
    else {
      status = 'finished';
      inferredFinished = true;
    }
  }
  if (inferredFinished && /^0\s*[-:]\s*0$/.test(String(score || '').trim())) score = undefined;

  const rawTime = hasTimestamp ? timestamp.toISOString() : String(row.time || baseTime);
  const date = hasTimestamp ? timestamp.toISOString() : String(baseTime);
  const kickoffLabel = hasTimestamp
    ? new Intl.DateTimeFormat('id-ID', { timeZone: WIB, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(timestamp)
    : String(row.time || baseTime).replace(/^(\d{1,2}:\d{2}):\d{2}$/, '$1');
  return {
    id: String(row.id || row.match_id || row.match_id_external || `${rawTime}-${homeName}-${awayName}-${index}`),
    homeTeam: { name: homeName, logo: (typeof home === 'object' && (home.logo || home.image)) || row.home_flag || row.home_team_logo || row.home_logo || '' },
    awayTeam: { name: awayName, logo: (typeof away === 'object' && (away.logo || away.image)) || row.away_flag || row.away_team_logo || row.away_logo || '' },
    league: { name: typeof league === 'string' ? league : league.name || row.league_name || 'Football', logo: league.logo || row.league_logo || '' },
    time: kickoffLabel,
    date, status,
    ...(score ? { score: typeof score === 'string' ? score : `${score.home ?? ''} - ${score.away ?? ''}` } : {}),
    ...(row.minute || row.elapsed ? { liveMinute: String(row.minute || row.elapsed) } : {}),
  };
}

export async function readMatches(env) {
  const cached = await env.FOOTBALL_CACHE.get(CACHE_KEY, 'json');
  return cached || { matches: [], updatedAt: null };
}

async function resolveMatchLink(env, matchId) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(matchId)) {
    return json({ error: 'Invalid match ID' }, 400);
  }

  const linkCacheKey = `match-link:v1:${matchId}`;
  const cached = await env.FOOTBALL_CACHE.get(linkCacheKey, 'json');
  if (cached?.url) return json(cached);

  const keys = getKeys(env);
  if (!keys.length) return json({ error: 'RAPIDAPI_KEY belum dikonfigurasi' }, 503);

  const now = new Date();
  const parts = wibDateParts(now);
  const dayKey = `match-link-count:${parts.year}${parts.month}${parts.day}`;
  const used = Number(await env.FOOTBALL_CACHE.get(dayKey) || 0);
  if (used >= DAILY_LINK_REQUEST_LIMIT) {
    return json({ error: 'Batas harian pencarian link pertandingan tercapai' }, 429);
  }

  // Reserve before the upstream call so concurrent visitors cannot fan out
  // unbounded RapidAPI requests for different match links.
  await env.FOOTBALL_CACHE.put(dayKey, String(used + 1), { expirationTtl: 172800 });

  for (const key of keys) {
    const response = await fetch(`https://${HOST}/link/${encodeURIComponent(matchId)}`, {
      headers: { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': HOST },
    });
    if (response.status === 429) continue;
    if (!response.ok) return json({ error: `RapidAPI HTTP ${response.status}` }, response.status === 404 ? 404 : 502);
    const payload = await response.json();
    const rawLinks = [
      payload?.url,
      payload?.result?.url,
      ...(Array.isArray(payload?.links) ? payload.links.map((link) => link?.url) : []),
    ].filter((url) => typeof url === 'string' && /^https:\/\//i.test(url));
    const links = rawLinks.map((rawUrl, index) => {
      let streamUrl = rawUrl;
      try {
        const outerUrl = new URL(rawUrl);
        const embeddedUrl = outerUrl.searchParams.get('url');
        // The provider may wrap the HLS media URL in its hosted player page.
        if (embeddedUrl && /\.m3u8(?:$|\?)/i.test(embeddedUrl)) streamUrl = embeddedUrl;
      } catch {
        // Keep the provider URL; the client will report playback failure if invalid.
      }
      const source = Array.isArray(payload?.links) ? payload.links[index] : undefined;
      return {
        name: source?.liveId ? `Siaran ${source.liveId}` : `Server ${index + 1}`,
        url: streamUrl,
        type: streamUrl.toLowerCase().includes('.m3u8') ? 'hls' : 'direct',
      };
    });
    if (!links.length) {
      return json({ error: 'RapidAPI tidak mengembalikan URL stream yang valid' }, 502);
    }

    const link = { links, updatedAt: updatedAtWib(now) };
    await env.FOOTBALL_CACHE.put(linkCacheKey, JSON.stringify(link), { expirationTtl: 300 });
    return json(link);
  }
  return json({ error: 'Semua key RapidAPI terkena HTTP 429' }, 429);
}

export async function refreshMatches(env) {
  if (!env.FOOTBALL_CACHE) throw new Error('FOOTBALL_CACHE KV binding belum dikonfigurasi');
  const keys = getKeys(env);
  if (!keys.length) throw new Error('RAPIDAPI_KEY atau RAPIDAPI_KEYS belum dikonfigurasi');
  const now = new Date();
  // This API's /all-match endpoint returns the current live and upcoming
  // matches in one call, so the scheduled refresh costs one RapidAPI request.
  let result;
  for (const key of keys) {
    const response = await fetch(`https://${HOST}/all-match`, {
      headers: { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': HOST },
    });
    if (response.status === 429) continue;
    if (!response.ok) throw new Error(`RapidAPI HTTP ${response.status}`);
    result = await response.json();
    break;
  }
  if (result === undefined) throw new Error('Semua key RapidAPI terkena HTTP 429');

  const rows = rowsOf(result);
  const matches = rows.map((row, i) => normalize(row, i, 'upcoming'));
  const payload = { matches, updatedAt: updatedAtWib(now), source: 'rapidapi' };
  await env.FOOTBALL_CACHE.put(CACHE_KEY, JSON.stringify(payload));
  return payload;
}

export async function handleFootballRequest(request, env) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return json({ ok: true });
  if (url.pathname === '/api/matches' && request.method === 'GET') return json(await readMatches(env));
  const linkMatch = url.pathname.match(/^\/api\/football\/link\/([^/]+)$/);
  if (linkMatch && request.method === 'GET') {
    return resolveMatchLink(env, decodeURIComponent(linkMatch[1]));
  }
  if (url.pathname === '/api/refresh' && request.method === 'POST') {
    const expected = env.ADMIN_REFRESH_TOKEN;
    if (!expected || request.headers.get('X-Admin-Token') !== expected) return json({ error: 'Unauthorized' }, 401);
    try {
      const p = wibDateParts();
      const counterKey = `manual-refresh-count:${p.year}${p.month}${p.day}`;
      const used = Number(await env.FOOTBALL_CACHE.get(counterKey) || 0);
      if (used >= DAILY_MANUAL_REFRESH_LIMIT) return json({ error: 'Batas refresh admin hari ini tercapai' }, 429);
      await env.FOOTBALL_CACHE.put(counterKey, String(used + 1), { expirationTtl: 172800 });
      return json(await refreshMatches(env));
    }
    catch (error) { return json({ error: error.message, ...(await readMatches(env)) }, 502); }
  }
  return null;
}

export async function scheduledFootball(event, env) {
  const p = wibDateParts(new Date(event.scheduledTime));
  const hour = Number(p.hour);
  const minute = Number(p.minute);
  if (hour >= 4 && hour < 6) return;
  const eligible = (hour >= 6 && hour < 18 && hour % 3 === 0 && minute === 0)
    || (hour >= 18 && minute % 30 === 0)
    || (hour < 4 && (hour * 60 + minute) % 45 === 0);
  if (!eligible) return;
  const lockKey = `refresh-lock:${p.year}${p.month}${p.day}-${p.hour}${p.minute}`;
  if (await env.FOOTBALL_CACHE.get(lockKey)) return;
  await env.FOOTBALL_CACHE.put(lockKey, '1', { expirationTtl: 1800 });
  try { await refreshMatches(env); }
  catch (error) { console.error('[football cron] Refresh gagal; KV lama dipertahankan:', error.message); }
}

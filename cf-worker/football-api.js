const HOST = 'football-live-streaming-api.p.rapidapi.com';
const CACHE_KEY = 'matches:v1';
const WIB = 'Asia/Jakarta';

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
  for (const key of ['matches', 'data', 'results', 'response']) if (Array.isArray(payload?.[key])) return payload[key];
  return [];
}

function normalize(row, index, fallbackStatus) {
  const home = row.homeTeam || row.home_team || row.home || row.team1 || {};
  const away = row.awayTeam || row.away_team || row.away || row.team2 || {};
  const homeName = typeof home === 'string' ? home : home.name || home.name_en || row.home_team_name || 'TBD';
  const awayName = typeof away === 'string' ? away : away.name || away.name_en || row.away_team_name || 'TBD';
  const league = row.league || row.competition || {};
  const rawStatus = String(row.status || row.match_status || fallbackStatus).toLowerCase();
  const status = /live|in.?play|playing/.test(rawStatus) ? 'live' : /finish|ended|full.?time|ft/.test(rawStatus) ? 'finished' : 'upcoming';
  const score = row.score || row.result || (row.goals ? `${row.goals.home ?? ''} - ${row.goals.away ?? ''}` : undefined)
    || (row.homeTeamScore != null || row.awayTeamScore != null ? `${row.homeTeamScore ?? 0} - ${row.awayTeamScore ?? 0}` : undefined);
  const rawTime = row.time || row.kickoff || row.start_time || row.match_time || row.date || '';
  const timestamp = /^\d{9,13}$/.test(String(rawTime))
    ? new Date(Number(rawTime) * (String(rawTime).length === 10 ? 1000 : 1))
    : new Date(rawTime);
  const date = rawTime && !Number.isNaN(timestamp.getTime()) ? timestamp.toISOString() : String(rawTime);
  const kickoffLabel = rawTime && !Number.isNaN(timestamp.getTime())
    ? new Intl.DateTimeFormat('id-ID', { timeZone: WIB, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(timestamp)
    : String(rawTime);
  return {
    id: String(row.id || row.match_id || row.match_id_external || `${rawTime}-${homeName}-${awayName}-${index}`),
    homeTeam: { name: homeName, logo: (typeof home === 'object' && (home.logo || home.image)) || row.home_team_logo || row.home_logo || '' },
    awayTeam: { name: awayName, logo: (typeof away === 'object' && (away.logo || away.image)) || row.away_team_logo || row.away_logo || '' },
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

export async function refreshMatches(env) {
  if (!env.FOOTBALL_CACHE) throw new Error('FOOTBALL_CACHE KV binding belum dikonfigurasi');
  const keys = getKeys(env);
  if (!keys.length) throw new Error('RAPIDAPI_KEY atau RAPIDAPI_KEYS belum dikonfigurasi');
  const now = new Date();
  const p = wibDateParts(now);
  const date = `${p.day}${p.month}${p.year}`;
  const paths = ['/matches?status=live&page=1', `/matches?date=${date}&page=1`];
  const results = [];

  // Per endpoint: try each key after 429; other failures stop that endpoint.
  for (const path of paths) {
    let result;
    for (const key of keys) {
      const response = await fetch(`https://${HOST}${path}`, {
        headers: { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': HOST },
      });
      if (response.status === 429) continue;
      if (!response.ok) throw new Error(`RapidAPI HTTP ${response.status}`);
      result = await response.json();
      break;
    }
    if (result === undefined) throw new Error('Semua key RapidAPI terkena HTTP 429');
    results.push(result);
  }

  const live = rowsOf(results[0]).map((row, i) => normalize(row, i, 'live'));
  const today = rowsOf(results[1]).map((row, i) => normalize(row, i, 'upcoming'));
  const byId = new Map();
  for (const match of [...today, ...live]) byId.set(match.id, match);
  const payload = { matches: [...byId.values()], updatedAt: updatedAtWib(now), source: 'rapidapi' };
  await env.FOOTBALL_CACHE.put(CACHE_KEY, JSON.stringify(payload));
  return payload;
}

export async function handleFootballRequest(request, env) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return json({ ok: true });
  if (url.pathname === '/api/matches' && request.method === 'GET') return json(await readMatches(env));
  if (url.pathname === '/api/refresh' && request.method === 'POST') {
    const expected = env.ADMIN_REFRESH_TOKEN;
    if (!expected || request.headers.get('X-Admin-Token') !== expected) return json({ error: 'Unauthorized' }, 401);
    try { return json(await refreshMatches(env)); }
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

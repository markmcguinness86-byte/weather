// Runs on GitHub every hour. 1) Sends a morning briefing. 2) Sends a notification before rain is likely. 3) Once a day, checks past forecasts and corrects the app's percentages.
const BRIEFING = false;   // true turns the morning briefing back on
// Regular times for the briefing. The app keeps yours on your phone, where this can't see them, so change them here too.
const DAY = { dog: true, name: 'Topolina', times: ['07:00', '12:00', '17:00', '22:00'], trips: [{ n: '08:30', t: '08:30', on: 'week' }, { n: '18:00', t: '18:00', on: 'week' }] };   // on: week, end or all
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const TOPIC = (process.env.NTFY_TOPIC || '').trim(), MANUAL = process.env.EVENT === 'workflow_dispatch';
const AHEAD = 4, QUIET_FROM = 22, QUIET_TO = 7, REPEAT_HOURS = 6, BRIEF_FROM = '06:30', BRIEF_TO = '11:00';
const page = readFileSync('index.html', 'utf8'), a = page.indexOf('/* CORE-START'), b = page.indexOf('/* CORE-END');
if (a < 0 || b < 0) throw new Error('index.html is not version 18 or later');
const core = new Function('document', 'localStorage', page.slice(a, b) + '\nreturn{load,digest,getJSON,url,API,places,pct,lots,clock,sayHours,WET,DAYWET,addD,outing,sunOn,at,longer,dayItems}')({ getElementById: () => null }, { getItem: () => null, setItem() {} });
const { load, digest, getJSON, url, API, places, pct, lots, clock, sayHours, WET, DAYWET, addD, outing, sunOn, at, longer, dayItems } = core, place = places[0];
const site = process.env.GITHUB_REPOSITORY ? `https://${process.env.GITHUB_REPOSITORY.split('/')[0]}.github.io/${process.env.GITHUB_REPOSITORY.split('/')[1]}/` : undefined;

async function push(title, message, tags) {
  const r = await fetch('https://ntfy.sh/', { method: 'POST', body: JSON.stringify({ topic: TOPIC, title, message, tags, click: site }) });
  if (!r.ok) throw new Error('ntfy answered ' + r.status);
}
// What was sent in the last 12 hours, from ntfy itself.
async function sent() {
  const r = await fetch(`https://ntfy.sh/${encodeURIComponent(TOPIC)}/json?poll=1&since=12h`);
  if (!r.ok) throw new Error('ntfy answered ' + r.status);
  return (await r.text()).split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(m => m.title);
}
const isAlert = m => /^(Rain|Snow|Thunder) likely/.test(m.title), isBrief = m => /^Today: /.test(m.title);
const hourIn = t => { const m = /(\d\d):\d\d|midday|midnight/.exec(t); return !m ? null : m[0] === 'midday' ? 12 : m[0] === 'midnight' ? 0 : +m[1]; };
// Already told: an alert in the last hours, or this morning's briefing named rain at about the same time.
export function told(list, s, now) {
  const young = m => now / 1000 - (m.time ?? now / 1000) < REPEAT_HOURS * 3600;
  return list.some(m => (isAlert(m) && young(m)) || (isBrief(m) && /likely/.test(m.title) && young(m) && Math.abs((hourIn(m.title) ?? 99) - hourIn(s.title)) <= 1));
}
// The day in a few lines: rain, how it will feel, what to wear, daylight.
// Days whose rain chance moved a lot since yesterday's saved forecast. Both sides are uncorrected.
export function moved(raw, log) {
  const y = addD(raw.nowS.slice(0, 10), -1), old = log?.days?.find(d => d.d === y);
  if (!old) return '';
  const L = raw.days.slice(0, 6).map((q, i) => ({ q, i, p: old.c.find(c => c[0] === q.x)?.[1] })).filter(o => o.p != null && Math.abs(o.q.c - o.p) >= 0.245).sort((u, v) => Math.abs(v.q.c - v.p) - Math.abs(u.q.c - u.p))[0];
  if (!L) return '';
  const n = L.i === 0 ? 'Today' : L.i === 1 ? 'Tomorrow' : new Date(L.q.x + 'T12:00Z').toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }), up = L.q.c > L.p;
  return `Changed: ${n} looks ${up ? 'wetter' : 'drier'}, ${pct(L.q.c)} chance of rain, ${up ? 'up' : 'down'} from ${pct(L.p)}.`;
}
export function brief(z, change = '') {
  const day = z.nowS.slice(0, 10), H = z.next.filter(h => h.t.startsWith(day)), S = sayHours(H, z.days[0]), eve = z.next.findIndex(h => h.t === day + 'T20:00'), end = z.next[Math.max(3, eve)], o = outing(z, z.next[0].t, end.t, 'me');
  const get = k => o.rows.find(r => r[0] === k)?.[1], low = t => t[0] === 'T' && t[1] === '-' ? t : t[0].toLowerCase() + t.slice(1), a = sunOn(day, place.lat, place.lon), b = sunOn(addD(day, -1), place.lat, place.lon);
  const c = z.days[0].c, lines = [`Feels like ${low(o.feel)}.${c >= .1 ? ` ${pct(c)} chance of rain today.` : ''}`, `Wear: ${low(get('You'))}.${get('Layers') ? ' Layers will help.' : ''}`, `Umbrella: ${low(get('Umbrella'))}.${get('Shoes') ? ` Shoes: ${low(get('Shoes'))}.` : ''}`];
  const now = z.next[0].t.slice(11, 13), I = dayItems(z, DAY, day).filter(q => q.t.slice(0, 2) >= now), T = I.filter(q => !q.dog), w = I.find(q => q.walk), f = h => Math.round(h.feels ?? h.temp) + '°';
  if (T.length) lines.push(T.map(q => `${q.t}: ${f(q.h)}, ${q.h.c >= 0.25 ? pct(q.h.c) + ' chance of rain' : 'dry'}`).join('. ') + '.');
  if (w) lines.push(`${DAY.name ? DAY.name + '’s best walk' : 'Best dog walk'}: ${w.t}, ${f(w.h)}.`);
  if (change) lines.push(change);
  if (!a.all) lines.push(`Sunset ${at(a.set, z)}.${b.all ? '' : ` The day is ${low(longer(a.len - b.len, 'yesterday'))}.`}`);
  return { title: 'Today: ' + low(S.head), message: lines.join('\n'), tags: [c >= .475 ? 'umbrella' : c >= .25 ? 'closed_umbrella' : 'sunny'] };
}
// The next wet spell, if it starts 1 to AHEAD hours from now and it is not wet already.
export function spell(next) {
  const wet = h => h && h.c >= 0.475;
  if (!next.length || wet(next[0])) return null;
  const i = next.findIndex(wet);
  if (i < 1 || i > AHEAD) return null;
  let j = i; while (j - i < 24 && wet(next[j + 1])) j++;
  const hs = next.slice(i, j + 1), top = Math.max(...hs.map(h => h.c)), what = hs.some(h => h.kind === 'storm') ? 'Thunder' : hs.some(h => h.kind === 'snow') ? 'Snow' : 'Rain';
  return { title: `${what} likely from ${clock(hs[0].t)}`, message: `${pct(top)} chance, probably ${lots(hs.reduce((x, h) => x + (h.mm || 0), 0))}.${next[j + 1] ? ` Easing by about ${clock(next[j + 1].t)}.` : ''}`, tags: [what === 'Thunder' ? 'zap' : what === 'Snow' ? 'snowflake' : 'umbrella'] };
}

// Fits "corrected = a + b x logit(forecast)", pulled towards no change while the record is short.
export function fit(pairs, weight) {
  let p = [0, 1]; const pull = 5, logit = c => Math.log(c / (1 - c));
  for (let k = 0; k < 40; k++) {
    let g0 = pull * p[0], g1 = pull * (p[1] - 1), h00 = pull, h01 = 0, h11 = pull;
    for (const [c, y] of pairs) { const x = logit(Math.min(0.98, Math.max(0.02, c))), q = 1 / (1 + Math.exp(-(p[0] + p[1] * x))), v = weight * q * (1 - q); g0 += weight * (q - y); g1 += weight * (q - y) * x; h00 += v; h01 += v * x; h11 += v * x * x; }
    const det = h00 * h11 - h01 * h01; p = [p[0] - (h11 * g0 - h01 * g1) / det, p[1] - (h00 * g1 - h01 * g0) / det];
  }
  return [Math.max(-1.5, Math.min(1.5, p[0])), Math.max(0.3, Math.min(2, p[1]))].map(v => +v.toFixed(3));
}
async function record(z) {
  const today = z.now.slice(0, 10), log = existsSync('record.json') ? JSON.parse(readFileSync('record.json', 'utf8')) : { days: [] };
  if (log.days.some(d => d.d === today)) return false;
  log.days.push({ d: today, t: z.next[0].t, c: z.days.slice(1).map(q => [q.x, +q.c.toFixed(2)]), h: z.next.slice(0, 24).map(h => [h.t, +h.c.toFixed(2)]) });
  log.days = log.days.slice(-365);
  // What followed, from Open-Meteo's own record of recent weather. A stamp holds the hour before it.
  const past = (await getJSON(url(API, { latitude: place.lat, longitude: place.lon, timezone: 'auto', past_days: 14, forecast_days: 1, hourly: 'precipitation' }))).hourly, rain = new Map(past.time.map((t, i) => [t, past.precipitation[i + 1]]));
  const day = x => { const v = Array.from({ length: 24 }, (_, i) => rain.get(`${x}T${String(i).padStart(2, '0')}:00`)); return v.every(q => q != null) ? v.reduce((p, q) => p + q, 0) : null; };
  for (const d of log.days) {
    for (const q of d.c) if (q.length < 3 && q[0] < today) { const v = day(q[0]); if (v != null) q.push(v >= DAYWET ? 1 : 0); }
    for (const q of d.h) if (q.length < 3 && q[0] < today + 'T00:00') { const v = rain.get(q[0]); if (v != null) q.push(v >= WET ? 1 : 0); }
  }
  writeFileSync('record.json', JSON.stringify(log));
  const pairs = (key, from, to) => log.days.flatMap(d => d[key].filter((q, i) => q.length === 3 && i >= from && i <= to).map(q => [q[1], q[2]]));
  const checked = log.days.filter(d => d.c[0]?.length === 3).length;
  if (checked >= 30) writeFileSync('calibration.json', JSON.stringify({ lat: place.lat, lon: place.lon, updated: today, days: checked, hour: fit(pairs('h', 0, 23), 1 / 6), near: fit(pairs('c', 0, 2), 1 / 2), far: fit(pairs('c', 3, 8), 1 / 4) }));
  return true;
}

async function main() {
  if (!TOPIC) throw new Error('The secret NTFY_TOPIC is missing: Settings > Secrets and variables > Actions');
  // Up to 3 tries for a full answer. Without the ensembles the chances are only a rough count of models.
  let d; for (let k = 0; ; k++) { try { d = await load(place); if (d.models.length < 3) throw new Error('only ' + d.models.length + ' models answered'); if (d.ens.length === 2 || k === 2) break; } catch (e) { if (k === 2) throw e; } await new Promise(r => setTimeout(r, 20000)); }
  // The record keeps the uncorrected chances, so the correction never feeds on itself.
  const raw = digest(d), hour = +raw.now.slice(11, 13);
  if (!d.ens.length) console.log('::warning::No ensemble forecasts, so nothing recorded on this run');
  if (hour >= 6 && raw.days.length > 5 && d.ens.length) { try { console.log((await record(raw)) ? 'Recorded today\'s forecast' : 'Today is already recorded'); } catch (e) { console.log('::warning::Record: ' + e.message); } }
  const z = existsSync('calibration.json') ? digestWith(d) : raw, now = z.nowS.slice(11, 16), change = existsSync('record.json') ? moved(raw, JSON.parse(readFileSync('record.json', 'utf8'))) : '';
  if (MANUAL) { await push('Weather alerts are working', BRIEFING ? 'Here is how the morning briefing looks:' : 'You will hear when rain is on the way.', ['white_check_mark']); if (BRIEFING) { const m = brief(z, change); await push(m.title, m.message, m.tags); } console.log('Sent a test'); return; }
  if (hour >= QUIET_FROM) return console.log('Quiet hours');
  const list = await sent(), today = z.nowS.slice(0, 10);
  if (BRIEFING && now >= BRIEF_FROM && now < BRIEF_TO && !list.some(m => isBrief(m) && new Date((m.time + d.off) * 1000).toISOString().startsWith(today))) { const m = brief(z, change); await push(m.title, m.message, m.tags); return console.log('Sent the briefing'); }
  if (hour < QUIET_TO) return console.log('Quiet hours');
  const s = spell(z.next);
  if (!s) return console.log('No rain on the way');
  if (told(list, s, Date.now())) return console.log('Already told you');
  await push(s.title, s.message, s.tags); console.log('Sent: ' + s.title);
}
// The same forecast with the correction, so a notification matches the app.
function digestWith(d) {
  const cal = JSON.parse(readFileSync('calibration.json', 'utf8'));
  return new Function('document', 'localStorage', 'd', 'cal', page.slice(a, b) + '\nCAL=cal;return digest(d)')({ getElementById: () => null }, { getItem: () => null }, d, cal);
}
if (!process.env.TESTING) main().catch(e => { console.log('::warning::' + e.message); if (MANUAL) process.exitCode = 1; });

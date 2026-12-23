// Runs on GitHub every hour. 1) Sends a notification before rain is likely. 2) Once a day, checks past forecasts and corrects the app's percentages.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const TOPIC = (process.env.NTFY_TOPIC || '').trim(), MANUAL = process.env.EVENT === 'workflow_dispatch';
const AHEAD = 4, QUIET_FROM = 22, QUIET_TO = 7, REPEAT_HOURS = 6;
const page = readFileSync('index.html', 'utf8'), a = page.indexOf('/* CORE-START'), b = page.indexOf('/* CORE-END');
if (a < 0 || b < 0) throw new Error('index.html is not version 11 or later');
const core = new Function('document', 'localStorage', page.slice(a, b) + '\nreturn{load,digest,getJSON,url,API,places,pct,lots,clock,sayHours,WET,DAYWET,addD}')({ getElementById: () => null }, { getItem: () => null, setItem() {} });
const { load, digest, getJSON, url, API, places, pct, lots, clock, sayHours, WET, DAYWET, addD } = core, place = places[0];
const site = process.env.GITHUB_REPOSITORY ? `https://${process.env.GITHUB_REPOSITORY.split('/')[0]}.github.io/${process.env.GITHUB_REPOSITORY.split('/')[1]}/` : undefined;

async function push(title, message, tags) {
  const r = await fetch('https://ntfy.sh/', { method: 'POST', body: JSON.stringify({ topic: TOPIC, title, message, tags, click: site }) });
  if (!r.ok) throw new Error('ntfy answered ' + r.status);
}
async function sentLately() {
  const r = await fetch(`https://ntfy.sh/${encodeURIComponent(TOPIC)}/json?poll=1&since=${REPEAT_HOURS}h`);
  if (!r.ok) throw new Error('ntfy answered ' + r.status);
  return (await r.text()).split('\n').filter(Boolean).map(l => JSON.parse(l)).some(m => /^(Rain|Snow|Thunder) likely/.test(m.title || ''));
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
  let d; for (let k = 0; ; k++) { try { d = await load(place); if (d.models.length < 3) throw new Error('only ' + d.models.length + ' models answered'); break; } catch (e) { if (k === 2) throw e; await new Promise(r => setTimeout(r, 20000)); } }
  // The record keeps the uncorrected chances, so the correction never feeds on itself.
  const raw = digest(d), hour = +raw.now.slice(11, 13);
  if (hour >= 6 && raw.days.length > 5) { try { console.log((await record(raw)) ? 'Recorded today\'s forecast' : 'Today is already recorded'); } catch (e) { console.log('::warning::Record: ' + e.message); } }
  if (MANUAL) { await push('Weather alerts are working', `Next 24 hours: ${sayHours(raw.next.slice(0, 24), raw.d24).head}.`, ['white_check_mark']); console.log('Sent a test'); return; }
  if (hour >= QUIET_FROM || hour < QUIET_TO) return console.log('Quiet hours');
  const s = spell(existsSync('calibration.json') ? digestWith(d) : raw.next);
  if (!s) return console.log('No rain on the way');
  if (await sentLately()) return console.log('Already told you');
  await push(s.title, s.message, s.tags); console.log('Sent: ' + s.title);
}
// The same forecast with the correction, so an alert matches the app.
function digestWith(d) {
  const cal = JSON.parse(readFileSync('calibration.json', 'utf8'));
  return new Function('document', 'localStorage', 'd', 'cal', page.slice(a, b) + '\nCAL=cal;return digest(d).next')({ getElementById: () => null }, { getItem: () => null }, d, cal);
}
if (!process.env.TESTING) main().catch(e => { console.log('::warning::' + e.message); if (MANUAL) process.exitCode = 1; });

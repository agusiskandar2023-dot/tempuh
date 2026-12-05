// Impor GPX, TCX, dan ZIP (ekspor Strava / Garmin) di browser.
// Hasil berbentuk sama dengan parseFit() agar alur simpan bisa dipakai ulang.
import { parseFit, FitError } from './fit.js?v=20261205';

const GAP_SECONDS = 60; // jeda lebih lama dari ini dianggap pause

// fflate (unzip/gunzip) hanya dimuat saat dibutuhkan agar halaman tetap cepat.
let fflateLoading = null;
export function loadFflate() {
  if (typeof fflate !== 'undefined') return Promise.resolve(fflate);
  if (!fflateLoading) {
    fflateLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/fflate@0.8.2/umd/index.js';
      const timer = setTimeout(() => reject(new FitError('Pustaka unzip lambat dimuat. Periksa internet lalu coba lagi.')), 20000);
      s.onload = () => { clearTimeout(timer); resolve(window.fflate); };
      s.onerror = () => { clearTimeout(timer); fflateLoading = null; reject(new FitError('Pustaka unzip gagal dimuat. Periksa internet lalu coba lagi.')); };
      document.head.appendChild(s);
    });
  }
  return fflateLoading;
}

/** Jenis file dari isinya (bukan dari nama, yang bisa berubah jadi "x.gpx-2"). */
export function sniff(bytes, name = '') {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return 'zip';
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return 'gz';
  if (bytes.length >= 12 && String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === '.FIT') return 'fit';
  const head = new TextDecoder().decode(bytes.subarray(0, 4096)).toLowerCase();
  if (head.includes('<gpx')) return 'gpx';
  if (head.includes('<trainingcenterdatabase')) return 'tcx';
  const m = name.toLowerCase().match(/\.(fit|gpx|tcx|zip)(?:\.gz)?/);
  return m ? m[1] : null;
}

export function sportFromText(s) {
  if (s == null) return null;
  const t = String(s).trim().toLowerCase();
  if (!t) return null;
  if (t === '1') return 'cycling';
  if (t === '4' || t === '10') return 'walking';
  if (t === '9') return 'running';
  if (t.includes('jog')) return 'jogging';
  if (t.includes('run') || t.includes('lari')) return 'running';
  if (t.includes('walk') || t.includes('hike') || t.includes('jalan')) return 'walking';
  if (t.includes('ride') || t.includes('bik') || t.includes('cycl') || t.includes('sepeda')) return 'cycling';
  return null;
}

function haversine(a, b) {
  const R = 6371008.8, r = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * r, dLon = (b.longitude - a.longitude) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function build(sport, raw, { distance = null, timer = null, calories = null } = {}) {
  raw.sort((a, b) => a.recorded_at - b.recorded_at);
  if (raw.length < 2) throw new FitError('File tidak berisi rute GPS dengan waktu.');
  let paused = 0;
  const points = raw.map((p, i) => {
    let seg = false;
    if (i > 0) {
      const gap = (p.recorded_at - raw[i - 1].recorded_at) / 1000;
      if (gap > GAP_SECONDS) { seg = true; paused += gap; }
    }
    return { ...p, sequence_no: i, speed: null, segment_start: seg };
  });
  const elapsed = (points.at(-1).recorded_at - points[0].recorded_at) / 1000;
  const hrs = points.map((p) => p.heart_rate).filter((h) => h > 0);
  return {
    sport,
    startTime: points[0].recorded_at,
    totalElapsedSeconds: elapsed,
    totalTimerSeconds: timer ?? Math.max(0, elapsed - paused),
    totalDistanceMeters: distance,
    totalCalories: calories,
    avgHeartRate: hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null,
    maxHeartRate: hrs.length ? Math.max(...hrs) : null,
    totalAscentMeters: null,
    isGarmin: false,
    points,
    heartRates: hrs,
  };
}

const local = (el, name) => [...el.getElementsByTagName('*')].filter((e) => e.localName === name);
const firstText = (el, name) => {
  const e = local(el, name)[0];
  return e ? e.textContent.trim() : null;
};
const num = (s) => (s == null || s === '' ? null : Number(s));

export function parseGpx(text, sportHint) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new FitError('File GPX rusak.');
  const raw = [];
  for (const pt of local(doc, 'trkpt')) {
    const time = firstText(pt, 'time');
    const lat = num(pt.getAttribute('lat')), lon = num(pt.getAttribute('lon'));
    if (!time || lat == null || lon == null) continue;
    const t = new Date(time);
    if (Number.isNaN(t.getTime())) continue;
    raw.push({ recorded_at: t, latitude: lat, longitude: lon, altitude: num(firstText(pt, 'ele')), heart_rate: num(firstText(pt, 'hr')) });
  }
  const trk = local(doc, 'trk')[0];
  const type = trk ? [...trk.children].find((c) => c.localName === 'type')?.textContent : null;
  const name = trk ? [...trk.children].find((c) => c.localName === 'name')?.textContent?.trim() : null;
  const f = build(sportHint || sportFromText(type) || 'running', raw);
  f.title = name || null;
  return f;
}

export function parseTcx(text, sportHint) {
  const doc = new DOMParser().parseFromString(text.trimStart(), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new FitError('File TCX rusak.');
  const act = local(doc, 'Activity')[0];
  const sport = sportHint || sportFromText(act?.getAttribute('Sport')) || 'running';
  const raw = [];
  for (const tp of local(doc, 'Trackpoint')) {
    const time = firstText(tp, 'Time');
    const lat = num(firstText(tp, 'LatitudeDegrees')), lon = num(firstText(tp, 'LongitudeDegrees'));
    if (!time || lat == null || lon == null) continue;
    const hrEl = local(tp, 'HeartRateBpm')[0];
    raw.push({
      recorded_at: new Date(time), latitude: lat, longitude: lon,
      altitude: num(firstText(tp, 'AltitudeMeters')),
      heart_rate: hrEl ? num(firstText(hrEl, 'Value')) : null,
    });
  }
  let dist = null, timer = null, kcal = null;
  for (const lap of local(doc, 'Lap')) {
    const direct = (n) => [...lap.children].find((c) => c.localName === n)?.textContent;
    const t = num(direct('TotalTimeSeconds')), d = num(direct('DistanceMeters')), c = num(direct('Calories'));
    if (t != null) timer = (timer ?? 0) + t;
    if (d != null) dist = (dist ?? 0) + d;
    if (c != null) kcal = (kcal ?? 0) + c;
  }
  const f = build(sport, raw, { distance: dist, timer, calories: kcal });
  f.title = null;
  return f;
}

export function isTrackName(n) {
  // Termasuk nama yang diubah browser/OS saat unduh ulang: "lari.gpx-2", "lari (1).gpx".
  return /\.(fit|gpx|tcx)(\.gz)?(-\d+)?$/i.test(n.replace(/ \(\d+\)(?=\.)/, ''));
}

/** Membaca satu file non-ZIP. `bytes`: Uint8Array. Formatnya dikenali dari isi file. */
export async function parseTrackBytes(name, bytes, { sport = null, title = null } = {}) {
  let data = bytes;
  let kind = sniff(data, name);
  if (kind === 'gz') {
    const ff = await loadFflate();
    data = ff.gunzipSync(bytes);
    kind = sniff(data, name.replace(/\.gz$/i, ''));
  }
  let f;
  if (kind === 'fit') {
    f = parseFit(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    if (sport) f.sport = sport;
  } else if (kind === 'gpx') {
    f = parseGpx(new TextDecoder().decode(data), sport);
  } else if (kind === 'tcx') {
    f = parseTcx(new TextDecoder().decode(data), sport);
  } else {
    throw new FitError('Isi file bukan aktivitas (.fit, .gpx, .tcx, atau .zip).');
  }
  if (title) f.title = title;
  if (!f.startTime) throw new FitError('Waktu mulai tidak ditemukan');
  return f;
}

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = ''; rows.push(row); row = [];
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** activities.csv ekspor Strava → { filename: {title, sport, skip} }. */
export function stravaMeta(csv) {
  const rows = parseCsv(csv);
  if (!rows.length) return {};
  const h = rows[0].map((x) => x.trim().toLowerCase());
  const iName = h.indexOf('activity name'), iType = h.indexOf('activity type'), iFile = h.indexOf('filename');
  if (iFile < 0) return {};
  const out = {};
  for (const r of rows.slice(1)) {
    const file = (r[iFile] || '').trim();
    if (!file) continue;
    const type = iType >= 0 ? r[iType] : null;
    const sport = sportFromText(type);
    out[file] = { title: iName >= 0 && r[iName]?.trim() ? r[iName].trim() : null, sport, skip: !!(type && type.trim() && !sport) };
  }
  return out;
}

/** Membuka ZIP; mengembalikan daftar {name, fit | error | skipped}. */
export async function readZip(bytes) {
  const ff = await loadFflate();
  const files = ff.unzipSync(bytes, {
    filter: (f) => isTrackName(f.name) || f.name.toLowerCase().endsWith('activities.csv'),
  });
  const csvName = Object.keys(files).find((n) => n.toLowerCase().endsWith('activities.csv'));
  const meta = csvName ? stravaMeta(new TextDecoder().decode(files[csvName])) : {};
  const out = [];
  for (const [name, data] of Object.entries(files)) {
    if (!isTrackName(name)) continue;
    const m = meta[name] || Object.entries(meta).find(([k]) => name.endsWith(k))?.[1];
    if (m?.skip) { out.push({ name, skipped: true }); continue; }
    try {
      out.push({ name, fit: await parseTrackBytes(name, data, { sport: m?.sport, title: m?.title }) });
    } catch (e) {
      out.push({ name, error: e instanceof FitError ? e.message : `Gagal dibaca: ${e.message}` });
    }
  }
  return out;
}

export { haversine };

'use strict';
/* FTL EASA secondo OM-A Neos cap. 7: servizi dal roster NetLine (check-in / check-out), ricostruiti dal logbook dove il roster manca.
   È un promemoria personale: fa fede NetLine / Crew Control. Tutti gli orari interni sono in millisecondi UTC. */

const H = 3600e3, MIN = 60e3, DAY = 864e5;
const FTL_LIM = { d7: 60 * 60, d14: 110 * 60, d28: 190 * 60, dYear: 2000 * 60, f28: 100 * 60, fYear: 900 * 60, f12m: 1000 * 60 };
// 7.1.7.1 FDP massimo acclimatato: righe [da, a) in minuti dal giorno locale, colonne 1-2 … 10 tratte
const FDP_ROWS = [
  [360, 810, [780, 750, 720, 690, 660, 630, 600, 570, 540]], [810, 840, [765, 735, 705, 675, 645, 615, 585, 555, 540]],
  [840, 870, [750, 720, 690, 660, 630, 600, 570, 540, 540]], [870, 900, [735, 705, 675, 645, 615, 585, 555, 540, 540]],
  [900, 930, [720, 690, 660, 630, 600, 570, 540, 540, 540]], [930, 960, [705, 675, 645, 615, 585, 555, 540, 540, 540]],
  [960, 990, [690, 660, 630, 600, 570, 540, 540, 540, 540]], [990, 1020, [675, 645, 615, 585, 555, 540, 540, 540, 540]],
  [1020, 1440, [660, 630, 600, 570, 540, 540, 540, 540, 540]], [0, 300, [660, 630, 600, 570, 540, 540, 540, 540, 540]],
  [300, 315, [720, 690, 660, 630, 600, 570, 540, 540, 540]], [315, 330, [735, 705, 675, 645, 615, 585, 555, 540, 540]],
  [330, 345, [750, 720, 690, 660, 630, 600, 570, 540, 540]], [345, 360, [765, 735, 705, 675, 645, 615, 585, 555, 540]]
];
const FDP_UNKNOWN = [660, 630, 600, 570, 540, 540, 540];   // stato di acclimatazione sconosciuto (X)
function maxFdp(refMin, sectors, unknown) {
  const col = sectors <= 2 ? 0 : Math.min(8, sectors - 2);
  if (unknown) return FDP_UNKNOWN[Math.min(6, col)];
  const r = FDP_ROWS.find(([a, b]) => refMin >= a && refMin < b) || FDP_ROWS[0];
  return r[2][col];
}

// ---------- fusi orari
const icaoOf = c => (c && c.length === 3 && typeof IATA !== 'undefined' && IATA && IATA[c]) || c || '';
const tzOf = c => (typeof APT !== 'undefined' && APT && APT[icaoOf(c)]?.[4]) || 'Europe/Rome';
const offCache = new Map();
function offMin(tz, ms) {
  const k = tz + '|' + Math.floor(ms / H); if (offCache.has(k)) return offCache.get(k);
  let o = 0;
  try {
    const v = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(new Date(ms)).find(p => p.type === 'timeZoneName')?.value || 'GMT';
    const m = v.match(/GMT([+-])(\d+)(?::(\d+))?/); if (m) o = (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0));
  } catch { /* UTC */ }
  offCache.set(k, o); return o;
}
const utcMs = (date, t) => { const s = String(t || '').replace(':', ''); return Date.parse(`${date}T${s.slice(0, 2)}:${s.slice(2, 4)}:00Z`); };
const pad2 = n => String(n).padStart(2, '0');
const hhmmUTC = ms => { const d = new Date(ms); return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`; };
const localMin = (ms, tz) => { const m = (Math.floor(ms / MIN) + offMin(tz, ms)) % 1440; return (m + 1440) % 1440; };
const hhmmLocal = (ms, tz) => { const m = localMin(ms, tz); return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`; };
const dateUTC = ms => new Date(ms).toISOString().slice(0, 10);
const durHM = m => `${Math.floor(m / 60)}:${pad2(Math.round(m % 60))}`;

// ---------- FDP massimo come DK3 Roster (lib/netline/ftl.js, stesso codice): acclimatazione, Extension (E_FDP),
// equipaggio aumentato con riposo in volo (piloti letti dal PDF, riposo cabina quello che serve), Cpt Discretion
let DK3 = null;
const dk3Ready = (async () => {
  try {
    const i18n = await import(new URL('lib/netline/i18n.js', location.href).href); i18n.setLang('en');
    DK3 = await import(new URL('lib/netline/ftl.js', location.href).href);
  } catch (e) { console.warn('DK3 FTL not loaded', e); }
  // la prima schermata può essere stata disegnata prima: FTL e riepilogo si ridisegnano con i massimi DK3
  if (DK3 && typeof route === 'function' && typeof data !== 'undefined' && data && /^#(ftl|riepilogo)?$/.test(location.hash || '')) route();
  if (DK3 && typeof updateBadge === 'function' && typeof data !== 'undefined' && data) updateBadge();
})();
// C/O dopo un volo effettivo: stesso intervallo del roster dopo il block-in (di solito 30')
function shiftCo(co, shift) {
  if (!co || !shift || !co.time) return co;
  const m = ((+co.time.slice(0, 2) * 60 + +co.time.slice(2, 4) + shift) % 1440 + 1440) % 1440;
  return { ...co, time: String(Math.floor(m / 60)).padStart(2, '0') + String(m % 60).padStart(2, '0') };
}
// aerei senza posto di riposo Classe 2: niente estensione FDP con riposo in volo (equipaggio aumentato)
const NO_REST_SEAT = { 'EI-JIN': 'NAC 022-26' };
const noRestReg = r => NO_REST_SEAT[String(r || '').trim().toUpperCase()] ? String(r).trim().toUpperCase() : null;
// giorni del roster salvato nel formato del parser di DK3
function dk3Days() {
  const R = data.roster || {}, airports = {};
  // voli registrati (non programmati): orari effettivi OUT/IN al posto di quelli del roster
  const flown = new Map(); for (const f of data.flights) if (f.kind === 'flight' && !f.planned && f.out && f.inn) flown.set(`${f.date}|${f.dep}|${f.arr}`, f);
  const hh = t => String(t || '').replace(':', '');
  const tm = t => t ? +t.slice(0, 2) * 60 + +t.slice(2, 4) : null;
  const days = Object.keys(R).sort().map(date => {
    const r = R[date];
    for (const [c, country] of Object.entries(r.apc || {})) airports[c] = { country };
    const pt = x => x ? { label: x.label || '', airport: x.ap || null, time: x.t || null } : null;
    const ub = r.ub || date, prevD = new Date(Date.parse(ub + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10), nextD = new Date(Date.parse(ub + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
    let lastShift = null;   // spostamento (min) del block-in dell'ultima tratta volata: sposta anche il C/O
    const legs = (r.legs || []).map(l => {
      let depTime = l.out || null, arrTime = l.inn || null, actual = false;
      if (l.k === 'flight') {
        const k = d => `${d}|${icaoOf(l.dep)}|${icaoOf(l.arr)}`, f = flown.get(k(ub)) || flown.get(k(nextD)) || flown.get(k(prevD));
        if (f) { depTime = hh(f.out); arrTime = hh(f.inn); actual = true; lastShift = l.inn ? ((tm(arrTime) - tm(l.inn) + 2160) % 1440) - 720 : 0; } else lastShift = null;
      }
      return { kind: l.k, airline: l.al || (l.k === 'flight' ? 'NO' : null), number: l.n || null, code: l.c || null, dep: l.dep || null, arr: l.arr || null,
        depTime, arrTime, actual, ac: l.ac || null, sim: l.k === 'ground' ? !!l.sim : undefined, crew: { cockpit: Array.from({ length: l.pc || 0 }, () => ({})), cabin: [], other: [] } };
    });
    const co = shiftCo(pt(r.co), lastShift);
    const seq = (r.seq || []).map(x => x.t === 'leg' ? { t: 'leg', index: x.i } : x.t === 'pickup' ? { t: 'pickup', time: x.time } : { t: x.t, label: x.label, airport: x.ap || null, time: x.t === 'co' && co ? co.time : x.time });
    return { date, utcBase: r.ub || undefined, kind: r.kind, code: r.code || null, window: r.win || null, airport: r.ap || null, pickup: r.pickup || null,
      checkIn: pt(r.ci), checkOut: co, legs, seq, flags: r.fl || [], hotel: r.hotel ? { code: r.hotel } : null, ft: r.ft || null, dt: r.dt || null, notes: [] };
  });
  return { days, airports };
}
function dk3Analysis() {
  if (!DK3 || !Object.keys(data.roster || {}).length) return null;
  try {
    const { days, airports } = dk3Days();
    const opts = { base: data.rosterBase || 'MXP', airports, hubs: ['MXP', 'VRN', 'FCO'] };
    let res = DK3.analyze(days, opts);
    // piloti e riposo cabina scelti nella scheda del volo (una tratta qualsiasi del servizio vale per tutto il servizio)
    const picked = data.flights.filter(f => f.kind === 'flight' && (f.ftlCrew || f.ftlCabin) && (f.out || f.sched?.out));
    const crewByDuty = {}, cabinRestByDuty = {};
    for (const x of res.duties) {
      if (!x.fdp) continue;
      for (const f of picked) {
        const o = utcMs(f.date, f.sched?.out || f.out);
        if (o < x.startMs || o > x.endMs) continue;
        if (f.ftlCrew) crewByDuty[x.key] = Math.max(crewByDuty[x.key] || 0, f.ftlCrew);
        if (f.ftlCabin) cabinRestByDuty[x.key] = f.ftlCabin;
      }
    }
    if (Object.keys(crewByDuty).length || Object.keys(cabinRestByDuty).length) res = DK3.analyze(days, { ...opts, crewByDuty, cabinRestByDuty });
    // servizio su un aereo senza posto di riposo Classe 2 (es. EI-JIN, NAC 022-26): niente riposo in volo,
    // l'FDP massimo si calcola come con 2 piloti (base o Extension)
    const regFlights = data.flights.filter(f => f.kind === 'flight' && noRestReg(f.reg) && (f.out || f.sched?.out));
    const noRest = new Map(), extra = [];
    for (const x of res.duties) {
      if (!x.fdp) continue;
      const f = regFlights.find(f => { const o = utcMs(f.date, f.sched?.out || f.out); return o >= x.startMs && o <= x.endMs; });
      if (f) noRest.set(x.key, { reg: noRestReg(f.reg), crew: x.crew });
    }
    let forced = false;
    for (const [k, v] of noRest) if (v.crew >= 3) { crewByDuty[k] = 2; delete cabinRestByDuty[k]; forced = true; }
    if (forced) res = DK3.analyze(days, { ...opts, crewByDuty, cabinRestByDuty });
    // riposo cabina non scelto: la cabina riposa quanto serve, quindi il massimo è quello dei piloti (la cabina limita solo con un riposo scelto più corto)
    const auto = new Set();
    for (const x of res.duties) if (x.fdp && x.crew >= 3 && x.limits?.inflightPilots && cabinRestByDuty[x.key] == null) {
      cabinRestByDuty[x.key] = Math.max(...DK3.cabinRestOptions(x.limits.restClass)); auto.add(x.key);
    }
    if (auto.size) res = DK3.analyze(days, { ...opts, crewByDuty, cabinRestByDuty });
    for (const x of res.duties) if (auto.has(x.key)) x.cabinAuto = true;
    for (const x of res.duties) {
      const v = noRest.get(x.key); if (!v) continue;
      x.noRestReg = v.reg; x.noRestCrew = v.crew;
      if (v.crew >= 3) extra.push({ severity: 'warn', date: dateUTC(x.startMs), text: `${v.reg}: no Class 2 crew rest seat (${NO_REST_SEAT[v.reg]}), so no FDP extension from in-flight rest. ${v.crew} pilots on the duty, but the FDP max is computed as with 2 pilots: ${durHM(x.limits.used)}.` });
    }
    const duties = new Map(res.duties.filter(x => x.fdp).map(x => [x.startMs, x]));
    duties.rests = new Map(res.rests.map(r => [r.toMs, r]));
    duties.issues = [...(res.issues || []), ...extra];
    return duties;
  } catch (e) { console.warn('DK3 FTL failed', e); return null; }
}

// ---------- servizi dal roster
function rosterDuties() {
  const R = data.roster || {}, dates = Object.keys(R).sort(), out = [], days = [];
  let cur = null;
  const close = end => { if (!cur) return; cur.end = end ?? cur.end ?? (cur.legs.at(-1)?.inn ?? cur.start) + 30 * MIN; out.push(cur); cur = null; };
  for (const date of dates) {
    const d = R[date];
    days.push({ date, kind: d.kind, code: d.code, win: d.win });
    const ub = d.ub || date;   // data UTC del primo orario del giorno (PDF in ora locale), come in DK3 Roster
    if (d.ci) { close(); cur = { src: 'roster', date, start: utcMs(ub, d.ci.t), ap: d.ci.ap, label: d.ci.label, legs: [], hotel: d.hotel, kind: d.kind, pickup: d.pickup }; }
    for (const l of d.legs || []) {
      if (!cur) cur = { src: 'roster', date, start: utcMs(ub, l.out) - 60 * MIN, ap: l.dep, legs: [], kind: d.kind };
      let o = utcMs(ub, l.out); while (cur.legs.length && o < cur.legs.at(-1).out) o += DAY; if (o < cur.start) o += DAY;
      let i = l.inn ? utcMs(ub, l.inn) : o; while (i < o) i += DAY;
      cur.legs.push({ ...l, out: o, inn: i, date: dateUTC(o) });
    }
    if (d.hotel && cur) cur.hotel = d.hotel;
    if (d.co) { let e = utcMs(ub, d.co.t); if (cur) { while (e < cur.start) e += DAY; cur.coAp = d.co.ap; } close(e); }
    // la finestra di stand-by è già in UTC (il parser converte l'ora locale del PDF, come per C/I e C/O): niente altro fuso da togliere
    if (d.kind === 'standby' && d.win && !d.ci) { const s = utcMs(ub, d.win.start); let e = utcMs(ub, d.win.end); if (e < s) e += DAY; out.push({ src: 'roster', date, kind: 'standby', code: d.code, start: s, end: e, legs: [], ap: d.ap || data.rosterBase || 'MXP' }); }
  }
  close();
  return { duties: out, days, covered: new Set(dates) };
}

// ---------- servizi ricostruiti dal logbook dove manca il roster (7.1.6: 60' prima per il 737, 90' per il 787; fine 30' dopo l'IN)
function logbookDuties(covered) {
  const byDate = new Map();
  for (const f of data.flights) if (!f.planned && !covered.has(f.date) && (f.kind === 'flight' || f.kind === 'sim') && f.out) (byDate.get(f.date) || byDate.set(f.date, []).get(f.date)).push(f);
  const out = [];
  for (const [date, list] of byDate) {
    list.sort((a, b) => a.out.localeCompare(b.out));
    const fl = list.filter(f => f.kind === 'flight'), sim = list.find(f => f.kind === 'sim');
    if (fl.length) {
      const pre = /787|777|747/.test(fl[0].type || '') ? 90 : 60;
      const legs = []; let base = utcMs(date, fl[0].out);
      for (const f of fl) { let o = utcMs(date, f.out); while (o < base) o += DAY; let i = utcMs(date, f.inn); while (i < o) i += DAY; legs.push({ k: 'flight', dep: f.dep, arr: f.arr, out: o, inn: i, n: f.flightNo || '', actual: true, date }); base = o; }
      out.push({ src: 'logbook', date, kind: 'flight', start: legs[0].out - pre * MIN, end: legs.at(-1).inn + 30 * MIN, ap: fl[0].dep, legs });
    } else if (sim) {
      let o = utcMs(date, sim.out), i = utcMs(date, sim.inn || sim.out); while (i < o) i += DAY;
      out.push({ src: 'logbook', date, kind: 'sim', start: o - 60 * MIN, end: i + 60 * MIN, ap: data.rosterBase || 'MXP', legs: [] });
    }
  }
  return out;
}

// ---------- tutto insieme: servizi ordinati con DP, FDP, riposo e segnalazioni
function ftlModel() {
  const home = data.rosterBase || 'MXP', homeTz = tzOf(home);
  const { duties: rd, days, covered } = rosterDuties();
  const all = [...rd, ...logbookDuties(covered)].sort((a, b) => a.start - b.start);
  // orari effettivi dal logbook sulle tratte del roster già volate
  const idx = new Map(); for (const f of data.flights) if (f.kind === 'flight' && !f.planned) idx.set(`${f.date}|${f.dep}|${f.arr}`, f);
  const dk3 = dk3Analysis();
  let awaySince = null, prev = null;
  for (const d of all) {
    d.factor = d.kind === 'standby' ? (d.code === 'RESERVE' ? 0 : 0.25) : 1;
    for (const l of d.legs) if (l.k === 'flight' && !l.actual) {
      const f = idx.get(`${l.date}|${icaoOf(l.dep)}|${icaoOf(l.arr)}`) || idx.get(`${dateUTC(l.out - DAY)}|${icaoOf(l.dep)}|${icaoOf(l.arr)}`);
      if (f?.inn && f.out) { let o = utcMs(f.date, f.out), i = utcMs(f.date, f.inn); while (i < o) i += DAY; l.aOut = o; l.aIn = i; }
    }
    const fl = d.legs.filter(l => l.k === 'flight');
    d.sectors = fl.length;
    const lastFl = fl.at(-1);
    const flown = fl.length && fl.every(l => l.aIn || l.actual);
    d.flown = !!flown;
    if (lastFl && lastFl.aIn && d.legs.at(-1) === lastFl) d.end = lastFl.aIn + 30 * MIN;
    d.dp = Math.max(0, (d.end - d.start) / MIN);
    if (fl.length) {
      d.fdpEnd = lastFl.aIn || lastFl.inn;
      d.fdp = (d.fdpEnd - d.start) / MIN;
      // acclimatazione semplificata (7.1.4): entro 2 h dalla base = ora locale; oltre, ora della base se < 48 h dalla partenza, poi stato sconosciuto
      const repTz = tzOf(d.ap), diff = Math.abs(offMin(repTz, d.start) - offMin(homeTz, d.start));
      if (icaoOf(d.ap) === icaoOf(home)) awaySince = null; else awaySince ??= prev && icaoOf(prev.ap) === icaoOf(home) ? prev.start : d.start;
      let refTz = repTz, unknown = false;
      if (diff > 120) { if (!awaySince || d.start - awaySince < 48 * H) refTz = homeTz; else unknown = true; }
      d.refTz = refTz; d.unknown = unknown;
      d.maxFdp = maxFdp(localMin(d.start, refTz), d.sectors, unknown);
      d.tzDiff = diff;
      // stesso calcolo di DK3 Roster per i servizi del roster
      const x = d.src === 'roster' ? dk3?.get(d.start) : null;
      if (x && x.limits?.used != null) {
        d.dk3 = x; d.maxFdp = x.limits.used;
        d.unknown = x.acclimatisation?.state === 'X'; if (x.acclimatisation?.state === 'B') d.refTz = homeTz; else if (x.acclimatisation) d.refTz = repTz;
        d.crew = x.crew; d.limitKind = x.limitKind || 'basic'; d.discretion = x.limits.discretion; d.extMax = x.limits.ext; d.cabinRest = x.usedInflight || x.limitedBy ? x.limits.cabinRest : null; d.cabinAuto = !!x.cabinAuto; d.restClass = x.limits.restClass;
      }
      // stato: entro il massimo, al limite (30' come DK3), serve Extension, oltre
      const m = d.maxFdp, ext = d.dk3 && !d.dk3.extPlanned ? d.extMax : null;
      d.fdpCls = d.fdp <= m - (d.dk3 ? DK3.WARN_MARGIN_MIN : m * 0.1) ? 'ok' : d.fdp <= m ? 'warn' : ext != null && d.fdp <= ext ? 'warn' : 'bad';
      // oltre il massimo a volo fatto: Cpt Discretion (OMA 7.1.10) se entro il limite della discrezione, altrimenti superamento
      d.cdUsed = d.fdp > m && d.discretion != null && d.fdp <= d.discretion && (d.flown || d.legs.some(l => l.aIn)) ? Math.round(d.fdp - m) : 0;
      if (d.cdUsed) d.fdpCls = 'warn';
    }
    // segnalazioni nel fuso di acclimatazione
    const tz = d.refTz || tzOf(d.ap), s = localMin(d.start, tz), e = localMin(d.end, tz);
    d.flags = [];
    if (d.factor === 1) {
      if (s >= 300 && s < 360) d.flags.push('early start');
      if (e >= 1380 || e < 120) d.flags.push('late finish');
      const crosses = (a, b) => { for (let t = d.start; t < d.end; t += 15 * MIN) { const m = localMin(t, tz); if (m >= a && m < b) return true; } return false; };
      if (crosses(120, 300)) d.flags.push('night duty');
      else if (crosses(120, 360)) d.flags.push('WOCL');
    }
    // riposo prima (7.1.14): base ≥ max(DP precedente, 12 h); fuori base ≥ max(DP precedente, 10 h), 14 h dopo un FDP con ≥ 4 h di fuso
    if (prev && d.factor > 0 && d.kind !== 'standby') {
      d.rest = (d.start - prev.end) / MIN;
      const atHome = icaoOf(d.ap) === icaoOf(home);
      d.minRest = Math.max(prev.dp, atHome ? 720 : (prev.tzDiff >= 240 ? 840 : 600));
      // stesso controllo di DK3 (con gli orari effettivi): 14 h dopo riposo in volo, notte locale, riposo in più dopo Extension
      const r = d.src === 'roster' ? dk3?.rests?.get(d.start) : null;
      if (r) { d.rest = r.restMin; d.minRest = r.needMin; d.restWhy = r.why; d.restNight = r.hasNight; d.restSt = r.status; }
    }
    if (d.factor > 0 && d.kind !== 'standby') prev = d;
  }
  return { duties: all, days, home, homeTz };
}

// ---------- cumulativi su finestre mobili
function dutyIn(duties, a, b) { let m = 0; for (const d of duties) { const o = Math.min(d.end, b) - Math.max(d.start, a); if (o > 0) m += o / MIN * d.factor; } return m; }
function flightIn(a, b) {
  let m = 0;
  for (const f of data.flights) { if (f.kind !== 'flight') continue; const t = utcMs(f.date, f.out || '0000'); if (t >= a && t < b) m += f.total || 0; }
  return m;
}
function windows(model) {
  const td = utcMs(today(), '0000') + DAY, now = Date.now();
  const end = Math.max(td, ...model.duties.map(d => d.end));
  const at = t => ({ d7: dutyIn(model.duties, t - 7 * DAY, t), d14: dutyIn(model.duties, t - 14 * DAY, t), d28: dutyIn(model.duties, t - 28 * DAY, t), f28: flightIn(t - 28 * DAY, t) });
  const cur = at(td);
  const peak = { d7: 0, d14: 0, d28: 0, f28: 0 }, peakDay = {};
  for (let t = td; t <= end + DAY; t += DAY) { const w = at(t); for (const k in peak) if (w[k] > peak[k]) { peak[k] = w[k]; peakDay[k] = dateUTC(t - DAY); } }
  const y0 = Date.parse(today().slice(0, 4) + '-01-01T00:00:00Z');
  return { cur, peak, peakDay, dYear: dutyIn(model.duties, y0, td), fYear: flightIn(y0, td), f12m: flightIn(td - 365 * DAY, td), now };
}
// ---------- proiezione: valore mobile dei 28 giorni, da 28 giorni fa a fine roster (almeno 28 giorni avanti)
function projection(model) {
  const td = utcMs(today(), '0000'), last = Math.max(td + 28 * DAY, ...model.duties.map(d => Math.floor(d.end / DAY) * DAY));
  const pts = [];
  for (let t = td - 28 * DAY; t <= last; t += DAY) { const e = t + DAY; pts.push({ t, f: flightIn(e - 28 * DAY, e), d: dutyIn(model.duties, e - 28 * DAY, e) }); }
  return { pts, td };
}
function projChart(box, P, key, lim, label) {
  const W = Math.max(320, box.clientWidth || 760), H = 260, L = 46, R = 14, T = 18, B = 30;
  const n = P.pts.length, X = i => L + i / (n - 1) * (W - L - R);
  const ymax = Math.max(lim * 1.08, ...P.pts.map(p => p[key])), Y = v => T + (1 - v / ymax) * (H - T - B);
  const now = P.pts.findIndex(p => p.t === P.td);
  const line = (a, b) => P.pts.slice(a, b + 1).map((p, j) => `${j ? 'L' : 'M'}${X(a + j).toFixed(1)},${Y(p[key]).toFixed(1)}`).join('');
  const peak = P.pts.slice(now).reduce((m, p, j) => p[key] > m.v ? { v: p[key], i: now + j } : m, { v: -1, i: now });
  const ticks = []; for (let i = 0; i < n; i += 7) ticks.push(`<text x="${X(i)}" y="${H - 10}" class="ax" text-anchor="middle">${new Date(P.pts[i].t).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }).toUpperCase().replace('SEPT', 'SEP')}</text>`);
  const grid = [0, .25, .5, .75].map(k => lim * k).concat(lim).map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="gl"/><text x="${L - 6}" y="${Y(v) + 4}" class="ax" text-anchor="end">${Math.round(v / 60)}h</text>`).join('');
  const area = `${line(0, n - 1)}L${X(n - 1)},${Y(0)}L${X(0)},${Y(0)}Z`;
  const col = peak.v > lim ? 'var(--red)' : peak.v >= lim * .9 ? 'var(--amber)' : 'var(--accent)';
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="${label}: projected rolling 28 days">
    ${grid}<path d="${area}" fill="${col}" opacity=".10"/>
    <line x1="${L}" x2="${W - R}" y1="${Y(lim)}" y2="${Y(lim)}" stroke="var(--red)" stroke-width="1.6" stroke-dasharray="6 5"/><text x="${L + 6}" y="${Y(lim) - 6}" class="lab" fill="var(--red)" style="fill:var(--red)">${lim / 60}h</text>
    <path d="${line(0, now)}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round"/>
    <path d="${line(now, n - 1)}" fill="none" stroke="${col}" stroke-width="2.4" stroke-dasharray="7 5" stroke-linejoin="round"/>
    <line x1="${X(now)}" x2="${X(now)}" y1="${T - 6}" y2="${H - B}" stroke="var(--amber)" stroke-width="1.4" stroke-dasharray="4 4"/><text x="${X(now)}" y="${T - 8}" class="lab" text-anchor="middle" style="fill:var(--amber)">NOW</text>
    ${peak.v > 0 ? `<circle cx="${X(peak.i)}" cy="${Y(peak.v)}" r="4.5" fill="${col}" stroke="var(--sheet)" stroke-width="2"/>` : ''}
    ${ticks.join('')}<line class="xh" y1="${T}" y2="${H - B}" style="display:none"/><g class="dots"></g><rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent"/></svg>
    <div class="ctip" hidden></div>
    <div class="proj-foot"><span>Peak projected${peak.v > 0 ? ` on ${dmy(dateUTC(P.pts[peak.i].t))}` : ''}</span><b style="color:${col}">${durHM(Math.max(0, peak.v))} / ${lim / 60}h</b></div>`;
  const svg = box.querySelector('svg'), xh = svg.querySelector('.xh'), dots = svg.querySelector('.dots'), tip = box.querySelector('.ctip');
  const move = e => { const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width, i = Math.max(0, Math.min(n - 1, Math.round((px - L) / (W - L - R) * (n - 1)))), p = P.pts[i];
    xh.setAttribute('x1', X(i)); xh.setAttribute('x2', X(i)); xh.style.display = ''; dots.innerHTML = `<circle cx="${X(i)}" cy="${Y(p[key])}" r="4.5" fill="${col}" stroke="var(--sheet)" stroke-width="2"/>`;
    tip.hidden = false; tip.innerHTML = `<b>${dmy(dateUTC(p.t))}</b><div>${label} 28 days <b>${durHM(p[key])}</b></div><div>${i > now ? 'planned' : 'flown'} · ${durHM(Math.max(0, lim - p[key]))} remaining</div>`;
    tip.style.left = Math.min(r.width - tip.offsetWidth - 4, Math.max(4, X(i) / W * r.width + 12)) + 'px'; };
  svg.addEventListener('pointermove', move); svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', () => { xh.style.display = 'none'; dots.innerHTML = ''; tip.hidden = true; });
}
// giorni liberi nel mese (OFF, HOL) dal roster
function daysOff(model, ym) { return model.days.filter(d => d.date.startsWith(ym) && (d.kind === 'off' || d.kind === 'vacation')).length; }
// riposo esteso ricorrente (7.1.14 c): ≥ 36 h con 2 notti locali, al massimo ogni 168 h
function recoveryRests(model) {
  const busy = model.duties.filter(d => d.factor > 0 || d.code === 'RESERVE').map(d => [d.start, d.end]);
  for (const day of model.days) if (day.code === 'RESERVE') { const s = utcMs(day.date, '0000') - offMin(model.homeTz, utcMs(day.date, '1200')) * MIN; busy.push([s, s + DAY]); }
  busy.sort((a, b) => a[0] - b[0]);
  const nights = (a, b) => { let n = 0; for (let t = Math.floor(a / DAY) * DAY - DAY; t < b; t += DAY) { const s = t + (22 * 60 - offMin(model.homeTz, t)) * MIN, e = s + 10 * H; const o = Math.min(e, b) - Math.max(s, a); if (o >= 8 * H) n++; } return n; };
  const rests = [];
  for (let i = 1; i < busy.length; i++) { const a = busy[i - 1][1], b = busy[i][0]; if (b - a >= 36 * H && nights(a, b) >= 2) rests.push([a, b]); }
  return rests;
}

// ---------- pagina FTL
const pct = (v, lim) => Math.round(v / lim * 100);
// come è stato ottenuto il massimo: Extension, riposo in volo (piloti, riposo cabina), Cpt Discretion
function fdpNote(d) {
  if (!d.dk3) return '';
  const p = [];
  if (d.crew > 2) p.push(`${d.crew} pilots`);
  if (d.limitKind === 'ext') p.push('ext');
  else if (d.limitKind === 'inflight') {
    // riposo cabina automatico: quanto deve riposare ogni assistente per l'FDP (pianificato o effettivo)
    const need = d.cabinAuto ? (d.fdp > 870 ? DK3.cabinRestNeeded(Math.round(d.fdp), d.restClass) : 90) : null;
    p.push(`in-flight rest${d.cabinAuto ? need ? `, cabin needs ${durHM(need)} rest` : ', FDP beyond the cabin table' : d.cabinRest ? `, cabin ${durHM(d.cabinRest)}` : ''}`);
  }
  if (d.fdp > d.maxFdp && d.extMax != null && d.fdp <= d.extMax && !d.dk3.extPlanned) p.push(`needs ext (${durHM(d.extMax)})`);
  if (d.dk3.noRestReg && d.dk3.noRestCrew > 2) p.push(`${d.dk3.noRestCrew} pilots, but ${d.dk3.noRestReg} has no Class 2 rest seat: no in-flight rest`);
  if (d.cdUsed) p.push(`Cpt Discretion used +${durHM(d.cdUsed)} (max ${durHM(d.discretion)}): report required`);
  else if (d.discretion && d.fdp > d.maxFdp) p.push(`CD ${durHM(d.discretion)}`);
  return p.length ? ` · ${p.join(' · ')}` : '';
}
const lvl = (v, lim) => v > lim ? 'bad' : v >= lim * 0.9 ? 'warn' : 'ok';
function gaugeRow(label, v, lim, peak, peakDay) {
  return `<div class="ftl-g ${lvl(Math.max(v, peak ?? 0), lim)}"><div class="ftl-gh"><span>${label}</span><b>${durHM(v)}</b><small>/ ${lim / 60} h</small></div>
    <div class="ftl-bar"><i style="width:${Math.min(100, pct(v, lim))}%"></i>${peak != null && peak > v ? `<em style="left:${Math.min(100, pct(peak, lim))}%" title="Planned peak"></em>` : ''}</div>
    ${peak != null && peak > v ? `<small class="ftl-peak">planned peak ${durHM(peak)} on ${dmy(peakDay)}</small>` : '<small class="ftl-peak">&nbsp;</small>'}</div>`;
}
// report di Cpt Discretion: chiave del servizio (data + presentazione UTC), stato in data.cdReports (sincronizzato con Drive)
const cdKey = d => `${d.date}|${hhmmUTC(d.start)}`;
function cdPending(model) {
  const from = addDays(today(), -28), rep = data.cdReports || {};
  return model.duties.filter(d => d.cdUsed && d.date >= from && !rep[cdKey(d)]?.sent);
}
async function setCdReport(key, sent) {
  (data.cdReports ||= {})[key] = { sent: sent ? Date.now() : 0, mt: Date.now() };
  await save(sent ? 'Discretion report marked as sent' : 'Discretion report marked as not sent');
  updateBadge(); route();
}
// controlli OMA cap. 7 con le stesse regole di DK3 Roster, sugli orari effettivi dove il volo è registrato
function ftlChecksCard(model) {
  const dk = dk3Analysis(); if (!dk) return '';
  const from = addDays(today(), -28), td = today();
  // riposo con poco margine: conta solo se è ancora da fare; uno già fatto e sopra il minimo è regolare
  const list = dk.issues.filter(i => (i.severity === 'bad' || i.severity === 'warn') && i.date >= from && !(i.kind === 'restMargin' && i.date < td)).sort((a, b) => a.date.localeCompare(b.date));
  const cd = model.duties.filter(d => d.cdUsed && d.date >= from), cdDates = new Set(cd.map(d => d.date));
  const rep = data.cdReports || {};
  // FDP oltre il massimo ma entro la Cpt Discretion: resta solo la riga della discrezione
  for (let i = list.length - 1; i >= 0; i--) if (cdDates.has(list[i].date) && /^FDP .* above the maximum/.test(list[i].text)) list.splice(i, 1);
  // Cpt Discretion: rosso finché il report non è segnato come inviato, poi riga normale con la data d'invio
  const rows = [...cd.map(d => { const k = cdKey(d), sent = rep[k]?.sent; return { severity: sent ? 'warn' : 'bad', cd: true, cdKey: k, sent, date: d.date,
    text: `Cpt Discretion used: FDP ${durHM(d.fdp)}, max ${durHM(d.maxFdp)} (+${durHM(d.cdUsed)}). ${sent ? 'Discretion report sent' : 'DISCRETION REPORT TO SEND'}; longer rest required.` }; }), ...list]
    .sort((a, b) => a.date.localeCompare(b.date));
  const bad = rows.filter(r => r.severity === 'bad' && !r.cd).length, toSend = rows.filter(r => r.cd && !r.sent).length;
  const tagTxt = [bad && `${bad} exceeded`, toSend && `${toSend} report${toSend > 1 ? 's' : ''} to send`].filter(Boolean).join(' · ');
  return `<section class="chart-card ftl-chk"><h2>OM-A checks <span class="tag ${bad || toSend ? 'bad' : rows.length ? 'warn' : 'ok'}">${tagTxt || (rows.length ? `${rows.length} to watch` : 'all within limits')}</span></h2>
    ${rows.length ? `<ul>${rows.map(r => `<li class="${r.severity}${r.cd ? ' cd' + (r.sent ? ' sent' : '') : ''}"><b>${dmy(r.date)}</b>${r.date <= td ? ' <small>flown / actual</small>' : ' <small>planned</small>'} ${esc(r.text)}${r.cd ? (r.sent
      ? ` <small>on ${dmy(new Date(r.sent).toISOString().slice(0, 10))}</small> <button type="button" class="btn link" data-cdkey="${esc(r.cdKey)}" data-cdsent="0">Undo</button>`
      : ` <button type="button" class="btn primary cd-btn" data-cdkey="${esc(r.cdKey)}" data-cdsent="1">Report sent</button>`) : ''}</li>`).join('')}</ul>` : '<p class="hint">No exceedances in the last 28 days and in the roster.</p>'}
    <p class="hint">Same rules as DK3 Roster (FDP, Extension, in-flight rest, rest with local night, 14 h after in-flight rest or ≥ 4 h time difference, rest after Extension, extended recovery rest). Flown legs use your actual OUT/IN times, C/O moved accordingly. Rests are flagged when below the minimum; planned rests also when the margin is under 1 h.</p></section>`;
}
function viewFTL(main) {
  if (typeof IATA !== 'undefined' && !IATA) { fetch('data/iata.json').then(r => r.json()).then(j => { IATA = j; viewFTL(main); }); main.innerHTML = '<h1>FTL</h1><p class="lede">Loading…</p>'; return; }
  const model = ftlModel(), w = windows(model), td = today();
  const hasRoster = Object.keys(data.roster || {}).length > 0;
  const ym = td.slice(0, 7), off = daysOff(model, ym);
  const rr = recoveryRests(model), now = Date.now();
  const lastRR = rr.filter(r => r[1] <= now).at(-1), nextRR = rr.find(r => r[1] > now && r[0] > now - DAY);
  const due = lastRR ? lastRR[1] + 168 * H : null;
  const tmw = addDays(td, 1);
  const shown = model.duties.filter(d => d.end >= utcMs(td, '0000') - 14 * DAY && d.factor >= 0);
  const row = d => {
    const tz = tzOf(d.ap), past = d.end < now;
    const fdpCls = d.fdp != null ? d.fdpCls || lvl(d.fdp, d.maxFdp) : '';
    const restCls = d.rest != null ? (d.restSt === 'over' || d.rest < d.minRest ? 'bad' : d.restSt === 'warn' ? 'warn' : 'ok') : '';
    const what = d.kind === 'standby' ? (d.code === 'RESERVE' ? 'Reserve' : 'Stand-by') : d.kind === 'sim' ? 'Simulator' : d.kind === 'transport' ? 'Positioning' : d.kind === 'ground' ? 'Ground' : (d.legs.filter(l => l.k === 'flight').map(l => icaoOf(l.dep)).concat(icaoOf(d.legs.filter(l => l.k === 'flight').at(-1)?.arr)).join('–') || 'Duty');
    const day = d.date === td ? 'today' : d.date === tmw ? 'tomorrow' : '';
    return `<tr class="${[past && !day ? 'past' : '', day ? 'day-' + day : ''].join(' ').trim()}"><td class="l">${dmy(d.date)}${day ? `<small class="day-lbl">${day === 'today' ? 'Today' : 'Tomorrow'}</small>` : ''}</td><td class="l">${esc(what)}${d.src === 'logbook' ? ' <span class="tag est" title="Rebuilt from the logbook: no roster for this day">est.</span>' : ''}</td>
      <td>${hhmmUTC(d.start)}<small>${hhmmLocal(d.start, tz)} LT</small></td><td>${hhmmUTC(d.end)}</td>
      <td>${d.factor === 1 ? durHM(d.dp) : d.factor ? `${durHM(d.dp * d.factor)}<small>25%</small>` : '—'}</td>
      <td class="${fdpCls}">${d.fdp != null ? `${durHM(d.fdp)}<small>max ${durHM(d.maxFdp)}${d.unknown ? ' (X)' : d.refTz !== tz ? ' (B)' : ''}${fdpNote(d)}</small>` : ''}</td>
      <td>${d.sectors || ''}</td>
      <td class="${restCls}" ${d.restWhy ? `title="${esc(d.restWhy.join('; '))}"` : ''}>${d.rest != null ? `${durHM(d.rest)}<small>min ${durHM(d.minRest)}${d.restNight === false ? ' · no local night' : ''}</small>` : ''}</td>
      <td class="l">${d.flags.map(f => `<span class="tag fl">${f}</span>`).join(' ')}${d.flown ? ' <span class="tag ok">flown</span>' : ''}</td></tr>`;
  };
  main.innerHTML = `<h1>FTL</h1>
  <p class="lede">EASA FTL as in OM-A chapter 7. Duties come from the NetLine roster${hasRoster ? '' : ' (none imported yet)'}; days without a roster are rebuilt from the logbook (report 60' before OUT on the 737, 90' on the 787, end 30' after IN). For awareness only: NetLine and Crew Control are the reference.</p>
  ${hasRoster ? '' : '<p><button class="btn primary" data-act="roster">Import roster</button></p>'}
  ${(() => { const p = cdPending(model); return p.length ? `<div class="cd-alert" role="alert"><b>Cpt Discretion report to send</b> ${p.map(d => `${dmy(d.date)} (FDP ${durHM(d.fdp)}, +${durHM(d.cdUsed)})`).join(', ')}. Send the discretion report, then tap <i>Report sent</i> in OM-A checks.</div>` : ''; })()}
  ${ftlChecksCard(model)}
  <section class="chart-card"><h2>Duty time</h2><div class="ftl-gs">
    ${gaugeRow('7 days', w.cur.d7, FTL_LIM.d7, w.peak.d7, w.peakDay.d7)}${gaugeRow('14 days', w.cur.d14, FTL_LIM.d14, w.peak.d14, w.peakDay.d14)}
    ${gaugeRow('28 days', w.cur.d28, FTL_LIM.d28, w.peak.d28, w.peakDay.d28)}${gaugeRow('Year ' + td.slice(0, 4), w.dYear, FTL_LIM.dYear)}</div></section>
  <section class="chart-card"><div class="proj-head"><h2>Projected 28 days</h2><div class="seg-mini" role="radiogroup"><button type="button" data-k="f" class="${(viewFTL.k || 'f') === 'f' ? 'on' : ''}">Flight time</button><button type="button" data-k="d" class="${viewFTL.k === 'd' ? 'on' : ''}">Duty time</button></div></div><div class="chart" id="projBox"></div></section>
  <section class="chart-card"><h2>Flight time</h2><div class="ftl-gs">
    ${gaugeRow('28 days', w.cur.f28, FTL_LIM.f28, w.peak.f28, w.peakDay.f28)}${gaugeRow('Year ' + td.slice(0, 4), w.fYear, FTL_LIM.fYear)}${gaugeRow('12 months', w.f12m, FTL_LIM.f12m)}</div></section>
  <div class="chart-two">
    <section class="chart-card"><h2>Days off · ${MESI[+ym.slice(5) - 1]}</h2><div class="ftl-big ${hasRoster ? (off >= 7 ? 'ok' : 'warn') : ''}"><b>${hasRoster ? off : '—'}</b><span>/ 7 minimum (OFF + HOL in the roster)</span></div></section>
    <section class="chart-card"><h2>Extended recovery rest</h2><div class="ftl-big ${due ? (due < now ? 'bad' : due - now < 24 * H ? 'warn' : 'ok') : ''}">${lastRR ? `<b>${dmy(dateUTC(lastRR[0]))}</b><span>last one, ${durHM((lastRR[1] - lastRR[0]) / MIN)} h. Next due by ${dmy(dateUTC(due))} ${hhmmUTC(due)} UTC (168 h)${nextRR ? `; planned from ${dmy(dateUTC(nextRR[0]))}` : ''}</span>` : '<span>No 36 h rest with 2 local nights found yet.</span>'}</div></section>
  </div>
  <section class="chart-card"><h2>Duties · last 14 days and roster</h2>
    <div class="scroll"><table class="data ftl-t"><thead><tr><th class="l">Date</th><th class="l">Duty</th><th>Report UTC</th><th>End UTC</th><th>DP</th><th>FDP</th><th>Sect.</th><th>Rest before</th><th class="l"></th></tr></thead>
    <tbody>${shown.map(row).join('') || '<tr><td colspan="9" class="l">No duties.</td></tr>'}</tbody></table></div>
    <p class="hint">FDP max calculated as in DK3 Roster: table 7.1.7.1 at the reference time, planned Extension (E_FDP in the roster), augmented crew with in-flight rest (pilots from the roster or the flight sheet; cabin rest as needed unless set in the flight sheet); (B) acclimatised to home base, (X) unknown state; CD = Cpt Discretion. Home stand-by counts 25%, reserve 0. Rest minimum: home base the longer of the previous duty or 12 h, away 10 h (14 h after an FDP with ≥ 4 h time difference). Flags in the acclimatised time zone.</p></section>`;
  const P = projection(model), drawP = () => { const k = viewFTL.k || 'f'; projChart($('#projBox'), P, k, k === 'f' ? FTL_LIM.f28 : FTL_LIM.d28, k === 'f' ? 'Flight time' : 'Duty time'); main.querySelectorAll('.seg-mini button').forEach(b => b.classList.toggle('on', b.dataset.k === k)); };
  main.querySelectorAll('.seg-mini button').forEach(b => b.onclick = () => { viewFTL.k = b.dataset.k; drawP(); });
  if (typeof updateFtlBadge === 'function') updateFtlBadge();
  main.querySelectorAll('[data-cdkey]').forEach(b => b.onclick = () => setCdReport(b.dataset.cdkey, b.dataset.cdsent === '1'));
  drawP();
}

// ---------- Summary: i prossimi giorni
function nextDaysHTML() {
  const R = data.roster || {}, td = today();
  const dates = Object.keys(R).filter(d => d >= td).sort().slice(0, 7);
  if (!dates.length) return `<section class="next-days empty"><div><b>Next days</b><span>Import the latest NetLine roster to see what's coming.</span></div><button class="btn primary" data-act="roster">Import roster</button></section>`;
  let model = null; try { model = ftlModel(); } catch { /* senza modello niente FDP */ }
  const dayName = d => d === td ? 'Today' : d === addDays(td, 1) ? 'Tomorrow' : new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC' });
  const items = dates.map(date => {
    const r = R[date];
    const duty = model?.duties.find(d => d.src === 'roster' && d.date === date && d.kind !== 'standby');
    let body = '';
    if (r.kind === 'off') body = '<span class="nd-tag off">OFF</span>';
    else if (r.kind === 'vacation') body = '<span class="nd-tag off">Holiday</span>';
    else if (r.kind === 'standby') body = `<span class="nd-tag sb">${r.code === 'RESERVE' ? 'Reserve' : 'Stand-by'}</span>${r.win ? ` ${r.win.start.slice(0, 2)}:${r.win.start.slice(2)}–${r.win.end.slice(0, 2)}:${r.win.end.slice(2)} UTC${(() => { const b = r.ub || date, tz = tzOf(r.ap || data.rosterBase || 'MXP'), s = utcMs(b, r.win.start); let e = utcMs(b, r.win.end); if (e < s) e += DAY; return ` <small>${hhmmLocal(s, tz)}–${hhmmLocal(e, tz)} LT</small>`; })()}` : ''}`;
    else if (r.kind === 'rest' && !r.legs.length) body = `<span class="nd-tag rest">Rest</span>${r.co ? ` C/O ${r.co.t.slice(0, 2)}:${r.co.t.slice(2)} ${esc(icaoOf(r.co.ap))}` : ''}`;
    else {
      const ci = r.ci ? `<div class="nd-ci">${r.pickup ? `Pick-up ${r.pickup.slice(0, 2)}:${r.pickup.slice(2)} · ` : ''}${esc(r.ci.label || 'C/I')} <b>${r.ci.t.slice(0, 2)}:${r.ci.t.slice(2)}</b> UTC ${esc(icaoOf(r.ci.ap))}${duty ? ` <small>${hhmmLocal(duty.start, tzOf(duty.ap))} LT</small>` : ''}</div>` : '';
      const legs = r.legs.map(l => `<div class="nd-leg ${l.k}">${l.k === 'flight' ? `<b>${esc(l.n ? 'NO' + l.n : '')}</b>` : l.k === 'transport' ? '<span class="nd-tag dh">DH</span>' : `<span class="nd-tag sb">${esc(l.c || 'SIM')}</span>`} ${esc(icaoOf(l.dep))}${l.arr ? ' → ' + esc(icaoOf(l.arr)) : ''} <span class="nd-t">${l.out.slice(0, 2)}:${l.out.slice(2)}–${l.inn.slice(0, 2)}:${l.inn.slice(2)}</span></div>`).join('');
      const fdp = duty?.fdp != null ? `<div class="nd-fdp ${duty.fdpCls || lvl(duty.fdp, duty.maxFdp)}">FDP ${durHM(duty.fdp)} / max ${durHM(duty.maxFdp)} · ${duty.sectors} sector${duty.sectors > 1 ? 's' : ''}${fdpNote(duty)}${duty.flags.length ? ' · ' + duty.flags.join(', ') : ''}</div>` : '';
      const fl = r.legs.filter(l => l.k === 'flight');
      const brf = fl.length && typeof brfHash === 'function' ? `<a class="nd-brf" href="#${brfHash(date, [{ icao: icaoOf(fl[0].dep), hhmm: fl[0].out }, ...fl.map(l => ({ icao: icaoOf(l.arr), hhmm: l.inn }))])}">Briefing · METAR TAF →</a>` : '';
      body = ci + legs + fdp + brf;
    }
    return `<div class="nd ${date === td ? 'today' : ''}"><div class="nd-day">${dayName(date)}</div><div class="nd-body">${body || '—'}</div></div>`;
  }).join('');
  return `<section class="next-days"><div class="nd-head"><h2>Next days</h2><a href="#ftl">FTL →</a></div><div class="nd-list">${items}</div></section>`;
}

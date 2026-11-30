// Saathi server. No dependencies, Node 18+.
// Env: WISPR_API_KEY (org key fl-...), GEMINI_API_KEY (decides intents), GOOGLE_MAPS_API_KEY (Routes + Places),
//      ANTHROPIC_API_KEY (optional alternative to Gemini), GEMINI_MODEL, INTENT_MODEL, PORT, DATA_FILE
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const WK = process.env.WISPR_API_KEY, AK = process.env.ANTHROPIC_API_KEY, GK = process.env.GEMINI_API_KEY, MK = process.env.GOOGLE_MAPS_API_KEY, PORT = process.env.PORT || 3000;
const FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const WISPR = 'https://platform-api.wisprflow.ai/api/v1/dash';
const SOS_TTL = 30 * 6e4, RADIUS = 5;

// ---- persistence (users, sessions, reports, SOS log survive restarts)
let db = { users: {}, sessions: {}, reports: [], sos: [] };
try { db = { ...db, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch {}
let dirty = false; const save = () => { dirty = true; };
setInterval(() => { if (dirty) { dirty = false; fs.writeFile(FILE, JSON.stringify(db), () => {}); } }, 2000);


const SYS = 'You are Saathi, a voice co-pilot for Indian delivery/ride gig workers. Input: a noisy Hindi/Hinglish/English voice transcript (may be misspelled or mis-transcribed). Decide what the rider wants. Return ONLY JSON: {"actions":[...],"reply":"<=20 words, simple Hinglish, may be empty"}. Action types (field "type"): "app" (+name Rapido|Zomato|Swiggy|Uber|Ola, +on true/false); "road_query" (asking if road ahead is clear/jammed); "road_report" (+text, rider reports traffic/hazard); "message" (read next customer message); "penalty" (why fined / earnings cut); "navigate" (+destination: place as spoken, or empty if they mean the last SOS / that place / there); "nav_stop"; "nav_next" (asks where to go next / next turn / which way); "earn" (+amount in rupees: rider earned/got paid money); "expense" (+amount: fuel/food/repair cost); "target" (+amount: set daily earning target); "stats" (asks for the earnings, trips and hours so far today); "shift" (+on true/false: start or end work shift); "break" (taking a rest); "order_accept"; "order_reject"; "order_picked" (picked up the order, or the passenger got in); "order_done" (delivered, or ride/trip finished); "share_location" (send my location to family); "emergency" (accident, danger, need help). For nearby services (petrol pump, puncture shop, chai, washroom, hospital, ATM) use "navigate" with destination = just the service name. Amounts: convert Hindi number words to digits (e.g. do sau pachas = 250). A sentence may hold several actions, in spoken order. If unclear or just chatting, use actions [] and a short helpful reply.';
const SCHEMA = { type: 'OBJECT', properties: { actions: { type: 'ARRAY', items: { type: 'OBJECT', properties: { type: { type: 'STRING' }, name: { type: 'STRING' }, on: { type: 'BOOLEAN' }, text: { type: 'STRING' }, destination: { type: 'STRING' }, amount: { type: 'NUMBER' } }, required: ['type'] } }, reply: { type: 'STRING' } }, required: ['actions'] };
async function decide(text, apps) {
  const sys = SYS + ' Current app states: ' + JSON.stringify(apps || {}), msg = String(text).slice(0, 500);
  if (GK) {
    const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: 'POST', signal: AbortSignal.timeout(6000),
      headers: { 'x-goog-api-key': GK, 'Content-Type': 'application/json' },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, contents: [{ role: 'user', parts: [{ text: msg }] }], generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0 } }) });
    const d = await r.json(); return JSON.parse(d.candidates[0].content.parts.map(p => p.text || '').join(''));
  }
  if (AK) {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: AbortSignal.timeout(6000),
      headers: { 'x-api-key': AK, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: process.env.INTENT_MODEL || 'claude-haiku-5-5', max_tokens: 400, system: sys, messages: [{ role: 'user', content: msg }] }) });
    const d = await r.json(); return JSON.parse(d.content[0].text.replace(/```json|```/g, ''));
  }
  return {};
}

const pos = new Map(), streams = new Map();           // phone -> {lat,lng,ts} / SSE response
const km = (a, b) => { const r = x => x * Math.PI / 180, h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };
const body = req => new Promise(res => { let d = ''; req.on('data', c => { d += c; if (d.length > 3e6) req.destroy(); }); req.on('end', () => { try { res(JSON.parse(d || '{}')); } catch { res({}); } }); });
const json = (res, c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
const hits = new Map(); const limited = (k, n) => { const m = Math.floor(Date.now() / 6e4) + k, c = (hits.get(m) || 0) + 1; hits.set(m, c); if (hits.size > 5000) hits.clear(); return c > n; };
const hash = (pin, salt) => crypto.scryptSync(pin, salt, 32).toString('hex');
const push = (phone, o) => { const s = streams.get(phone); if (s) s.write(`data: ${JSON.stringify(o)}\n\n`); return !!s; };
const online = p => pos.get(p) && Date.now() - pos.get(p).ts < 2 * 6e4;

// Deliver an SOS to every online rider within RADIUS km that hasn't received it yet
function deliver(s) {
  let n = 0;
  for (const [phone] of streams) {
    if (phone === s.phone || s.sent.includes(phone) || !online(phone)) continue;
    const d = km(s, pos.get(phone));
    if (d <= RADIUS && push(phone, { type: 'sos', id: s.id, from: s.name, lat: s.lat, lng: s.lng, km: +d.toFixed(1) })) { s.sent.push(phone); n++; }
  }
  return n;
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname, ip = req.socket.remoteAddress;
  if (req.method === 'GET' && (p === '/' || p === '/index.html')) return res.writeHead(200, { 'Content-Type': 'text/html' }), res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  if (p === '/api/status') return json(res, 200, { wispr: !!WK, ai: GK ? 'gemini' : AK ? 'claude' : null, maps: !!MK });

  if (p === '/api/login' && req.method === 'POST') {            // register-or-login with phone + PIN
    if (limited('l' + ip, 10)) return json(res, 429, { detail: 'Bahut try, 1 minute ruko.' });
    const { name, phone, pin } = await body(req);
    if (!/^\d{10}$/.test(phone || '') || !/^\d{4,6}$/.test(pin || '')) return json(res, 400, { detail: '10 digit phone aur 4-6 digit PIN do.' });
    let usr = db.users[phone];
    if (!usr) { const salt = crypto.randomBytes(16).toString('hex'); usr = db.users[phone] = { name: String(name || 'Rider').slice(0, 30), salt, hash: hash(pin, salt) }; }
    else if (hash(pin, usr.salt) !== usr.hash) return json(res, 401, { detail: 'PIN galat hai.' });
    const token = crypto.randomBytes(24).toString('hex'); db.sessions[token] = phone; save();
    return json(res, 200, { token, name: usr.name, uid: crypto.createHash('sha256').update(phone).digest('hex').slice(0, 12) });
  }

  const tok = (req.headers.authorization || '').replace('Bearer ', '') || u.searchParams.get('t');
  const phone = db.sessions[tok], me = db.users[phone];
  if (!me) return json(res, 401, { detail: 'login' });
  if (limited('a' + phone, 120)) return json(res, 429, { detail: 'slow down' });

  if (p === '/api/token' && req.method === 'POST') {            // short-lived Wispr client JWT for direct WebSocket streaming
    if (!WK) return json(res, 503, { detail: 'WISPR_API_KEY not set' });
    try { const r = await fetch(WISPR + '/generate_access_token', { method: 'POST', headers: { Authorization: 'Bearer ' + WK, 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: phone, duration_secs: 600 }) });
      return json(res, r.status, await r.json()); } catch (e) { return json(res, 502, { detail: String(e) }); }
  }
  if (p === '/api/transcribe' && req.method === 'POST') {       // REST fallback if streaming fails
    if (!WK) return json(res, 503, { detail: 'WISPR_API_KEY not set' });
    const { audio } = await body(req);
    try { const r = await fetch(WISPR + '/api', { method: 'POST', headers: { Authorization: 'Bearer ' + WK, 'Content-Type': 'application/json' }, body: JSON.stringify({ audio, language: ['hi', 'en'], context: { app: { type: 'other' } } }) });
      return json(res, r.status, await r.json()); } catch (e) { return json(res, 502, { detail: String(e) }); }
  }

  if (p === '/api/loc' && req.method === 'POST') {
    const { lat, lng } = await body(req); if (typeof lat !== 'number' || typeof lng !== 'number') return json(res, 400, {});
    pos.set(phone, { lat, lng, ts: Date.now() });
    for (const s of db.sos) if (Date.now() - s.ts < SOS_TTL && !s.resolved) deliver(s);   // late joiners still get active SOS
    return json(res, 200, { ok: 1 });
  }
  if (p === '/api/report' && req.method === 'POST') {
    const { text, lat, lng } = await body(req);
    db.reports.push({ text: String(text).slice(0, 200), lat, lng, ts: Date.now() }); db.reports = db.reports.slice(-500); save(); return json(res, 200, { ok: 1 });
  }
  if (p === '/api/road') {
    const m = { lat: +u.searchParams.get('lat'), lng: +u.searchParams.get('lng') };
    const n = db.reports.filter(r => Date.now() - r.ts < 30 * 6e4 && km(m, r) < 5).sort((a, b) => km(m, a) - km(m, b))[0];
    return json(res, 200, n ? { found: true, text: n.text, km: +km(m, n).toFixed(1) } : { found: false });
  }

  if (p === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    streams.get(phone)?.end(); streams.set(phone, res); res.write('retry: 2000\n\n');
    const hb = setInterval(() => res.write(': hb\n\n'), 20000);
    return void req.on('close', () => { clearInterval(hb); if (streams.get(phone) === res) streams.delete(phone); });
  }
  if (p === '/api/sos' && req.method === 'POST') {
    if (limited('s' + phone, 6)) return json(res, 429, {});
    const { lat, lng } = await body(req); if (typeof lat !== 'number') return json(res, 400, { detail: 'location chahiye' });
    const s = { id: crypto.randomBytes(6).toString('hex'), phone, name: me.name, lat, lng, ts: Date.now(), sent: [], acks: [], resolved: false };
    db.sos.push(s); db.sos = db.sos.slice(-200); save();
    pos.set(phone, { lat, lng, ts: Date.now() });
    return json(res, 200, { id: s.id, notified: deliver(s), ttl_min: SOS_TTL / 6e4 });   // stays active; riders who come nearby later still get it
  }
  if (p === '/api/sos/ack' && req.method === 'POST') {
    const { id } = await body(req), s = db.sos.find(x => x.id === id); if (!s) return json(res, 404, {});
    s.acks.push(phone); save();
    const d = pos.get(phone) ? km(s, pos.get(phone)) : null;
    push(s.phone, { type: 'ack', by: me.name, km: d && +d.toFixed(1) }); return json(res, 200, { ok: 1 });
  }

  if (p === '/api/intent' && req.method === 'POST') {           // Gemini (or Claude) decides what the rider wants
    if (limited('i' + phone, 40)) return json(res, 200, {});
    const { text, apps } = await body(req);
    try { return json(res, 200, await decide(text, apps)); } catch { return json(res, 200, {}); }
  }

  if (p === '/api/route' && req.method === 'POST') {            // Google Places (find destination) + Routes API (two-wheeler, traffic-aware)
    if (!MK) return json(res, 200, {});
    if (limited('r' + phone, 30)) return json(res, 429, {});
    const { lat, lng, dest, to, near } = await body(req);
    const post = (url, mask, b) => fetch(url, { method: 'POST', signal: AbortSignal.timeout(6000), headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': MK, 'X-Goog-FieldMask': mask }, body: JSON.stringify(b) }).then(r => r.json());
    try {
      let end = to && typeof to.lat === 'number' ? { lat: to.lat, lng: to.lng } : null, name = to && to.name;
      if (!end) {
        const pr = await post('https://places.googleapis.com/v1/places:searchText', 'places.displayName,places.location',
          { textQuery: String(dest || '').slice(0, 200), regionCode: 'IN', languageCode: 'en', pageSize: 1, locationBias: { circle: { center: { latitude: lat, longitude: lng }, radius: near ? 5000 : 30000 } } });
        const pl = pr.places && pr.places[0]; if (!pl) return json(res, 200, { notfound: true });
        end = { lat: pl.location.latitude, lng: pl.location.longitude }; name = (pl.displayName && pl.displayName.text) || dest;
      }
      const rr = await post('https://routes.googleapis.com/directions/v2:computeRoutes',
        'routes.distanceMeters,routes.duration,routes.legs.steps.navigationInstruction,routes.legs.steps.startLocation',
        { origin: { location: { latLng: { latitude: lat, longitude: lng } } }, destination: { location: { latLng: { latitude: end.lat, longitude: end.lng } } },
          travelMode: 'TWO_WHEELER', routingPreference: 'TRAFFIC_AWARE', languageCode: 'en-IN', regionCode: 'IN' });
      const rt = rr.routes && rr.routes[0]; if (!rt) return json(res, 200, { end, name, steps: [] });
      const steps = rt.legs.flatMap(l => l.steps).filter(x => x.navigationInstruction && x.navigationInstruction.maneuver && x.navigationInstruction.maneuver !== 'MANEUVER_UNSPECIFIED' && x.startLocation)
        .map(x => ({ lat: x.startLocation.latLng.latitude, lng: x.startLocation.latLng.longitude, m: x.navigationInstruction.maneuver,
          st: (((x.navigationInstruction.instructions || '').match(/ (?:onto|on) ([^\n<]+)/) || [])[1] || '').replace(/ (toward|at) .*/i, '').trim() }));
      return json(res, 200, { end, name, steps, total: rt.distanceMeters, mins: Math.round(parseInt(rt.duration) / 60) });
    } catch { return json(res, 200, {}); }                       // client falls back to the free OSRM router
  }
  res.writeHead(404); res.end();
}).listen(PORT, () => console.log(`Saathi http://localhost:${PORT}  wispr:${!!WK} ai:${GK?'gemini':AK?'claude':'none'} maps:${!!MK}`));
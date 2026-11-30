# Saathi: the gig worker's voice co-pilot

Saathi is a hands-free voice assistant for India's delivery partners and ride drivers.
A rider keeps their eyes on the road and talks in Hindi, English or Hinglish: Saathi
handles navigation, earnings, nearby help and emergencies.


## Live demo

**https://saathi-arv0.onrender.com/** (open it on a phone, allow microphone and location when asked).
It runs on a free host: it sleeps after 15 minutes without visitors, so the first load can take about a minute,
and accounts and data may reset when it restarts. Create a fresh account to try it.

## Run it (one command, no keys needed)

```bash
docker compose up --build
```

Open **http://localhost:3000**. You will see the Saathi welcome screen.
Tap **Get Started**, create an account (name, 10-digit phone, 4-6 digit PIN) and you are in.

No API key is required to start. Features that normally use a paid service switch to a free
fallback (starting the mic shows a "Wispr key not set" notice when voice is on the fallback):

| Feature | With a key | Without a key (default) |
|---|---|---|
| Speech to text | Wispr Flow streaming (WebSocket) | Browser speech recognition (Chrome), or type commands |
| Understanding the sentence | Gemini decides what the rider wants | Built-in Hinglish rule engine |
| Navigation and place search | Google Places + Routes (two-wheeler, traffic-aware) | OpenStreetMap search + OSRM routing |

To add keys, copy `.env.example` to `.env`, fill in what you have, and run `docker compose up --build` again.

No Docker? `node server.js` (Node 18 or newer, no packages to install) does the same on port 3000.

## Try these (works with no keys)

Tap the keyboard icon (top right) and type, or use the mic in Chrome. Say "Saathi" first when speaking.

- `shift shuru karo`, then `450 rupaye mile`, `petrol 200 ka dala`, `aaj kitna kamaya`
- Tap **Demo order** (Orders section). Say or tap **accept**, then `pickup ho gaya`, then `delivery ho gayi`
- `Rapido offline karo, Zomato chalu karo`
- `nearest petrol pump le chalo`, then tap **Demo drive** to hear turn-by-turn guidance
- `aage raasta saaf hai?` and `flyover pe jam laga hai` (crowd road reports)
- `emergency` (5 second cancel window, then nearby riders get your location). Open a second private window and register another rider to see the alert arrive
- Profile tab: set your daily target and speed alert. Trips tab: today's ledger and a 7-day chart

The microphone and GPS need HTTPS on a phone. `localhost` is fine on a laptop; use a tunnel such as `cloudflared` for a phone.

## What it does

- **Hands-free voice:** one tap starts listening. Saathi acts only on speech that starts with "Saathi" (so traffic noise and radio are ignored); emergency words always work
- **Voice navigation:** spoken Hinglish turn-by-turn ("200 meter baad right mud jao"), re-routing, "aage kya?" for the next turn, long-trip confirmation
- **Earnings tracker:** shift timer, trips, costs, daily target ring, rupees per hour, 7-day chart, all by voice
- **Order screening:** shows fare, rupees per km and a spoken verdict so riders can accept or reject without looking
- **Nearby help:** petrol, puncture, chai, washroom, hospital, ATM, pharmacy
- **Safety:** SOS to riders within 5 km (stays active 30 minutes so riders who come near later still get it), "I'm coming" replies, 112 one-tap call, location share, speed alert, water and break reminders
- **Crowd road reports:** riders report jams by voice; others hear them when they ask

## Honest status

- **Orders are simulated.** There is no real feed from Zomato, Swiggy, Rapido, Uber or Ola. Food apps get food orders, ride apps get passenger rides, all labelled DEMO. Platform on/off switches inside Saathi do not control the real apps
- **SOS is a text and voice alert, not live two-way audio** (the "walkie-talkie" idea is not built yet)
- **Customer message translation is a demo** with sample messages
- **Browser limits:** it stops listening when the phone screen locks. Background listening needs a native Android app
- Wispr, Gemini and Google Maps switch on when their keys are set (see the table above); without keys the free fallbacks run
- **Not a certified safety system.** SOS has no guarantee of reaching anyone; the 112 button is always shown
- Rider data (accounts, road reports, SOS log) is stored in a JSON file in a Docker volume. Earnings live in the rider's own browser. A production version needs a real database

## Tech stack

- **Frontend:** one `index.html` (plain HTML, CSS, JavaScript; Web Audio, Geolocation, Wake Lock, Server-Sent Events, speech synthesis)
- **Backend:** one `server.js` (Node.js, no dependencies): login with scrypt-hashed PINs, rate limiting, Wispr token minting, SOS fan-out, road reports, Gemini and Google Maps proxies
- **Services (all optional):** Wispr Flow API, Gemini API, Google Places and Routes APIs, OpenStreetMap and OSRM as free fallbacks
- **Run:** Docker Compose (Node 20 Alpine image, data volume, health check)

## Files

```
server.js            backend
index.html           the whole app (UI + voice + navigation + logic)
Dockerfile           container image
docker-compose.yml   one-command start on port 3000
.env.example         optional keys (placeholders only)
```

## Security notes

API keys stay on the server and are never sent to the browser (the browser gets a short-lived
Wispr token only). PINs are hashed. Do not commit `.env`.

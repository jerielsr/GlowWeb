# GlowWeb Console

GlowWeb Console is an original macOS lighting controller centered on live programming, recallable scenes, and one-shot lighting hits. It has no timeline or timecode playback.

## Run on the Intel Mac

Install Node.js 22 or newer, then from this folder:

```sh
npm install
npm run dev
```

Build an Intel macOS disk image:

```sh
npm run package:mac
```

The DMG is written to `release/`. The packaged target is explicitly macOS `x64` for Intel Macs. The show file and preferences are stored in Electron's per-user application data folder.

## Programming workflow

- Patch DMX RGB, RGBW, and dimmer fixtures; WLED devices; and phone-screen fixtures.
- Select a fixture in the Live Programmer and set its intensity and color. Capture that live look as a scene, then set its fade time.
- Program a hit by capturing ordered looks as steps. Each step has its own fade and hold time. A hit plays once and leaves the last step active.
- Recall scenes and hits from the console or through HTTP. A trigger can override a scene's fade time.
- The stage preview follows the active look and shows the patched universe and channel starts.

DMX profiles in this first version use these channel layouts:

| Profile | Channels |
| --- | --- |
| RGB wash | Dimmer, Red, Green, Blue |
| RGBW wash | Dimmer, Red, Green, Blue, White |
| Dimmer | Dimmer |

## Outputs

### uDMX USB

Open **Connect → uDMX interface**, connect a standard Anyma uDMX device, and grant the USB prompt. The current USB transport targets the common VID/PID `16c0:05dc` and sends channel updates directly from the desktop app. DMX addresses are 1-based.

This workspace does not have a physical uDMX adapter attached, so the USB transport has been compile-checked but not hardware-validated here. Confirm operation with a single fixture before using it in a show. Device clones with a different USB identity or firmware may need a profile adjustment.

### WLED

Add a WLED fixture, enter its host/IP, and use **Test** to check reachability. GlowWeb sends color and brightness to WLED's `/json/state` API and targets the configured segment. This integration was implemented from the WLED JSON API, independently of WebGlow.

### Phone screen fixture

Patch a phone fixture, then open **Connect** and scan its QR code from a phone on the same network. The phone opens a full-screen browser fixture and follows the live color/intensity over a local WebSocket. Keep the phone awake; supported browsers use the Screen Wake Lock API when available.

For a production build, the local service listens on port `8787` on the Mac's network interfaces so the phone can reach it. Allow the app through macOS's network firewall if prompted.

## HTTP and FreeShow triggers

The local service listens on port `8787`. Open **Settings → HTTP API** to view or rotate the trigger token.

```sh
# Health check
curl http://127.0.0.1:8787/api/health

# List cue IDs and kinds
curl http://127.0.0.1:8787/api/cues

# Recall a cue directly from an HTTP client
curl -X POST http://127.0.0.1:8787/api/cues/CUE_ID/recall \
  -H 'content-type: application/json' \
  -d '{"fadeMs":700}'

# FreeShow-friendly GET trigger
curl 'http://127.0.0.1:8787/api/trigger?triggerToken=YOUR_TOKEN&cueId=CUE_ID'

# Token in the path is also supported
curl 'http://127.0.0.1:8787/api/trigger/YOUR_TOKEN/CUE_ID'
```

The token-protected `GET /api/trigger` accepts `cueId`, `cue`, or `id`. The `POST /api/trigger` form accepts the same cue ID fields in JSON, plus an optional `fadeMs`. Keep the trigger token private, especially when using a public tunnel.

## Cloudflare Tunnel

GlowWeb can start and stop a temporary Cloudflare quick tunnel. Install the CLI once on the Mac:

```sh
brew install cloudflare/cloudflare/cloudflared
```

Then use **Connect → Cloudflare Tunnel**. The generated HTTPS URL is shown in the app and can be used as the base for the trigger URLs above. Quick tunnels are temporary and managed by Cloudflare; the app does not create or store a named Cloudflare tunnel.

## Local architecture

- Electron hosts the desktop console and starts the local HTTP/WebSocket service.
- React + TypeScript render the console and phone fixture.
- Scene/hit data is persisted as JSON in the app's user-data folder.
- WLED output is handled by the local service; uDMX is written by the desktop renderer through WebUSB.

# Pi Voice (thin vertical slice)

Global live voice assistant in Niri, backed by Pi Web sessions.

- `GET /voice` — compact voice UI (served by the pi-web server).
- `WS /api/voice/ws` — one Codex Live call per connection.
- Uses the existing pi-web `SessionManager` to create a fresh Pi session per
  call (`New chat`, cwd `$HOME` by default) and execute delegated tasks with
  the normal Pi tools and model.

## Flow

1. Niri `Mod+Alt+V` runs `pi-voice-toggle`: focuses an existing `Pi Voice`
   Firefox window, or opens one and floats/resizes it top-right via niri IPC.
2. Browser opens `/voice`, connects the WebSocket, and captures microphone PCM
   (24 kHz mono, 16-bit) with Web Audio. Speaker PCM comes back over the same
   socket.
3. `server/voice.ts` spawns `pi-codex-voice` in bridge mode, brokers the SDP
   offer/answer with the ChatGPT Codex backend using the Pi `openai-codex`
   OAuth login (`pi auth print-bearer-token --provider openai-codex`), and
   relays audio + data-channel events.
4. When the Codex voice model emits `delegation.created`, the server prompts
   the Pi Web session via `SessionManager`. Pi progress and final text are sent
   back to the voice model as `delegation.context.append` /
   `session.context.append`; the UI mirrors session state (`working`,
   `listening`, `speaking`, `hearing`).

## Requirements

- Pi `openai-codex` login (`pi auth login openai-codex`).
- `@howaboua/pi-live-voice` installed (its bundled `pi-codex-voice` helper is
  used for the Codex Live WebRTC bridge), and `programs.nix-ld` with `alsa-lib`
  on NixOS.
- Pi Web running on `127.0.0.1:3080` (systemd `pi-web`).
- HTTPS or localhost for browser microphone access. Tailscale Serve provides
  HTTPS for phones; the Niri shortcut uses `http://localhost:3080/voice`.

## Visual review harness

```sh
voice/visual-check.sh [output-dir]
```

Serves `pi-web/`, renders `/voice/index.html?demo=<state>` for each state
(`connecting`, `listening`, `hearing`, `working`, `speaking`, `ended`, `error`)
in headless Firefox at 380×640, and writes PNGs to the output directory
(default `/tmp/pi-voice-visual`). Demo states do not open a mic or call Codex.

## Notes / limits

- One active voice call per WebSocket; multiple calls are independent.
- Voice instructions live in `BASE_INSTRUCTIONS` in `server/voice.ts`; the
  voice model is instructed never to hang up on its own. Closing the window or
  clicking **End call** ends the call. The Pi session remains in Pi Web.
- No ZDR routing yet: Codex Live uses the ChatGPT Codex backend, not OpenRouter.

# Jarvis desktop (Mac + Windows)

One codebase, both systems. A voice assistant bar at the bottom of the screen that hears you,
sees your screen, speaks, controls mouse and keyboard, and hands bigger jobs to a background agent team.

## Run from source (either system)
    npm install
    cp jarvis.env.example jarvis.env   # add GEMINI_API_KEY
    npm start

## Build
    npm run dist:win   # Windows zip (+ installer when built on Windows)
    npm run dist:mac   # Mac zips for Apple Silicon and Intel
Or push a tag `v1.0.1` and GitHub Actions builds both (`.github/workflows/build.yml`).

## How it fits together
| File | What it does |
|---|---|
| `src/main.js` | Tray/menu bar, shortcuts, wake/sleep, approvals, tools the voice model can call |
| `src/live.js` | Gemini Live session: 16 kHz mic in, JPEG screen frames in, 24 kHz voice out, tool calls |
| `src/wakeword.js` | "Hey Jarvis" detector (openWakeWord models, runs locally via onnxruntime) |
| `src/control.js` | Mouse/keyboard/app launching. Windows: PowerShell + user32 SendInput. Mac: osascript (CoreGraphics + System Events). No native modules |
| `src/agents.js` | Agent team: researcher, extractor, browser agent, memory; planner = Gemini, Claude or stand-in |
| `src/browser.js` | "Jarvis Browser" window the agents drive (its own sign-ins) |
| `src/memory.js` | Notes folder: about-me.md, memories.md |
| `src/config.js` | Finds and reads `jarvis.env` |
| `src/renderer/*` | The bar: orb, captions, steps, Allow/Decline, mic capture, playback, screen frames |

## Safety rules built in
- Sends, buys, pays, submits, posts, deletes, books: needs your Allow (button, hotkey, or a spoken yes). Times out to "declined".
- Approvals are decided by your own words or keys, never by the model.
- Moving the mouse while Jarvis works pauses control and stops agent tasks.
- The agents never type passwords, card numbers or codes; you sign in yourself in the Jarvis Browser.
- Stop hotkey kills everything and puts Jarvis to sleep.

## Mac permissions
Microphone, Screen Recording and Accessibility (System Settings > Privacy & Security). Restart Jarvis after granting.

## Licences
Electron (MIT). Wake-word models from openWakeWord: code Apache-2.0; the pre-trained "hey jarvis"
model is CC BY-NC-SA 4.0 (non-commercial). Train or license your own wake word before selling Jarvis.

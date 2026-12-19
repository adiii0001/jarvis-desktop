// Finds and loads jarvis.env. Same rules on Mac and Windows:
// 1) next to the app (Windows portable folder: next to Jarvis.exe)
// 2) the per-user settings folder (Mac: ~/Library/Application Support/Jarvis, Windows: %APPDATA%\Jarvis)
// If neither exists, a fresh copy of the template is written to the settings folder.
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

function candidates(app) {
  const list = [];
  if (process.env.PORTABLE_EXECUTABLE_DIR) list.push(path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'jarvis.env'));
  if (app.isPackaged && process.platform !== 'darwin') list.push(path.join(path.dirname(process.execPath), 'jarvis.env'));
  if (!app.isPackaged) list.push(path.join(app.getAppPath(), 'jarvis.env'));
  list.push(path.join(app.getPath('userData'), 'jarvis.env'));
  return list;
}

function templatePath(app) {
  return path.join(app.getAppPath(), 'jarvis.env.example');
}

function load(app) {
  let file = candidates(app).find(f => fs.existsSync(f));
  if (!file) {
    file = path.join(app.getPath('userData'), 'jarvis.env');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { fs.copyFileSync(templatePath(app), file); } catch { fs.writeFileSync(file, ''); }
  }
  const raw = dotenv.parse(fs.readFileSync(file));
  const str = (k, d = '') => (raw[k] ?? process.env[k] ?? d).toString().trim() || d;
  const num = (k, d) => { const n = parseFloat(str(k, '')); return Number.isFinite(n) ? n : d; };
  const bool = (k, d) => { const v = str(k, '').toLowerCase(); return v ? ['1', 'true', 'yes', 'on'].includes(v) : d; };

  const geminiKey = str('GEMINI_API_KEY');
  const anthropicKey = str('ANTHROPIC_API_KEY');
  let agentModel = str('JARVIS_AGENT_MODEL').toLowerCase();
  if (!agentModel) agentModel = geminiKey ? 'gemini' : anthropicKey ? 'claude' : 'mock';

  const settingsDir = app.getPath('userData');
  const cfg = {
    file,
    settingsDir,
    geminiKey,
    geminiModel: str('GEMINI_MODEL', 'gemini-3.1-flash-live-preview'),
    voice: str('GEMINI_VOICE', 'Charon'),
    wakeMode: str('JARVIS_WAKE_MODE', 'wakeword').toLowerCase(),
    wakeThreshold: num('JARVIS_WAKE_THRESHOLD', 0.5),
    idleSleepSeconds: num('JARVIS_IDLE_SLEEP_SECONDS', 45),
    hotkeys: {
      wake: str('JARVIS_HOTKEY_WAKE', 'CommandOrControl+Alt+J'),
      kill: str('JARVIS_HOTKEY_KILL', 'CommandOrControl+Alt+K'),
      allow: str('JARVIS_HOTKEY_ALLOW', 'CommandOrControl+Alt+Y'),
      deny: str('JARVIS_HOTKEY_DENY', 'CommandOrControl+Alt+N'),
    },
    control: bool('JARVIS_CONTROL', true),
    fps: Math.max(0, num('JARVIS_FPS', 1)),
    frameMaxWidth: num('JARVIS_FRAME_MAX_WIDTH', 1280),
    confirmTimeout: num('JARVIS_CONFIRM_TIMEOUT_SECONDS', 30),
    agentModel,
    geminiTextModel: str('GEMINI_TEXT_MODEL', 'gemini-3-flash-preview'),
    anthropicKey,
    anthropicModel: str('ANTHROPIC_MODEL', 'claude-sonnet-5-5'),
    browserMaxSteps: num('JARVIS_BROWSER_MAX_STEPS', 15),
    voiceLevel: str('JARVIS_VOICE_LEVEL', 'normal').toLowerCase(),
    knowledgeDir: str('JARVIS_KNOWLEDGE_DIR') || path.join(settingsDir, 'knowledge'),
    userName: str('JARVIS_USER_NAME', 'there'),
  };
  return cfg;
}

module.exports = { load };

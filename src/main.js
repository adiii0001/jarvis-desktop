// Jarvis desktop (Mac + Windows): the main process.
const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, screen, shell, nativeImage, session,
  desktopCapturer, systemPreferences, dialog } = require('electron');
const path = require('path');
const { execFile, spawn } = require('child_process');
const log = require('./log');
const config = require('./config');
const control = require('./control');
const browser = require('./browser');
const { Memory } = require('./memory');
const { Team, RISKY } = require('./agents');
const { LiveSession } = require('./live');
const { WakeWord } = require('./wakeword');

const isMac = process.platform === 'darwin';
if (!app.requestSingleInstanceLock()) app.quit();
app.setName('Jarvis');

let cfg, memory, team, live, wake, bar, tray;
const state = {
  mode: 'asleep',          // asleep | waking | awake
  speaking: false,
  idleTimer: null,
  pendingConfirm: null,    // { text, resolve, timer }
  pendingQuestion: null,   // { question, resolve }
  userUtterance: '',
};

// ---------------- UI helpers ----------------
function ui(channel, data) { if (bar && !bar.isDestroyed()) bar.webContents.send(channel, data); }
function setMode(mode) {
  state.mode = mode;
  ui('mode', { mode, control: control.ctl.enabled, paused: control.ctl.paused });
  updateTray();
}
function caption(who, text) { ui('caption', { who, text }); }

function createBar() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 720, height = 380;
  bar = new BrowserWindow({
    width, height,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + workArea.height - height - 8),
    frame: false, transparent: true, resizable: false, alwaysOnTop: true, skipTaskbar: true, hasShadow: false,
    focusable: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, backgroundThrottling: false },
  });
  bar.setAlwaysOnTop(true, 'floating');
  if (isMac) bar.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // Clicks pass through the empty, transparent part of the window.
  bar.setIgnoreMouseEvents(true, { forward: true });
  bar.loadFile(path.join(__dirname, 'renderer', 'bar.html'));
  bar.once('ready-to-show', () => bar.showInactive());
  bar.setContentProtection(true); // keep the bar itself out of screen captures
}

function trayIcon() {
  const p = path.join(app.getAppPath(), 'assets', isMac ? 'trayTemplate.png' : 'tray.png');
  const img = nativeImage.createFromPath(p);
  if (isMac) img.setTemplateImage(true);
  return img;
}

function updateTray() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: `Jarvis is ${state.mode}`, enabled: false },
    { label: state.mode === 'asleep' ? 'Wake up' : 'Go to sleep', click: () => (state.mode === 'asleep' ? wakeUp('menu') : sleep()) },
    { label: 'Mouse and keyboard control', type: 'checkbox', checked: control.ctl.enabled, click: m => setControl(m.checked) },
    { label: 'Stop everything', click: killAll },
    { type: 'separator' },
    { label: 'Open my notes', click: () => shell.openPath(cfg.knowledgeDir) },
    { label: 'Open settings', click: () => shell.openPath(cfg.file) },
    { label: 'Open log', click: () => shell.openPath(log.path()) },
    { label: 'Show Jarvis Browser', click: () => browser.show() },
    { label: 'Restart Jarvis', click: () => { app.relaunch(); app.exit(0); } },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`Jarvis (${state.mode})`);
}

// ---------------- speaking for the stand-in model ----------------
function speakLocally(text) {
  caption('jarvis', text);
  if (isMac) spawn('say', [text]);
  else if (process.platform === 'win32') {
    const t = text.replace(/'/g, "''");
    spawn('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('${t}')`], { windowsHide: true });
  }
}

// Say something: through the live model when connected, otherwise locally.
function announce(text, { important = false } = {}) {
  if (!important && cfg.voiceLevel === 'quiet') { caption('jarvis', text); return; }
  if (live && live.open) live.notify(`[System update for you to say briefly, in your own words] ${text}`);
  else speakLocally(text);
}

// ---------------- confirmations ----------------
function confirm(text) {
  if (state.pendingConfirm) state.pendingConfirm.resolve(false);
  return new Promise(resolve => {
    const done = ok => {
      if (!state.pendingConfirm || state.pendingConfirm.resolve !== done) return;
      clearTimeout(state.pendingConfirm.timer);
      state.pendingConfirm = null;
      ui('confirm', null);
      caption('system', ok ? 'Allowed.' : 'Declined.');
      resolve(ok);
    };
    state.pendingConfirm = {
      text, resolve: done,
      timer: setTimeout(() => { done(false); announce('I cancelled that step because there was no answer.'); }, cfg.confirmTimeout * 1000),
    };
    ui('confirm', { text, allowKey: cfg.hotkeys.allow, denyKey: cfg.hotkeys.deny });
    if (state.mode === 'asleep') wakeUp('confirm');
    announce(`I need your OK: ${text}. Say yes or no, or press Allow or Decline.`, { important: true });
  });
}

function ask(question) {
  if (state.pendingQuestion) state.pendingQuestion.resolve('');
  return new Promise(resolve => {
    state.pendingQuestion = { question, resolve: a => { state.pendingQuestion = null; ui('question', null); resolve(a); } };
    ui('question', { question });
    if (state.mode === 'asleep') wakeUp('question');
    announce(`The agent asks: ${question}. Read this question to the user and wait; do not answer it yourself.`, { important: true });
  });
}

// The user's own words decide confirmations (never the model's).
function handleUserWords(text, { confirmOnly = false } = {}) {
  const t = text.toLowerCase().trim().replace(/^[^a-z]+/, '');
  if (state.pendingConfirm) {
    if (/^(yes|yeah|yep|yup|sure|ok|okay|allow|go ahead|do it|confirm|haan|ha)\b/.test(t)) return state.pendingConfirm.resolve(true), true;
    if (/^(no|nope|don't|do not|stop|cancel|decline|nahi|na)\b/.test(t)) return state.pendingConfirm.resolve(false), true;
  }
  if (confirmOnly) return false;
  if (state.pendingQuestion && t.length > 0) { state.pendingQuestion.resolve(text.trim()); return true; }
  return false;
}

// ---------------- tools for the live model ----------------
function toPoint(x, y) {
  const b = screen.getPrimaryDisplay().bounds;
  return { x: b.x + (Math.max(0, Math.min(1000, x)) / 1000) * b.width, y: b.y + (Math.max(0, Math.min(1000, y)) / 1000) * b.height };
}
const DANGEROUS_KEYS = /(shift\+delete|cmd\+delete|command\+delete|alt\+f4|ctrl\+alt\+delete|cmd\+q|command\+q)/i;

const LIVE_TOOLS = [
  { name: 'click', description: 'Click on the screen. x and y are 0-1000 across the latest screen image (0,0 = top left). Set risky=true if the click sends, buys, pays, submits, posts, deletes or books something.',
    parametersJsonSchema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, button: { type: 'string', enum: ['left', 'right'] }, double: { type: 'boolean' }, risky: { type: 'boolean' }, what: { type: 'string', description: 'what is being clicked' } }, required: ['x', 'y', 'what'] } },
  { name: 'type_text', description: 'Type text at the current cursor/focus.', parametersJsonSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'press_keys', description: 'Press a key or shortcut, e.g. "enter", "ctrl+c", "cmd+space". Set risky=true if it sends, submits or deletes something.',
    parametersJsonSchema: { type: 'object', properties: { keys: { type: 'string' }, risky: { type: 'boolean' } }, required: ['keys'] } },
  { name: 'scroll', description: 'Scroll. Positive = down, negative = up (notches). Optionally at x,y (0-1000).', parametersJsonSchema: { type: 'object', properties: { amount: { type: 'number' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['amount'] } },
  { name: 'open_app', description: 'Open an app by name (e.g. Notepad, Calculator, Spotify, Safari).', parametersJsonSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'open_url', description: 'Open a web address in the user\'s normal browser.', parametersJsonSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { name: 'start_task', description: 'Hand a bigger job to the background agent team (web research, comparing prices, filling forms on sites, multi-step browsing). Returns immediately; the result comes later.',
    parametersJsonSchema: { type: 'object', properties: { description: { type: 'string', description: 'The full task with all details the user gave' } }, required: ['description'] } },
  { name: 'list_tasks', description: 'List running background tasks.', parametersJsonSchema: { type: 'object', properties: {} } },
  { name: 'stop_tasks', description: 'Stop all background tasks.', parametersJsonSchema: { type: 'object', properties: {} } },
  { name: 'remember', description: 'Save a lasting fact about the user when they say "remember that...".', parametersJsonSchema: { type: 'object', properties: { fact: { type: 'string' } }, required: ['fact'] } },
  { name: 'recall', description: 'Search the user\'s notes and memories.', parametersJsonSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'set_control', description: 'Switch mouse/keyboard control on or off when the user asks.', parametersJsonSchema: { type: 'object', properties: { on: { type: 'boolean' } }, required: ['on'] } },
  { name: 'resume_control', description: 'Resume control after it was paused because the user moved the mouse, only when the user says to continue.', parametersJsonSchema: { type: 'object', properties: {} } },
  { name: 'go_to_sleep', description: 'Go to sleep when the user says goodbye, thanks that\'s all, or go to sleep.', parametersJsonSchema: { type: 'object', properties: {} } },
];

async function runTool(name, a) {
  touch();
  log.info('tool', name, a);
  caption('tool', `${name} ${JSON.stringify(a)}`);
  const withWatch = async fn => { control.watchUserMouse(true); try { return await fn(); } finally { setTimeout(() => control.watchUserMouse(false), 400); } };
  switch (name) {
    case 'click': {
      if (a.risky && !(await confirm(`Click "${a.what || 'here'}"`))) return { result: 'The user declined. Do not do it.' };
      const p = toPoint(a.x, a.y);
      await withWatch(() => control.click(p.x, p.y, { button: a.button || 'left', double: !!a.double }));
      return { result: `Clicked ${a.what || ''}` };
    }
    case 'type_text': await withWatch(() => control.typeText(a.text)); return { result: 'Typed.' };
    case 'press_keys': {
      if ((a.risky || DANGEROUS_KEYS.test(a.keys)) && !(await confirm(`Press ${a.keys}`))) return { result: 'The user declined. Do not do it.' };
      await withWatch(() => control.pressKeys(a.keys)); return { result: `Pressed ${a.keys}` };
    }
    case 'scroll': {
      if (a.x !== undefined && a.y !== undefined) { const p = toPoint(a.x, a.y); await control.move(p.x, p.y); }
      await withWatch(() => control.scroll(a.amount)); return { result: 'Scrolled.' };
    }
    case 'open_app': await control.openApp(a.name); return { result: `Opening ${a.name}` };
    case 'open_url': await control.openUrl(a.url); return { result: `Opened ${a.url}` };
    case 'start_task': return team.start(a.description);
    case 'list_tasks': { const l = team.list(); return { result: l.length ? l.join('\n') : 'No tasks running.' }; }
    case 'stop_tasks': return { result: `Stopped ${team.stopAll()} task(s).` };
    case 'remember': return { result: memory.remember(a.fact) };
    case 'recall': return { result: memory.recall(a.query) };
    case 'set_control': setControl(!!a.on); return { result: `Control is ${a.on ? 'on' : 'off'}.` };
    case 'resume_control': control.ctl.paused = false; setMode(state.mode); return { result: 'Control resumed.' };
    case 'go_to_sleep': setTimeout(sleep, 2500); return { result: 'Going to sleep after this reply.' };
    default: return { error: `Unknown tool ${name}` };
  }
}

function systemPrompt() {
  const os = isMac ? 'macOS' : 'Windows';
  return `You are Jarvis, a voice assistant living on ${cfg.userName}'s ${os} computer. You hear them, see their screen (live frames), and speak.
Style: brief, warm, a little witty, like a capable butler. One or two sentences unless asked for more. Never read out URLs or long lists.
Doing things:
- Small things on screen: use click / type_text / press_keys / scroll / open_app / open_url. Coordinates are 0-1000 of the latest screen image. Look at the screen first; after acting, check the next frame.
- Use ${isMac ? 'cmd' : 'ctrl'} for shortcuts on this ${os} machine.
- Bigger multi-step jobs (research, comparing prices, forms on websites): use start_task and tell the user you've started; you'll get the result later as a system update. Don't wait silently.
- Anything that sends, buys, pays, submits, posts, deletes or books: mark risky=true; the user must approve. Never type passwords, card numbers or codes.
- If mouse/keyboard control is off or paused, say so and ask.
- When an agent question or approval is announced, read it out and wait. Never answer it yourself.
- "Remember that ..." -> remember. Use recall when their notes may help.
- When they're done ("thanks, that's all", "goodbye"), say a short goodbye and call go_to_sleep.
What you know about ${cfg.userName}:
${memory.summary(8000) || '(nothing yet)'}`;
}

// ---------------- stand-in model (no key) ----------------
async function mockHandle(text) {
  const t = text.toLowerCase();
  caption('you', text);
  let m;
  try {
    if ((m = t.match(/^open (?:the )?(.+)$/))) { await control.openApp(m[1]); return speakLocally(`Opening ${m[1]}.`); }
    if ((m = t.match(/^type (.+)$/))) { await control.typeText(text.slice(5)); return speakLocally('Typed it.'); }
    if ((m = t.match(/^press (.+)$/))) { await control.pressKeys(m[1]); return speakLocally(`Pressed ${m[1]}.`); }
    if ((m = t.match(/^click (?:at )?(\d+)[ ,]+(\d+)/))) { await control.click(+m[1], +m[2]); return speakLocally('Clicked.'); }
    if (/^click (the )?(.+) button/.test(t)) return speakLocally('The stand-in model can\'t see the screen. Add a Gemini key and I\'ll find that button.');
    if (/time/.test(t)) return speakLocally(`It's ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`);
    if ((m = t.match(/^remember (?:that )?(.+)$/))) { memory.remember(m[1]); return speakLocally('Noted.'); }
    if ((m = t.match(/^(find|search|look up) (.+)$/))) { const r = team.start(text); return speakLocally(r.message); }
    if (/sleep|bye|that's all/.test(t)) { speakLocally('Goodnight.'); return sleep(); }
    if (handleUserWords(text)) return;
    speakLocally('I\'m the stand-in model. Try: open notepad, type hello, press enter, click 500 300, what time is it, or find something. Add a Gemini key for the real thing.');
  } catch (e) { speakLocally(`That failed: ${e.message}`); }
}

// ---------------- wake / sleep ----------------
function touch() {
  clearTimeout(state.idleTimer);
  if (cfg.wakeMode === 'always') return;
  state.idleTimer = setTimeout(() => {
    if (team.tasks.size || state.pendingConfirm || state.pendingQuestion || state.speaking) return touch();
    sleep();
  }, cfg.idleSleepSeconds * 1000);
}

async function wakeUp(reason) {
  if (state.mode !== 'asleep') { touch(); return; }
  log.info('Waking up:', reason);
  setMode('waking');
  if (reason === 'hotkey' || reason === 'wakeword') ui('chime', 'wake');
  try {
    if (live) await live.connect();
    setMode('awake');
    ui('stream', { audio: true, fps: live ? cfg.fps : 0, maxWidth: cfg.frameMaxWidth });
    if (!live) caption('system', 'Stand-in model: type a test phrase below (add a Gemini key for voice).');
    touch();
  } catch (e) {
    log.error('wake failed', e);
    if (live) live.wanted = false;
    ui('stream', { audio: cfg.wakeMode === 'wakeword', fps: 0 });
    setMode('asleep');
    caption('system', /404|not found/i.test(e.message) ? `Gemini refused the connection: check GEMINI_API_KEY and GEMINI_MODEL in settings. (${e.message})` : `Couldn't connect: ${e.message}`);
  }
}

function sleep() {
  if (cfg.wakeMode === 'always') return;
  log.info('Going to sleep');
  clearTimeout(state.idleTimer);
  if (live) live.close();
  ui('stream', { audio: false, fps: 0 });
  ui('playback-stop');
  wake?.reset();
  setMode('asleep');
}

function killAll() {
  log.info('STOP pressed');
  const n = team.stopAll();
  if (state.pendingConfirm) state.pendingConfirm.resolve(false);
  if (state.pendingQuestion) state.pendingQuestion.resolve('');
  control.ctl.paused = false;
  ui('playback-stop');
  caption('system', `Stopped${n ? ` ${n} task(s)` : ''}.`);
  sleep();
}

function setControl(on) {
  control.ctl.enabled = on;
  control.ctl.paused = false;
  setMode(state.mode);
}

// ---------------- startup ----------------
async function checkMacPermissions() {
  if (!isMac) return;
  try { await systemPreferences.askForMediaAccess('microphone'); } catch {}
  if (!systemPreferences.isTrustedAccessibilityClient(false)) {
    const r = await dialog.showMessageBox({
      type: 'info', buttons: ['Open Settings', 'Later'],
      message: 'Jarvis needs Accessibility permission to move the mouse and type.',
      detail: 'System Settings > Privacy & Security > Accessibility: switch on Jarvis. Screen Recording is also needed so Jarvis can see your screen; macOS asks the first time.',
    });
    if (r.response === 0) systemPreferences.isTrustedAccessibilityClient(true);
  }
}

app.whenReady().then(async () => {
  cfg = config.load(app);
  log.init(cfg.settingsDir);
  log.info(`Jarvis starting on ${process.platform}. Settings: ${cfg.file}. Live: ${cfg.geminiKey ? cfg.geminiModel : 'stand-in'}. Agents: ${cfg.agentModel}`);
  if (isMac) app.dock?.hide();

  memory = new Memory(cfg.knowledgeDir, cfg.userName);
  control.ctl.enabled = cfg.control;
  control.ctl.onUserMoved = () => { team.stopAll(); setMode(state.mode); announce('You moved the mouse, so I paused. Say continue when you want me to go on.', { important: true }); };

  team = new Team({ cfg, memory, hooks: { confirm: t => confirm(t), ask: q => ask(q) } });
  team.on('step', s => { ui('step', s); if (cfg.voiceLevel === 'chatty') announce(`${s.role}: ${s.text}`); });
  team.on('done', d => {
    ui('step', { task: d.task, role: 'done', text: d.result });
    if (state.mode === 'asleep') wakeUp('task-done').then(() => announce(`Task finished (${d.description}): ${d.result}`, { important: true }));
    else announce(`Task finished (${d.description}): ${d.result}`, { important: true });
  });
  if (cfg.voiceLevel !== 'quiet') team.on('step', s => { if (s.role === 'planner' && s.text.startsWith('Starting')) caption('system', s.text); });

  if (cfg.geminiKey) {
    live = new LiveSession({
      cfg, systemPrompt, tools: LIVE_TOOLS,
      handlers: {
        onAudio: b64 => { state.speaking = true; ui('audio', b64); touch(); },
        onInterrupted: () => ui('playback-stop'),
        onTurnComplete: () => {
          state.speaking = false;
          if (state.userUtterance.trim()) { handleUserWords(state.userUtterance); state.userUtterance = ''; }
          ui('turn-complete'); touch();
        },
        onInputText: (t) => {
          state.userUtterance += t; caption('you', state.userUtterance); touch();
          // A spoken yes/no settles an approval at once.
          if (state.pendingConfirm && handleUserWords(state.userUtterance, { confirmOnly: true })) state.userUtterance = '';
        },
        onOutputText: t => ui('caption-append', { who: 'jarvis', text: t }),
        onToolCall: (n, a) => runTool(n, a),
        onError: msg => { caption('system', msg); if (!live.wanted && state.mode !== 'asleep') { clearTimeout(state.idleTimer); ui('stream', { audio: cfg.wakeMode === 'wakeword', fps: 0 }); setMode('asleep'); caption('system', msg); } },
      },
    });
  }

  // Screen capture for the renderer (no picker): primary screen.
  session.defaultSession.setDisplayMediaRequestHandler((req, cb) => {
    desktopCapturer.getSources({ types: ['screen'] }).then(sources => {
      const primary = screen.getPrimaryDisplay().id.toString();
      cb({ video: sources.find(s => s.display_id === primary) || sources[0] });
    }).catch(() => cb({}));
  }, { useSystemPicker: false });
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(['media', 'display-capture'].includes(perm)));

  createBar();
  tray = new Tray(trayIcon());
  tray.on('click', () => (state.mode === 'asleep' ? wakeUp('tray') : null));
  updateTray();

  const reg = (key, fn) => { try { if (!globalShortcut.register(key, fn)) log.warn('Shortcut taken:', key); } catch (e) { log.warn('Bad shortcut', key, e.message); } };
  reg(cfg.hotkeys.wake, () => (state.mode === 'asleep' ? wakeUp('hotkey') : sleep()));
  reg(cfg.hotkeys.kill, killAll);
  reg(cfg.hotkeys.allow, () => state.pendingConfirm?.resolve(true));
  reg(cfg.hotkeys.deny, () => state.pendingConfirm?.resolve(false));

  if (cfg.wakeMode === 'wakeword') {
    wake = new WakeWord({ modelDir: path.join(app.getAppPath(), 'assets', 'wakeword'), threshold: cfg.wakeThreshold, onWake: s => { log.info('Wake word', s.toFixed(2)); wakeUp('wakeword'); } });
    wake.init().then(() => log.info('Wake word ready')).catch(e => log.error('Wake word failed to load', e));
  }

  await checkMacPermissions();
  bar.webContents.once('did-finish-load', () => {
    setMode('asleep');
    ui('config', { wakeMode: cfg.wakeMode, hotkeys: cfg.hotkeys, mock: !live, userName: cfg.userName, isMac });
    // In wakeword mode the mic stays on locally (for the detector only); nothing is sent while asleep.
    ui('stream', { audio: cfg.wakeMode === 'wakeword', fps: 0 });
    if (cfg.wakeMode === 'always') wakeUp('always');
  });
});

// ---------------- IPC from the bar ----------------
ipcMain.on('mic', (e, buf) => {
  const pcm = new Int16Array(buf.buffer ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf);
  if (state.mode === 'awake' && live) live.sendAudio(Buffer.from(pcm.buffer).toString('base64'));
  else if (state.mode === 'asleep' && wake) wake.push(pcm);
});
ipcMain.on('frame', (e, b64) => { if (state.mode === 'awake' && live) live.sendFrame(b64); });
ipcMain.on('text', (e, text) => {
  touch();
  if (handleUserWords(text)) return;
  if (!live) return mockHandle(text);
  if (state.mode !== 'awake') return wakeUp('text').then(() => live.sendText(text));
  caption('you', text);
  live.sendText(text);
});
ipcMain.on('action', (e, a) => {
  if (a === 'allow') state.pendingConfirm?.resolve(true);
  else if (a === 'deny') state.pendingConfirm?.resolve(false);
  else if (a === 'stop') killAll();
  else if (a === 'wake') state.mode === 'asleep' ? wakeUp('button') : sleep();
  else if (a === 'toggle-control') setControl(!control.ctl.enabled);
  else if (a === 'settings') shell.openPath(cfg.file);
});
ipcMain.on('mouse-over', (e, over) => { if (bar) bar.setIgnoreMouseEvents(!over, { forward: true }); });
ipcMain.on('playing', (e, playing) => { state.speaking = playing; if (playing) touch(); });

app.on('will-quit', () => { globalShortcut.unregisterAll(); control.shutdown(); live?.close(); });
app.on('window-all-closed', e => e.preventDefault?.());

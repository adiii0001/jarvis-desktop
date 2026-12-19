// Mouse, keyboard and app launching for Mac and Windows, with no native modules:
// - Windows: one long-running PowerShell process using user32 (SendInput) through Add-Type.
// - Mac: JavaScript for Automation (osascript -l JavaScript) using CoreGraphics and System Events.
//   Needs "Accessibility" permission for Jarvis (System Settings > Privacy & Security > Accessibility).
// All coordinates given to this module are screen points (Electron "DIP"), primary display = (0,0).
const { spawn, execFile } = require('child_process');
const { screen, shell } = require('electron');
const log = require('./log');

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';

// ---------- Windows ----------
const WIN_HELPER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class J {
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct U { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public U u; }
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  static void Send(INPUT i) { SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT))); }
  public static void Mouse(uint flags, uint data) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; Send(i); }
  public static void Key(ushort vk, bool up) { INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.dwFlags = up ? 2u : 0u; Send(i); }
  public static void Text(string s) {
    foreach (char c in s) {
      INPUT d = new INPUT(); d.type = 1; d.u.ki.wScan = c; d.u.ki.dwFlags = 4; Send(d);
      INPUT u = new INPUT(); u.type = 1; u.u.ki.wScan = c; u.u.ki.dwFlags = 6; Send(u);
    }
  }
}
"@
[J]::SetProcessDPIAware() | Out-Null
[Console]::Out.WriteLine("READY")
while (($line = [Console]::In.ReadLine()) -ne $null) {
  $p = $line.Split([char]9)
  try {
    switch ($p[1]) {
      'move'   { [J]::SetCursorPos([int]$p[2], [int]$p[3]) | Out-Null }
      'down'   { [J]::Mouse([uint32]$p[2], 0) }
      'wheel'  { [J]::Mouse(0x0800, [uint32]$p[2]) }
      'key'    { [J]::Key([uint16]$p[2], $p[3] -eq 'up') }
      'text'   { [J]::Text([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[2]))) }
      'start'  { Start-Process -FilePath ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[2]))) }
    }
    [Console]::Out.WriteLine("OK " + $p[0])
  } catch { [Console]::Out.WriteLine("ERR " + $p[0] + " " + $_.Exception.Message.Replace([char]10, ' ')) }
}
`;

const WIN_VK = {
  backspace: 0x08, tab: 0x09, enter: 0x0d, return: 0x0d, shift: 0x10, ctrl: 0x11, control: 0x11, alt: 0x12, option: 0x12,
  pause: 0x13, capslock: 0x14, escape: 0x1b, esc: 0x1b, space: 0x20, pageup: 0x21, pagedown: 0x22, end: 0x23, home: 0x24,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28, printscreen: 0x2c, insert: 0x2d, delete: 0x2e, del: 0x2e,
  win: 0x5b, windows: 0x5b, meta: 0x5b, cmd: 0x11, command: 0x11, super: 0x5b,
  f1: 0x70, f2: 0x71, f3: 0x72, f4: 0x73, f5: 0x74, f6: 0x75, f7: 0x76, f8: 0x77, f9: 0x78, f10: 0x79, f11: 0x7a, f12: 0x7b,
  ';': 0xba, '=': 0xbb, ',': 0xbc, '-': 0xbd, '.': 0xbe, '/': 0xbf, '`': 0xc0, '[': 0xdb, '\\': 0xdc, ']': 0xdd, "'": 0xde,
};
function winVk(k) {
  if (WIN_VK[k] !== undefined) return WIN_VK[k];
  if (/^[a-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0);
  throw new Error(`Unknown key "${k}"`);
}

let ps = null, psReady = null, seq = 0;
const waiters = new Map();
function winHelper() {
  if (ps && !ps.killed) return psReady;
  ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'], { windowsHide: true });
  let buf = '';
  psReady = new Promise((resolve, reject) => {
    ps.stdout.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line === 'READY') resolve();
        const m = line.match(/^(OK|ERR) (\d+) ?(.*)$/);
        if (m && waiters.has(m[2])) { const w = waiters.get(m[2]); waiters.delete(m[2]); m[1] === 'OK' ? w.resolve() : w.reject(new Error(m[3])); }
      }
    });
    ps.stderr.on('data', d => log.warn('control helper:', d.toString().trim()));
    ps.on('exit', () => { ps = null; reject(new Error('control helper stopped')); });
  });
  ps.stdin.write(WIN_HELPER + '\n');
  return psReady;
}
async function winCmd(...parts) {
  await winHelper();
  const id = String(++seq);
  return new Promise((resolve, reject) => {
    waiters.set(id, { resolve, reject });
    ps.stdin.write([id, ...parts].join('\t') + '\n');
    setTimeout(() => { if (waiters.has(id)) { waiters.delete(id); reject(new Error('control timeout')); } }, 10000);
  });
}
const b64 = s => Buffer.from(s, 'utf8').toString('base64');

// ---------- Mac ----------
const MAC_KEYCODE = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23, '=': 24, '9': 25, '7': 26, '-': 27, '8': 28, '0': 29, ']': 30,
  o: 31, u: 32, '[': 33, i: 34, p: 35, enter: 36, return: 36, l: 37, j: 38, "'": 39, k: 40, ';': 41, '\\': 42, ',': 43,
  '/': 44, n: 45, m: 46, '.': 47, tab: 48, space: 49, '`': 50, backspace: 51, delete: 51, escape: 53, esc: 53,
  forwarddelete: 117, del: 117, home: 115, end: 119, pageup: 116, pagedown: 121, left: 123, right: 124, down: 125, up: 126,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
};
const MAC_MOD = { cmd: 'command down', command: 'command down', meta: 'command down', win: 'command down', super: 'command down',
  ctrl: 'control down', control: 'control down', alt: 'option down', option: 'option down', shift: 'shift down' };

function jxa(script) {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', script], { timeout: 15000 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim())); else resolve(stdout.trim());
    });
  });
}
const MAC_MOUSE = `
ObjC.import('CoreGraphics');
function post(type, x, y, button, clicks) {
  const e = $.CGEventCreateMouseEvent(null, type, $.CGPointMake(x, y), button);
  if (clicks) $.CGEventSetIntegerValueField(e, 1, clicks);
  $.CGEventPost(0, e);
}
function delay(s) { const t = Date.now() + s * 1000; while (Date.now() < t) {} }
`;

// ---------- Shared ----------
const ctl = {
  enabled: true,
  paused: false,
  lastSet: null,
  onUserMoved: null,
  watcher: null,
};

function toNative(x, y) {
  if (isWin) { const p = screen.dipToScreenPoint({ x, y }); return { x: Math.round(p.x), y: Math.round(p.y) }; }
  return { x: Math.round(x), y: Math.round(y) };
}

function guard() {
  if (!ctl.enabled) throw new Error('Mouse and keyboard control is switched off.');
  if (ctl.paused) throw new Error('Paused because the user moved the mouse. Ask them before continuing.');
}

async function move(x, y) {
  guard();
  const p = toNative(x, y);
  ctl.lastSet = { x, y, at: Date.now() };
  if (isWin) return winCmd('move', p.x, p.y);
  if (isMac) return jxa(`${MAC_MOUSE} post(5, ${p.x}, ${p.y}, 0);`);
  throw new Error('Control is only available on Mac and Windows');
}

async function click(x, y, { button = 'left', double = false } = {}) {
  guard();
  if (x !== undefined && y !== undefined) await move(x, y);
  const cur = ctl.lastSet || screen.getCursorScreenPoint();
  if (isWin) {
    const [down, up] = button === 'right' ? [0x0008, 0x0010] : button === 'middle' ? [0x0020, 0x0040] : [0x0002, 0x0004];
    for (let n = 0; n < (double ? 2 : 1); n++) { await winCmd('down', down); await winCmd('down', up); }
    return;
  }
  if (isMac) {
    const p = toNative(cur.x, cur.y);
    const [d, u, b] = button === 'right' ? [3, 4, 1] : [1, 2, 0];
    const seqs = double
      ? `post(${d},${p.x},${p.y},${b},1);post(${u},${p.x},${p.y},${b},1);delay(0.05);post(${d},${p.x},${p.y},${b},2);post(${u},${p.x},${p.y},${b},2);`
      : `post(${d},${p.x},${p.y},${b},1);delay(0.03);post(${u},${p.x},${p.y},${b},1);`;
    return jxa(MAC_MOUSE + seqs);
  }
}

async function typeText(text) {
  guard();
  if (isWin) return winCmd('text', b64(text));
  if (isMac) return jxa(`Application('System Events').keystroke(${JSON.stringify(text)});`);
}

function parseCombo(combo) {
  return combo.toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean);
}

async function pressKeys(combo) {
  guard();
  const keys = parseCombo(combo);
  if (!keys.length) throw new Error('No keys given');
  if (isWin) {
    const vks = keys.map(winVk);
    for (const vk of vks) await winCmd('key', vk, 'down');
    for (const vk of vks.reverse()) await winCmd('key', vk, 'up');
    return;
  }
  if (isMac) {
    const mods = keys.filter(k => MAC_MOD[k]).map(k => MAC_MOD[k]);
    const main = keys.filter(k => !MAC_MOD[k]);
    if (main.length !== 1) throw new Error(`Give exactly one non-modifier key, got "${combo}"`);
    const k = main[0];
    const using = mods.length ? `, { using: [${mods.map(m => JSON.stringify(m)).join(',')}] }` : '';
    if (MAC_KEYCODE[k] === undefined) {
      if (k.length === 1) return jxa(`Application('System Events').keystroke(${JSON.stringify(k)}${using});`);
      throw new Error(`Unknown key "${k}"`);
    }
    return jxa(`Application('System Events').keyCode(${MAC_KEYCODE[k]}${using});`);
  }
}

async function scroll(amount) {
  guard();
  // amount: positive = down, negative = up, in "notches"
  if (isWin) return winCmd('wheel', (Math.round(-amount * 120)) >>> 0);
  if (isMac) return jxa(`ObjC.import('CoreGraphics'); const e = $.CGEventCreateScrollWheelEvent2(null, 1, 1, ${Math.round(-amount * 3)}, 0, 0); $.CGEventPost(0, e);`);
}

async function openApp(name) {
  if (isWin) {
    const aliases = { calculator: 'calc', notepad: 'notepad', paint: 'mspaint', explorer: 'explorer', 'file explorer': 'explorer',
      settings: 'ms-settings:', terminal: 'wt', 'command prompt': 'cmd', word: 'winword', excel: 'excel', powerpoint: 'powerpnt',
      chrome: 'chrome', edge: 'msedge', 'task manager': 'taskmgr' };
    return winCmd('start', b64(aliases[name.toLowerCase()] || name));
  }
  if (isMac) {
    const aliases = { notepad: 'TextEdit', 'file explorer': 'Finder', explorer: 'Finder', settings: 'System Settings', chrome: 'Google Chrome', terminal: 'Terminal', 'task manager': 'Activity Monitor' };
    const app = aliases[name.toLowerCase()] || name;
    return new Promise((resolve, reject) => execFile('open', ['-a', app], err => err ? reject(new Error(`Couldn't open "${app}"`)) : resolve()));
  }
  throw new Error('Opening apps is only available on Mac and Windows');
}

async function openUrl(url) {
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  await shell.openExternal(url);
}

// Pause when the user moves the mouse while Jarvis is working.
function watchUserMouse(active) {
  if (ctl.watcher) { clearInterval(ctl.watcher); ctl.watcher = null; }
  if (!active) return;
  let last = screen.getCursorScreenPoint();
  ctl.watcher = setInterval(() => {
    const p = screen.getCursorScreenPoint();
    const moved = Math.abs(p.x - last.x) + Math.abs(p.y - last.y) > 6;
    const byUs = ctl.lastSet && Date.now() - ctl.lastSet.at < 600 && Math.abs(p.x - ctl.lastSet.x) + Math.abs(p.y - ctl.lastSet.y) < 8;
    if (moved && !byUs && !ctl.paused) {
      ctl.paused = true;
      log.info('User moved the mouse: control paused');
      ctl.onUserMoved && ctl.onUserMoved();
    }
    last = p;
  }, 150);
}

function shutdown() { if (ps) { try { ps.kill(); } catch {} ps = null; } watchUserMouse(false); }

module.exports = { ctl, move, click, typeText, pressKeys, scroll, openApp, openUrl, watchUserMouse, shutdown, parseCombo };

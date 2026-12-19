// "Jarvis Browser": a normal browser window that the agents drive.
// It keeps its own sign-ins (sign in to sites there once yourself), separate from your main browser.
const { BrowserWindow } = require('electron');

let win = null;

function ensure() {
  if (win && !win.isDestroyed()) return win;
  win = new BrowserWindow({
    width: 1200, height: 850, title: 'Jarvis Browser', show: true, autoHideMenuBar: true,
    webPreferences: { partition: 'persist:jarvis-browser', contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { win.loadURL(url); return { action: 'deny' }; });
  win.on('closed', () => { win = null; });
  return win;
}

function waitLoad(w, ms = 15000) {
  return new Promise(resolve => {
    if (!w.webContents.isLoading()) return setTimeout(resolve, 300);
    const t = setTimeout(resolve, ms);
    w.webContents.once('did-stop-loading', () => { clearTimeout(t); setTimeout(resolve, 500); });
  });
}

async function open(url) {
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  const w = ensure();
  w.loadURL(url).catch(() => {});
  await waitLoad(w);
  return `Opened ${w.webContents.getURL()} — "${w.webContents.getTitle()}"`;
}

async function search(query) {
  return open('https://duckduckgo.com/html/?q=' + encodeURIComponent(query));
}

function js(code) {
  const w = ensure();
  return w.webContents.executeJavaScript(code, true);
}

async function read(maxChars = 8000) {
  const w = ensure();
  await waitLoad(w, 5000);
  const r = await js(`(() => {
    const t = document.body ? document.body.innerText : '';
    return { url: location.href, title: document.title, text: t.replace(/\\n{3,}/g, '\\n\\n') };
  })()`);
  return `URL: ${r.url}\nTitle: ${r.title}\n\n${r.text.slice(0, maxChars)}${r.text.length > maxChars ? '\n…(page continues)' : ''}`;
}

// Lists the visible things you can click or type into, numbered.
async function elements(max = 80) {
  const w = ensure();
  await waitLoad(w, 5000);
  const list = await js(`(() => {
    const sel = 'a[href], button, input, textarea, select, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [contenteditable=true], [onclick]';
    const out = []; let n = 0;
    document.querySelectorAll('[data-jarvis-id]').forEach(e => e.removeAttribute('data-jarvis-id'));
    for (const e of document.querySelectorAll(sel)) {
      const r = e.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight * 2.5) continue;
      const st = getComputedStyle(e); if (st.visibility === 'hidden' || st.display === 'none') continue;
      const id = ++n; e.setAttribute('data-jarvis-id', id);
      const label = (e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || e.title || e.name || e.getAttribute('href') || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
      const kind = e.tagName.toLowerCase() + (e.type ? ':' + e.type : '');
      out.push(id + ' [' + kind + '] ' + label + (r.top > innerHeight ? ' (below)' : ''));
      if (out.length >= ${max}) break;
    }
    return out;
  })()`);
  return list.join('\n') || 'No clickable elements found.';
}

async function labelOf(id) {
  return js(`(() => { const e = document.querySelector('[data-jarvis-id="${Number(id)}"]'); if (!e) return null;
    return (e.getAttribute('aria-label') || e.innerText || e.value || e.title || '').trim().slice(0, 120); })()`);
}

async function click(id) {
  const ok = await js(`(() => { const e = document.querySelector('[data-jarvis-id="${Number(id)}"]'); if (!e) return false;
    e.scrollIntoView({ block: 'center' }); e.focus(); e.click(); return true; })()`);
  if (!ok) return `No element ${id}. Call browser_elements again.`;
  await waitLoad(ensure(), 8000);
  return `Clicked ${id}. Now at ${ensure().webContents.getURL()}`;
}

async function type(id, text, submit = false) {
  const ok = await js(`(() => { const e = document.querySelector('[data-jarvis-id="${Number(id)}"]'); if (!e) return false;
    e.scrollIntoView({ block: 'center' }); e.focus();
    if (e.isContentEditable) { e.textContent = ${JSON.stringify(text)}; }
    else {
      const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(text)});
    }
    e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
    return true; })()`);
  if (!ok) return `No element ${id}. Call browser_elements again.`;
  if (submit) {
    const w = ensure();
    w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    w.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await waitLoad(w, 8000);
  }
  return `Typed into ${id}${submit ? ' and pressed Enter' : ''}.`;
}

async function scrollPage(direction = 'down') {
  await js(`window.scrollBy(0, ${direction === 'up' ? -1 : 1} * innerHeight * 0.8)`);
  return `Scrolled ${direction}.`;
}

async function back() {
  const w = ensure();
  if (w.webContents.navigationHistory?.canGoBack()) { w.webContents.navigationHistory.goBack(); await waitLoad(w); }
  return `Now at ${w.webContents.getURL()}`;
}

function close() { if (win && !win.isDestroyed()) win.close(); win = null; }

module.exports = { open, search, read, elements, labelOf, click, type, scrollPage, back, close, show: () => ensure().show() };

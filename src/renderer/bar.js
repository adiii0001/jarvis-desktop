// The bar at the bottom of the screen: microphone, speaker, screen frames and the little UI.
const J = window.jarvis;
const $ = id => document.getElementById(id);
let cfg = {};

// ---------- UI ----------
function setCaption(who, text) {
  const label = { you: 'You', jarvis: 'Jarvis', system: '•', tool: '⚙' }[who] || who;
  $('caption').innerHTML = '';
  const w = document.createElement('span'); w.className = 'who'; w.textContent = label;
  const t = document.createElement('span'); t.textContent = text;
  $('caption').append(w, t);
  $('caption').dataset.who = who;
}
J.on('caption', d => setCaption(d.who, d.text));
J.on('caption-append', d => {
  if ($('caption').dataset.who !== d.who || $('caption').dataset.fresh === '1') { setCaption(d.who, d.text); $('caption').dataset.fresh = '0'; }
  else $('caption').lastChild.textContent += d.text;
});
J.on('turn-complete', () => { $('caption').dataset.fresh = '1'; });

J.on('mode', d => {
  document.body.classList.remove('asleep', 'waking', 'awake');
  document.body.classList.add(d.mode);
  $('ctl').classList.toggle('off', !d.control);
  $('ctl').classList.toggle('paused', d.control && d.paused);
  $('ctl').textContent = !d.control ? 'Control off' : d.paused ? 'Paused' : 'Control';
  if (d.mode === 'asleep') {
    const how = cfg.wakeMode === 'wakeword' ? 'Say "Hey Jarvis" or press ' : 'Press ';
    setCaption('system', `${how}${pretty(cfg.hotkeys?.wake || '')}`);
  }
});
J.on('config', c => { cfg = c; $('allow-key').textContent = pretty(c.hotkeys.allow); $('deny-key').textContent = pretty(c.hotkeys.deny); });
function pretty(k) { return k.replace('CommandOrControl', cfg.isMac ? '⌘' : 'Ctrl').replace('Alt', cfg.isMac ? '⌥' : 'Alt'); }

J.on('confirm', d => {
  $('confirm').classList.toggle('hidden', !d);
  if (d) $('confirm-text').textContent = `Allow this? ${d.text}`;
});
J.on('question', d => { $('question').classList.toggle('hidden', !d); if (d) $('question').textContent = `❓ ${d.question}`; });

const stepsEl = $('steps');
J.on('step', s => {
  stepsEl.classList.remove('hidden');
  const div = document.createElement('div');
  div.className = 's' + (s.role === 'done' ? ' done' : '');
  const b = document.createElement('b'); b.textContent = s.role === 'done' ? `✓ Task ${s.task}` : s.role;
  div.append(b, document.createTextNode(s.text));
  stepsEl.append(div);
  while (stepsEl.children.length > 40) stepsEl.firstChild.remove();
  stepsEl.scrollTop = stepsEl.scrollHeight;
  clearTimeout(stepsEl._t);
  stepsEl._t = setTimeout(() => stepsEl.classList.add('hidden'), 60000);
});

$('allow').onclick = () => J.send('action', 'allow');
$('deny').onclick = () => J.send('action', 'deny');
$('stop').onclick = () => J.send('action', 'stop');
$('orb').onclick = () => J.send('action', 'wake');
$('ctl').onclick = () => J.send('action', 'toggle-control');
$('input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.value.trim()) { J.send('text', e.target.value.trim()); e.target.value = ''; }
});

// Only the visible parts take clicks; the rest of the window lets clicks through.
document.addEventListener('mousemove', e => {
  const over = !!e.target.closest('.hit');
  if (over !== window._over) { window._over = over; J.send('mouse-over', over); }
});

// ---------- microphone ----------
let micCtx = null, micStream = null, micNode = null;
async function startMic() {
  if (micCtx) return;
  micStream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  micCtx = new AudioContext();
  await micCtx.audioWorklet.addModule('mic-worklet.js');
  const src = micCtx.createMediaStreamSource(micStream);
  micNode = new AudioWorkletNode(micCtx, 'mic-processor');
  micNode.port.onmessage = e => J.send('mic', e.data);
  src.connect(micNode);
}
function stopMic() {
  if (!micCtx) return;
  micStream.getTracks().forEach(t => t.stop());
  micCtx.close(); micCtx = null; micStream = null; micNode = null;
}

// ---------- speaker (24 kHz PCM from Gemini) ----------
let outCtx = null, playHead = 0, sources = [];
function playChunk(b64) {
  if (!outCtx) outCtx = new AudioContext({ sampleRate: 24000 });
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const pcm = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
  const buf = outCtx.createBuffer(1, pcm.length, 24000);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
  const src = outCtx.createBufferSource();
  src.buffer = buf; src.connect(outCtx.destination);
  playHead = Math.max(playHead, outCtx.currentTime + 0.03);
  src.start(playHead);
  playHead += buf.duration;
  sources.push(src);
  document.body.classList.add('speaking');
  J.send('playing', true);
  src.onended = () => {
    sources = sources.filter(s => s !== src);
    if (!sources.length) { document.body.classList.remove('speaking'); J.send('playing', false); }
  };
}
function stopPlayback() {
  sources.forEach(s => { try { s.stop(); } catch {} });
  sources = []; playHead = 0;
  document.body.classList.remove('speaking');
  J.send('playing', false);
}
J.on('audio', playChunk);
J.on('playback-stop', stopPlayback);

// Short chime when waking (generated, no sound files).
J.on('chime', () => {
  const c = new AudioContext(); const o = c.createOscillator(); const g = c.createGain();
  o.frequency.setValueAtTime(660, c.currentTime); o.frequency.linearRampToValueAtTime(990, c.currentTime + 0.12);
  g.gain.setValueAtTime(0.12, c.currentTime); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.25);
  o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + 0.26); setTimeout(() => c.close(), 400);
});

// ---------- screen frames (only changed frames are sent) ----------
let screenStream = null, frameTimer = null, lastSig = null;
const video = $('screen');
const canvas = document.createElement('canvas');
const tiny = document.createElement('canvas'); tiny.width = 32; tiny.height = 18;
async function startScreen(fps, maxWidth) {
  stopScreen();
  if (!fps) return;
  try {
    screenStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: Math.max(1, fps) }, audio: false });
  } catch (e) { setCaption('system', `Can't see the screen (${e.message}). ${cfg.isMac ? 'Allow Screen Recording for Jarvis in System Settings.' : ''}`); return; }
  video.srcObject = screenStream; await video.play();
  lastSig = null;
  frameTimer = setInterval(() => {
    const w = video.videoWidth, h = video.videoHeight; if (!w) return;
    const scale = Math.min(1, maxWidth / w);
    // change detection on a tiny grayscale copy
    const t = tiny.getContext('2d', { willReadFrequently: true }); t.drawImage(video, 0, 0, 32, 18);
    const px = t.getImageData(0, 0, 32, 18).data; const sig = new Uint8Array(32 * 18);
    for (let i = 0; i < sig.length; i++) sig[i] = (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3;
    if (lastSig) { let diff = 0; for (let i = 0; i < sig.length; i++) if (Math.abs(sig[i] - lastSig[i]) > 6) diff++; if (diff < 3) return; }
    lastSig = sig;
    canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    J.send('frame', canvas.toDataURL('image/jpeg', 0.7).split(',')[1]);
  }, 1000 / fps);
}
function stopScreen() {
  clearInterval(frameTimer); frameTimer = null;
  if (screenStream) screenStream.getTracks().forEach(t => t.stop());
  screenStream = null;
}

J.on('stream', async d => {
  try { d.audio ? await startMic() : stopMic(); }
  catch (e) { setCaption('system', `Microphone blocked: ${e.message}`); }
  await startScreen(d.fps || 0, d.maxWidth || 1280);
  document.body.classList.toggle('listening', !!d.audio && document.body.classList.contains('awake'));
});

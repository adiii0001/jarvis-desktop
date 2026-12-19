// Gemini Live: one streaming session that hears (16 kHz PCM), sees (JPEG screen frames) and speaks (24 kHz PCM).
const log = require('./log');

function friendly(reason = '') {
  if (/api key|API_KEY|permission|401|403/i.test(reason)) return 'The Gemini key was refused. Check GEMINI_API_KEY in the settings file.';
  if (/404|not found/i.test(reason)) return `The model wasn't found (or the key can't use it). Check GEMINI_MODEL in the settings file. ${reason}`;
  return `Couldn't connect to Gemini. ${reason}`;
}

class LiveSession {
  constructor({ cfg, systemPrompt, tools, handlers }) {
    this.cfg = cfg;
    this.systemPrompt = systemPrompt;
    this.tools = tools;
    this.h = handlers; // onAudio, onInterrupted, onTurnComplete, onInputText, onOutputText, onToolCall, onClose, onError
    this.session = null;
    this.handle = null;
    this.wanted = false;
    this.connecting = null;
    this.retries = 0;
    this.opened = false;
  }

  get open() { return !!this.session; }

  async connect() {
    if (this.session) return;
    if (this.connecting) return this.connecting;
    this.wanted = true;
    this.connecting = this._connect().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async _connect() {
    const { GoogleGenAI, Modality } = require('@google/genai');
    const ai = new GoogleGenAI({ apiKey: this.cfg.geminiKey });
    const config = {
      responseModalities: [Modality.AUDIO],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.cfg.voice } } },
      systemInstruction: this.systemPrompt(),
      tools: [{ functionDeclarations: this.tools }],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption: this.handle ? { handle: this.handle } : {},
    };
    log.info(`Connecting to ${this.cfg.geminiModel}${this.handle ? ' (resuming)' : ''}`);
    this.session = await ai.live.connect({
      model: this.cfg.geminiModel,
      config,
      callbacks: {
        onopen: () => { log.info('Live session open'); this.opened = true; },
        onmessage: m => this._onMessage(m).catch(e => log.error('live message', e)),
        onerror: e => { log.error('Live error', e?.message || e); this.h.onError?.(e?.message || String(e)); },
        onclose: e => {
          log.info('Live session closed', e?.reason || '');
          this.session = null;
          const wasOpen = this.opened; this.opened = false;
          if (this.wanted && e?.code !== 1000 && wasOpen && this.retries < 3) {
            // unexpected close after a good start (timeouts, goAway): reconnect with the resumption handle
            const wait = 500 * 2 ** this.retries++;
            setTimeout(() => this.wanted && this.connect().then(() => { this.retries = 0; }).catch(err => this.h.onError?.(err.message)), wait);
          } else if (this.wanted && !wasOpen) {
            this.wanted = false;
            this.h.onError?.(friendly(e?.reason));
          }
          this.h.onClose?.(e);
        },
      },
    });
  }

  async _onMessage(m) {
    if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) this.handle = m.sessionResumptionUpdate.newHandle;
    if (m.goAway) { log.info('goAway received, reconnecting soon'); setTimeout(() => this.reconnect(), 200); }
    const sc = m.serverContent;
    if (sc) {
      if (sc.interrupted) this.h.onInterrupted?.();
      for (const p of sc.modelTurn?.parts || []) {
        if (p.inlineData?.data && p.inlineData.mimeType?.startsWith('audio')) this.h.onAudio?.(p.inlineData.data);
      }
      if (sc.inputTranscription?.text) this.h.onInputText?.(sc.inputTranscription.text, !!sc.inputTranscription.finished);
      if (sc.outputTranscription?.text) this.h.onOutputText?.(sc.outputTranscription.text);
      if (sc.turnComplete) this.h.onTurnComplete?.();
    }
    if (m.toolCall?.functionCalls?.length) {
      const responses = await Promise.all(m.toolCall.functionCalls.map(async c => {
        let result;
        try { result = await this.h.onToolCall(c.name, c.args || {}); }
        catch (e) { result = { error: e.message }; }
        if (typeof result !== 'object' || result === null) result = { result };
        return { id: c.id, name: c.name, response: result };
      }));
      if (this.session) this.session.sendToolResponse({ functionResponses: responses });
    }
  }

  async reconnect() {
    const s = this.session; this.session = null;
    if (s) try { s.close(); } catch {}
    if (this.wanted) await this.connect();
  }

  sendAudio(b64) { if (this.session) this.session.sendRealtimeInput({ audio: { data: b64, mimeType: 'audio/pcm;rate=16000' } }); }
  sendFrame(b64) { if (this.session) this.session.sendRealtimeInput({ video: { data: b64, mimeType: 'image/jpeg' } }); }
  sendText(text) { if (this.session) this.session.sendRealtimeInput({ text }); }
  // Context the model should react to (agent results, approvals), spoken by the model.
  notify(text) {
    if (this.session) this.session.sendClientContent({ turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true });
  }
  audioEnd() { if (this.session) try { this.session.sendRealtimeInput({ audioStreamEnd: true }); } catch {} }

  close() {
    this.wanted = false;
    const s = this.session; this.session = null;
    if (s) try { s.close(); } catch {}
  }
}

module.exports = { LiveSession };

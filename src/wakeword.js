// "Hey Jarvis" detector, run locally with the openWakeWord models (no audio leaves the computer).
// Feed it 16 kHz mono Int16 audio; it calls onWake() when the phrase is heard.
const fs = require('fs');
const path = require('path');

const CHUNK = 1280;        // 80 ms at 16 kHz
const MEL_CONTEXT = 480;   // extra samples the mel model needs (160 * 3)

class WakeWord {
  constructor({ modelDir, threshold = 0.5, onWake, onScore }) {
    this.modelDir = modelDir;
    this.threshold = threshold;
    this.onWake = onWake;
    this.onScore = onScore;
    this.ready = false;
    this.pending = new Int16Array(0);
    this.raw = new Float32Array(CHUNK + MEL_CONTEXT);
    this.mel = [];          // array of Float32Array(32)
    this.emb = [];          // array of Float32Array(96)
    this.cooldownUntil = 0;
    this.warmup = 0;
    this.busy = false;
  }

  async init() {
    const ort = require('onnxruntime-web');
    ort.env.wasm.numThreads = 1;
    const load = f => ort.InferenceSession.create(fs.readFileSync(path.join(this.modelDir, f)));
    this.ort = ort;
    [this.melModel, this.embModel, this.kwModel] = await Promise.all([
      load('melspectrogram.onnx'), load('embedding_model.onnx'), load('hey_jarvis_v0.1.onnx'),
    ]);
    this.reset();
    this.ready = true;
  }

  reset() {
    this.raw.fill(0);
    this.mel = Array.from({ length: 76 }, () => new Float32Array(32).fill(1));
    this.emb = Array.from({ length: 16 }, () => new Float32Array(96));
    this.warmup = 20; // ignore the first ~1.6 s after a reset
    this.pending = new Int16Array(0);
  }

  // samples: Int16Array (any length)
  async push(samples) {
    if (!this.ready) return;
    const merged = new Int16Array(this.pending.length + samples.length);
    merged.set(this.pending); merged.set(samples, this.pending.length);
    this.pending = merged;
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.pending.length >= CHUNK) {
        const chunk = this.pending.subarray(0, CHUNK);
        this.pending = this.pending.slice(CHUNK);
        await this.processChunk(chunk);
      }
    } finally { this.busy = false; }
  }

  async processChunk(chunk) {
    const { ort } = this;
    // slide raw window: keep last 480 samples + new 1280 (values as int16 range floats, as the model expects)
    this.raw.copyWithin(0, CHUNK);
    for (let i = 0; i < CHUNK; i++) this.raw[MEL_CONTEXT + i] = chunk[i];

    const melOut = await this.melModel.run({ input: new ort.Tensor('float32', this.raw.slice(), [1, this.raw.length]) });
    const m = melOut.output; // [time,1,frames,32]
    const frames = m.dims[2];
    for (let f = 0; f < frames; f++) {
      const row = new Float32Array(32);
      for (let j = 0; j < 32; j++) row[j] = m.data[f * 32 + j] / 10 + 2;
      this.mel.push(row);
    }
    if (this.mel.length > 200) this.mel.splice(0, this.mel.length - 200);

    const win = new Float32Array(76 * 32);
    const start = this.mel.length - 76;
    for (let i = 0; i < 76; i++) win.set(this.mel[start + i], i * 32);
    const embOut = await this.embModel.run({ input_1: new ort.Tensor('float32', win, [1, 76, 32, 1]) });
    this.emb.push(Float32Array.from(embOut.conv2d_19.data));
    if (this.emb.length > 16) this.emb.shift();

    const feat = new Float32Array(16 * 96);
    this.emb.forEach((e, i) => feat.set(e, i * 96));
    const kwOut = await this.kwModel.run({ 'x.1': new ort.Tensor('float32', feat, [1, 16, 96]) });
    const score = kwOut[this.kwModel.outputNames[0]].data[0];
    if (this.warmup > 0) { this.warmup--; return; }
    if (this.onScore) this.onScore(score);
    const now = Date.now();
    if (score >= this.threshold && now > this.cooldownUntil) {
      this.cooldownUntil = now + 2000;
      this.onWake && this.onWake(score);
    }
  }
}

module.exports = { WakeWord };

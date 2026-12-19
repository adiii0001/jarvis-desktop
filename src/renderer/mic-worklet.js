// Turns microphone audio into 16 kHz mono 16-bit PCM, in 512-sample (32 ms) packets.
class MicProcessor extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.pos = 0; this.out = new Int16Array(512); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    // simple linear-interpolation resampler
    while (this.pos < ch.length - 1) {
      const i = Math.floor(this.pos), f = this.pos - i;
      const s = ch[i] * (1 - f) + ch[i + 1] * f;
      this.out[this.n++] = Math.max(-32768, Math.min(32767, s * 32767));
      if (this.n === 512) { this.port.postMessage(this.out.slice(0)); this.n = 0; }
      this.pos += this.ratio;
    }
    this.pos -= ch.length;
    return true;
  }
}
registerProcessor('mic-processor', MicProcessor);

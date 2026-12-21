/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// The mic is never passed through to speakers. Only copied mono PCM blocks leave this processor.
class PreviewVoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(512);
    this.offset = 0;
    this.remaining = Math.floor(sampleRate * 25);
  }

  process(inputs) {
    const mono = inputs[0]?.[0];
    if (!mono?.length || this.remaining === 0) return true;
    const take = Math.min(mono.length, this.remaining);
    for (let i = 0; i < take; i++) {
      this.buffer[this.offset++] = mono[i];
      this.remaining--;
      if (this.offset === this.buffer.length || this.remaining === 0) {
        const block = this.offset === this.buffer.length ? this.buffer : this.buffer.slice(0, this.offset);
        this.port.postMessage(block, [block.buffer]);
        this.buffer = new Float32Array(512);
        this.offset = 0;
      }
    }
    if (this.remaining === 0) this.port.postMessage('cap');
    return true;
  }
}

registerProcessor('riskpredict-preview-voice-capture', PreviewVoiceCapture);

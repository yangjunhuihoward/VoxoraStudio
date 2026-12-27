class CapturePcm extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.channels = options.processorOptions.channels;
    this.samples = new Int16Array(4096 * this.channels);
    this.used = 0;
    this.running = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'flush') {
        this.running = false;
        this.send();
        this.port.postMessage('flushed');
      } else {
        this.running = data === 'record';
      }
    };
  }

  send() {
    if (!this.used) return;
    const block = this.used === this.samples.length ? this.samples : this.samples.slice(0, this.used);
    this.port.postMessage(block.buffer, [block.buffer]);
    this.samples = new Int16Array(4096 * this.channels);
    this.used = 0;
  }

  process([channels]) {
    if (!this.running || !channels?.length) return true;
    for (let index = 0; index < channels[0].length; index++) {
      for (let channel = 0; channel < this.channels; channel++) {
        const value = Math.max(-1, Math.min(1, channels[channel]?.[index] ?? channels[0][index]));
        this.samples[this.used++] = Math.round(value < 0 ? value * 32768 : value * 32767);
      }
      if (this.used === this.samples.length) this.send();
    }
    return true;
  }
}

registerProcessor('voxora-pcm', CapturePcm);

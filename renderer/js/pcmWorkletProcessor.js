/**
 * AudioWorkletProcessor com ring buffer estéreo (48kHz Float32)
 * para injetar o PCM vindo do helper nativo WASAPI Process Loopback
 * (captura do sistema excluindo Discord ou isolando um único app)
 * diretamente no WebAudio -> WebRTC sem travamentos.
 */
class PcmRingBufferProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // Buffer circular de ~0.5 segundo em 48kHz estéreo (48000 * 2 floats)
    this.capacityFrames = 24000;
    this.left = new Float32Array(this.capacityFrames);
    this.right = new Float32Array(this.capacityFrames);
    this.writeIndex = 0;
    this.readIndex = 0;
    this.availableFrames = 0;

    this.port.onmessage = (event) => {
      const interleaved = event.data;
      if (!(interleaved instanceof Float32Array)) return;
      const frames = Math.floor(interleaved.length / 2);

      for (let i = 0; i < frames; i++) {
        this.left[this.writeIndex] = interleaved[i * 2];
        this.right[this.writeIndex] = interleaved[i * 2 + 1];
        this.writeIndex = (this.writeIndex + 1) % this.capacityFrames;

        if (this.availableFrames < this.capacityFrames) {
          this.availableFrames++;
        } else {
          // Descarta frame mais antigo se houver overflow (mantém baixa latência)
          this.readIndex = (this.readIndex + 1) % this.capacityFrames;
        }
      }
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output[1] || output[0];
    const blockSize = outL.length;

    for (let i = 0; i < blockSize; i++) {
      if (this.availableFrames > 0) {
        outL[i] = this.left[this.readIndex];
        outR[i] = this.right[this.readIndex];
        this.readIndex = (this.readIndex + 1) % this.capacityFrames;
        this.availableFrames--;
      } else {
        outL[i] = 0;
        outR[i] = 0;
      }
    }

    return true;
  }
}

registerProcessor('pcm-ring-buffer-processor', PcmRingBufferProcessor);

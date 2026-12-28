import { Encoder, VoiceGate, decode } from './codec.js';

export class Voice extends EventTarget {
  constructor(send) {
    super();
    this.send = send;
    this.players = new Map(); // slot → AudioWorkletNode
    this.micOn = false;
  }

  /** 必須在使用者點擊時呼叫，手機瀏覽器才准許播放聲音 */
  async unlock() {
    if (!this.ctx) {
      const ctx = (this.ctx = new (window.AudioContext ?? window.webkitAudioContext)({ latencyHint: 'interactive' }));
      this.out = ctx.createDynamicsCompressor();
      this.out.connect(ctx.destination);
      this.ready = ctx.audioWorklet.addModule('/js/worklet.js');
      this.ready.catch(() => {});
    }
    await this.resume();
    await this.ready;
  }

  async resume() {
    if (this.ctx && this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
  }

  /** 收到訊息的提示音；和對講走同一條路，不靠裝置的文字轉語音 */
  chime() {
    const { ctx } = this;
    if (!ctx) return;
    this.resume();
    for (const [i, frequency] of [880, 1320].entries()) {
      const at = ctx.currentTime + 0.02 + i * 0.14;
      const tone = new OscillatorNode(ctx, { frequency });
      const volume = new GainNode(ctx, { gain: 0 });
      volume.gain.setValueAtTime(0, at);
      volume.gain.linearRampToValueAtTime(0.35, at + 0.01);
      volume.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
      tone.connect(volume).connect(this.out);
      tone.start(at);
      tone.stop(at + 0.32);
    }
  }

  async startMic() {
    await this.unlock();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    // 藍牙耳機斷線或被電話搶走麥克風
    this.stream.getAudioTracks()[0].addEventListener('ended', () => this.stopMic());
    const { ctx } = this;
    const source = ctx.createMediaStreamSource(this.stream);
    const lowCut = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 180 }); // 風切、引擎低頻
    const highCut = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 7000 });
    const capture = new AudioWorkletNode(ctx, 'capture', { numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    const encoder = new Encoder();
    const gate = new VoiceGate();
    let talking = false;
    capture.port.onmessage = ({ data }) => {
      if (!this.micOn) return;
      const frames = gate.push(data);
      for (const f of frames) this.send(encoder.encode(f));
      if (talking !== frames.length > 0) {
        talking = !talking;
        this.dispatchEvent(new CustomEvent('talking', { detail: talking }));
      }
    };
    source.connect(lowCut).connect(highCut).connect(capture).connect(ctx.destination);
    this.chain = [source, lowCut, highCut, capture];
    this.micOn = true;
    this.dispatchEvent(new Event('mic'));
    await this.resume();
  }

  /** 真的關掉麥克風，藍牙耳機才會切回聽音樂的高音質 */
  stopMic() {
    if (!this.micOn) return;
    this.micOn = false;
    this.stream.getTracks().forEach((t) => t.stop());
    this.chain.forEach((n) => n.disconnect());
    this.dispatchEvent(new CustomEvent('talking', { detail: false }));
    this.dispatchEvent(new Event('mic'));
  }

  async receive(slot, packet) {
    if (!this.ctx) return;
    const samples = decode(packet);
    if (!samples) return;
    let node = this.players.get(slot);
    if (!node) {
      await this.ready;
      node = this.players.get(slot);
      if (!node) {
        node = new AudioWorkletNode(this.ctx, 'player', { numberOfInputs: 0, outputChannelCount: [1] });
        node.connect(this.out);
        this.players.set(slot, node);
      }
    }
    node.port.postMessage(samples, [samples.buffer]);
  }

  remove(slot) {
    const node = this.players.get(slot);
    node?.port.postMessage('stop');
    node?.disconnect();
    this.players.delete(slot);
  }

  /** 超速、測速提示音 */
  beep(times = 2, freq = 1200) {
    if (!this.ctx) return;
    for (let i = 0; i < times; i++) {
      const t = this.ctx.currentTime + 0.02 + i * 0.18;
      const osc = new OscillatorNode(this.ctx, { frequency: freq });
      const gain = new GainNode(this.ctx, { gain: 0 });
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.5, t + 0.01);
      gain.gain.setValueAtTime(0.5, t + 0.1);
      gain.gain.linearRampToValueAtTime(0, t + 0.12);
      osc.connect(gain).connect(this.out);
      osc.start(t);
      osc.stop(t + 0.13);
    }
  }
}

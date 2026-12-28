// 在獨立的音訊執行緒跑，畫面卡住時聲音也不會斷
const RATE = 16000;
const FRAME = 640;

class Capture extends AudioWorkletProcessor {
  frame = new Float32Array(FRAME);
  n = 0;
  pos = 0;
  last = 0;

  process([input]) {
    const ch = input[0];
    if (!ch) return true;
    const ratio = sampleRate / RATE;
    // pos 是下一個要取的位置；-1~0 之間用上一塊的最後一個樣本內插
    while (this.pos < ch.length) {
      const i = Math.floor(this.pos);
      const a = i === 0 ? this.last : ch[i - 1];
      this.frame[this.n++] = a + (ch[i] - a) * (this.pos - i);
      if (this.n === FRAME) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Float32Array(FRAME);
        this.n = 0;
      }
      this.pos += ratio;
    }
    this.pos -= ch.length;
    this.last = ch[ch.length - 1];
    return true;
  }
}

class Player extends AudioWorkletProcessor {
  queue = [];
  queued = 0;
  pos = 0;
  playing = false;
  alive = true;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') return void (this.alive = false);
      this.queue.push(data);
      this.queued += data.length;
      // 網路塞車後一次湧進來：丟掉舊的，保持即時
      if (this.queued > RATE * 0.8) while (this.queued > RATE * 0.2) this.queued -= this.queue.shift().length;
      if (this.queued >= RATE * 0.12) this.playing = true;
    };
  }

  process(_, [output]) {
    const out = output[0];
    if (this.playing) {
      const ratio = RATE / sampleRate;
      for (let k = 0; k < out.length; k++) {
        while (this.queue.length && this.pos >= this.queue[0].length) {
          this.pos -= this.queue[0].length;
          this.queued -= this.queue.shift().length;
        }
        if (!this.queue.length) {
          this.playing = false;
          this.pos = 0;
          break;
        }
        const i = Math.floor(this.pos);
        const a = this.queue[0][i];
        const b = this.queue[0][i + 1] ?? this.queue[1]?.[0] ?? a;
        out[k] = a + (b - a) * (this.pos - i);
        this.pos += ratio;
      }
    }
    return this.alive;
  }
}

registerProcessor('capture', Capture);
registerProcessor('player', Player);

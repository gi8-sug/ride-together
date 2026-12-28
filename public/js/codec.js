// 語音壓縮：IMA ADPCM，16 kHz、每包 40 毫秒，約 64 kbps。
// 每一包都能獨立解開，路上掉幾包也不會影響後面的聲音。
// 封包：[序號 u8][步階 u8][預測值 i16 LE][每樣本 4 bits…]
export const SAMPLE_RATE = 16000;
export const FRAME = 640;

const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107,
  118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
  1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894,
  6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794,
  32767,
];
const INDEX = [-1, -1, -1, -1, 2, 4, 6, 8];
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function step(state, code) {
  const s = STEPS[state.index];
  let d = s >> 3;
  if (code & 4) d += s;
  if (code & 2) d += s >> 1;
  if (code & 1) d += s >> 2;
  state.pred = clamp(state.pred + (code & 8 ? -d : d), -32768, 32767);
  state.index = clamp(state.index + INDEX[code & 7], 0, 88);
  return state.pred;
}

export class Encoder {
  state = { pred: 0, index: 0 };
  seq = 0;

  encode(samples) {
    const out = new Uint8Array(4 + (samples.length >> 1));
    out[0] = this.seq;
    this.seq = (this.seq + 1) & 255;
    out[1] = this.state.index;
    new DataView(out.buffer).setInt16(2, this.state.pred, true);
    for (let i = 0; i < samples.length; i++) {
      const s = STEPS[this.state.index];
      let diff = clamp(Math.round(samples[i] * 32767), -32768, 32767) - this.state.pred;
      let code = 0;
      if (diff < 0) {
        code = 8;
        diff = -diff;
      }
      if (diff >= s) { code |= 4; diff -= s; }
      if (diff >= s >> 1) { code |= 2; diff -= s >> 1; }
      if (diff >= s >> 2) code |= 1;
      step(this.state, code);
      out[4 + (i >> 1)] |= i & 1 ? code << 4 : code;
    }
    return out;
  }
}

export function decode(packet) {
  if (packet.length < 5 || packet[1] > 88) return null;
  const state = {
    index: packet[1],
    pred: new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getInt16(2, true),
  };
  const out = new Float32Array((packet.length - 4) * 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = step(state, (packet[4 + (i >> 1)] >> (i & 1 ? 4 : 0)) & 15) / 32768;
  }
  return out;
}

/** 沒人講話時不送聲音；門檻會跟著風切聲、引擎聲自動調整 */
export class VoiceGate {
  floor = 0.004;
  hang = 0;
  pre = [];

  /** 回傳這次該送出的音框（可能 0 個，或含開頭補上的前幾個） */
  push(frame) {
    let sum = 0;
    for (const v of frame) sum += v * v;
    const rms = Math.sqrt(sum / frame.length);
    this.floor = clamp(this.floor + (rms - this.floor) * (rms < this.floor ? 0.2 : 0.005), 0.001, 0.06);
    if (rms > Math.max(0.008, this.floor * 2.2)) this.hang = 15;
    else if (this.hang > 0) this.hang--;

    if (this.hang === 0) {
      this.pre.push(frame);
      if (this.pre.length > 3) this.pre.shift();
      return [];
    }
    return [...this.pre.splice(0), frame];
  }
}

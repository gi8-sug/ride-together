import test from 'node:test';
import assert from 'node:assert/strict';
import { Encoder, FRAME, SAMPLE_RATE, VoiceGate, decode } from '../public/js/codec.js';

const speechLike = (n) =>
  Float32Array.from({ length: n }, (_, i) => {
    const t = i / SAMPLE_RATE;
    return 0.3 * Math.sin(2 * Math.PI * 180 * t) + 0.15 * Math.sin(2 * Math.PI * 900 * t) + 0.05 * Math.sin(2 * Math.PI * 2500 * t);
  });

test('壓縮後大小固定，還原音質足夠，掉包後能獨立解開', () => {
  const pcm = speechLike(FRAME * 25);
  const enc = new Encoder();
  let sig = 0;
  let err = 0;
  for (let f = 0; f < 25; f++) {
    const frame = pcm.subarray(f * FRAME, (f + 1) * FRAME);
    const packet = enc.encode(frame);
    assert.equal(packet.length, 324);
    assert.equal(packet[0], f);
    if (f % 5 === 3) continue; // 模擬掉包
    const out = decode(packet);
    if (f < 2) continue;
    frame.forEach((v, i) => {
      sig += v * v;
      err += (v - out[i]) ** 2;
    });
  }
  const snr = 10 * Math.log10(sig / err);
  assert.ok(snr > 20, `SNR ${snr.toFixed(1)} dB`);
});

test('壞掉的封包不會當機', () => {
  assert.equal(decode(new Uint8Array(3)), null);
  assert.equal(decode(new Uint8Array([0, 200, 0, 0, 1, 2])), null);
});

const noise = (amp) => Float32Array.from({ length: FRAME }, () => (Math.random() * 2 - 1) * amp);

test('安靜時不傳、講話時傳、句子開頭不被切掉', () => {
  const g = new VoiceGate();
  let sent = 0;
  for (let i = 0; i < 50; i++) sent += g.push(noise(0.002)).length;
  assert.equal(sent, 0);
  assert.equal(g.push(speechLike(FRAME)).length, 4);
});

test('持續的風切聲會被當成背景音擋掉，但仍聽得到講話', () => {
  const g = new VoiceGate();
  for (let i = 0; i < 25 * 30; i++) g.push(noise(0.05));
  let sent = 0;
  for (let i = 0; i < 50; i++) sent += g.push(noise(0.05)).length;
  assert.equal(sent, 0);
  assert.ok(g.push(speechLike(FRAME)).length > 0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const code = await readFile(new URL('../public/js/worklet.js', import.meta.url), 'utf8');
function load(sampleRate) {
  const reg = {};
  class AudioWorkletProcessor {
    port = { sent: [], postMessage(m) { this.sent.push(m); } };
  }
  vm.runInNewContext(code, {
    sampleRate, AudioWorkletProcessor, Float32Array, Math, registerProcessor: (n, c) => (reg[n] = c),
  });
  return reg;
}
const hz = (pcm, rate) => {
  let n = 0;
  for (let i = 1; i < pcm.length; i++) if (pcm[i - 1] < 0 && pcm[i] >= 0) n++;
  return (n * rate) / pcm.length;
};

for (const rate of [44100, 48000, 24000]) {
  test(`收音與播放在 ${rate} Hz 的手機上不變調、不變速`, () => {
    const { capture, player } = load(rate);
    const cap = new capture();
    for (let b = 0; b < (rate * 2) / 128; b++) {
      cap.process([[Float32Array.from({ length: 128 }, (_, i) => Math.sin((2 * Math.PI * 440 * (b * 128 + i)) / rate))]]);
    }
    const mid = cap.port.sent.flatMap((f) => [...f]);
    assert.ok(Math.abs(mid.length - 32000) <= 640);
    assert.ok(Math.abs(hz(mid, 16000) - 440) < 3, `收音 ${hz(mid, 16000)}`);

    const play = new player();
    const out = [];
    let fed = 0;
    for (let b = 0; b < (rate * 1.5) / 128; b++) {
      while (fed < cap.port.sent.length && fed * 0.04 <= (b * 128) / rate) play.port.onmessage({ data: cap.port.sent[fed++] });
      const o = new Float32Array(128);
      play.process([], [[o]]);
      out.push(...o);
    }
    const body = out.slice(Math.floor(rate * 0.3));
    assert.ok(Math.abs(hz(body, rate) - 440) < 5, `播放 ${hz(body, rate)}`);
  });
}

test('網路塞車後一次湧入，延遲會被壓回來', () => {
  const { player } = load(48000);
  const p = new player();
  for (let i = 0; i < 100; i++) p.port.onmessage({ data: new Float32Array(640) });
  assert.ok(p.queued <= 16000 * 0.8);
});

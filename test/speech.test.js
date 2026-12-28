import test from 'node:test';
import assert from 'node:assert/strict';
import { Speaker, pickVoice } from '../public/js/speech.js';

class Utterance { constructor(text) { this.text = text; } }
/** mode：ok 正常唸；stuck 完全沒反應 */
function fakeSynth(mode = 'ok') {
  const s = {
    mode, spoken: [], cancels: 0, active: null, getVoices: () => [{ lang: 'zh_TW', localService: true }],
    speak(u) { s.spoken.push(u.text); if (s.mode === 'ok') { s.active = u; u.onstart(); } },
    finish() { const u = s.active; s.active = null; u.onend(); },
    cancel() { s.cancels++; const u = s.active; s.active = null; u?.onerror({ error: 'interrupted' }); },
  };
  return s;
}

test('語音：依序唸，測速提醒會插隊，被打斷的訊息之後重唸', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const synth = fakeSynth();
  const sp = new Speaker(synth, Utterance);
  sp.say('訊息一', true);
  sp.say('訊息二', true);
  assert.deepEqual(synth.spoken, ['訊息一']);
  sp.say('前方測速');
  sp.say('右轉');
  t.mock.timers.tick(200);
  for (let i = 0; i < 4; i++) synth.finish();
  assert.deepEqual(synth.spoken, ['訊息一', '前方測速', '右轉', '訊息一', '訊息二']);
});

test('語音：卡住時重試一次，還是不行就通知，之後的仍會唸', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const synth = fakeSynth('stuck');
  const sp = new Speaker(synth, Utterance);
  const status = [];
  sp.addEventListener('status', (e) => status.push(e.detail));
  sp.say('一', true);
  t.mock.timers.tick(5000);
  t.mock.timers.tick(200);
  assert.deepEqual(synth.spoken, ['一', '一']);
  t.mock.timers.tick(5000);
  t.mock.timers.tick(200);
  assert.deepEqual(status, ['silent']);
  synth.mode = 'ok';
  sp.say('二', true);
  assert.equal(synth.spoken.at(-1), '二');
  assert.deepEqual(status, ['silent', 'speaking']);
});

test('語音：訊息太多只留最近幾則；挑台灣中文', () => {
  const synth = fakeSynth();
  const sp = new Speaker(synth, Utterance);
  for (let i = 0; i < 9; i++) sp.say(String(i), true);
  for (let i = 0; i < 5; i++) synth.finish();
  assert.deepEqual(synth.spoken, ['0', '5', '6', '7', '8']);
  assert.equal(pickVoice([{ lang: 'zh-CN' }, { lang: 'zh_TW' }, { lang: 'en-US' }]).lang, 'zh_TW');
  assert.equal(pickVoice([{ lang: 'en-US' }]), null);
});

test('語音：一開始就唸完＝其實沒出聲，要通知', () => {
  const synth = fakeSynth();
  const sp = new Speaker(synth, Utterance);
  const status = [];
  sp.addEventListener('status', (e) => status.push(e.detail));
  sp.say('有聽到這句話嗎');
  synth.finish();
  assert.deepEqual(status, ['speaking', 'silent']);
});

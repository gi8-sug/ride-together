import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Radar, cameraSpeech } from '../public/js/radar.js';
import { angleDiff, bearing, distance } from '../public/js/geo.js';

const data = JSON.parse(await readFile(new URL('../data/cameras.json', import.meta.url)));
const M = 1 / 111_195; // 1 公尺約多少緯度

/** 從鏡頭南方 startM 公尺，一路往北騎到北方 endM 公尺 */
function rideNorth(radar, { lat = 24, lng = 121, startM = 1500, endM = 400, kmh = 50, opts = {} } = {}) {
  const out = [];
  for (let m = -startM, t = 0; m <= endM; m += kmh / 3.6, t += 1000) {
    out.push({ m, ...radar.update({ lat: lat + m * M, lng, spd: kmh, hdg: 0, t }, opts) });
  }
  return out;
}
const eventsOf = (steps, type) => steps.flatMap((s) => s.events.filter((e) => e.type === type).map((e) => ({ ...e, m: s.m })));
const cam = (over = {}) => [over.lat ?? 24, over.lng ?? 121, over.limit ?? 50, over.brg ?? -1, over.type ?? 0, 'test'];

test('接近測速點只播報一次，通過後解除', () => {
  const steps = rideNorth(new Radar({ points: [cam()] }));
  const ev = eventsOf(steps, 'camera');
  assert.equal(ev.length, 1);
  assert.ok(ev[0].dist <= 500 && ev[0].dist > 470, `在 ${ev[0].dist} 公尺提醒`);
  assert.equal(steps.at(-1).camera, null);
});

test('不管車速多少，都在 500 公尺內才提醒', () => {
  for (const kmh of [30, 70, 100]) {
    const ev = eventsOf(rideNorth(new Radar({ points: [cam()] }), { kmh }), 'camera');
    assert.ok(ev[0].dist <= 500 && ev[0].dist > 500 - kmh / 3.6, `${kmh} km/h 在 ${ev[0].dist} 公尺`);
  }
});

test('拍對向車道的不提醒，同向的要提醒', () => {
  assert.equal(eventsOf(rideNorth(new Radar({ points: [cam({ brg: 180 })] })), 'camera').length, 0);
  assert.equal(eventsOf(rideNorth(new Radar({ points: [cam({ brg: 10 })] })), 'camera').length, 1);
});

test('已經在後面、或在旁邊另一條路的不提醒', () => {
  assert.equal(eventsOf(rideNorth(new Radar({ points: [cam()] }), { startM: -20, endM: 500 }), 'camera').length, 0);
  assert.equal(eventsOf(rideNorth(new Radar({ points: [cam({ lng: 121.0025 })] })), 'camera').length, 0);
});

test('同一支桿子登記兩次只播報一次，並採用有速限的那筆', () => {
  const steps = rideNorth(new Radar({ points: [cam({ limit: 0, type: 1 }), cam({ lat: 24 + 20 * M, limit: 50 })] }));
  const ev = eventsOf(steps, 'camera');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].camera.limit, 50);
});

test('停紅燈時保留提醒，不重複播報', () => {
  const r = new Radar({ points: [cam()] });
  const at = (m, spd, hdg, t) => r.update({ lat: 24 + m * M, lng: 121, spd, hdg, t });
  assert.equal(at(-200, 50, 0, 0).events.length, 1);
  const stopped = at(-150, 0, null, 60_000);
  assert.equal(stopped.camera.limit, 50);
  assert.equal(at(-100, 40, 0, 100_000).events.length, 0);
});

test('超速：只在測速點前判斷，有容許值與重複間隔', () => {
  const run = (kmh, tolerance, limit = 60) =>
    eventsOf(rideNorth(new Radar({ points: [cam({ limit })] }), { kmh, opts: { tolerance } }), 'over');
  assert.equal(run(64, 5).length, 0);
  assert.equal(run(60, 0).length, 0);
  assert.equal(run(90, 0, 0).length, 0); // 沒有速限資料
  const ev = run(72, 5); // 500 公尺約 25 秒，每 8 秒一次
  assert.equal(ev.length, 4);
  assert.ok(ev.every((e) => e.limit === 60 && e.m >= -500 && e.m <= 0));
  assert.equal(eventsOf(rideNorth(new Radar(), { kmh: 120 }), 'over').length, 0);
});

test('區間測速：計算平均車速並在終點結束', () => {
  const s = { name: 'x', limit: 60, start: [24, 121, 0], end: [24 + 3000 * M, 121, 0] };
  const steps = rideNorth(new Radar({ sections: [s] }), { startM: 800, endM: 3500, kmh: 72 });
  assert.equal(eventsOf(steps, 'section-start').length, 1);
  const end = eventsOf(steps, 'section-end');
  assert.equal(end.length, 1);
  assert.ok(Math.abs(end[0].avg - 72) < 2, `平均 ${end[0].avg}`);
  assert.equal(steps.at(-1).section, null);
});

test('區間測速：中途離開會放棄，不會一直卡著', () => {
  const s = { name: 'x', limit: 60, start: [24, 121, 0], end: [24 + 2000 * M, 121, 0] };
  const r = new Radar({ sections: [s] });
  let last;
  for (let i = 0; i < 400; i++) last = r.update({ lat: 24, lng: 121 + i * 20 * M, spd: 72, hdg: i ? 90 : 0, t: i * 1000 });
  assert.equal(last.section, null);
});

test('真實資料：每一支有方向的測速點，照該方向騎都會提醒', () => {
  const radarData = data.points.filter((p) => p[3] >= 0);
  assert.ok(radarData.length > 500);
  const all = new Radar(data);
  let hit = 0;
  for (const [lat, lng, , brg] of radarData) {
    const a = (brg * Math.PI) / 180;
    const m = 250;
    const from = { lat: lat - Math.cos(a) * m * M, lng: lng - (Math.sin(a) * m * M) / Math.cos((lat * Math.PI) / 180) };
    all.active = null;
    all.announced = [];
    all.section = null;
    if (all.update({ ...from, spd: 50, hdg: brg, t: 0 }).camera) hit++;
  }
  assert.equal(hit, radarData.length);
});

test('真實資料：96 個區間測速起訖合理', () => {
  for (const s of data.sections) {
    const d = distance(s.start[0], s.start[1], s.end[0], s.end[1]);
    assert.ok(d > 200 && d < 30_000, `${s.name} ${d}`);
    assert.ok(s.limit >= 30 && s.limit <= 110);
  }
});

test('幾何計算', () => {
  assert.ok(Math.abs(distance(25.0339, 121.5645, 22.6117, 120.3003) - 297_500) < 3000); // 台北 101 → 高雄 85
  assert.ok(Math.abs(bearing(24, 121, 24, 122) - 90) < 0.5);
  assert.equal(angleDiff(350, 10), 20);
});

test('播報內容：什麼設備、速限多少；同地點兩種都唸，沒有速限不亂報', () => {
  const say = (points) => cameraSpeech(eventsOf(rideNorth(new Radar({ points })), 'camera')[0]);
  assert.equal(say([cam({ type: 2, limit: 60 })]), '前方 500 公尺，科技執法，速限 60');
  assert.equal(say([cam({ type: 2, limit: 0 })]), '前方 500 公尺，科技執法，速限請看路標');
  // 遠的那支晚幾公尺才進入範圍，也要一起唸
  assert.equal(say([cam({ limit: 50 }), cam({ lat: 24 + 40 * M, type: 1, limit: 0 })]), '前方 500 公尺，固定測速和闖紅燈照相，速限 50');
});

test('兩個測速點很近時，第二個一樣在 500 公尺前就播報', () => {
  const ev = eventsOf(rideNorth(new Radar({ points: [cam(), cam({ lat: 24 + 300 * M, limit: 60 })] })), 'camera');
  assert.deepEqual(ev.map((e) => e.camera.limit), [50, 60]);
  assert.ok(ev.every((e) => e.dist > 470));
});

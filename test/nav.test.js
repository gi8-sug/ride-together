import test from 'node:test';
import assert from 'node:assert/strict';
import { Navigator, buildRoute, decodeShape, formatDuration, isBanned, planRoutes, streetName } from '../public/js/nav.js';
import { rankPlaces } from '../public/js/places.js';

const M = 1 / 111_195;
const KX = 1 / Math.cos((24 * Math.PI) / 180);
const at = (north, east) => [24 + north * M, 121 + east * M * KX];

function encode(points) {
  let out = '';
  let prev = [0, 0];
  for (const p of points) {
    const cur = p.map((v) => Math.round(v * 1e6));
    cur.forEach((v, i) => {
      let d = v - prev[i];
      d = d < 0 ? ~(d << 1) : d << 1;
      while (d >= 32) { out += String.fromCharCode((32 | (d & 31)) + 63); d >>= 5; }
      out += String.fromCharCode(d + 63);
    });
    prev = cur;
  }
  return out;
}
// 往北 2 公里 → 右轉往東 1 公里 → 50 公尺後左轉 → 往北 500 公尺到達
const trip = {
  legs: [{
    shape: encode([at(0, 0), at(1000, 0), at(2000, 0), at(2000, 1000), at(2050, 1000), at(2050, 500)]),
    maneuvers: [
      { type: 1, time: 100, begin_shape_index: 0, street_names: ['起點路'] },
      { type: 8, time: 100, begin_shape_index: 1 },
      { type: 10, time: 100, begin_shape_index: 2, street_names: ['中正路', '台1線'] },
      { type: 15, time: 10, begin_shape_index: 3, street_names: ['民生路'] },
      { type: 15, time: 50, begin_shape_index: 4 },
      { type: 5, time: 0, begin_shape_index: 5 },
    ],
  }],
};
const route = () => buildRoute(trip);

test('路線解碼與長度、時間', () => {
  assert.deepEqual(decodeShape('_izlhA~rlgdF'), [[38.5, -120.2]]);
  const r = route();
  assert.ok(Math.abs(r.length - 3550) < 5, String(r.length));
  assert.equal(r.secs, 360);
  assert.deepEqual(r.steps.map((s) => s.text), ['右轉進入中正路', '左轉進入民生路', '左轉', '抵達目的地，在右側']);
});

/** 沿著指定的點以固定速度騎，每秒一筆位置 */
function ride(nav, path, kmh = 45) {
  const out = [];
  let t = 0;
  for (let i = 1; i < path.length; i++) {
    const [[n0, e0], [n1, e1]] = [path[i - 1], path[i]];
    const n = Math.round(Math.hypot(n1 - n0, e1 - e0) / (kmh / 3.6));
    for (let k = 0; k < n; k++, t += 1000) {
      const [lat, lng] = at(n0 + ((n1 - n0) * k) / n + 6, e0 + ((e1 - e0) * k) / n - 5); // 帶一點 GPS 誤差
      out.push(nav.update({ lat, lng, spd: kmh, acc: 8, t }));
      if (out.at(-1).arrived) return out;
    }
  }
  return out;
}

test('全程：每個路口先預告再提醒，最後抵達', () => {
  const steps = ride(new Navigator(route()), [[0, 0], [2000, 0], [2000, 1000], [2050, 1000], [2050, 480]]);
  assert.deepEqual(steps.flatMap((s) => s.say), [
    '沿目前道路直行 2 公里',
    '前方 250 公尺，右轉進入中正路',
    '右轉進入中正路',
    '前方 250 公尺，左轉進入民生路，接著左轉',
    '左轉進入民生路，接著左轉',
    '左轉',
    '前方 250 公尺，抵達目的地，在右側',
    '抵達目的地，在右側',
  ]);
  assert.ok(steps.every((s) => !s.offRoute));
  assert.ok(steps.at(-1).arrived);
  assert.ok(steps[0].secs > 350 && steps.at(-1).secs < 10);
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i].left <= steps[i - 1].left + 1);
});

test('錯過路口直走會判定偏離，短暫飄移不會', () => {
  const steps = ride(new Navigator(route()), [[0, 0], [2400, 0]]);
  const first = steps.findIndex((s) => s.offRoute);
  assert.ok(first > 0);
  const metres = (first * 45) / 3.6;
  assert.ok(metres > 2050 && metres < 2150, `${metres}`);

  const nav = new Navigator(route());
  const f = (n, e, t) => { const [lat, lng] = at(n, e); return nav.update({ lat, lng, spd: 40, acc: 8, t }); };
  f(500, 0, 0);
  assert.equal(f(510, 90, 1000).offRoute, false);
  assert.equal(f(520, 90, 3000).offRoute, false);
  assert.equal(f(530, 0, 4000).offRoute, false);
  assert.equal(f(540, 90, 6000).offRoute, false);
});

test('時間格式', () => {
  assert.equal(formatDuration(20), '1 分');
  assert.equal(formatDuration(3900), '1 小時 5 分');
});

test('台灣禁行規定：機車不走國道、快速道路、高架', () => {
  for (const n of ['國道1號', '中山高速公路', '新北環河快速道路', '新北環快／重翠大橋', '建國高架道路', '台61線', '64', '台63線', '草屯一交流道']) {
    assert.ok(isBanned([n]), n);
  }
  for (const n of ['台1線', '台9丁線', '台15線', '161', '市民大道一段', '環河南路', '106', '台6線']) assert.ok(!isBanned([n]), n);
});

test('只有合法的路線會被採用，禁行路段會封起來重新規劃', async (t) => {
  const freeway = structuredClone(trip);
  freeway.legs[0].maneuvers[2].street_names = ['1', '國道1號'];
  freeway.legs[0].maneuvers[2].end_shape_index = 3;
  const asked = [];
  const replies = [{ trip: freeway }, { trip: freeway, alternates: [{ trip }] }];
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(JSON.parse(new URL(url).searchParams.get('json')));
    return Response.json(replies[asked.length - 1]);
  });
  const routes = await planRoutes({ lat: 24, lng: 121, spd: 0, hdg: null }, { lat: 24.02, lng: 121 });
  assert.equal(routes.length, 1);
  assert.equal(asked.length, 2);
  assert.equal(asked[0].exclude_locations, undefined);
  assert.equal(asked[1].exclude_locations.length, 3);
  assert.equal(asked[0].costing, 'motor_scooter');
});

test('路名：優先用路名，只有編號時補成看得懂的說法', () => {
  assert.equal(streetName(['1', '台1線']), '台1線');
  assert.equal(streetName(['1甲']), '台1甲線');
  assert.equal(streetName(['107']), '縣道 107');
  assert.equal(streetName([]), undefined);
});

test('地點排序：站牌排後面，重複的合併，連鎖店近的優先', () => {
  const r = (name, type, lat, importance, lon = 121) => ({ name, type, lat, lon, importance, display_name: `${name}, 中正路, 大溪區, 桃園市, 335, 臺灣` });
  const near = { lat: 24, lng: 121 };
  const names = rankPlaces([r('大溪老街', 'bus_stop', 24.1, 0), r('大溪和平老街', 'attraction', 24.1, 0.3)], near);
  assert.deepEqual(names.map((p) => p.name), ['大溪和平老街', '大溪老街']);
  assert.equal(names[0].area, '景點・桃園市大溪區中正路');
  assert.equal(rankPlaces([r('臺北車站', 'station', 24.1, 0.4), r('台北車站', 'station', 24.101, 0.4)], near).length, 1);
  assert.equal(rankPlaces([r('7-11', 'convenience', 24.2, 0.05), r('7-11', 'convenience', 24.01, 0.04)], near)[0].lat, 24.01);
});

test('分類搜尋：沒有名字的店也列出，而且只看遠近', () => {
  const r = (name, lat, importance) => ({ name, type: 'fuel', lat, lon: 121, importance, display_name: '中正路, 桃園市, 臺灣' });
  const found = rankPlaces([r('台塑', 24.05, 0.5), r('', 24.01, 0)], { lat: 24, lng: 121 }, '加油站');
  assert.deepEqual(found.map((p) => p.name), ['加油站', '台塑']);
});

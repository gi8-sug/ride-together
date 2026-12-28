import test from 'node:test';
import assert from 'node:assert/strict';
import { Navigator, buildRoute, decodeShape, formatDuration, isBanned, isUnsure, planRoutes, viasAhead, dropDetours, streetName } from '../public/js/nav.js';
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

test('台灣禁行規定：機車不走國道、快速公路、高架', () => {
  for (const n of ['國道1號', '中山高速公路', '新北環河快速道路', '新北環快／重翠大橋', '建國高架道路', '西部濱海快速公路', '草屯一交流道']) {
    assert.ok(isBanned([n]), n);
  }
  for (const n of ['台1線', '台9丁線', '台15線', '西部濱海公路', '快速路六段', '市民大道一段', '環河南路']) assert.ok(!isBanned([n]), n);
  // 主線和側車道編號相同，要再查道路等級
  for (const n of ['61', '台61線', '台64線', '台74甲線']) assert.ok(isUnsure([n]) && !isBanned([n]), n);
  for (const n of ['161', '台6線', '台16線', '106']) assert.ok(!isUnsure([n]), n);
});

/** 假的路線服務：依序回覆 route，trace_attributes 用 roadClass 回答 */
function fakeService(t, replies, roadClass) {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    const q = JSON.parse(body);
    if (url.endsWith('/trace_attributes')) {
      return Response.json({ edges: [{ names: ['61'], road_class: roadClass, begin_shape_index: 0, end_shape_index: q.shape.length - 1 }] });
    }
    asked.push(q);
    return Response.json(replies[asked.length - 1]);
  });
  return asked;
}
const variant = (time, names) => {
  const v = structuredClone(trip);
  v.legs[0].maneuvers.forEach((m, i, all) => (m.end_shape_index = all[i + 1]?.begin_shape_index ?? m.begin_shape_index));
  if (names) v.legs[0].maneuvers[2].street_names = names;
  v.legs[0].maneuvers[0].time = time;
  v.legs[0].shape += time % 2 ? '' : '??'; // 讓每條路線形狀不同
  v.summary = { time };
  return v;
};
const A = { lat: 24, lng: 121, spd: 0, hdg: null };
const B = { lat: 24.02, lng: 121 };

test('合法的路線依時間排序，最快的排第一', async (t) => {
  const asked = fakeService(t, [{ trip: variant(499), alternates: [{ trip: variant(400) }] }]);
  const routes = await planRoutes(A, B);
  assert.equal(asked.length, 1);
  assert.equal(routes.length, 2);
  assert.ok(routes[0].secs < routes[1].secs);
});

test('最快的走國道：保留能騎的部分繞開國道，不會直接拿慢的交差', async (t) => {
  const asked = fakeService(t, [
    { trip: variant(499), alternates: [{ trip: variant(300, ['1', '國道1號']) }] },
    { trip: variant(402) },
  ]);
  const routes = await planRoutes(A, B);
  assert.equal(asked.length, 2);
  assert.ok(asked[1].exclude_locations.length >= 1);
  assert.deepEqual(routes.map((r) => r.times[1][1]), [402, 499]);
});

test('編號 61：側車道可以騎，主線不行', async (t) => {
  fakeService(t, [{ trip: variant(300, ['61']) }], 'primary');
  const [side] = await planRoutes(A, B);
  assert.equal(side.steps[0].text, '右轉進入台61線側車道');
  t.mock.restoreAll();
  fakeService(t, [{ trip: variant(300, ['61']) }, { trip: variant(401) }], 'trunk');
  const routes = await planRoutes(A, B);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].times[1][1], 401);
});

test('路名：優先用路名，只有編號時補成看得懂的說法', () => {
  assert.equal(streetName(['1', '台1線']), '台1線');
  assert.equal(streetName(['1甲']), '台1甲線');
  assert.equal(streetName(['107']), '縣道 107');
  assert.equal(streetName(['61', '台61線']), '台61線側車道');
  assert.equal(streetName(['西部濱海公路', '61']), '西部濱海公路');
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

test('指定途經：依序帶進路線，重新規劃時不回頭找已經過的點', async (t) => {
  const asked = fakeService(t, [{ trip: variant(400) }]);
  const vias = [{ lat: 24.004, lng: 121 }, { lat: 24.009, lng: 121 }];
  const [route] = await planRoutes(A, B, { vias });
  assert.deepEqual(asked[0].locations.map((l) => [l.lat, l.type]), [[24, undefined], [24.004, 'through'], [24.009, 'through'], [24.02, undefined]]);
  assert.equal(asked[0].alternates, undefined);
  const points = [[24, 121], [24.004, 121], [24.009, 121], [24.02, 121]];
  const straight = { points, cum: [0, 445, 1001, 2224] };
  assert.equal(viasAhead(straight, vias, 0, A, B).length, 2);
  assert.deepEqual(viasAhead(straight, vias, 600, { lat: 24.0055, lng: 121 }, B), [vias[1]]);
  assert.ok(route.length > 0);
});

test('途經點：頭尾害人繞路的拿掉，查不到時不動', async (t) => {
  const vias = [1, 2, 3, 4].map((n) => ({ lat: 24 + n / 1000, lng: 121 }));
  const table = (viaB, direct) => ({ sources_to_targets: [[{ time: viaB }, { time: direct }], [{ time: 0 }, { time: viaB }]] });
  const replies = [table(900, 1000), table(500, 1000)];
  t.mock.method(globalThis, 'fetch', async () => (replies.length ? Response.json(replies.shift()) : new Response('', { status: 500 })));
  assert.deepEqual(await dropDetours(A, vias, B), vias.slice(1));
  assert.deepEqual(await dropDetours(A, vias, B), vias);
});

test('途經點太多時平均取 8 個，不超過服務上限', async (t) => {
  const asked = fakeService(t, [{ trip: variant(400) }]);
  await planRoutes(A, B, { vias: Array.from({ length: 14 }, (_, i) => ({ lat: 24 + i / 1000, lng: 121 })) });
  assert.equal(asked[0].locations.length, 10);
});

test('剩餘時間照實際車速修正：騎得快就變短，休息不算，重新規劃後保留', () => {
  // 100 公里直線，路線服務估 10,000 秒（時速 36）
  const points = Array.from({ length: 1001 }, (_, i) => [23 + i * 0.0009, 121]);
  const cum = points.map((_, i) => i * 100);
  const route = { points, cum, steps: [{ at: 100_000, icon: 'arrive', text: '抵達目的地' }], times: [[0, 0], [100_000, 10_000]], length: 100_000, secs: 10_000 };
  const nav = new Navigator(route);
  let t = 0;
  let last;
  const ride = (from, to, secsPer100m) => {
    for (let i = from; i <= to; i++) last = nav.update({ lat: points[i][0], lng: 121, spd: 50, acc: 5, t: (t += secsPer100m * 1000) });
    return last.secs;
  };
  assert.equal(ride(0, 5, 8), null); // 剛出發還不知道車速
  const fast = ride(6, 400, 8); // 時速 45：剩 60 公里應該接近 4800 秒，而不是 6000 秒
  assert.ok(fast > 4700 && fast < 5200, String(fast));
  t += 30 * 60_000; // 休息半小時
  assert.ok(Math.abs(ride(400, 402, 8) - fast) < 60);
  assert.ok(ride(403, 700, 14) > 3000); // 後段變慢（時速 26），剩 30 公里原估 3000 秒
  const again = new Navigator(route, nav.pace);
  assert.notEqual(again.update({ lat: 23, lng: 121, spd: 50, acc: 5, t }).secs, null);
});

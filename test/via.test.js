import test from 'node:test';
import assert from 'node:assert/strict';
import { googleLink, ownVias, parseGoogleUrl, parseVia, pickVias, roadRefs, sameWay } from '../public/js/via.js';

test('途經：看得懂 Google 的寫法', () => {
  assert.deepEqual(parseVia('途經 西部濱海公路/台17線'), ['西部濱海公路', '台17線']);
  assert.deepEqual(parseVia('台17線、中豐新路, 清水'), ['台17線', '中豐新路', '清水']);
  assert.deepEqual(roadRefs('台17線'), ['17']);
  assert.deepEqual(roadRefs('臺14甲'), ['14甲']);
  assert.deepEqual(roadRefs('西部濱海公路'), ['61', '15']);
  for (const n of ['中豐新路', '清水', '台中']) assert.equal(roadRefs(n), null, n);
});

test('途經點：順路、依序、不擠在一起，也不拉到很遠的地方', () => {
  const from = { lat: 24, lng: 120.5 };
  const to = { lat: 25, lng: 120.5 };
  const road = Array.from({ length: 90 }, (_, i) => [25.6 - i * 0.025, 120.4]); // 由北到南，兩端都超出
  const vias = pickVias([road], from, to);
  assert.ok(vias.length >= 5 && vias.length <= 15);
  assert.ok(vias.every((v, i) => i === 0 || v.lat > vias[i - 1].lat));
  assert.ok(vias[0].lat > 24 && vias.at(-1).lat < 25);
  assert.deepEqual(pickVias([road.map(([a]) => [a, 121.5])], from, to), []);
  // 平行的第二條路不會讓路線左右來回
  assert.deepEqual(pickVias([road, road.map(([a, b]) => [a + 0.01, b + 0.02])], from, to), vias);
});

test('Google 分享連結：目的地、停靠點', () => {
  assert.equal(googleLink('分享的路徑 https://maps.app.goo.gl/AbC123xyz 謝謝'), 'https://maps.app.goo.gl/AbC123xyz');
  assert.equal(googleLink('https://example.com/maps'), null);
  const name = encodeURIComponent('桃園市立圖書館總館');
  // 從目前位置出發（起點只在路徑裡）
  assert.deepEqual(
    parseGoogleUrl(`https://www.google.com/maps/dir/24.0,120.5/${name}/data=!4m12!4m11!1m1!4e1!1m5!1m4!1s0x1:0x2!8m2!3d25.0178188!4d121.3000903!2m1!11b1!3e9?utm_source=x`),
    { name: '桃園市立圖書館總館', lat: 25.0178188, lng: 121.3000903, stops: [] },
  );
  // 起點是地名、中間有停靠點
  assert.deepEqual(
    parseGoogleUrl('https://www.google.com/maps/dir/A/B/C/@24,120,9z/data=!4m20!4m19!1m5!1m1!1s0x1:0x1!2m2!1d120.1!2d23.1!1m5!1m1!1s0x1:0x2!2m2!1d120.2!2d23.2!1m5!1m1!1s0x1:0x3!2m2!1d120.3!2d23.3!3e9'),
    { name: 'C', lat: 23.3, lng: 120.3, stops: [{ lat: 23.2, lng: 120.2 }] },
  );
  assert.deepEqual(parseGoogleUrl('https://www.google.com/maps/dir/24.0,120.5/25.0,121.0/'), { name: 'Google 地圖選的地點', lat: 25, lng: 121, stops: [] });
  // 目的地是座標，後面還有地圖樣式設定
  assert.deepEqual(
    parseGoogleUrl('https://www.google.com/maps/dir/24.0,120.5/25.0179921,121.3002804/@24.35,120.19,9z/am=t/data=!3m1!4b1!4m5!4m4!1m1!4e1!1m0!3e9?entry=tts'),
    { name: 'Google 地圖選的地點', lat: 25.0179921, lng: 121.3002804, stops: [] },
  );
  // 起點用手拖過路線：拖的點也要經過
  assert.deepEqual(
    parseGoogleUrl('https://www.google.com/maps/dir/24.0,120.5/B/data=!4m14!4m13!1m5!3m4!1m2!1d120.2!2d24.2!3s0x1:0x1!1m5!1m1!1s0x1:0x2!2m2!1d121.1!2d25.1!3e9').stops,
    [{ lat: 24.2, lng: 120.2 }],
  );
  // 分享單一地點、只有名稱、其他寫法
  assert.deepEqual(parseGoogleUrl('https://www.google.com/maps/place/A/@24,120,17z/data=!3m1!4b1!4m6!3m5!1s0x1:0x2!8m2!3d24.1!4d120.6!16s'), { name: 'A', lat: 24.1, lng: 120.6, stops: [] });
  assert.deepEqual(parseGoogleUrl('https://www.google.com/maps/place/A/data=!4m2!3m1!1s0x1:0x2'), { query: 'A' });
  assert.deepEqual(parseGoogleUrl('https://maps.google.com/?q=24.1,120.6'), { name: 'Google 地圖選的地點', lat: 24.1, lng: 120.6, stops: [] });
  assert.deepEqual(parseGoogleUrl('https://www.google.com/maps/dir/?api=1&destination=A'), { query: 'A' });
  assert.equal(parseGoogleUrl('https://www.google.com/maps/@24,120,9z'), null);
});

test('長途走法：幾乎重疊的算同一條，選定的路線留下自己的途經點', () => {
  const make = (lng) => {
    const points = Array.from({ length: 200 }, (_, i) => [24 + i * 0.005, lng]);
    const cum = points.map((_, i) => i * 556);
    return { points, cum, length: cum.at(-1) };
  };
  assert.ok(sameWay(make(120.5), make(120.51)));
  assert.ok(!sameWay(make(120.5), make(120.7)));
  const vias = ownVias(make(120.5));
  assert.ok(vias.length > 5 && vias.every((v, i) => !i || v.lat > vias[i - 1].lat));
  assert.deepEqual(ownVias({ ...make(120.5), length: 20_000 }), []);
});

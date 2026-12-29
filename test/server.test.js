import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { startServer } from '../server.js';
import { RoomStore } from '../lib/rooms.js';

let srv;
before(async () => (srv = await startServer()));
after(() => srv.close());
const KEY = (n) => `test-key-${n}`.padEnd(32, 'x');

function client() {
  const ws = new WebSocket(`ws://localhost:${srv.port}/ws`);
  const inbox = [];
  const waiters = [];
  const c = {
    ws,
    closed: new Promise((ok) => ws.on('close', ok)),
    send: (m) => ws.send(m instanceof Uint8Array ? m : JSON.stringify(m)),
    /** 等待符合條件的訊息 */
    next: (match) =>
      new Promise((ok, fail) => {
        const i = inbox.findIndex(match);
        if (i >= 0) return ok(inbox.splice(i, 1)[0]);
        const timer = setTimeout(() => fail(new Error(`等不到訊息；目前有 ${JSON.stringify(inbox)}`)), 2000);
        waiters.push({ match, ok: (m) => (clearTimeout(timer), ok(m)) });
      }),
    inbox,
  };
  ws.on('message', (data, bin) => {
    const m = bin ? { t: 'audio', data } : JSON.parse(data);
    const i = waiters.findIndex((w) => w.match(m));
    if (i >= 0) waiters.splice(i, 1)[0].ok(m);
    else inbox.push(m);
  });
  return new Promise((ok) => ws.on('open', () => ok(c)));
}
const is = (t) => (m) => m.t === t;
async function joined(info) {
  const c = await client();
  c.send({ t: 'join', ...info });
  c.welcome = await c.next(is('welcome'));
  return c;
}

test('多人加入、位置、訊息、語音都送到同車隊的其他人', async () => {
  const a = await joined({ mode: 'create', key: KEY('a'), name: '阿明' });
  const code = a.welcome.room;
  assert.match(code, /^[A-Z2-9]{6}$/);
  const b = await joined({ mode: 'join', code: code.toLowerCase(), key: KEY('b'), name: '小華' });
  const c = await joined({ mode: 'join', code, key: KEY('c'), name: '阿德' });
  const other = await joined({ mode: 'create', key: KEY('z'), name: '路人' });
  assert.equal(c.welcome.members.length, 3);
  assert.equal((await a.next(is('member'))).member.name, '小華');

  a.send({ t: 'loc', lat: 25.03, lng: 121.56, spd: 42, hdg: 90, acc: 5 });
  for (const x of [b, c]) {
    const loc = await x.next(is('loc'));
    assert.equal(loc.id, a.welcome.you);
    assert.equal(loc.lat, 25.03);
  }

  b.send({ t: 'chat', text: '  等我一下 ' });
  for (const x of [a, b, c]) assert.equal((await x.next(is('chat'))).msg.text, '等我一下');

  a.send(new Uint8Array([7, 1, 2, 3, 4, 5]));
  const audio = await b.next(is('audio'));
  assert.deepEqual([...audio.data], [0, 7, 1, 2, 3, 4, 5]); // 第一個位元組是說話者
  await c.next(is('audio'));
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!a.inbox.some(is('audio')), '自己不會聽到自己');
  assert.deepEqual(other.inbox, [], '別的車隊收不到任何東西');

  // 晚加入的人馬上看得到位置和之前的訊息
  const d = await joined({ mode: 'join', code, key: KEY('d'), name: '晚到' });
  assert.equal(d.welcome.members.find((m) => m.name === '阿明').loc.lat, 25.03);
  assert.equal(d.welcome.chat.length, 1);

  // 斷線保留最後位置；重連是同一個人
  a.ws.terminate();
  const off = await b.next((m) => m.t === 'member' && !m.member.online);
  assert.equal(off.member.loc.lat, 25.03);
  const a2 = await joined({ mode: 'rejoin', code, key: KEY('a'), name: '阿明' });
  assert.equal(a2.welcome.you, a.welcome.you);
  assert.equal(a2.welcome.members.length, 4);

  // 離開就完全移除
  a2.send({ t: 'leave' });
  assert.equal((await b.next(is('left'))).id, a.welcome.you);
});

test('代碼錯誤會被拒絕，亂猜太多次會斷線', async () => {
  const c = await client();
  for (let i = 0; i < 10; i++) c.send({ t: 'join', mode: 'join', code: 'ZZZZZZ', key: KEY('q'), name: 'x' });
  assert.equal((await c.next(is('error'))).error, 'room_not_found');
  assert.equal(await c.closed, 4008);
});

test('沒加入的人和亂送的資料都不會影響伺服器', async () => {
  const c = await client();
  c.ws.send('not json');
  c.ws.send('null');
  c.send({ t: 'loc', lat: 1, lng: 1 });
  c.send({ t: 'chat', text: 'hi' });
  c.send(new Uint8Array(50));
  c.send({ t: 'ping' });
  await c.next(is('pong'));
  const j = await joined({ mode: 'create', key: KEY('bad'), name: 'x' });
  j.send({ t: 'loc', lat: 'abc', lng: 999 });
  j.send({ t: 'chat', text: { a: 1 } });
  j.send({ t: 'ping' });
  await j.next(is('pong'));
  assert.deepEqual(j.inbox, []);
});

test('同一人在新視窗開啟，舊的會被取代', async () => {
  const a = await joined({ mode: 'create', key: KEY('dup'), name: 'A' });
  const b = await joined({ mode: 'join', code: a.welcome.room, key: KEY('dup'), name: 'A' });
  assert.equal(await a.closed, 4001);
  assert.equal(b.welcome.members.length, 1);
  assert.equal(b.welcome.members[0].online, true);
});

test('人數上限、重開後重建、過期清除', () => {
  let t = 0;
  const s = new RoomStore(() => t);
  const { room, member } = s.join({ mode: 'create', key: KEY(0), name: 'a' });
  for (let i = 1; i < 20; i++) assert.ok(!s.join({ mode: 'join', code: room.code, key: KEY(i), name: `n${i}` }).error);
  assert.equal(s.join({ mode: 'join', code: room.code, key: KEY(99), name: 'n' }).error, 'room_full');
  assert.equal(new Set([...room.members.values()].map((m) => m.slot)).size, 20);

  s.disconnect(room, member);
  t += 61 * 60e3;
  assert.equal(s.sweep().length, 1);
  for (const m of room.members.values()) s.disconnect(room, m);
  t += 3 * 3600e3;
  s.sweep();
  assert.equal(s.rooms.size, 0);
  assert.equal(s.join({ mode: 'rejoin', code: room.code, key: KEY(1), name: 'n' }).room.code, room.code);
  assert.equal(s.join({ mode: 'rejoin', code: '../../', key: KEY(1), name: 'n' }).error, 'room_not_found');
});

test('網頁檔案與測速資料', async () => {
  const get = (p, o) => fetch(`http://localhost:${srv.port}${p}`, o);
  for (const p of ['/', '/js/app.js', '/vendor/leaflet.js', '/vendor/googlemutant.js', '/vendor/barlow-700.woff2', '/sw.js']) {
    assert.equal((await get(p)).status, 200, p);
  }
  const cams = await get('/api/cameras');
  assert.ok((await cams.json()).points.length > 1500);
  assert.equal((await get('/api/cameras', { headers: { 'If-None-Match': cams.headers.get('etag') } })).status, 304);
  for (const p of ['/%2e%2e/server.js', '/..%2fpackage.json', '/js', '/%', '/nope']) {
    assert.ok([400, 404].includes((await get(p)).status), p);
  }
});

test('Google 短網址：只查 maps.app.goo.gl，其他一律拒絕', async () => {
  for (const u of ['', 'http://localhost/', 'https://example.com/a', 'https://maps.app.goo.gl.evil.com/a', 'https://maps.app.goo.gl/a/../b', 'https://maps.app.goo.gl@evil.com/a']) {
    const res = await fetch(`http://localhost:${srv.port}/api/link?u=${encodeURIComponent(u)}`);
    assert.equal(res.status, 400, u);
  }
});

test('同名只留一個：舊的斷線就取代，還在線上就擋下，本人重連不受影響', async () => {
  const boss = await joined({ mode: 'create', key: KEY('boss'), name: '隊長' });
  const code = boss.welcome.room;
  const ig = await joined({ mode: 'join', code, key: KEY('ig'), name: 'Rice' });
  const chrome = await client();
  chrome.send({ t: 'join', mode: 'join', code, key: KEY('chrome'), name: ' rice' });
  assert.equal((await chrome.next(is('error'))).error, 'name_taken');

  ig.ws.close();
  await boss.next((m) => m.t === 'member' && !m.member.online);
  chrome.send({ t: 'join', mode: 'join', code, key: KEY('chrome'), name: 'rice' });
  assert.equal((await chrome.next(is('welcome'))).members.length, 2);
  assert.equal((await boss.next(is('left'))).id, ig.welcome.you);

  // 舊的瀏覽器又被叫醒：不能再變回兩個人
  const back = await client();
  back.send({ t: 'join', mode: 'rejoin', code, key: KEY('ig'), name: 'Rice' });
  assert.equal((await back.next(is('error'))).error, 'name_taken');
  const again = await joined({ mode: 'rejoin', code, key: KEY('chrome'), name: 'rice' });
  assert.equal(again.welcome.members.length, 2);
});

test('關螢幕或切走：朋友看得到，斷線後還記得，回來就取消', async () => {
  const a = await joined({ mode: 'create', key: KEY('aw1'), name: '甲' });
  const code = a.welcome.room;
  const b = await joined({ mode: 'join', code, key: KEY('aw2'), name: '乙' });
  await a.next(is('member'));
  b.send({ t: 'away', on: true });
  assert.equal((await a.next(is('member'))).member.away, true);
  b.ws.close();
  const off = (await a.next(is('member'))).member;
  assert.deepEqual([off.online, off.away], [false, true]);
  await joined({ mode: 'rejoin', code, key: KEY('aw2'), name: '乙' });
  assert.equal((await a.next(is('member'))).member.away, false);
});

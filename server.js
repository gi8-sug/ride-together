import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { RoomStore, cleanLocation, publicMember } from './lib/rooms.js';
import { download, loadBundled } from './lib/cameras.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const VENDOR = {
  '/vendor/leaflet.js': 'leaflet/dist/leaflet.js',
  '/vendor/leaflet.css': 'leaflet/dist/leaflet.css',
  '/vendor/googlemutant.js': 'leaflet.gridlayer.googlemutant/dist/Leaflet.GoogleMutant.js',
  '/vendor/barlow-600.woff2': '@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff2',
  '/vendor/barlow-700.woff2': '@fontsource/barlow-condensed/files/barlow-condensed-latin-700-normal.woff2',
};
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};
const MAX_AUDIO_BACKLOG = 32 * 1024; // 對方網路塞住時丟掉語音，避免越積越慢
const SHORT_LINK = /^https:\/\/maps\.app\.goo\.gl\/[\w-]{1,64}$/;
const MAX_BAD_JOINS = 10;

export async function startServer({ port = 0, googleMapsKey = '', autoUpdate = false } = {}) {
  const store = new RoomStore();

  let cameras;
  const setCameras = (data) => {
    const body = Buffer.from(JSON.stringify(data));
    cameras = { gz: gzipSync(body), body, etag: `"${createHash('sha1').update(body).digest('hex')}"` };
  };
  setCameras(await loadBundled());
  const refreshCameras = () =>
    download().then(setCameras).catch((e) => console.warn('測速資料更新失敗，沿用舊資料：', e.message));

  const http = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // 地圖服務需要知道來源網站；只送網域，不會把車隊代碼送出去
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();

    const send = (body, type, headers = {}) => {
      const etag = headers.ETag ?? `"${createHash('sha1').update(body).digest('hex')}"`;
      const h = { 'Content-Type': type, 'Cache-Control': 'no-cache', ...headers, ETag: etag };
      if (req.headers['if-none-match'] === etag) return void res.writeHead(304, h).end();
      res.writeHead(200, h).end(req.method === 'HEAD' ? undefined : body);
    };

    let path;
    let query;
    try {
      const url = new URL(req.url, 'http://x');
      path = decodeURIComponent(url.pathname);
      query = url.searchParams;
    } catch {
      return void res.writeHead(400).end();
    }
    if (path === '/healthz') return void res.writeHead(200).end('ok');
    if (path === '/api/config') return send(JSON.stringify({ googleMapsKey }), MIME['.json']);
    if (path === '/api/cameras') {
      const gz = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
      return send(gz ? cameras.gz : cameras.body, MIME['.json'], {
        ETag: cameras.etag, Vary: 'Accept-Encoding', ...(gz && { 'Content-Encoding': 'gzip' }),
      });
    }

    // Google 分享的短網址，瀏覽器自己讀不到內容，由伺服器查出完整網址。只查這一個網站，也不跟著轉址
    if (path === '/api/link') {
      const link = query.get('u') ?? '';
      if (!SHORT_LINK.test(link)) return void res.writeHead(400).end();
      try {
        const r = await fetch(link, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
        const url = r.headers.get('location') ?? '';
        if (!/^https:\/\/(www|maps)\.google\.com(\.tw)?\//.test(url)) return void res.writeHead(404).end();
        res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' }).end(JSON.stringify({ url }));
      } catch {
        res.writeHead(502).end();
      }
      return;
    }

    let file;
    if (Object.hasOwn(VENDOR, path)) {
      file = join(ROOT, 'node_modules', VENDOR[path]);
    } else {
      file = normalize(join(PUBLIC, path === '/' ? 'index.html' : path));
      if (!file.startsWith(PUBLIC + sep)) return void res.writeHead(404).end();
    }
    try {
      send(await readFile(file), MIME[extname(file)] ?? 'application/octet-stream');
    } catch {
      res.writeHead(404).end();
    }
  });

  const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 4096 });

  const sendJson = (ws, obj) => ws?.readyState === 1 && ws.send(JSON.stringify(obj));
  const broadcast = (room, obj, exceptId) => {
    const s = JSON.stringify(obj);
    for (const m of room.members.values()) {
      if (m.id !== exceptId && m.conn?.readyState === 1) m.conn.send(s);
    }
  };

  wss.on('connection', (ws) => {
    let room = null;
    let member = null;
    let badJoins = 0;
    let budget = 120;
    let budgetAt = Date.now();
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('error', () => {});

    // 語音約每秒 25 包；給 60/秒，超過就丟掉
    const allowed = () => {
      const t = Date.now();
      budget = Math.min(120, budget + ((t - budgetAt) / 1000) * 60);
      budgetAt = t;
      return budget >= 1 && (budget--, true);
    };
    // 同一人用新連線取代舊連線後，舊連線就不再有效
    const active = () => member && member.conn === ws;

    ws.on('message', (data, isBinary) => {
      ws.isAlive = true;
      if (!allowed()) return;
      if (isBinary) {
        if (!active() || data.length > 1024) return;
        const packet = Buffer.concat([Buffer.from([member.slot]), data]);
        for (const m of room.members.values()) {
          if (m !== member && m.conn?.readyState === 1 && m.conn.bufferedAmount < MAX_AUDIO_BACKLOG) {
            m.conn.send(packet);
          }
        }
        return;
      }

      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.t === 'ping') return void sendJson(ws, { t: 'pong' });
      if (msg.t === 'join') {
        if (member) return;
        const r = store.join(msg);
        if (r.error) {
          sendJson(ws, { t: 'error', error: r.error });
          if (++badJoins >= MAX_BAD_JOINS) ws.close(4008, 'too many attempts');
          return;
        }
        ({ room, member } = r);
        for (const m of r.removed) broadcast(room, { t: 'left', id: m.id });
        const old = member.conn;
        member.conn = ws;
        if (old && old !== ws) old.close(4001, 'replaced');
        sendJson(ws, {
          t: 'welcome', you: member.id, room: room.code, chat: room.chat,
          members: [...room.members.values()].map((m) => publicMember(m)),
        });
        broadcast(room, { t: 'member', member: publicMember(member) }, member.id);
        return;
      }
      if (!active()) return;

      if (msg.t === 'loc') {
        const loc = cleanLocation(msg);
        if (!loc) return;
        member.loc = { ...loc, ts: Date.now() };
        broadcast(room, { t: 'loc', id: member.id, ...loc }, member.id);
      } else if (msg.t === 'away') {
        // 關螢幕或切到別的 App：手機會停掉定位，讓朋友知道不是沒訊號
        member.away = msg.on === true;
        broadcast(room, { t: 'member', member: publicMember(member) }, member.id);
      } else if (msg.t === 'chat') {
        const m = store.addChat(room, member, msg.text);
        if (m) broadcast(room, { t: 'chat', msg: m });
      } else if (msg.t === 'leave') {
        store.leave(room, member);
        broadcast(room, { t: 'left', id: member.id });
        member = null;
        ws.close(1000);
      }
    });

    ws.on('close', () => {
      if (!active()) return;
      store.disconnect(room, member);
      broadcast(room, { t: 'member', member: publicMember(member) });
    });
  });

  const timers = [
    setInterval(() => {
      for (const ws of wss.clients) {
        if (!ws.isAlive) ws.terminate();
        else {
          ws.isAlive = false;
          ws.ping();
        }
      }
    }, 15_000),
    setInterval(() => {
      for (const { room, member } of store.sweep()) broadcast(room, { t: 'left', id: member.id });
    }, 60_000),
  ];
  if (autoUpdate) {
    refreshCameras();
    timers.push(setInterval(refreshCameras, 24 * 3600e3));
  }

  await new Promise((ok, fail) => http.once('error', fail).listen(port, ok));
  return {
    port: http.address().port,
    store,
    close: () => {
      timers.forEach(clearInterval);
      for (const ws of wss.clients) ws.terminate();
      return new Promise((ok) => http.close(ok));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { port } = await startServer({
    port: Number(process.env.PORT) || 3000,
    googleMapsKey: process.env.GOOGLE_MAPS_API_KEY ?? '',
    autoUpdate: true,
  });
  console.log(`一起騎 已啟動： http://localhost:${port}`);
}

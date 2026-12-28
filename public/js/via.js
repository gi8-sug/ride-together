// 指定途經：把「台17線、西部濱海公路」這種 Google 寫法，換成路線一定要經過的幾個點。
import { distance } from './geo.js';
import { dropDetours, planRoutes } from './nav.js';
import { lookup } from './places.js';

// 俗名對應的省道；有兩條時，前面那條沒有的地方才用後面的
const ALIASES = { 西部濱海公路: ['61', '15'], 西濱公路: ['61', '15'], 西濱: ['61', '15'], 縱貫公路: ['1'], 內山公路: ['3'], 北部濱海公路: ['2'] };

export const parseVia = (text) =>
  text.replace(/途經|經由|經過/g, ' ').split(/[\s、,，/／+＋;；→]+/).filter(Boolean).slice(0, 5);

/** 省道編號；不是省道就回傳 null */
export function roadRefs(name) {
  if (Object.hasOwn(ALIASES, name)) return ALIASES[name];
  const m = name.match(/^(?:台|臺|省道)(?:省道)?(\d+[甲乙丙]?)線?$/);
  return m && [m[1]];
}

/**
 * 從路上的點挑出順路的幾個：不會繞太遠、離起訖點有段距離、彼此隔開。
 * groups 依優先順序排列，後面的只補前面沒涵蓋的地方。
 */
export function pickVias(groups, from, to) {
  const far = (a, b) => distance(a[0], a[1], b[0], b[1]);
  const [s, d] = [[from.lat, from.lng], [to.lat, to.lng]];
  const total = far(s, d);
  const progress = (p) => (far(s, p) ** 2 - far(p, d) ** 2 + total ** 2) / (2 * total ** 2); // 0＝起點，1＝終點
  const gap = Math.max(3000, total * 0.07);
  const chosen = [];
  for (const points of groups) {
    const before = [...chosen];
    const near = points
      .filter((p) => far(s, p) + far(p, d) < total * 1.15 + 3000 && progress(p) > 0.08 && progress(p) < 0.88)
      .sort((a, b) => progress(a) - progress(b));
    for (const p of near) {
      if (before.every((q) => far(p, q) > Math.max(gap, 8000)) && chosen.every((q) => far(p, q) > gap)) chosen.push(p);
    }
  }
  return chosen
    .sort((a, b) => progress(a) - progress(b))
    .slice(0, 15)
    .map(([lat, lng]) => ({ lat, lng }));
}

let roads; // 省道編號 → [[緯, 經], …]
async function loadRoads() {
  const res = await fetch('/roads.json');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (roads = await res.json());
}

/** 回傳 { vias, missing }；missing 是找不到或不順路的名稱 */
export async function findVias(text, from, to) {
  const groups = [];
  const missing = [];
  for (const name of parseVia(text)) {
    const refs = roadRefs(name);
    let found = refs ? refs.map((r) => (roads ?? {})[r]) : null;
    if (refs && !roads) {
      await loadRoads();
      found = refs.map((r) => roads[r]);
    }
    if (!refs) found = [await searchOnTheWay(name, from, to)];
    found = found.filter((points) => points?.length);
    if (pickVias(found, from, to).length) groups.push(...found);
    else missing.push(name);
  }
  return { vias: pickVias(groups, from, to), missing };
}

// ── 長途：列出幾種不同走法讓人挑 ──────────────────
// 路線服務自己挑的幾條常常很像，所以沿著各條主要省道各問一次
const CORRIDORS = [['61', '15', '17'], ['1'], ['13'], ['3'], ['19'], ['11'], ['9'], ['2'], ['21']];
const LONG_M = 40_000;
const MAX_CHOICES = 4;

/** 沿路線每隔一段取一點 */
function sample(route, every) {
  const out = [];
  let next = 0;
  route.points.forEach((p, i) => {
    if (route.cum[i] < next) return;
    out.push(p);
    next = route.cum[i] + every;
  });
  return out;
}
const share = (points, others) =>
  points.filter((p) => others.some((q) => distance(p[0], p[1], q[0], q[1]) < 2500)).length / points.length;

/** 兩條路線幾乎一樣嗎 */
export const sameWay = (a, b) => share(sample(a, 2000), sample(b, 1500)) > 0.8;

/** 選定的路線自己的途經點：走錯路重新規劃時，才不會換成別條 */
export const ownVias = (route) =>
  route.length < LONG_M ? [] : sample(route, Math.max(8000, route.length * 0.07))
    .slice(1).filter((p) => distance(...p, ...route.points.at(-1)) > 8000).map(([lat, lng]) => ({ lat, lng }));

/** 找出和 routes 不同的走法，每找到一條就呼叫 found(route)；alive() 為 false 就停 */
export async function findChoices(from, to, routes, found, alive) {
  if (!routes.length || distance(from.lat, from.lng, to.lat, to.lng) < LONG_M) return;
  if (!roads) await loadRoads();
  const all = [...routes];
  for (const refs of CORRIDORS) {
    if (!alive() || all.length >= MAX_CHOICES) return;
    const vias = pickVias(refs.map((r) => roads[r]), from, to);
    // 只有一小段順路的不算一種走法
    const span = vias.length && distance(vias[0].lat, vias[0].lng, vias.at(-1).lat, vias.at(-1).lng);
    if (span < distance(from.lat, from.lng, to.lat, to.lng) * 0.12) continue;
    const points = vias.map((v) => [v.lat, v.lng]);
    if (all.some((r) => share(points, sample(r, 1500)) > 0.8)) continue;
    try {
      const [route] = await planRoutes(from, to, { vias: await dropDetours(from, vias, to) });
      const best = Math.min(...all.map((r) => r.secs));
      if (route.secs > best * 1.3 || all.some((r) => sameWay(route, r)) || !alive()) continue;
      all.push(route);
      found(route);
    } catch { /* 這條走不通就換下一條 */ }
  }
}

async function searchOnTheWay(name, from, to) {
  const pad = 0.15;
  const results = await lookup(name, null, {
    viewbox: [Math.min(from.lng, to.lng) - pad, Math.max(from.lat, to.lat) + pad, Math.max(from.lng, to.lng) + pad, Math.min(from.lat, to.lat) - pad].join(','),
    bounded: 1, limit: 40, dedupe: 0,
  });
  await new Promise((ok) => setTimeout(ok, 1100)); // 搜尋服務每秒限一次
  const same = results.filter((r) => r.name?.includes(name) && !['proposed', 'construction', 'bus_stop'].includes(r.type));
  const road = same.filter((r) => r.category === 'highway');
  // 是路就沿路取點；是地名就取最有名的那一個
  return (road.length ? road : same.slice(0, 1)).map((r) => [Number(r.lat), Number(r.lon)]);
}

// ── Google 地圖分享連結 ───────────────────────────
const LINK = /https:\/\/(?:maps\.app\.goo\.gl\/[\w-]+|(?:www\.|maps\.)?google\.com(?:\.tw)?\/(?:maps)?[^\s]*)/;
export const googleLink = (text) => text.match(LINK)?.[0] ?? null;

const PICKED = 'Google 地圖選的地點';
const latLng = (text) => {
  const m = text?.trim().match(/^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/);
  return m && { lat: Number(m[1]), lng: Number(m[2]) };
};
// 座標有兩種寫法：!3d緯!4d經，或 !1d經!2d緯
const coordsIn = (data) =>
  [...data.matchAll(/!3d(-?[\d.]+)!4d(-?[\d.]+)|!1d(-?[\d.]+)!2d(-?[\d.]+)/g)].map((m) =>
    m[1] ? { lat: Number(m[1]), lng: Number(m[2]) } : { lat: Number(m[4]), lng: Number(m[3]) });

/** 路線資料裡每個地點各一組：!1m<數量> 後面跟著那麼多個欄位 */
function waypointGroups(data) {
  const body = data.match(/!4m\d+!4m\d+(!1m.*)/)?.[1];
  const fields = body?.split('!').slice(1) ?? [];
  const groups = [];
  for (let i = 0; i < fields.length; ) {
    const size = fields[i].match(/^1m(\d+)$/);
    if (!size) break;
    groups.push(fields.slice(i + 1, i + 1 + Number(size[1])).map((f) => `!${f}`).join(''));
    i += 1 + Number(size[1]);
  }
  return groups;
}

/**
 * 完整網址 → { name, lat, lng, stops }；只有名稱沒有座標時回傳 { query }；看不懂回傳 null。
 * 連結裡只有起點、停靠點和目的地，沒有寫 Google 走哪條路。
 */
export function parseGoogleUrl(link) {
  let url;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const result = (name, at, stops = []) => {
    const typed = latLng(name);
    const point = typed ?? at;
    if (point) return { name: typed || !name ? PICKED : name, ...point, stops };
    return name ? { query: name } : null;
  };

  const parts = url.pathname.split('/').map((s) => {
    try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; }
  });
  const kind = parts[1] === 'maps' ? parts[2] : undefined;
  const data = parts.find((s) => s.startsWith('data=')) ?? '';
  // 地點寫在最前面；從 @地圖位置 或 am=t 這類設定開始就不是了
  const rest = parts.slice(3);
  const end = rest.findIndex((s) => s.startsWith('@') || /^\w+=/.test(s));
  const names = end < 0 ? rest : rest.slice(0, end);

  if (kind === 'dir' && names.some(Boolean)) {
    while (names.length > 2 && !names.at(-1)) names.pop(); // 網址結尾的斜線
    const groups = waypointGroups(data);
    const places = names.map((name, i) => {
      const dragged = /!3m\d+!1m2!1d-?[\d.]+!2d-?[\d.]+/g; // 用手拖過的路線會多出這種點
      const group = groups[i] ?? '';
      return {
        name,
        at: latLng(name) ?? coordsIn(group.replace(dragged, ''))[0],
        after: coordsIn((group.match(dragged) ?? []).join('')),
      };
    });
    const dest = places.pop();
    const stops = places.flatMap((p, i) => [...(i > 0 && p.at ? [p.at] : []), ...p.after]);
    return result(dest.name, dest.at, stops);
  }
  if (kind === 'place' || kind === 'search') return result(names[0], kind === 'place' ? coordsIn(data).at(-1) : null);
  const params = url.searchParams;
  return result(params.get('destination') ?? params.get('daddr') ?? params.get('query') ?? params.get('q'));
}

export async function openGoogleLink(link) {
  let url = link;
  if (link.startsWith('https://maps.app.goo.gl/')) {
    const res = await fetch(`/api/link?u=${encodeURIComponent(link)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    ({ url } = await res.json());
  }
  return parseGoogleUrl(url);
}

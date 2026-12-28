// 指定途經：把「台17線、西部濱海公路」這種 Google 寫法，換成路線一定要經過的幾個點。
import { distance } from './geo.js';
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
const LINK = /https:\/\/(?:maps\.app\.goo\.gl\/[\w-]+|(?:www\.)?google\.com(?:\.tw)?\/maps[^\s]*)/;
export const googleLink = (text) => text.match(LINK)?.[0] ?? null;

/**
 * 完整網址 → { name, lat, lng, stops }，讀不出來回傳 null。
 * 連結裡只有起點、停靠點和目的地，沒有寫 Google 走哪條路。
 */
export function parseGoogleUrl(link) {
  let url;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const parts = url.pathname.split('/').map((s) => {
    try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; }
  });
  const kind = parts[2];
  if (kind !== 'dir' && kind !== 'place') return null;
  const data = parts.find((s) => s.startsWith('data=')) ?? '';
  const names = parts.slice(3).filter((s) => s && !s.startsWith('data=') && !s.startsWith('@'));
  const coords = [...data.matchAll(/!3d(-?[\d.]+)!4d(-?[\d.]+)|!1d(-?[\d.]+)!2d(-?[\d.]+)/g)].map((m) =>
    m[1] ? { lat: Number(m[1]), lng: Number(m[2]) } : { lat: Number(m[4]), lng: Number(m[3]) });
  // 起點如果是「我的位置」或直接寫座標，資料裡就沒有它；否則第一組是起點
  const startsHere = /^data=!4m\d+!4m\d+(?:!1m0|!1m\d+!4e1)/.test(data);
  if (kind === 'dir' && !startsHere) coords.shift();
  const typed = names.at(-1)?.match(/^(-?\d+\.\d+),\s*(-?\d+\.\d+)$/);
  const dest = coords.pop() ?? (typed && { lat: Number(typed[1]), lng: Number(typed[2]) });
  if (!dest) return null;
  return { name: typed || !names.length ? 'Google 地圖選的地點' : names.at(-1), ...dest, stops: kind === 'dir' ? coords : [] };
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

// 路線規劃與逐步導航。路線：Valhalla（FOSSGIS），地點搜尋：OpenStreetMap 資料。
import { distance } from './geo.js';

const API = 'https://valhalla1.openstreetmap.de';
// 機車不能走國道、快速公路與高架。路線服務不完全懂台灣的規定，拿到路線後要自己逐段檢查。
const BANNED = /國道|高速公路|中山高|快速(公路|道路)|高架|環快|環東大道|中投公路|交流道/;
export const isBanned = (names = []) => names.some((n) => BANNED.test(n));
// 快速公路的主線（禁行）和旁邊的平面側車道（可以騎）編號相同，只看編號分不出來
const EXPRESS_REF = /^(台|臺)?(2己|61|62|63|64|65|66|68|72|74|76|78|82|84|86|88)[甲乙丙]?線?$/;
export const isUnsure = (names = []) => names.some((n) => EXPRESS_REF.test(n));

// ── 路線 ──────────────────────────────────────────
export function decodeShape(str) {
  const out = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  const read = () => {
    let shift = 0;
    let value = 0;
    let byte;
    do {
      byte = str.charCodeAt(i++) - 63;
      value |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (i < str.length) {
    lat += read();
    lng += read();
    out.push([lat / 1e6, lng / 1e6]);
  }
  return out;
}

// Valhalla 的動作代碼 → 圖示與說法。沒列出的（直行、路名改變）不用提醒
const MOVES = {
  4: ['arrive', '抵達目的地'], 5: ['arrive', '抵達目的地，在右側'], 6: ['arrive', '抵達目的地，在左側'],
  9: ['slight-right', '稍微向右轉'], 10: ['right', '右轉'], 11: ['sharp-right', '向右急轉'],
  12: ['uturn-right', '迴轉'], 13: ['uturn-left', '迴轉'],
  14: ['sharp-left', '向左急轉'], 15: ['left', '左轉'], 16: ['slight-left', '稍微向左轉'],
  18: ['slight-right', '從右側上匝道'], 19: ['slight-left', '從左側上匝道'],
  20: ['slight-right', '從右側出口離開'], 21: ['slight-left', '從左側出口離開'],
  23: ['slight-right', '靠右行駛'], 24: ['slight-left', '靠左行駛'],
  26: ['roundabout', '進入圓環'], 28: ['straight', '搭乘渡輪'],
  37: ['slight-right', '向右匯入車道'], 38: ['slight-left', '向左匯入車道'],
};

/** 有正式路名就用路名；只有編號時補成「台1線」「縣道 107」 */
export function streetName(names = []) {
  // 能走到這裡的都是平面道路。直接唸「台61線」會讓人騎上主線
  const express = names.find((n) => EXPRESS_REF.test(n));
  const road = names.find((n) => !/^(台|臺)?\d+[甲乙丙丁]?線?$/.test(n));
  if (express && !road) return `${/^\d/.test(express) ? `台${express}線` : express}側車道`;
  const named = road ?? names.find((n) => !/^\d+[甲乙丙丁]?$/.test(n));
  if (named || !names.length) return named;
  return names[0].length >= 3 && /^\d{3}/.test(names[0]) ? `縣道 ${names[0]}` : `台${names[0]}線`;
}

/** 這條路線主要走哪幾條省道，長的在前 */
function mainRoads(maneuvers) {
  const km = {};
  let total = 0;
  for (const m of maneuvers) {
    total += m.length ?? 0;
    const ref = m.street_names?.map((n) => n.match(/^(?:台|臺)?(\d{1,2}[甲乙丙丁]?)線?$/)?.[1]).find(Boolean);
    if (ref) km[ref] = (km[ref] ?? 0) + m.length;
  }
  return Object.entries(km).filter(([, d]) => d > total * 0.1).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([ref]) => (EXPRESS_REF.test(ref) ? `台${ref}側車道` : `台${ref}線`));
}

export function buildRoute(trip) {
  const leg = trip.legs[0];
  const points = decodeShape(leg.shape);
  const cum = [0]; // 每個點離起點多遠
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + distance(...points[i - 1], ...points[i]));

  const steps = [];
  const times = []; // [離起點距離, 已花秒數]
  let secs = 0;
  for (const m of leg.maneuvers) {
    const at = cum[m.begin_shape_index];
    times.push([at, secs]);
    secs += m.time;
    const move = MOVES[m.type];
    if (!move) continue;
    const street = streetName(m.street_names ?? m.begin_street_names);
    let text = move[1];
    if (m.type === 26 && m.roundabout_exit_count) text += `，從第 ${m.roundabout_exit_count} 個出口離開`;
    else if (street && m.type >= 9) text += `進入${street}`;
    steps.push({ at, icon: move[0], text });
  }
  const length = cum.at(-1);
  times.push([length, secs]);
  if (steps.at(-1)?.icon !== 'arrive') steps.push({ at: length, icon: 'arrive', text: '抵達目的地' });
  return { points, cum, steps, times, length, secs, roads: mainRoads(leg.maneuvers) };
}

// 免費服務限制每秒一次，所有請求排隊送
let lastCall = 0;
async function call(path, body) {
  const wait = lastCall + 1050 - Date.now();
  lastCall = Date.now() + Math.max(0, wait);
  if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
  // 內容用純文字格式送，瀏覽器就不必先多問一次能不能送
  const res = await fetch(`${API}/${path}`, {
    method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 400) throw new Error('no_route');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** 找出禁行路段，回傳 [[起點索引, 終點索引], …]；空的代表整條都能騎 */
async function bannedParts(trip, points) {
  const out = [];
  for (const m of trip.legs[0].maneuvers) {
    const [i, j] = [m.begin_shape_index, m.end_shape_index];
    if (m.highway || isBanned(m.street_names)) out.push([i, j]);
    // 只有編號：查這一段每一小截的道路等級，主線是 trunk，側車道是 primary 以下
    else if (isUnsure(m.street_names)) {
      for (const [a, b] of await mainLineParts(points.slice(i, j + 1))) out.push([i + a, i + b]);
    }
  }
  return out;
}

async function mainLineParts(shape) {
  const out = [];
  // 每次最多查約 100 公里
  let from = 0;
  while (from < shape.length - 1) {
    let to = from + 1;
    for (let d = 0; to < shape.length - 1 && d < 100_000 && to - from < 1500; to++) d += distance(...shape[to], ...shape[to + 1]);
    const base = from;
    const part = shape.slice(from, to + 1);
    from = to;
    const { edges = [] } = await call('trace_attributes', {
      shape: part.map(([lat, lon]) => ({ lat, lon })), costing: 'motorcycle', shape_match: 'walk_or_snap',
      filters: { action: 'include', attributes: ['edge.names', 'edge.road_class', 'edge.begin_shape_index', 'edge.end_shape_index'] },
    });
    for (const e of edges) {
      const express = e.road_class === 'motorway' || (e.road_class === 'trunk' && isUnsure(e.names));
      if (express || isBanned(e.names)) out.push([base + e.begin_shape_index, base + e.end_shape_index]);
    }
  }
  return out;
}

const MAX_EXCLUDE = 50; // 服務上限
/** 在禁行路段上每隔一段取一點，請服務別走那裡 */
function excludePoints(points, parts) {
  const pts = [];
  for (const [from, to] of parts) {
    let since = Infinity;
    for (let i = from + 1; i <= to; i++) {
      since += distance(...points[i - 1], ...points[i]);
      if (since < 1500) continue;
      since = 0;
      pts.push({ lat: (points[i - 1][0] + points[i][0]) / 2, lon: (points[i - 1][1] + points[i][1]) / 2 });
    }
  }
  return pts;
}

/** 快路線裡能騎的長路段，各取中間一點當必經點，讓新路線留在同一條走廊 */
function keepPoints(points, parts) {
  const gaps = [];
  let from = 0;
  for (const [a, b] of [...parts, [points.length - 1, 0]]) {
    let length = 0;
    for (let i = from + 1; i <= a; i++) length += distance(...points[i - 1], ...points[i]);
    if (length > 6000) gaps.push({ from, to: a, length });
    from = Math.max(from, b);
  }
  return gaps
    .sort((x, y) => y.length - x.length).slice(0, 4).sort((x, y) => x.from - y.from)
    .map((g) => {
      let d = 0;
      let i = g.from + 1;
      for (; i < g.to && d < g.length / 2; i++) d += distance(...points[i - 1], ...points[i]);
      return { lat: points[i][0], lon: points[i][1], type: 'through' };
    });
}
const thin = (pts, max) => (pts.length <= max ? pts : Array.from({ length: max }, (_, i) => pts[Math.floor((i * pts.length) / max)]));

const MAX_VIAS = 8; // 服務上限是連起訖共 10 個點

/** 回傳 1～3 條機車能走的路線，最快的排第一。vias 是一定要依序經過的點，有給就只回傳一條 */
export async function planRoutes(from, to, { rounds = 4, vias = [] } = {}) {
  const start = { lat: from.lat, lon: from.lng };
  // 騎行中重新規劃：告訴它目前方向，避免叫人原地迴轉
  if (from.spd > 10 && from.hdg !== null) Object.assign(start, { heading: Math.round(from.hdg) % 360, heading_tolerance: 60 });
  const legal = new Map(); // 路線形狀 → 路線
  let exclude = [];
  const fixed = thin(vias, MAX_VIAS).map((v) => ({ lat: v.lat, lon: v.lng, type: 'through', radius: 100 }));
  let keep = fixed;
  for (let round = 0; round < rounds; round++) {
    const data = await call('route', {
      locations: [start, ...keep, { lat: to.lat, lon: to.lng }],
      costing: 'motorcycle', costing_options: { motorcycle: { use_highways: 0, use_trails: 0 } },
      ...(!keep.length && { alternates: 2 }), units: 'kilometers', language: 'en-US',
      ...(exclude.length && { exclude_locations: exclude }),
    }).catch((e) => {
      if (legal.size) return null; // 已經有能走的路線，後面失敗就算了
      throw e;
    });
    if (!data) break;
    const trips = [data.trip, ...(data.alternates ?? []).map((a) => a.trip)].sort((a, b) => a.summary.time - b.summary.time);
    let blocked = null;
    for (const trip of trips) {
      const points = decodeShape(trip.legs[0].shape);
      const parts = await bannedParts(trip, points);
      if (!parts.length) legal.set(trip.legs[0].shape, trip);
      else blocked ??= { trip, points, parts };
    }
    const best = Math.min(...[...legal.values()].map((t) => t.summary.time));
    // 最快的那條有禁行路段：保留能騎的部分，只繞開那幾段再問一次
    if (!blocked || blocked.trip.summary.time > best * 0.97) break;
    exclude = thin([...exclude, ...excludePoints(blocked.points, blocked.parts)], MAX_EXCLUDE);
    if (!fixed.length) keep = keepPoints(blocked.points, blocked.parts);
  }
  if (!legal.size) throw new Error('no_legal_route');
  const sorted = [...legal.values()].sort((a, b) => a.summary.time - b.summary.time);
  // 比最快的慢超過四分之一就不值得列出來
  return sorted.filter((t) => t.summary.time <= sorted[0].summary.time * 1.25).slice(0, 3).map(buildRoute);
}

/** 第一個和最後一個途經點如果害人多繞超過 6 分鐘就拿掉，讓路線從順路的地方上、下那條路 */
export async function dropDetours(from, vias, to) {
  if (vias.length < 4) return vias;
  const wasteful = async (a, b, c) => {
    const at = [a, b, c].map((p) => ({ lat: p.lat, lon: p.lng, radius: 100 }));
    const { sources_to_targets: t } = await call('sources_to_targets', {
      sources: at.slice(0, 2), targets: at.slice(1), costing: 'motorcycle', costing_options: { motorcycle: { use_highways: 0, use_trails: 0 } },
    });
    return t[0][0].time + t[1][1].time - t[0][1].time > 360;
  };
  const skip = () => false; // 查不到就照原本的走
  const first = await wasteful(from, vias[0], vias[1]).catch(skip);
  const last = await wasteful(vias.at(-2), vias.at(-1), to).catch(skip);
  return vias.slice(first ? 1 : 0, last ? -1 : undefined);
}

/** 從某個進度、某個位置看，還沒經過的途經點 */
export function viasAhead(route, vias, pos, from, to) {
  const { points, cum } = route;
  const left = distance(from.lat, from.lng, to.lat, to.lng);
  return vias.filter((v) => {
    let best = Infinity;
    let at = 0;
    points.forEach((p, i) => {
      const d = distance(...p, v.lat, v.lng);
      if (d < best) [best, at] = [d, cum[i]];
    });
    // 已經比途經點更靠近目的地，就別叫人回頭
    return at > pos && distance(v.lat, v.lng, to.lat, to.lng) < left;
  });
}

// ── 逐步導航 ──────────────────────────────────────
const OFF_ROUTE_M = 50;
const OFF_ROUTE_MS = 4_000;

/** 點到線段的最近位置（小範圍用平面近似） */
function project(lat, lng, a, b) {
  const k = Math.cos((lat * Math.PI) / 180);
  const M = 111_195;
  const [ax, ay] = [(a[1] - lng) * k * M, (a[0] - lat) * M];
  const [dx, dy] = [(b[1] - a[1]) * k * M, (b[0] - a[0]) * M];
  const len2 = dx * dx + dy * dy;
  const u = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return { off: Math.hypot(ax + u * dx, ay + u * dy), u };
}

export const speakDistance = (m) =>
  m >= 1000 ? `${(m / 1000).toFixed(1).replace('.0', '')} 公里` : `${Math.max(50, Math.round(m / 50) * 50)} 公尺`;

// 用實際車速修正剩餘時間
const PACE_STEP_M = 100; // 每前進這麼多比較一次
const PACE_BREAK_S = 120; // 比預期多花這麼久＝停下來休息，不算進車速
const PACE_MEMORY_S = 3600; // 大約只看最近一小時
export const newPace = () => ({ actual: 600, planned: 600, learned: 0 });

export class Navigator {
  /** pace：重新規劃時傳入上一段的，已經學到的車速才不會歸零 */
  constructor(route, pace = newPace()) {
    this.route = route;
    this.pace = pace;
    this.mark = null; // 上次比較車速的 { pos, t }
    this.pos = 0; // 沿路線走了多遠
    this.stage = 0; // 目前這個路口已播報到第幾階段
    this.step = 0;
    this.offSince = null;
  }

  #snap(lat, lng) {
    const { points, cum } = this.route;
    const search = (from, to) => {
      let best = { off: Infinity, pos: this.pos };
      for (let i = 1; i < points.length; i++) {
        if (cum[i] < from) continue;
        if (cum[i - 1] > to) break;
        const p = project(lat, lng, points[i - 1], points[i]);
        if (p.off < best.off) best = { off: p.off, pos: cum[i - 1] + p.u * (cum[i] - cum[i - 1]) };
      }
      return best;
    };
    // 先找目前進度附近，避免路線重疊或交叉時跳到別段；真的找不到才看整條
    const near = search(this.pos - 50, this.pos + 400);
    if (near.off <= OFF_ROUTE_M) return near;
    const any = search(0, Infinity);
    return any.off <= 25 ? any : near;
  }

  update({ lat, lng, spd, acc = 0, t }) {
    const { route } = this;
    const say = [];
    const { off, pos } = this.#snap(lat, lng);
    if (off > Math.max(OFF_ROUTE_M, acc * 1.5)) {
      this.offSince ??= t;
      this.mark = null;
    } else {
      this.offSince = null;
      this.pos = pos;
      this.#learnPace(t);
    }

    const next = route.steps.findIndex((s) => s.at > this.pos + 5);
    const index = next < 0 ? route.steps.length - 1 : next;
    if (index !== this.step) {
      this.step = index;
      this.stage = 0;
    }
    const step = route.steps[index];
    const dist = Math.max(0, step.at - this.pos);
    const left = route.length - this.pos;
    const arrived = left < 40 && off < 80;
    const offRoute = this.offSince !== null && t - this.offSince >= OFF_ROUTE_MS;

    if (arrived) say.push(route.steps.at(-1).text);
    else if (this.offSince === null) {
      const soon = spd >= 60 ? 500 : 250;
      const now = Math.max(35, (spd / 3.6) * 4); // 約 4 秒前
      const after = route.steps[index + 1];
      const then = after && after.icon !== 'arrive' && after.at - step.at < 80 ? `，接著${after.text}` : '';
      if (dist <= now && this.stage < 3) {
        this.stage = 3;
        if (step.icon !== 'arrive') say.push(step.text + then);
      } else if (dist <= soon && this.stage < 2) {
        this.stage = 2;
        if (dist > now * 1.4) say.push(`前方 ${speakDistance(dist)}，${step.text}${then}`);
      } else if (this.stage < 1) {
        this.stage = 1;
        if (dist > 1500) say.push(`沿目前道路直行 ${speakDistance(dist)}`);
      }
    }
    return { step, dist, left, secs: this.#secsLeft(), arrived, offRoute, say };
  }

  #learnPace(t) {
    const { mark, pace } = this;
    if (!mark || this.pos < mark.pos - 50) return void (this.mark = { pos: this.pos, t });
    const moved = this.pos - mark.pos;
    if (moved < PACE_STEP_M) return;
    this.mark = { pos: this.pos, t };
    const actual = (t - mark.t) / 1000;
    const planned = this.#plannedAt(this.pos) - this.#plannedAt(mark.pos);
    // 休息過、或定位突然跳很遠，這一段不準
    if (actual > planned + PACE_BREAK_S || moved / actual > 45) return;
    const keep = Math.exp(-planned / PACE_MEMORY_S);
    pace.actual = pace.actual * keep + actual;
    pace.planned = pace.planned * keep + planned;
    pace.learned += planned;
  }

  /** 照路線服務的估計，騎到 pos 要花幾秒 */
  #plannedAt(pos) {
    const { times, secs } = this.route;
    const i = times.findIndex(([d]) => d > pos);
    if (i <= 0) return i === 0 ? 0 : secs;
    const [[d0, t0], [d1, t1]] = [times[i - 1], times[i]];
    return t0 + ((pos - d0) / (d1 - d0)) * (t1 - t0);
  }

  /** 剩餘秒數；路還很長又還沒騎出車速時回傳 null */
  #secsLeft() {
    const left = this.route.secs - this.#plannedAt(this.pos);
    if (left > 1800 && this.pace.learned < 300) return null;
    return (left * this.pace.actual) / this.pace.planned;
  }
}

export const formatDuration = (secs) => {
  const min = Math.max(1, Math.round(secs / 60));
  return min < 60 ? `${min} 分` : `${Math.floor(min / 60)} 小時 ${min % 60} 分`;
};

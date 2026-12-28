// 路線規劃與逐步導航。路線：Valhalla（FOSSGIS），地點搜尋：OpenStreetMap 資料。
import { distance } from './geo.js';

const ROUTE_URL = 'https://valhalla1.openstreetmap.de/route';
// 機車不能走國道、快速公路與高架。路線服務不完全懂台灣的規定，拿到路線後要自己逐段檢查。
const BANNED =
  /國道|高速公路|中山高|快速|高架|環快|環東大道|中投公路|交流道|^(台|臺)?(2己|61|62|63|64|65|66|68|72|74|76|78|82|84|86|88)[甲乙丙]?線?$/;
export const isBanned = (names = []) => names.some((n) => BANNED.test(n));
const SCOOTER_MAX_M = 180_000; // 路線服務的機車模式最遠 200 公里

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
  const named = names.find((n) => !/^\d+[甲乙丙丁]?$/.test(n));
  if (named || !names.length) return named;
  return names[0].length >= 3 && /^\d{3}/.test(names[0]) ? `縣道 ${names[0]}` : `台${names[0]}線`;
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
  return { points, cum, steps, times, length, secs };
}

const bannedParts = (trip) => trip.legs[0].maneuvers.filter((m) => m.highway || isBanned(m.street_names));

async function request(start, to, alternates, exclude) {
  const far = distance(start.lat, start.lon, to.lat, to.lng) > SCOOTER_MAX_M;
  const costing = far ? 'motorcycle' : 'motor_scooter';
  const options = costing === 'motor_scooter' ? { top_speed: 70, use_primary: 0.8 } : { use_highways: 0, use_trails: 0 };
  const query = {
    locations: [start, { lat: to.lat, lon: to.lng }],
    costing, costing_options: { [costing]: options }, alternates, units: 'kilometers', language: 'en-US',
    ...(exclude.length && { exclude_locations: exclude }),
  };
  const res = await fetch(`${ROUTE_URL}?json=${encodeURIComponent(JSON.stringify(query))}`, {
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 400) throw new Error('no_route');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return [data.trip, ...(data.alternates ?? []).map((a) => a.trip)];
}

/** 回傳 1～3 條路線，都不含機車禁行的國道／快速道路 */
export async function planRoutes(from, to, { alternates = 2 } = {}) {
  const start = { lat: from.lat, lon: from.lng };
  // 騎行中重新規劃：告訴它目前方向，避免叫人原地迴轉
  if (from.spd > 10 && from.hdg !== null) Object.assign(start, { heading: Math.round(from.hdg) % 360, heading_tolerance: 60 });
  const exclude = [];
  for (let round = 0; round < 5; round++) {
    if (round) await new Promise((ok) => setTimeout(ok, 1100)); // 免費服務限制每秒一次
    const trips = await request(start, to, alternates, exclude);
    const legal = trips.filter((t) => !bannedParts(t).length);
    if (legal.length) return legal.map(buildRoute);
    // 每條都經過禁行路段：把那些路段封起來，再問一次
    for (const m of bannedParts(trips[0])) {
      const shape = decodeShape(trips[0].legs[0].shape).slice(m.begin_shape_index, m.end_shape_index + 1);
      for (const f of [0.25, 0.5, 0.75]) {
        const i = Math.min(shape.length - 2, Math.floor((shape.length - 1) * f));
        const [a, b] = [shape[i], shape[i + 1]];
        exclude.push({ lat: (a[0] + b[0]) / 2, lon: (a[1] + b[1]) / 2 });
      }
    }
    exclude.splice(0, exclude.length - 45); // 服務上限 50 個
  }
  throw new Error('no_legal_route');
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

export class Navigator {
  constructor(route) {
    this.route = route;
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
    } else {
      this.offSince = null;
      this.pos = pos;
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

  #secsLeft() {
    const { times, secs } = this.route;
    const i = times.findIndex(([d]) => d > this.pos);
    if (i <= 0) return i === 0 ? secs : 0;
    const [[d0, t0], [d1, t1]] = [times[i - 1], times[i]];
    return secs - (t0 + ((this.pos - d0) / (d1 - d0)) * (t1 - t0));
  }
}

export const formatDuration = (secs) => {
  const min = Math.max(1, Math.round(secs / 60));
  return min < 60 ? `${min} 分` : `${Math.floor(min / 60)} 小時 ${min % 60} 分`;
};

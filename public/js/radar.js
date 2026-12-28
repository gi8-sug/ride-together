// 測速提醒的判斷邏輯。純計算、不碰畫面，所以可以直接用模擬路線測試。
import { angleDiff, bearing, distance } from './geo.js';

const CELL = 0.02; // 約 2 公里一格
const REPEAT_MS = 120_000; // 同一支兩分鐘內不重複播報
const OVER_REPEAT_MS = 8_000;
const MIN_SPEED = 10; // 低於這個速度，GPS 方向不可靠
export const CAMERA_LABELS = ['固定測速', '闖紅燈照相', '科技執法', '區間測速起點'];

const cellKey = (lat, lng) => `${Math.floor(lat / CELL)},${Math.floor(lng / CELL)}`;

const ALERT_M = 500;
const SAME_SPOT_M = 60;
const ASIDE_M = 150; // 偏離行進方向這麼多的，是旁邊另一條路上的

/** 唸出來的提醒：多遠、什麼設備、速限多少 */
export const cameraSpeech = ({ camera, types, dist }) =>
  `前方 ${Math.max(50, Math.round(dist / 50) * 50)} 公尺，${types.map((t) => CAMERA_LABELS[t]).join('和')}，`
  + (camera.limit ? `速限 ${camera.limit}` : '速限請看路標');

export class Radar {
  constructor({ points = [], sections = [] } = {}) {
    this.sections = sections;
    this.cameras = [
      ...points.map(([lat, lng, limit, brg, type, desc]) => ({ lat, lng, limit, brg, type, desc })),
      ...sections.map((s) => ({
        lat: s.start[0], lng: s.start[1], limit: s.limit, brg: s.start[2], type: 3, desc: s.name,
      })),
    ];
    this.grid = new Map();
    for (const c of this.cameras) {
      const k = cellKey(c.lat, c.lng);
      this.grid.get(k)?.push(c) ?? this.grid.set(k, [c]);
    }
    // 同一支桿子常被登記兩次（測速＋闖紅燈），其中一筆沒寫速限：先補上
    for (const c of this.cameras) {
      if (c.limit) continue;
      for (const o of this.#nearby(c.lat, c.lng)) {
        const sameWay = c.brg < 0 || o.brg < 0 || angleDiff(c.brg, o.brg) <= 50;
        if (o.limit && sameWay && distance(c.lat, c.lng, o.lat, o.lng) < SAME_SPOT_M) {
          c.limit = o.limit;
          break;
        }
      }
    }
    this.active = null;
    this.announced = [];
    this.section = null;
    this.lastOver = -Infinity;
    this.prev = null;
  }

  *#nearby(lat, lng) {
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        yield* this.grid.get(cellKey(lat + i * CELL, lng + j * CELL)) ?? [];
      }
    }
  }

  /**
   * fix: { lat, lng, spd 公里/時, hdg 度|null, t 毫秒 }
   * opts: { tolerance 超過幾公里才提醒 }
   */
  update(fix, { tolerance = 0 } = {}) {
    const events = [];
    const camera = this.#updateCamera(fix, events);
    const section = this.#updateSection(fix, events);

    const limits = [camera?.limit, section?.limit].filter((v) => v > 0);
    const limit = limits.length ? Math.min(...limits) : 0;
    const over = limit > 0 && fix.spd > limit + tolerance;
    const avgOver = !!section && section.avg > section.limit + tolerance;
    if ((over || avgOver) && fix.t - this.lastOver >= OVER_REPEAT_MS) {
      this.lastOver = fix.t;
      events.push({ type: 'over', limit, average: !over });
    }
    this.prev = fix;
    return { camera, section, limit, over: over || avgOver, events };
  }

  #updateCamera({ lat, lng, spd, hdg, t }, events) {
    const moving = spd >= MIN_SPEED && hdg !== null;

    if (!moving) {
      // 停紅燈：維持目前的提醒，但不新增
      if (!this.active) return null;
      const d = distance(lat, lng, this.active.lat, this.active.lng);
      return d <= ALERT_M + 50 ? { ...this.active, dist: d } : null;
    }

    const ahead = [];
    for (const c of this.#nearby(lat, lng)) {
      const d = distance(lat, lng, c.lat, c.lng);
      if (d > ALERT_M) continue;
      if (c.brg >= 0 && angleDiff(c.brg, hdg) > 50) continue; // 拍對向的
      const off = angleDiff(bearing(lat, lng, c.lat, c.lng), hdg);
      const aside = d * Math.sin((off * Math.PI) / 180);
      if ((off <= 30 && aside <= ASIDE_M) || (d < 80 && off <= 60)) ahead.push({ c, d });
    }
    if (!ahead.length) {
      this.active = null;
      return null;
    }
    ahead.sort((a, b) => a.d - b.d);
    // 每支進入範圍就播報，不等過了前一支；畫面顯示最近的
    this.announced = this.announced.filter((a) => t - a.t < REPEAT_MS);
    for (const { c, d } of ahead) {
      const said = this.announced.find((a) => distance(a.lat, a.lng, c.lat, c.lng) < SAME_SPOT_M);
      if (said) said.t = t;
      else {
        this.announced.push({ lat: c.lat, lng: c.lng, t });
        events.push({ type: 'camera', camera: c, types: this.#typesAt(c, hdg), dist: d });
      }
    }
    const { c, d } = ahead[0];
    this.active = { ...c, types: this.#typesAt(c, hdg) };
    return { ...this.active, dist: d };
  }

  /** 同一個地點常同時有測速、闖紅燈或科技執法 */
  #typesAt(c, hdg) {
    const types = new Set([c.type]);
    for (const o of this.#nearby(c.lat, c.lng)) {
      if (distance(c.lat, c.lng, o.lat, o.lng) < SAME_SPOT_M && (o.brg < 0 || angleDiff(o.brg, hdg) <= 50)) types.add(o.type);
    }
    return [...types];
  }

  #updateSection({ lat, lng, spd, hdg, t }, events) {
    const s = this.section;
    if (!s) {
      if (spd < MIN_SPEED || hdg === null) return null;
      const def = this.sections.find(
        (x) => distance(lat, lng, x.start[0], x.start[1]) < 60 && angleDiff(x.start[2], hdg) <= 60,
      );
      if (!def || (this.lastSection?.def === def && t - this.lastSection.t < REPEAT_MS)) return null;
      const chord = distance(def.start[0], def.start[1], def.end[0], def.end[1]);
      this.section = { def, chord, t0: t, travelled: 0 };
      events.push({ type: 'section-start', name: def.name, limit: def.limit });
      return { name: def.name, limit: def.limit, avg: 0, left: chord };
    }

    if (this.prev) s.travelled += distance(this.prev.lat, this.prev.lng, lat, lng);
    const secs = (t - s.t0) / 1000;
    const avg = secs >= 5 ? (s.travelled / secs) * 3.6 : 0;
    const left = distance(lat, lng, s.def.end[0], s.def.end[1]);
    const finished = left < 60;
    // 中途下交流道或迴轉：放棄計算
    const abandoned = left > s.chord * 1.5 + 1000 || s.travelled > s.chord * 4 + 2000 || secs > 2400;
    if (finished || abandoned) {
      this.lastSection = { def: s.def, t };
      this.section = null;
      if (finished) events.push({ type: 'section-end', avg, limit: s.def.limit });
      return null;
    }
    return { name: s.def.name, limit: s.def.limit, avg, left };
  }
}

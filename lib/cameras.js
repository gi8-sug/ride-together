// 測速照相資料：啟動時用內附的檔案，之後每天在背景更新。
import { readFile } from 'node:fs/promises';

export const SOURCE_URL =
  'https://raw.githubusercontent.com/gde-pass/tw-speed-trap/main/data/cameras.geojson';
export const DATA_FILE = new URL('../data/cameras.json', import.meta.url);
const TYPES = ['fixed', 'red_light', 'tech'];
const round = (n) => Math.round(n * 1e5) / 1e5;

/** GeoJSON → 精簡格式。points: [緯度, 經度, 速限|0, 方向|-1, 類型索引, 地點] */
export function convert(geojson) {
  const points = [];
  const sections = new Map();
  let updated = '';
  for (const f of geojson.features) {
    const p = f.properties;
    const [lng, lat] = f.geometry.coordinates;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (p.last_seen > updated) updated = p.last_seen;
    const limit = Number.isFinite(p.speed_limit) ? p.speed_limit : 0;
    const bearing = Number.isFinite(p.bearing) ? Math.round(p.bearing) : -1;
    if (p.type === 'section') {
      const s = sections.get(p.section_id) ?? { name: String(p.description), limit };
      s[p.section_role] = [round(lat), round(lng), bearing];
      sections.set(p.section_id, s);
    } else if (TYPES.includes(p.type)) {
      points.push([round(lat), round(lng), limit, bearing, TYPES.indexOf(p.type), String(p.description)]);
    }
  }
  return { updated, points, sections: [...sections.values()].filter((s) => s.start && s.end && s.limit) };
}

export async function download(url = SOURCE_URL) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = convert(await res.json());
  // 防呆：來源壞掉或格式改變時，不要用殘缺資料蓋掉好的
  if (data.points.length < 1500 || data.sections.length < 30) {
    throw new Error(`資料筆數異常 (${data.points.length}/${data.sections.length})`);
  }
  return data;
}

export const loadBundled = async () => JSON.parse(await readFile(DATA_FILE, 'utf8'));

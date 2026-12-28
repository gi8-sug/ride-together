// 產生主要省道的位置表 public/roads.json，讓「途經 台17線」找得到路。
// 做法：請路線服務沿著省道上的城鎮規劃，只留下編號符合的路段，每隔約 2.5 公里取一點。
// 用法： node scripts/build-roads.mjs（約 10 分鐘；中斷後再跑會接著做，要全部重做就先刪掉 public/roads.json）
import { readFile, writeFile } from 'node:fs/promises';
import { distance } from '../public/js/geo.js';
import { decodeShape, isBanned } from '../public/js/nav.js';

const T = {
  台北: [25.046, 121.517], 三重: [25.062, 121.487], 新莊: [25.036, 121.45], 板橋: [25.013, 121.462], 桃園: [24.993, 121.301], 中壢: [24.957, 121.225],
  楊梅: [24.908, 121.146], 湖口: [24.903, 121.044], 竹北: [24.839, 121.009], 新竹: [24.8, 120.97], 竹南: [24.686, 120.878],
  頭份: [24.688, 120.91], 苗栗: [24.565, 120.82], 三義: [24.41, 120.765], 後龍: [24.615, 120.787], 通霄: [24.4895, 120.678],
  苑裡: [24.443, 120.652], 大甲: [24.348, 120.6235], 清水: [24.2688, 120.5768], 梧棲: [24.255, 120.53], 沙鹿: [24.233, 120.566],
  彰化: [24.08, 120.54], 員林: [23.958, 120.572], 北斗: [23.87, 120.52], 西螺: [23.798, 120.461], 斗南: [23.68, 120.478],
  民雄: [23.551, 120.428], 嘉義: [23.48, 120.441], 新營: [23.306, 120.316], 台南: [22.997, 120.213], 岡山: [22.797, 120.296],
  高雄: [22.64, 120.302], 屏東: [22.669, 120.486], 潮州: [22.55, 120.54], 枋寮: [22.366, 120.594], 楓港: [22.19, 120.684],
  大溪: [24.881, 121.287], 龍潭: [24.864, 121.216], 關西: [24.789, 121.177], 竹東: [24.737, 121.09], 北埔: [24.7, 121.057],
  獅潭: [24.54, 120.918], 大湖: [24.423, 120.863], 卓蘭: [24.31, 120.823], 東勢: [24.258, 120.828], 豐原: [24.252, 120.722],
  台中: [24.137, 120.685], 霧峰: [24.06, 120.7], 草屯: [23.974, 120.685], 南投: [23.91, 120.685], 竹山: [23.757, 120.672],
  斗六: [23.707, 120.543], 梅山: [23.585, 120.557], 玉井: [23.124, 120.46], 旗山: [22.888, 120.483],
  八里: [25.147, 121.4], 竹圍: [25.11, 121.24], 觀音: [25.035, 121.079], 新豐: [24.9, 120.983], 南寮: [24.849, 120.93],
  伸港: [24.146, 120.485], 鹿港: [24.057, 120.4345], 芳苑: [23.925, 120.32], 麥寮: [23.75, 120.255], 台西: [23.7, 120.2],
  口湖: [23.585, 120.18], 布袋: [23.378, 120.167], 北門: [23.267, 120.126], 林園: [22.5, 120.39], 東港: [22.466, 120.449],
  溪湖: [23.96, 120.48], 北港: [23.567, 120.302], 朴子: [23.465, 120.247], 鹽水: [23.32, 120.266],
  淡水: [25.17, 121.44], 三芝: [25.258, 121.5], 金山: [25.222, 121.637], 基隆: [25.13, 121.74], 鼻頭: [25.12, 121.91], 福隆: [25.016, 121.944],
  頭城: [24.859, 121.823], 蘇澳: [24.595, 121.85], 汐止: [25.068, 121.66], 復興: [24.82, 121.352], 巴陵: [24.68, 121.39], 宜蘭: [24.757, 121.753],
  新店: [24.967, 121.54], 坪林: [24.937, 121.711], 礁溪: [24.827, 121.77], 羅東: [24.677, 121.77], 花蓮: [23.99, 121.6], 光復: [23.67, 121.42],
  玉里: [23.335, 121.315], 關山: [23.047, 121.163], 台東: [22.755, 121.145], 大武: [22.34, 120.89], 豐濱: [23.6, 121.52], 長濱: [23.315, 121.45],
  成功: [23.1, 121.375], 埔里: [23.965, 120.968], 霧社: [24.02, 121.13], 大禹嶺: [24.18, 121.31], 太魯閣: [24.155, 121.62], 日月潭: [23.86, 120.92],
  水里: [23.81, 120.855], 塔塔加: [23.487, 120.885], 阿里山: [23.51, 120.8], 恆春: [22, 120.745],
};
const ROADS = {
  1: '台北 新莊 桃園 中壢 楊梅 湖口 竹北 新竹 竹南 後龍 通霄 苑裡 大甲 清水 沙鹿 彰化 員林 北斗 西螺 斗南 民雄 嘉義 新營 台南 岡山 高雄 屏東 潮州 枋寮 楓港',
  2: '淡水 三芝 金山 基隆 鼻頭 福隆 頭城 蘇澳',
  3: '板橋 大溪 龍潭 關西 竹東 北埔 獅潭 大湖 卓蘭 東勢 豐原 台中 霧峰 草屯 南投 竹山 斗六 梅山 玉井 旗山 屏東',
  5: '台北 汐止 基隆', 7: '大溪 復興 巴陵 宜蘭', 8: '大禹嶺 太魯閣',
  9: '新店 坪林 礁溪 羅東 蘇澳 花蓮 光復 玉里 關山 台東 大武 楓港', 11: '花蓮 豐濱 長濱 成功 台東',
  13: '新竹 頭份 苗栗 三義 豐原', 14: '彰化 草屯 埔里 霧社', '14甲': '霧社 大禹嶺', 15: '三重 八里 竹圍 觀音 新豐 南寮 竹南',
  17: '清水 梧棲 伸港 鹿港 芳苑 麥寮 台西 口湖 布袋 北門 台南 高雄 林園 東港 枋寮',
  18: '嘉義 阿里山', 19: '彰化 溪湖 北港 朴子 鹽水 台南', 21: '埔里 日月潭 水里 塔塔加', 26: '楓港 恆春',
  61: '竹圍 觀音 新豐 南寮 竹南 後龍 通霄 苑裡 大甲 清水',
};

let last = 0;
let snapped;
async function call(path, body) {
  for (let attempt = 0; ; attempt++) {
    await new Promise((ok) => setTimeout(ok, Math.max(0, last + 1050 - Date.now())));
    last = Date.now();
    const res = await fetch(`https://valhalla1.openstreetmap.de/${path}`, {
      method: 'POST', body: JSON.stringify(body), headers: { 'User-Agent': 'ride-together-build/1.0' },
    }).catch((e) => ({ ok: false, status: e.message }));
    if (res.ok) return res.json();
    if (attempt === 2) throw new Error(`${path} ${res.status}`);
  }
}

const FILE = new URL('../public/roads.json', import.meta.url);
const out = await readFile(FILE, 'utf8').then(JSON.parse, () => ({}));
for (const [ref, towns] of Object.entries(ROADS)) {
  if (out[ref]) continue;
  const stops = towns.split(' ');
  const match = new RegExp(`^(台|臺)?${ref}線?$`);
  const points = [];
  for (let i = 0; i < stops.length - 1; i += 5) {
    const part = stops.slice(i, i + 6).map((t) => ({ lat: T[t][0], lon: T[t][1], radius: 200 }));
    const { trip } = await call('route', {
      locations: part, costing: 'motorcycle', costing_options: { motorcycle: { use_highways: ref === '61' ? 0 : 0.1, use_trails: 0 } }, directions_type: 'none',
    });
    const shape = trip.legs.flatMap((l) => decodeShape(l.shape));
    for (let from = 0; from < shape.length - 1; from += 1500) {
      const slice = shape.slice(from, from + 1501);
      const { edges = [] } = await call('trace_attributes', {
        shape: slice.map(([lat, lon]) => ({ lat, lon })), costing: 'motorcycle', shape_match: 'map_snap',
        filters: { action: 'include', attributes: ['edge.names', 'edge.road_class', 'edge.begin_shape_index', 'edge.end_shape_index', 'shape'] },
      }).then((r) => ({ edges: r.edges, shape: (snapped = decodeShape(r.shape)) }));
      for (const e of edges) {
        if (!e.names?.some((n) => match.test(n)) || isBanned(e.names)) continue;
        if (ref === '61' && e.road_class === 'trunk') continue;
        const p = snapped[(e.begin_shape_index + e.end_shape_index) >> 1];
        if (points.every((q) => distance(...p, ...q) > 2500)) points.push(p.map((v) => Math.round(v * 1e5) / 1e5));
      }
    }
  }
  out[ref] = points;
  await writeFile(FILE, JSON.stringify(out));
  console.log(`台${ref}線 ${points.length} 點`);
}


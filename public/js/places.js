// 地點搜尋：Nominatim（OpenStreetMap）。只在按下搜尋時查一次，不做邊打邊查（免費服務的使用規定）。
import { distance } from './geo.js';

const TYPES = {
  train_station: '車站', station: '車站', fuel: '加油站', convenience: '便利商店', restaurant: '餐廳', cafe: '咖啡店',
  fast_food: '速食店', hospital: '醫院', parking: '停車場', attraction: '景點', viewpoint: '觀景點', hotel: '飯店',
  administrative: '行政區', supermarket: '超市', school: '學校', university: '大學', police: '警察局', peak: '山',
  motorcycle_repair: '機車行', motorcycle: '機車行', temple: '寺廟', place_of_worship: '寺廟', park: '公園',
};
// 很少是真正要去的地方，排到後面
const UNLIKELY = new Set(['bus_stop', 'platform', 'stop', 'stop_position', 'bicycle_rental', 'construction', 'steps', 'subway_entrance']);
const CITIES = /^(臺北|台北|新北|桃園|臺中|台中|臺南|台南|高雄|基隆|新竹|嘉義|苗栗|彰化|南投|屏東|宜蘭|花蓮|臺東|台東)$/;

// 找「附近的某類店」時改用分類查詢，用名字查會漏掉大部分
const CATEGORIES = {
  加油站: 'fuel', 便利商店: 'convenience', 超商: 'convenience', 停車場: 'parking', 廁所: 'toilets', 公廁: 'toilets',
  警察局: 'police', 醫院: 'hospital',
};

export function rankPlaces(results, near, label) {
  const places = results
    .map((r) => (r.name || !label ? r : { ...r, name: label }))
    .filter((r) => r.name)
    .map((r) => {
      const lat = Number(r.lat);
      const lng = Number(r.lon);
      const parts = r.display_name.split(', ').filter((p) => p !== r.name && !/^\d+$|^(臺灣|台灣)$/.test(p));
      const area = parts.filter((p) => /[市縣區鄉鎮路街道段]$/.test(p) && !p.endsWith('次分區')).slice(-3).reverse();
      return {
        name: r.name, lat, lng,
        area: [TYPES[r.type], area.join('')].filter(Boolean).join('・'),
        unlikely: UNLIKELY.has(r.type),
        importance: r.importance ?? 0,
        far: near ? distance(near.lat, near.lng, lat, lng) : 0,
      };
    });
  // 連鎖店、加油站這類沒有「知名度」差別的，近的排前面
  const famous = (p) => (!label && p.importance >= 0.15 ? p.importance : 0);
  places.sort((a, b) => a.unlikely - b.unlikely || famous(b) - famous(a) || a.far - b.far);
  const out = [];
  for (const p of places) {
    if (out.some((o) => o.name.replace(/台/g, '臺') === p.name.replace(/台/g, '臺') && distance(o.lat, o.lng, p.lat, p.lng) < 500)) continue;
    out.push({ name: p.name, area: p.area, lat: p.lat, lng: p.lng });
  }
  return out.slice(0, 8);
}

async function lookup(q, near, boxOnly) {
  const params = new URLSearchParams({ q, format: 'jsonv2', countrycodes: 'tw', 'accept-language': 'zh-TW', limit: 20 });
  if (near) {
    const r = boxOnly ?? 0.2; // 度，0.1 約 10 公里
    params.set('viewbox', [near.lng - r, near.lat + r, near.lng + r, near.lat - r].join(','));
    if (boxOnly) {
      params.set('bounded', 1);
      params.set('limit', 40);
    }
  }
  const url = `https://nominatim.openstreetmap.org/search?${params}`;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (attempt >= 2) throw e;
      await new Promise((ok) => setTimeout(ok, 1200));
    }
  }
}

export async function searchPlaces(q, near) {
  const coords = q.match(/^(\d{2}\.\d+)\s*[,，]\s*(\d{3}\.\d+)$/); // 從 Google 地圖複製的座標
  if (coords) return [{ name: '輸入的座標', area: q, lat: Number(coords[1]), lng: Number(coords[2]) }];
  if (near && Object.hasOwn(CATEGORIES, q)) {
    // 先找 3 公里內；郊區找不到再放大
    for (const radius of [0.03, 0.15]) {
      const found = rankPlaces(await lookup(`[${CATEGORIES[q]}]`, near, radius), near, q);
      if (found.length) return found;
      await new Promise((ok) => setTimeout(ok, 1100));
    }
    return [];
  }
  // 只打「桃園」時，要的是桃園市區，不是名字裡有桃園的東西
  return rankPlaces(await lookup(CITIES.test(q) ? `${q}市` : q, near), near);
}

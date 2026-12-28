const R = 6371000;
const rad = Math.PI / 180;

/** 兩點距離（公尺） */
export function distance(aLat, aLng, bLat, bLng) {
  const s1 = Math.sin(((bLat - aLat) * rad) / 2);
  const s2 = Math.sin(((bLng - aLng) * rad) / 2);
  const h = s1 * s1 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * s2 * s2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 從 a 看 b 的方位角（0=北，順時針） */
export function bearing(aLat, aLng, bLat, bLng) {
  const dLng = (bLng - aLng) * rad;
  const y = Math.sin(dLng) * Math.cos(bLat * rad);
  const x =
    Math.cos(aLat * rad) * Math.sin(bLat * rad) - Math.sin(aLat * rad) * Math.cos(bLat * rad) * Math.cos(dLng);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

export const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

export const formatDistance = (m) =>
  m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;

export function formatAge(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`;
  return `${Math.floor(s / 3600)} 小時前`;
}

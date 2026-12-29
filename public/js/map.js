import { CAMERA_LABELS } from './radar.js';

const L = window.L;
export const COLORS = [
  '#0a5fb4', '#c2410c', '#7c3aed', '#be185d', '#0f766e', '#a16207', '#4338ca', '#b91c1c', '#15803d', '#475569',
];
export const colorOf = (slot) => COLORS[slot % COLORS.length];
export const initialOf = (name) => [...name][0]?.toUpperCase() ?? '?';

/** 用 DOM 組圖示，名字一律當純文字，避免有人用名字塞程式碼 */
function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

function loadGoogle(key) {
  return new Promise((ok, fail) => {
    window.__gmapsReady = ok;
    window.gm_authFailure = () => window.dispatchEvent(new Event('gmaps-auth-failed'));
    const s = el('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&language=zh-TW&region=TW&callback=__gmapsReady`;
    s.onerror = () => fail(new Error('Google Maps 載入失敗'));
    document.head.append(s);
  }).then(
    () =>
      new Promise((ok, fail) => {
        const s = el('script');
        s.src = '/vendor/googlemutant.js';
        s.onload = ok;
        s.onerror = fail;
        document.head.append(s);
      }),
  );
}

const NAV_ZOOM = 17;
const RETURN_MS = 8_000; // 導航中滑開地圖，多久沒碰就回來
const MOVING = 8; // 低於這個時速，GPS 方向不準，也讓人停紅燈時慢慢看地圖
const AHEAD = 0.62; // 前方朝上時，自己在畫面偏下的位置，看得到比較遠的前方

export class RideMap extends EventTarget {
  /** topInset：上方被面板蓋住的高度，「看全部人」時要避開 */
  constructor(node, topInset = () => 0) {
    super();
    this.topInset = topInset;
    this.map = L.map(node, { zoomControl: false, attributionControl: true }).setView([23.75, 120.95], 7);
    this.map.attributionControl.setPrefix(false);
    this.osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(this.map);
    this.riders = new Map(); // id → marker
    this.cameraLayer = L.layerGroup().addTo(this.map);
    this.cameras = [];
    this.wantZoom = 16; // 第一次定位時拉近
    this.follow = 'me'; // me 跟著我｜all 看全部人｜free 自己滑
    this.nav = false; // 導航中
    this.turned = false; // 前方朝上
    this.turn = 0; // 累加的角度，跨過正北時才不會反轉一圈
    this.touchedAt = 0;
    this.node = node;
    this.box = node.parentElement;
    this.box.append(this.map.attributionControl.getContainer()); // 版權標示不能跟著轉
    this.#watchTouch();
    // 使用者自己拖或縮放地圖時就停止跟隨，不要把畫面搶回來
    const free = () => this.setFollow('free');
    this.map.on('dragstart dblclick', free);
    node.addEventListener('wheel', free, { capture: true, passive: true });
    node.addEventListener('touchstart', (e) => e.touches.length > 1 && free(), { capture: true, passive: true });
    this.map.on('moveend', () => this.#drawCameras());
    this.routeLayer = L.layerGroup().addTo(this.map);
    // 手機長按、電腦按右鍵：選地圖上的點
    this.map.on('contextmenu', ({ latlng }) => !this.turned && this.dispatchEvent(new CustomEvent('pick', { detail: latlng })));
    new ResizeObserver(() => this.#layout()).observe(this.box);
  }

  /** 前方朝上時 Leaflet 的拖曳方向會錯，改成自己處理：一滑就變回一般地圖 */
  #watchTouch() {
    const down = new Map();
    const { box } = this;
    const touched = () => (this.touchedAt = Date.now());
    box.addEventListener('wheel', touched, { capture: true, passive: true });
    box.addEventListener('pointerdown', (e) => {
      touched();
      down.set(e.pointerId, { x: e.clientX, y: e.clientY, pan: false });
      if (this.turned && down.size > 1) this.setFollow('free');
    }, true);
    addEventListener('pointermove', (e) => {
      const p = down.get(e.pointerId);
      if (!p) return;
      touched();
      const [dx, dy] = [e.clientX - p.x, e.clientY - p.y];
      if (this.turned && Math.hypot(dx, dy) > 12) {
        this.setFollow('free');
        p.pan = true; // 這一次滑動 Leaflet 沒接到，幫它移到手指放開為止
      }
      if (!p.pan) return;
      this.map.panBy([-dx, -dy], { animate: false });
      Object.assign(p, { x: e.clientX, y: e.clientY });
    });
    const up = (e) => down.delete(e.pointerId) && touched();
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  }

  setNav(on) {
    this.nav = on;
    this.touchedAt = 0;
    this.#layout();
  }

  /** 決定地圖要不要轉。轉的時候把地圖放大成正方形，四個角才不會露白 */
  #layout() {
    const turned = this.nav && this.follow === 'me' && !!this.me && !this.google;
    const { map, node, box } = this;
    map.stop(); // 還在滑動時改大小，位置會跳掉
    if (turned !== this.turned) {
      this.turned = turned;
      node.classList.toggle('is-turned', turned);
      for (const h of [map.dragging, map.touchZoom, map.doubleClickZoom]) turned ? h.disable() : h.enable();
      map.closePopup();
    }
    if (turned) {
      const [w, h] = [box.clientWidth, box.clientHeight];
      const size = 2 * Math.ceil(Math.hypot(w / 2, h * AHEAD));
      Object.assign(node.style, {
        width: `${size}px`, height: `${size}px`, left: `${(w - size) / 2}px`, top: `${h * AHEAD - size / 2}px`,
      });
    } else Object.assign(node.style, { width: '', height: '', left: '', top: '' });
    map.invalidateSize({ animate: false });
  }

  #face(hdg) {
    this.turn += ((hdg - this.turn) % 360 + 540) % 360 - 180;
    this.node.style.setProperty('--turn', `${this.turn}deg`);
  }

  async useGoogle(key) {
    await loadGoogle(key);
    const google = L.gridLayer.googleMutant({ type: 'roadmap', maxZoom: 21 });
    google.addGoogleLayer('TrafficLayer');
    this.map.removeLayer(this.osm);
    google.addTo(this.map);
    this.google = true; // Google 的標誌不能轉，維持北邊朝上
    this.#layout();
    // 金鑰無效或額度用完時，退回免費地圖
    window.addEventListener('gmaps-auth-failed', () => {
      this.map.removeLayer(google);
      this.osm.addTo(this.map);
      this.google = false;
      this.#layout();
    }, { once: true });
  }

  setFollow(mode) {
    const again = this.follow === mode;
    this.follow = mode;
    this.touchedAt = Date.now();
    if (!again) this.dispatchEvent(new Event('follow'));
    // 第一次按：回到自己，保留目前的縮放；再按一次：拉近到街道大小
    if (mode === 'me' && (again || this.map.getZoom() < 12)) this.wantZoom = this.nav ? NAV_ZOOM : 16;
    if (!again) this.#layout();
    this.#refocus();
  }

  #refocus() {
    const pts = [...this.riders.values()].map((m) => m.getLatLng());
    if (this.follow === 'me' && this.me) {
      const zoom = this.wantZoom ?? this.map.getZoom();
      this.wantZoom = null;
      // 和圓點的動畫同步，圓點才會穩穩留在原位
      this.map.setView(this.me, zoom, { animate: this.map.getZoom() >= 12, pan: { duration: 0.9, easeLinearity: 1 } });
    } else if (this.follow === 'all' && pts.length) {
      this.map.fitBounds(L.latLngBounds(pts), {
        paddingTopLeft: [50, Math.min(this.topInset() + 35, this.map.getSize().y * 0.5)], paddingBottomRight: [80, 70], maxZoom: 17,
      });
    }
  }

  focus(latlng) {
    this.setFollow('free');
    this.map.setView(latlng, 16);
  }

  setRider({ id, slot, name, me, loc, stale, talking }) {
    if (!loc) return;
    let marker = this.riders.get(id);
    if (!marker) {
      const root = el('div', 'rider');
      root.append(el('i', 'rider-arrow'), el('b', 'rider-dot'));
      marker = L.marker([loc.lat, loc.lng], {
        icon: L.divIcon({ html: root, className: 'rider-icon', iconSize: [44, 44] }),
        zIndexOffset: me ? 1000 : 500,
        keyboard: false,
      }).addTo(this.map);
      marker.root = root;
      if (!me) marker.on('click', () => this.dispatchEvent(new CustomEvent('rider', { detail: id })));
      this.riders.set(id, marker);
    }
    marker.setLatLng([loc.lat, loc.lng]);
    const [arrow, dot] = marker.root.children;
    marker.root.style.setProperty('--c', colorOf(slot));
    marker.root.classList.toggle('is-me', !!me);
    marker.root.classList.toggle('is-stale', !!stale);
    marker.root.classList.toggle('is-talking', !!talking);
    arrow.hidden = loc.hdg === null;
    arrow.style.transform = `rotate(${loc.hdg ?? 0}deg)`;
    dot.textContent = me ? '我' : initialOf(name); // 全名會擋住地圖，點一下才看
    if (me) {
      const first = !this.me;
      this.me = marker.getLatLng();
      const moving = loc.spd >= MOVING;
      if (moving && loc.hdg !== null) this.#face(loc.hdg);
      if (first) this.#layout();
      // 騎車時不小心碰到地圖，不能就此不跟；停著看地圖則不打擾
      if (this.nav && this.follow !== 'me' && moving && Date.now() - this.touchedAt > RETURN_MS) {
        if (this.map.getZoom() < 15) this.wantZoom = NAV_ZOOM;
        this.setFollow('me');
      }
    }
    if (this.follow === 'all' || (this.follow === 'me' && me)) this.#refocus();
  }

  removeRider(id) {
    this.riders.get(id)?.remove();
    this.riders.delete(id);
  }

  /** 每條路線用自己的 color；點線也能選。fit：把整條路線放進畫面 */
  showRoutes(routes, selected, dest, fit) {
    this.routeLayer.clearLayers();
    const line = (r, color, weight, opacity = 1, interactive = false) =>
      L.polyline(r.points, { color, weight, opacity, interactive, bubblingMouseEvents: false }).addTo(this.routeLayer);
    const color = (r) => r.color ?? '#1a6fd4';
    routes.forEach((r, i) => i !== selected && line(r, color(r), 4, 0.8));
    if (routes[selected]) {
      line(routes[selected], '#fff', 11);
      line(routes[selected], color(routes[selected]), 7);
    }
    // 看不見的粗線，手指比較好點
    if (routes.length > 1) {
      routes.forEach((r, i) => line(r, '#000', 26, 0, true)
        .on('click', () => this.dispatchEvent(new CustomEvent('route', { detail: i }))));
    }
    if (dest) {
      const pin = el('div', 'pin-turn');
      pin.append(el('div', 'pin'));
      L.marker([dest.lat, dest.lng], {
        icon: L.divIcon({ html: pin, className: '', iconSize: [34, 34], iconAnchor: [17, 40] }),
        interactive: false, keyboard: false,
      }).addTo(this.routeLayer);
    }
    if (fit && routes.length) {
      this.setFollow('free');
      this.map.options.zoomSnap = 0.25; // 把路線盡量放大，才好跟 Google 比形狀
      this.map.fitBounds(L.latLngBounds(routes.flatMap((r) => r.points)), {
        paddingTopLeft: [40, Math.min(this.topInset() + 25, this.map.getSize().y * 0.45)], paddingBottomRight: [70, 30],
      });
      this.map.options.zoomSnap = 1;
    }
  }

  followClose() {
    this.wantZoom = this.nav ? NAV_ZOOM : 16;
    this.setFollow('me');
  }

  setCameras(list) {
    this.cameras = list;
    this.#drawCameras();
  }

  #drawCameras() {
    this.cameraLayer.clearLayers();
    if (this.map.getZoom() < 13) return;
    const box = this.map.getBounds().pad(0.1);
    for (const c of this.cameras) {
      if (!box.contains([c.lat, c.lng])) continue;
      const sign = el('div', c.limit ? 'cam cam-limit' : 'cam cam-other', c.limit || (c.type === 1 ? '紅' : '拍'));
      const info = el('div');
      info.append(el('b', '', CAMERA_LABELS[c.type]), el('br'), c.desc);
      L.marker([c.lat, c.lng], {
        icon: L.divIcon({ html: sign, className: '', iconSize: [28, 28] }), keyboard: false,
      }).bindPopup(info).addTo(this.cameraLayer);
    }
  }
}

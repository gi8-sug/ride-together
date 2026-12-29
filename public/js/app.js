import { angleDiff, bearing, distance, formatAge, formatDistance } from './geo.js';
import { CAMERA_LABELS, Radar, cameraSpeech } from './radar.js';
import { RideMap, colorOf, initialOf } from './map.js';
import { Net } from './net.js';
import { inApp } from './inapp.js';
import { Speaker } from './speech.js';
import { Voice } from './voice.js';
import { Navigator, dropDetours, formatDuration, planRoutes, viasAhead } from './nav.js';
import { searchPlaces } from './places.js';
import { findChoices, findVias, googleLink, openGoogleLink, ownVias } from './via.js';

const $ = (id) => document.getElementById(id);
const STALE_MS = 30_000;
const OVER_KMH = 5; // GPS 車速會跳，超過速限 5 公里才算超速
const QUICK = ['雞巴勒慢一點', '等我一下', '我要加油', '停車休息', '前面有狀況，小心', '跟上了', '我到了', '你們在哪？'];
const ERRORS = {
  room_not_found: '找不到這個車隊。確認一下代碼，或請朋友重新傳邀請連結。',
  room_full: '這個車隊已經滿 20 人了。',
  name_required: '先填上你的名字。',
  name_taken: '這個名字已經在車隊裡了。如果是你自己，先關掉另一個開著的一起騎，等半分鐘再加入；不是的話，換個名字。',
};

// ── 記在手機裡的設定 ──────────────────────────────
const store = {
  get: (k, d) => {
    try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; }
  },
  set: (k, v) => {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 無痕模式 */ }
  },
};
const settings = { voice: true, read: true, ...store.get('settings') };
const saveSettings = () => store.set('settings', settings);
let key = store.get('key');
if (!key) {
  key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  store.set('key', key);
}

const members = new Map(); // id → { …, locAt, talkUntil }
let myId = null;
let net = null;
let map = null;
let myFix = null;
let unread = 0;
const voice = new Voice((packet) => net?.sendAudio(packet));

// ── 測速資料 ──────────────────────────────────────
let radar = new Radar();
let cameraInfo = '測速資料載入中…';
const camerasLoaded = fetch('/api/cameras')
  .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
  .then((data) => {
    radar = new Radar(data);
    cameraInfo = `測速資料：${data.points.length} 個測速點、${data.sections.length} 個區間測速，${data.updated.slice(0, 10)} 更新。來源為政府公開資料，不包含臨時移動測速，實際速限以路旁標誌為準。`;
  })
  .catch(() => (cameraInfo = '測速資料載入失敗，現在不會有測速提醒。請重新整理。'))
  .finally(() => ($('data-info').textContent = cameraInfo));

// ── 說話 ──────────────────────────────────────────
const speaker = new Speaker();
const speak = (text, isChat) => speaker.say(text, isChat);
const SPEECH_HELP = {
  speaking: '正在唸。沒聽到的話，把手機的「媒體音量」調大（不是鈴聲音量），並看看藍牙是不是連到別的裝置。',
  blocked: '瀏覽器擋住了聲音。點一下畫面再試一次。',
  'no-voice': '這台裝置沒有中文語音。Android 請到手機設定搜尋「文字轉語音」，下載中文；電腦可以改用 Chrome 或 Edge。',
  unsupported: '這個瀏覽器不能唸出文字，請改用 Chrome 或 Safari 打開。',
};
SPEECH_HELP.silent = SPEECH_HELP.failed = '這台裝置沒有唸出來。先把瀏覽器整個關掉重開；還是不行，請到手機設定搜尋「文字轉語音」，確認有中文語音。';
let speechWarned = false;
speaker.addEventListener('status', ({ detail }) => {
  $('speech-status').textContent = SPEECH_HELP[detail];
  if (detail === 'speaking') speechWarned = false;
  else if (!speechWarned && myId !== null) {
    speechWarned = true;
    toast('這台裝置唸不出聲音。到右上角設定按「試聽」看怎麼處理。', 9000);
  }
});

let toastTimer;
function toast(text, ms = 5000) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), ms);
}

// ── 首頁 ──────────────────────────────────────────
const inviteCode = new URLSearchParams(location.search).get('r')?.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
const setInvited = (on) => {
  $('invited').hidden = !on;
  $('normal').hidden = on;
};
$('name').value = store.get('name', '');
$('invited-code').textContent = inviteCode ?? '';
setInvited(!!inviteCode);
$('not-invited').onclick = () => setInvited(false);

const outside = inApp(navigator.userAgent, location.href);
if (outside) {
  $('in-app').hidden = false;
  $('join-form').hidden = true; // 在這裡加入、之後又用瀏覽器加入，會變成兩個人
  $('in-app-stay').onclick = () => {
    $('join-form').hidden = false;
    $('in-app-stay').hidden = true;
  };
  $('in-app-text').textContent = `你現在用的是 ${outside.app} 內建的瀏覽器，語音、麥克風或定位可能不能用。`
    + (outside.href ? '沒有反應的話，點右上角的選單，選「在瀏覽器中開啟」。' : '點右上角的選單，選「在瀏覽器中開啟」；或複製網址，貼到 Safari。');
  $('in-app-open').hidden = !outside.href;
  if (outside.href) $('in-app-open').href = outside.href;
  $('in-app-copy').onclick = async () => {
    const done = await navigator.clipboard?.writeText(location.href).then(() => true, () => false);
    $('in-app-copy').textContent = done ? '已複製，貼到瀏覽器打開' : location.href;
  };
}

const homeError = (text) => {
  $('home-error').textContent = text;
  $('home-error').hidden = !text;
};

$('join-form').onsubmit = (e) => {
  e.preventDefault();
  // 在代碼欄按鍵盤的「前往」時，瀏覽器會選第一顆按鈕，要自己判斷
  let action = e.submitter?.value;
  if (document.activeElement === $('code') && $('code').value.trim()) action = 'join';
  const code = action === 'invited' ? inviteCode : $('code').value;
  if (action === 'join' && !code.trim()) return homeError('先輸入車隊代碼。');
  const name = $('name').value.trim();
  store.set('name', name);
  homeError('');
  // 這次點擊同時解鎖聲音，之後才能自動播放
  voice.unlock().catch(() => {});
  if (settings.voice || settings.read) speak('語音已開啟'); // 要真的唸一句，手機才會准許之後自動唸
  connect({ mode: action === 'create' ? 'create' : 'join', code, key, name });
};

function connect(info) {
  net?.stop();
  net = new Net(info);
  net.addEventListener('welcome', ({ detail }) => onWelcome(detail));
  net.addEventListener('error', ({ detail }) => {
    showHome();
    homeError(ERRORS[detail.error] ?? '加入失敗，請再試一次。');
  });
  net.addEventListener('replaced', () => {
    showHome();
    homeError('你在另一個分頁或視窗開啟了車隊，這裡已經停止。');
  });
  net.addEventListener('offline', () => {
    if (myId) netState('沒有訊號，重新連線中');
    else homeError('連不上伺服器，正在重試…（免費主機剛醒來約需 1 分鐘）');
  });
  net.addEventListener('member', ({ detail }) => {
    const isNew = !members.has(detail.member.id);
    upsertMember(detail.member);
    if (isNew) toast(`${detail.member.name} 加入車隊`);
    render();
  });
  net.addEventListener('left', ({ detail }) => removeMember(detail.id));
  net.addEventListener('loc', ({ detail }) => {
    const m = members.get(detail.id);
    if (!m) return;
    m.loc = detail;
    m.locAt = Date.now();
    drawRider(m);
    renderSoon();
  });
  net.addEventListener('chat', ({ detail }) => onChat(detail.msg));
  net.addEventListener('audio', ({ detail }) => {
    voice.receive(detail.slot, detail.packet);
    const m = [...members.values()].find((x) => x.slot === detail.slot);
    if (!m) return;
    const quiet = !(m.talkUntil > Date.now());
    m.talkUntil = Date.now() + 500;
    if (quiet) {
      drawRider(m);
      render();
    }
  });
}

const netState = (text) => {
  $('net-state').textContent = text;
  $('net-state').hidden = !text;
};

async function onWelcome(msg) {
  const first = myId === null;
  myId = msg.you;
  // 重連後以伺服器的名單為準
  for (const id of [...members.keys()]) if (!msg.members.some((m) => m.id === id)) removeMember(id);
  $('home').hidden = true;
  $('ride').hidden = false;
  $('room-code').textContent = msg.room;
  history.replaceState(null, '', `/?r=${msg.room}`);
  netState('');
  if (!map) await initMap();
  msg.members.forEach(upsertMember);
  $('messages').replaceChildren();
  $('feed').replaceChildren();
  msg.chat.forEach(appendMessage);
  if (first) {
    startGps();
    keepAwake();
    if (msg.members.length === 1) toast('點左上角的代碼，把邀請連結傳給朋友', 8000);
  }
  if (myFix) sendFix();
  if (document.hidden) net.send({ t: 'away', on: true });
  render();
}

function showHome() {
  closeDark();
  hiddenAt = 0;
  endTrip();
  closePlan();
  stopGps();
  voice.stopMic();
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  for (const id of [...members.keys()]) removeMember(id);
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  myId = null;
  myFix = null;
  unread = 0;
  $('unread').hidden = true;
  $('ride').hidden = true;
  $('home').hidden = false;
  $('alert').hidden = true;
  $('speed').textContent = '--';
}

// ── 地圖與成員 ────────────────────────────────────
async function initMap() {
  map = new RideMap($('map'), () => $('top').offsetHeight);
  const showFollow = () => {
    $('follow-me').classList.toggle('is-on', map.follow === 'me');
    $('follow-all').classList.toggle('is-on', map.follow === 'all');
  };
  map.addEventListener('follow', showFollow);
  map.addEventListener('route', ({ detail }) => selectRoute(detail));
  map.addEventListener('pick', ({ detail }) => openPlan({ name: '地圖上選的點', lat: detail.lat, lng: detail.lng }));
  map.addEventListener('rider', ({ detail }) => openRider(detail));
  showFollow();
  camerasLoaded.then(() => map.setCameras(radar.cameras));
  fetch('/api/config')
    .then((r) => r.json())
    .then(({ googleMapsKey }) => googleMapsKey && map.useGoogle(googleMapsKey))
    .catch((e) => console.warn('改用 OpenStreetMap：', e));
}
$('follow-me').onclick = () => map.setFollow('me');
$('follow-all').onclick = () => map.setFollow('all');

function upsertMember(m) {
  const old = members.get(m.id);
  const next = { ...old, ...m };
  if (m.loc) next.locAt = Date.now() - m.loc.age;
  members.set(m.id, next);
  drawRider(next);
}

function removeMember(id) {
  const m = members.get(id);
  if (!m) return;
  members.delete(id);
  map?.removeRider(id);
  voice.remove(m.slot);
  render();
}

const isStale = (m) => !m.online || (m.loc && Date.now() - m.locAt > STALE_MS);
const isTalking = (m) => m.talkUntil > Date.now();

function drawRider(m) {
  const me = m.id === myId;
  // 自己的位置用手機上的，不等伺服器
  map?.setRider({ ...m, me, loc: me && myFix ? myFix : m.loc, stale: !me && isStale(m), talking: isTalking(m) });
}

function statusText(m) {
  if (!m.loc) return m.online ? '等待定位' : '已離線';
  if (isStale(m)) return (m.away ? '💤 ' : '') + formatAge(Date.now() - m.locAt);
  if (!myFix) return `${Math.round(m.loc.spd ?? 0)} km/h`;
  const d = distance(myFix.lat, myFix.lng, m.loc.lat, m.loc.lng);
  let side = '';
  if (myFix.hdg !== null && myFix.spd > 10 && d > 50) {
    const a = angleDiff(bearing(myFix.lat, myFix.lng, m.loc.lat, m.loc.lng), myFix.hdg);
    side = a < 70 ? '前方 ' : a > 110 ? '後方 ' : '';
  }
  return side + formatDistance(d);
}

const chips = new Map();
function render() {
  if (myId === null) return;
  const others = [...members.values()].filter((m) => m.id !== myId);
  for (const [id, chip] of chips) {
    if (!members.has(id)) {
      chip.li.remove();
      chips.delete(id);
    }
  }
  for (const m of others) {
    let chip = chips.get(m.id);
    if (!chip) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      const [i, small] = ['i', 'small'].map((t) => document.createElement(t));
      btn.className = 'chip';
      btn.append(i, small);
      btn.onclick = () => openRider(m.id);
      li.append(btn);
      $('riders').append(li);
      chips.set(m.id, (chip = { li, btn, i, small }));
    }
    chip.btn.style.setProperty('--c', colorOf(m.slot));
    chip.btn.classList.toggle('is-stale', !!isStale(m));
    chip.btn.classList.toggle('is-talking', isTalking(m));
    chip.i.textContent = initialOf(m.name);
    chip.small.textContent = statusText(m);
    chip.btn.setAttribute('aria-label', `${m.name}，${chip.small.textContent}`);
  }
  if ($('rider').open) fillRider();
}
let renderQueued = false;
function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => {
    renderQueued = false;
    render();
  }, 500);
}
setInterval(() => {
  if (myId === null || document.hidden) return;
  members.forEach(drawRider);
  render();
  checkGps();
}, 1000);

let openId = null;
function openRider(id) {
  openId = id;
  fillRider();
  if (!$('rider').open) $('rider').showModal();
}
function fillRider() {
  const m = members.get(openId);
  if (!m) return $('rider').close();
  $('rider-name').textContent = m.name;
  const rows = [
    ['距離', myFix && m.loc ? formatDistance(distance(myFix.lat, myFix.lng, m.loc.lat, m.loc.lng)) : '--'],
    ['時速', m.loc && !isStale(m) ? `${Math.round(m.loc.spd ?? 0)} km/h` : '--'],
    ['位置更新', m.loc ? formatAge(Date.now() - m.locAt) : '還沒有'],
  ];
  $('rider-info').replaceChildren(
    ...rows.map(([k, v]) => {
      const div = document.createElement('div');
      const [dt, dd] = ['dt', 'dd'].map((t) => document.createElement(t));
      dt.textContent = k;
      dd.textContent = v;
      div.append(dt, dd);
      return div;
    }),
  );
  $('rider-note').hidden = !(m.loc && isStale(m));
  $('rider-note').textContent = m.away
    ? '他關了螢幕，或切到別的 App，手機就停止定位。請他回到一起騎的畫面。'
    : '收不到他的位置，可能沒有訊號，或關掉了一起騎。';
  $('rider-focus').hidden = $('rider-route').hidden = !m.loc;
}
$('rider-focus').onclick = () => {
  const { loc } = members.get(openId);
  $('rider').close();
  map.focus([loc.lat, loc.lng]);
};

$('rider-route').onclick = () => {
  const { loc, name } = members.get(openId);
  $('rider').close();
  openPlan({ name: `${name}的位置`, lat: loc.lat, lng: loc.lng });
};

// ── 導航 ──────────────────────────────────────────
const ROUTE_COLORS = ['#1a6fd4', '#d9480f', '#8b2fc9', '#0f7a5a', '#a16207'];
let plan = null; // 正在選路線 { dest, stops, routes, selected }
let trip = null; // 正在導航 { dest, nav, replanAt }

const remember = (place) => {
  const recent = store.get('recent', []).filter((r) => r.name !== place.name || r.area !== place.area);
  store.set('recent', [place, ...recent].slice(0, 5));
};
const placeButton = (place) => {
  const li = document.createElement('li');
  const btn = document.createElement('button');
  const [name, area, far] = ['b', 'small', 'small'].map((t) => document.createElement(t));
  name.textContent = place.name;
  area.textContent = place.area;
  far.textContent = myFix ? formatDistance(distance(myFix.lat, myFix.lng, place.lat, place.lng)) : '';
  btn.append(name, area, far);
  btn.onclick = () => {
    $('search').close();
    remember(place);
    openPlan(place);
  };
  li.append(btn);
  return li;
};
$('nav-btn').onclick = () => {
  $('search-input').value = '';
  const recent = store.get('recent', []);
  $('search-status').textContent = recent.length ? '最近去過，或在地圖上長按選一個點' : '也可以在地圖上長按，直接選一個點';
  $('places').replaceChildren(...recent.map(placeButton));
  $('search').showModal();
  $('search-input').focus();
};
$('search-form').onsubmit = async (e) => {
  e.preventDefault();
  let q = $('search-input').value.trim();
  if (!q) return;
  $('search-input').blur();
  $('places').replaceChildren();
  $('search-status').textContent = '搜尋中…';
  const link = googleLink(q);
  if (link) {
    const place = await openGoogleLink(link).catch(() => null);
    if ($('search-input').value.trim() !== q || !$('search').open) return;
    if (!place) return void ($('search-status').textContent = '讀不到這個連結。改用地點名稱搜尋看看。');
    if (!place.query) {
      $('search').close();
      const { stops, ...dest } = place;
      remember({ ...dest, area: '來自 Google 地圖連結' });
      return openPlan(dest, { stops });
    }
    q = $('search-input').value = place.query; // 連結只有名稱：直接幫忙搜尋
  }
  try {
    const places = await searchPlaces(q, myFix);
    if ($('search-input').value.trim() !== q) return;
    $('places').replaceChildren(...places.map(placeButton));
    $('search-status').textContent = places.length ? '' : '找不到這個地點。換個說法，或關掉後在地圖上長按選點。';
  } catch {
    $('search-status').textContent = '搜尋失敗，確認有網路後再試一次。';
  }
};

async function openPlan(dest, { stops = [] } = {}) {
  endTrip();
  plan = { dest, stops, routes: [], selected: 0 };
  $('via-input').value = '';
  $('via-box').open = false;
  $('plan').hidden = false;
  $('plan-name').textContent = dest.name;
  $('plan-google').href =
    `https://www.google.com/maps/dir/?api=1&destination=${dest.lat},${dest.lng}&travelmode=two-wheeler`;
  await loadPlan();
}
async function loadPlan() {
  const mine = plan;
  if (!mine) return;
  mine.routes = [];
  drawPlan();
  if (!myFix) return void ($('plan-status').textContent = '還沒有你的位置，等收到 GPS 後再試一次。');
  $('plan-status').textContent = '正在規劃路線…';
  try {
    const routes = await planRoutes(myFix, mine.dest, { vias: mine.stops });
    if (plan !== mine) return;
    for (const r of routes) addRoute(mine, r);
    $('plan-status').textContent = '';
    drawPlan(true);
    if (mine.stops.length) return;
    $('plan-status').textContent = '正在找其他走法…';
    await findChoices(myFix, mine.dest, routes, (r) => {
      addRoute(mine, r);
      drawPlan(true);
    }, () => plan === mine).catch(() => {}); // 找不到更多也沒關係，已經有路線可走
    if (plan === mine && !mine.busy) $('plan-status').textContent = '';
  } catch (e) {
    if (plan !== mine) return;
    $('plan-status').textContent =
      {
        no_route: '找不到可以騎過去的路線。',
        no_legal_route: '找不到能避開國道和快速道路的路線。可以看看 Google 地圖怎麼走。',
      }[e.message] ?? '路線規劃失敗，確認有網路後再試一次。';
  }
}
function addRoute(mine, route) {
  const chosen = mine.routes[mine.selected];
  const used = new Set(mine.routes.map((r) => r.color));
  route.color = ROUTE_COLORS.find((c) => !used.has(c)) ?? ROUTE_COLORS[0];
  route.vias = mine.stops.length ? mine.stops : ownVias(route);
  mine.routes = [...mine.routes, route].sort((a, b) => a.secs - b.secs);
  mine.selected = mine.picked ? mine.routes.indexOf(chosen) : 0;
}
const selectRoute = (i) => {
  if (!plan?.routes[i]) return;
  Object.assign(plan, { selected: i, picked: true });
  drawPlan();
};
$('via-form').onsubmit = async (e) => {
  e.preventDefault();
  const mine = plan;
  const text = $('via-input').value.trim();
  if (!mine || !text || mine.busy) return;
  $('via-input').blur();
  if (!myFix) return void ($('plan-status').textContent = '還沒有你的位置，等收到 GPS 後再試一次。');
  mine.busy = true;
  $('plan-status').textContent = `正在規劃途經 ${text} 的路線…`;
  let message;
  try {
    const { vias: found, missing } = await findVias(text, myFix, mine.dest);
    const vias = await dropDetours(myFix, found, mine.dest);
    message = missing.length ? `找不到順路的「${missing.join('」「')}」，換個寫法試試，例如「台17線」。` : '';
    if (vias.length) {
      const [route] = await planRoutes(myFix, mine.dest, { vias });
      if (plan !== mine) return;
      mine.routes = mine.routes.filter((r) => !r.custom);
      mine.selected = 0;
      addRoute(mine, route);
      Object.assign(route, { vias, custom: true });
      Object.assign(mine, { selected: mine.routes.indexOf(route), picked: true });
      drawPlan(true);
    }
  } catch (err) {
    message = /^no_/.test(err.message)
      ? '照這樣走會經過機車不能走的路段，找不到替代走法。少填一條路再試。'
      : '路線規劃失敗，確認有網路後再試一次。';
  } finally {
    mine.busy = false;
  }
  if (plan === mine) $('plan-status').textContent = message;
};
function drawPlan(fit = false) {
  const { dest, routes, selected } = plan;
  $('plan-start').disabled = !routes.length;
  $('plan-routes').replaceChildren(
    ...routes.map((r, i) => {
      const btn = document.createElement('button');
      const [swatch, road, far] = ['i', 'b', 'span'].map((t) => document.createElement(t));
      btn.style.setProperty('--c', r.color);
      road.textContent = (r.custom ? '你填的：' : '') + (r.roads.join('、') || `走法 ${i + 1}`);
      far.textContent = formatDistance(r.length);
      btn.append(swatch, road, far);
      btn.setAttribute('aria-pressed', i === selected);
      btn.onclick = () => selectRoute(i);
      return btn;
    }),
  );
  $('plan-hint').textContent = routes.length > 1
    ? 'App 不知道路況。先看 Google 哪條最快，回來點形狀一樣的那條。' : '';
  map.showRoutes(routes, selected, dest, fit);
}
function closePlan() {
  plan = null;
  $('plan').hidden = true;
  if (!trip) map?.showRoutes([], 0);
}
$('plan-close').onclick = () => {
  closePlan();
  map.setFollow('me');
};
$('plan-start').onclick = () => {
  const { dest, routes, selected } = plan;
  startTrip(dest, routes[selected]);
  closePlan();
  map.followClose();
};

function startTrip(dest, route, pace) {
  trip = { dest, nav: new Navigator(route, pace), replanAt: 0 };
  map.showRoutes([route], 0, dest);
  map.setNav(true);
  $('nav-btn').classList.add('is-on');
  if (myFix) guide(myFix);
}
function endTrip() {
  if (!trip) return;
  trip = null;
  $('guide').hidden = true;
  $('nav-btn').classList.remove('is-on');
  map?.showRoutes([], 0);
  map?.setNav(false);
}
$('guide-stop').onclick = endTrip;

const ICONS = { left: 'turn', right: 'turn' };
function setGuideIcon(icon) {
  const [kind] = icon.split('-');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#t-${ICONS[kind] ?? kind}`);
  $('guide-icon').replaceChildren(use);
  $('guide-icon').classList.toggle('flip', icon.endsWith('left'));
}
function guide(fix) {
  const g = trip.nav.update(fix);
  if (settings.voice) g.say.forEach((text) => speak(text));
  if (g.arrived) {
    toast(`到了：${trip.dest.name}`, 8000);
    return endTrip();
  }
  $('guide').hidden = false;
  setGuideIcon(g.step.icon);
  $('guide-dist').textContent = formatDistance(g.dist);
  $('guide-text').textContent = g.step.text;
  const eta = () => new Date(Date.now() + g.secs * 1000).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
  $('guide-left').textContent = `還有 ${formatDistance(g.left)}，`
    + (g.secs === null ? '騎一段後估算時間' : `約 ${formatDuration(g.secs)}，${eta()} 到`);
  if (g.offRoute) replan(fix);
}
async function replan(fix) {
  const mine = trip;
  $('guide-dist').textContent = '';
  $('guide-text').textContent = '偏離路線，重新規劃中';
  if (Date.now() < mine.replanAt) return;
  mine.replanAt = Date.now() + 10_000;
  try {
    const { route: old, pos } = mine.nav;
    const vias = viasAhead(old, old.vias ?? [], pos, fix, mine.dest);
    const [route] = await planRoutes(fix, mine.dest, { rounds: 2, vias }).catch((e) => {
      // 途經點過不去：先帶到目的地再說
      if (vias.length && /^no_/.test(e.message)) return planRoutes(fix, mine.dest, { rounds: 2 });
      throw e;
    });
    if (trip !== mine) return;
    route.vias ??= vias;
    const { replanAt } = mine;
    startTrip(mine.dest, route, mine.nav.pace);
    trip.replanAt = replanAt;
  } catch { /* 沒訊號：10 秒後再試 */ }
}

// ── 定位與測速 ────────────────────────────────────
let watchId = null;
let lastSent = 0;
let gpsMessage = '';
const showGps = (text) => {
  if (text === gpsMessage) return;
  gpsMessage = text;
  if (text) toast(text, 10_000);
};

function startGps() {
  stopGps();
  if (!('geolocation' in navigator)) return showGps('這個瀏覽器不支援定位。');
  watchId = navigator.geolocation.watchPosition(
    onPosition,
    (err) => {
      if (err.code === err.PERMISSION_DENIED) {
        showGps('定位被關閉了。請到手機設定允許瀏覽器使用位置，再重新整理。');
      } else if (!myFix || Date.now() - myFix.at > 15_000) {
        showGps('收不到 GPS，正在重試…');
      }
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20_000 },
  );
}
function stopGps() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

function onPosition({ coords, timestamp }) {
  gpsMessage = '';
  const prev = myFix;
  const fix = { lat: coords.latitude, lng: coords.longitude, acc: coords.accuracy, at: Date.now(), t: timestamp };
  let ms = coords.speed;
  let hdg = Number.isFinite(coords.heading) && coords.heading >= 0 ? coords.heading % 360 : null;
  if (prev) {
    const d = distance(prev.lat, prev.lng, fix.lat, fix.lng);
    const dt = (fix.t - prev.t) / 1000;
    // 有些手機不給速度或方向，用前後兩點推算
    if (!Number.isFinite(ms)) ms = dt > 0 && d > fix.acc / 4 ? d / dt : 0;
    if (hdg === null) hdg = d > 8 && ms > 2 ? bearing(prev.lat, prev.lng, fix.lat, fix.lng) : prev.hdg;
  }
  fix.spd = Math.max(0, (Number.isFinite(ms) ? ms : 0) * 3.6);
  fix.hdg = hdg;
  // 剛定位時誤差可能好幾百公尺，太差的點不拿來判斷測速
  const usable = fix.acc < 60;
  myFix = fix;
  if (Date.now() - lastSent >= 950) sendFix();
  $('speed').textContent = Math.round(fix.spd);
  if (usable) showRadar(radar.update(fix, { tolerance: OVER_KMH }));
  if (usable && trip) guide(fix);
  const me = members.get(myId);
  if (me) drawRider(me);
  renderSoon();
}

function sendFix() {
  const { lat, lng, spd, hdg, acc } = myFix;
  if (net.send({ t: 'loc', lat, lng, spd, hdg, acc })) lastSent = Date.now();
}

function checkGps() {
  if (!myFix) return;
  const age = Date.now() - myFix.at;
  if (age > 15_000) {
    // 進隧道：不要讓舊的車速留在畫面上
    $('speed').textContent = '--';
    $('speed-box').classList.remove('is-over');
    $('alert').hidden = true;
  }
  // 停著不動時手機可能不再回報位置，定期重送讓朋友知道你還在線上
  if (age < 60_000 && Date.now() - lastSent > 10_000) sendFix();
}

function setSign(node, value) {
  node.textContent = value;
  node.classList.toggle('is-long', String(value).length > 2);
}

function showRadar({ camera, section, limit, over, events }) {
  $('speed-box').classList.toggle('is-over', over);
  const show = camera ?? section;
  $('alert').hidden = !show;
  $('alert').classList.toggle('is-over', over && !!show);
  if (camera) {
    setSign($('alert-limit'), camera.limit);
    $('alert-limit').hidden = !camera.limit;
    $('alert-title').textContent = camera.types.map((t) => CAMERA_LABELS[t]).join('、');
    $('alert-desc').textContent = camera.desc;
    $('alert-dist').textContent = formatDistance(camera.dist);
  } else if (section) {
    setSign($('alert-limit'), section.limit);
    $('alert-limit').hidden = false;
    $('alert-title').textContent = '區間測速中';
    $('alert-desc').textContent = `平均車速，終點還有約 ${formatDistance(section.left)}`;
    $('alert-dist').textContent = section.avg ? Math.round(section.avg) : '--';
  }

  for (const e of events) {
    let text;
    if (e.type === 'camera') {
      text = cameraSpeech(e);
      voice.beep(1, 880);
    } else if (e.type === 'section-start') text = `進入區間測速，速限 ${e.limit}`;
    else if (e.type === 'section-end') text = `區間測速結束，平均 ${Math.round(e.avg)} 公里`;
    else if (e.type === 'over') {
      voice.beep(3, 1400);
      navigator.vibrate?.([200, 100, 200]);
      text = e.average ? '平均車速過快，請減速' : `超速了，速限 ${limit}`;
    }
    if (settings.voice) speak(text);
  }
}

// ── 訊息 ──────────────────────────────────────────
function appendMessage(m) {
  const li = document.createElement('li');
  const who = document.createElement('small');
  const time = new Date(m.ts).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
  li.classList.toggle('mine', m.id === myId);
  const slot = members.get(m.id)?.slot;
  if (slot !== undefined) li.style.setProperty('--c', colorOf(slot));
  who.textContent = m.id === myId ? time : `${m.name}　${time}`;
  li.append(who, m.text);
  $('messages').append(li);
  $('messages').scrollTop = $('messages').scrollHeight;

  const feed = $('feed');
  // 正在往上翻舊訊息時，不要把畫面拉回最新
  const atEnd = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
  const line = document.createElement('li');
  const name = document.createElement('b');
  if (slot !== undefined) line.style.setProperty('--c', colorOf(slot));
  name.textContent = m.id === myId ? '我：' : `${m.name}：`;
  line.append(name, m.text);
  feed.append(line);
  fitFeed(atEnd);
}
function fitFeed(toEnd) {
  const feed = $('feed');
  feed.classList.toggle('is-full', feed.scrollHeight > feed.clientHeight + 1);
  if (toEnd) feed.scrollTop = feed.scrollHeight;
}
// 手機轉向、選完路線後重新出現時，回到最新一則
new ResizeObserver(() => fitFeed(true)).observe($('feed'));
function onChat(m) {
  appendMessage(m);
  if (m.id === myId) return;
  if (settings.read) {
    voice.chime();
    speak(`${m.name}說，${m.text}`, true);
  }
  if ($('chat').open) return;
  $('unread').textContent = ++unread;
  $('unread').hidden = false;
}
function sendChat(text) {
  if (!text.trim()) return;
  const sent = net.send({ t: 'chat', text }, true);
  if (!sent) toast('現在沒有訊號，連上後會自動送出');
}
for (const text of QUICK) {
  const b = document.createElement('button');
  b.textContent = text;
  b.onclick = () => {
    sendChat(text);
    $('chat').close();
  };
  $('quick').append(b);
}
$('chat-form').onsubmit = (e) => {
  e.preventDefault();
  sendChat($('chat-input').value);
  $('chat-input').value = '';
};
$('chat-btn').onclick = () => {
  unread = 0;
  $('unread').hidden = true;
  $('chat').showModal();
  $('messages').scrollTop = $('messages').scrollHeight;
};

// ── 麥克風 ────────────────────────────────────────
$('mic').onclick = async () => {
  if (voice.micOn) return voice.stopMic();
  $('mic').disabled = true;
  try {
    await voice.startMic();
  } catch (e) {
    toast(
      e.name === 'NotAllowedError'
        ? '麥克風被關閉了。請到手機設定允許瀏覽器使用麥克風。'
        : '麥克風打不開，可能正被其他 App 使用。',
      8000,
    );
  }
  $('mic').disabled = false;
};
const micLabel = (talking) => {
  $('mic').setAttribute('aria-pressed', voice.micOn);
  $('mic').classList.toggle('is-talking', talking && voice.micOn);
  $('mic-label').textContent = !voice.micOn ? '開麥克風' : talking ? '說話中' : '麥克風已開';
};
voice.addEventListener('mic', () => micLabel(false));
voice.addEventListener('talking', ({ detail }) => micLabel(detail));

// ── 邀請與設定 ────────────────────────────────────
$('room-btn').onclick = async () => {
  const code = $('room-code').textContent;
  // 最後那段讓 LINE 直接用手機的瀏覽器打開，其他 App 會忽略
  const url = `${location.origin}/?r=${code}&openExternalBrowser=1`;
  if (navigator.share) {
    try {
      return await navigator.share({ title: '一起騎', text: `加入我的車隊，代碼 ${code}`, url });
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('邀請連結已複製，貼給朋友就能加入');
  } catch {
    toast(`把這個連結傳給朋友：${url}`, 15_000);
  }
};

$('speech-test').onclick = () => {
  $('speech-status').textContent = '準備中…';
  speak('有聽到這句話，就代表語音正常');
};
for (const [id, prop] of [['set-voice', 'voice'], ['set-read', 'read']]) {
  $(id).checked = settings[prop];
  $(id).onchange = () => {
    settings[prop] = $(id).checked;
    saveSettings();
  };
}
$('settings-btn').onclick = () => $('settings').showModal();
$('leave').onclick = () => {
  net.leave();
  showHome();
  setInvited(false);
  history.replaceState(null, '', '/');
};
document.querySelectorAll('dialog').forEach((d) => {
  d.addEventListener('click', (e) => {
    if (e.target === d || e.target.closest('[data-close]')) d.close();
  });
});

// ── 螢幕保持亮著、切回來時恢復 ────────────────────
let wakeLock = null;
async function keepAwake() {
  try {
    if (wakeLock && !wakeLock.released) return;
    wakeLock = await navigator.wakeLock?.request('screen');
    if (!wakeLock) throw new Error('unsupported');
  } catch {
    wakeLock = null;
    toast('這支手機不能自動保持螢幕亮著，請到設定把「自動鎖定」調長一點。', 8000);
  }
}
// ── 黑畫面模式：螢幕全黑但沒有鎖定，定位和語音才不會停 ──
const HOLD_MS = 1500;
let holdTimer;
function closeDark() {
  clearTimeout(holdTimer);
  $('dark').hidden = true;
  $('dark').classList.remove('is-held');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
$('dark-btn').onclick = async () => {
  $('settings').close();
  if (!wakeLock || wakeLock.released) await keepAwake();
  if (!wakeLock || wakeLock.released) return; // 保持不了螢幕，黑畫面反而會讓人以為還在定位
  $('dark').hidden = false;
  document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
};
// 要按住才解除，放口袋時才不會誤觸
$('dark').onpointerdown = () => {
  clearTimeout(holdTimer);
  $('dark').classList.add('is-held');
  holdTimer = setTimeout(closeDark, HOLD_MS);
};
$('dark').onpointerup = $('dark').onpointercancel = $('dark').onpointerleave = () => {
  clearTimeout(holdTimer);
  $('dark').classList.remove('is-held');
};
$('dark').oncontextmenu = (e) => e.preventDefault();

let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (myId === null) return;
  net.send({ t: 'away', on: document.hidden });
  if (document.hidden) return void (hiddenAt = Date.now());
  const mins = Math.floor((Date.now() - hiddenAt) / 60_000);
  if (hiddenAt && mins >= 1) {
    toast(`剛剛離開畫面 ${mins} 分鐘，這段時間朋友看不到你在哪，測速也沒有提醒。要收手機，請到右上角設定按「黑畫面模式」。`, 12_000);
  }
  keepAwake();
  voice.resume();
  net.wake();
  startGps();
});
document.addEventListener('pointerdown', () => voice.resume(), { passive: true });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

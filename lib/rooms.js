// 車隊（房間）狀態。全部只放在記憶體，不寫入硬碟：車隊散了資料就消失。
import { createHash, randomInt } from 'node:crypto';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 去掉容易看錯的 0 O 1 I L
export const CODE_LENGTH = 6;
export const MAX_MEMBERS = 20;
const CHAT_KEEP = 100;
const EMPTY_ROOM_TTL = 2 * 3600e3; // 全員離線多久後解散
const OFFLINE_MEMBER_TTL = 60 * 60e3; // 斷線的人保留最後位置多久

export const cleanText = (v, max) =>
  typeof v === 'string'
    ? [...v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()].slice(0, max).join('')
    : '';

export const normalizeCode = (v) => (typeof v === 'string' ? v.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');
const validCode = (c) => c.length === CODE_LENGTH && [...c].every((x) => CODE_CHARS.includes(x));

const sameName = (a, b) => [a, b].map((n) => n.normalize('NFKC').replace(/\s/g, '').toLowerCase()).every((n, _, all) => n === all[0]);

const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);

export function cleanLocation(m) {
  const lat = num(m.lat, -90, 90);
  const lng = num(m.lng, -180, 180);
  if (lat === null || lng === null) return null;
  return { lat, lng, spd: num(m.spd, 0, 500), hdg: num(m.hdg, 0, 360), acc: num(m.acc, 0, 1e5) };
}

export class RoomStore {
  constructor(now = Date.now) {
    this.now = now;
    this.rooms = new Map();
  }

  #newCode() {
    let code;
    do code = Array.from({ length: CODE_LENGTH }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
    while (this.rooms.has(code));
    return code;
  }

  /**
   * mode: create 開新車隊｜join 用代碼加入｜rejoin 斷線重連
   * （伺服器重開後記憶體會清空，rejoin 會用原代碼把車隊重建回來）
   */
  join({ mode, code, key, name }) {
    if (typeof key !== 'string' || key.length < 16 || key.length > 100) return { error: 'bad_request' };
    const cleanName = cleanText(name, 12);
    if (!cleanName) return { error: 'name_required' };

    let room;
    if (mode === 'create') {
      room = this.#create(this.#newCode());
    } else {
      const c = normalizeCode(code);
      room = this.rooms.get(c);
      if (!room && mode === 'rejoin' && validCode(c)) room = this.#create(c);
      if (!room) return { error: 'room_not_found' };
    }

    // 對外的 id 是金鑰的雜湊，別人看得到 id 也無法冒充你
    const id = createHash('sha256').update(key).digest('hex').slice(0, 12);
    // 同一支手機換瀏覽器會拿到不同金鑰，用名字認人：舊的已斷線就換成新的，還在線上就請他換名字
    const twins = [...room.members.values()].filter((m) => m.id !== id && sameName(m.name, cleanName));
    if (twins.some((m) => m.online)) return { error: 'name_taken' };
    for (const m of twins) room.members.delete(m.id);

    let member = room.members.get(id);
    if (!member) {
      if (room.members.size >= MAX_MEMBERS) return { error: 'room_full' };
      const used = new Set([...room.members.values()].map((m) => m.slot));
      let slot = 0;
      while (used.has(slot)) slot++;
      member = { id, slot, name: cleanName, loc: null, online: false, seen: this.now(), conn: null };
      room.members.set(id, member);
    }
    member.name = cleanName;
    member.online = true;
    member.away = false;
    member.seen = this.now();
    room.emptySince = null;
    return { room, member, removed: twins };
  }

  #create(code) {
    const room = { code, members: new Map(), chat: [], nextMid: 1, emptySince: null };
    this.rooms.set(code, room);
    return room;
  }

  disconnect(room, member) {
    member.online = false;
    member.conn = null;
    member.seen = this.now();
    this.#checkEmpty(room);
  }

  leave(room, member) {
    room.members.delete(member.id);
    this.#checkEmpty(room);
  }

  #checkEmpty(room) {
    if (![...room.members.values()].some((m) => m.online)) room.emptySince ??= this.now();
  }

  addChat(room, member, text) {
    const clean = cleanText(text, 300);
    if (!clean) return null;
    const msg = { mid: room.nextMid++, id: member.id, name: member.name, text: clean, ts: this.now() };
    room.chat.push(msg);
    if (room.chat.length > CHAT_KEEP) room.chat.shift();
    return msg;
  }

  /** 清掉過期的車隊與離線太久的人；回傳被移除的人，讓伺服器通知其他人 */
  sweep() {
    const t = this.now();
    const removed = [];
    for (const room of this.rooms.values()) {
      if (room.emptySince !== null && t - room.emptySince > EMPTY_ROOM_TTL) {
        this.rooms.delete(room.code);
        continue;
      }
      for (const m of room.members.values()) {
        if (!m.online && t - m.seen > OFFLINE_MEMBER_TTL) {
          room.members.delete(m.id);
          removed.push({ room, member: m });
        }
      }
    }
    return removed;
  }
}

export const publicMember = (m, now = Date.now()) => ({
  id: m.id, slot: m.slot, name: m.name, online: m.online, away: !!m.away,
  // 傳「幾毫秒前」而不是時間點，手機時鐘不準也不影響
  loc: m.loc && { ...m.loc, ts: undefined, age: now - m.loc.ts },
});

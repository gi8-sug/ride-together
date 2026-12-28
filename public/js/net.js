// 連線：沒訊號時自動重連，沒送出的訊息先排隊
const PING_MS = 5_000;
const DEAD_MS = 12_000;

export class Net extends EventTarget {
  constructor(join) {
    super();
    this.joinInfo = join; // { mode, code, key, name }
    this.queue = [];
    this.retry = 0;
    this.joined = false;
    this.stopped = false;
    this.timer = setInterval(() => this.#watchdog(), PING_MS);
    addEventListener('online', (this.onOnline = () => this.wake()));
    this.#connect();
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  #connect() {
    clearTimeout(this.retryTimer);
    if (this.stopped) return;
    this.lastHeard = Date.now();
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'join', ...this.joinInfo }));
    ws.onmessage = ({ data }) => {
      this.lastHeard = Date.now();
      if (typeof data !== 'string') {
        const bytes = new Uint8Array(data);
        return this.#emit('audio', { slot: bytes[0], packet: bytes.slice(1) });
      }
      const msg = JSON.parse(data);
      if (msg.t === 'welcome') {
        this.joined = true;
        this.retry = 0;
        this.joinInfo = { ...this.joinInfo, mode: 'rejoin', code: msg.room };
        for (const m of this.queue.splice(0)) ws.send(JSON.stringify(m));
      } else if (msg.t === 'error') {
        this.stop();
      }
      this.#emit(msg.t, msg);
    };
    ws.onclose = ({ code }) => {
      if (code === 4001) {
        this.stop();
        return this.#emit('replaced');
      }
      this.#lost();
    };
  }

  #lost() {
    if (this.ws) this.ws.onopen = this.ws.onmessage = this.ws.onclose = null;
    this.ws?.close();
    this.ws = null;
    this.joined = false;
    if (this.stopped) return;
    this.#emit('offline');
    this.retryTimer = setTimeout(() => this.#connect(), Math.min(10_000, 1000 * 2 ** this.retry++));
  }

  #watchdog() {
    if (!this.ws) return;
    // 進山區時連線常常「看起來還在」其實已經斷了
    if (Date.now() - this.lastHeard > DEAD_MS) return this.#lost();
    if (this.joined) this.ws.send('{"t":"ping"}');
  }

  /** 手機重新亮起或恢復網路：馬上確認連線，不等排程 */
  wake() {
    if (this.stopped) return;
    if (!this.ws) {
      this.retry = 0;
      this.#connect();
    } else if (Date.now() - this.lastHeard > DEAD_MS) {
      this.retry = 0;
      this.#lost();
    }
  }

  /** 即時資料（位置）：沒連線就丟掉。keep 的（聊天）會排隊。回傳是否已送出 */
  send(msg, keep = false) {
    if (this.joined && this.ws?.readyState === 1) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    if (keep && this.queue.length < 20) this.queue.push(msg);
    return false;
  }

  sendAudio(packet) {
    // 上傳塞住時丟掉語音，避免延遲越來越長
    if (this.joined && this.ws?.readyState === 1 && this.ws.bufferedAmount < 16_384) this.ws.send(packet);
  }

  leave() {
    this.send({ t: 'leave' });
    this.stop();
  }

  stop() {
    this.stopped = true;
    this.joined = false;
    clearInterval(this.timer);
    clearTimeout(this.retryTimer);
    removeEventListener('online', this.onOnline);
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
  }
}

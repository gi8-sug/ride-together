// 唸出文字。瀏覽器內建的語音偶爾會卡住不出聲，所以自己排隊、逾時就重來，真的不行要讓人知道。
const START_MS = 5000; // 這麼久還沒開始唸＝卡住
const MAX_CHATS = 4; // 訊息太多時只唸最近幾則，不要一路唸舊的

export function pickVoice(voices) {
  const lang = (v) => v.lang.replace('_', '-').toLowerCase();
  const local = (list) => list.find((v) => v.localService) ?? list[0];
  return local(voices.filter((v) => lang(v) === 'zh-tw')) ?? local(voices.filter((v) => /^(zh|cmn)/.test(lang(v)))) ?? null;
}

export class Speaker extends EventTarget {
  #queue = [];
  #current = null;
  #timer = null;

  constructor(synth = globalThis.speechSynthesis, Utterance = globalThis.SpeechSynthesisUtterance) {
    super();
    this.synth = synth;
    this.Utterance = Utterance;
    synth?.getVoices(); // 有些瀏覽器要先問一次才會載入
  }

  /** 測速和導航（isChat = false）優先，會打斷正在唸的訊息，之後再把訊息重唸 */
  say(text, isChat = false) {
    if (!this.synth) return void this.#report('unsupported');
    const item = { text, isChat, tries: 0 };
    if (isChat) {
      this.#queue.push(item);
      const chats = this.#queue.filter((i) => i.isChat);
      if (chats.length > MAX_CHATS) this.#queue.splice(this.#queue.indexOf(chats[0]), 1);
    } else {
      const at = this.#queue.findIndex((i) => i.isChat);
      this.#queue.splice(at < 0 ? this.#queue.length : at, 0, item);
      if (this.#current?.isChat) {
        this.#queue.splice(this.#queue.indexOf(item) + 1, 0, this.#current);
        return this.#restart();
      }
    }
    this.#next();
  }

  #report(status) {
    this.dispatchEvent(new CustomEvent('status', { detail: status }));
  }

  /** 清掉瀏覽器目前的狀態。清完馬上唸會被吃掉，要等一下 */
  #restart() {
    clearTimeout(this.#timer);
    this.#current = { waiting: true };
    this.synth.cancel();
    this.#timer = setTimeout(() => this.#done(this.#current), 200);
  }

  #done(item) {
    if (this.#current !== item) return; // 已經被打斷的，晚到的通知不理會
    clearTimeout(this.#timer);
    this.#current = null;
    this.#next();
  }

  #next() {
    if (this.#current || !this.#queue.length) return;
    const item = (this.#current = this.#queue.shift());
    const u = (item.utterance = new this.Utterance(item.text)); // 留著參照，否則有些瀏覽器會唸到一半消失
    const voices = this.synth.getVoices();
    const voice = pickVoice(voices);
    if (voice) u.voice = voice;
    u.lang = voice?.lang ?? 'zh-TW';
    u.rate = 1.1;
    u.onstart = () => {
      if (this.#current !== item) return;
      this.#report('speaking');
      item.startedAt = Date.now();
      clearTimeout(this.#timer);
      // 有些瀏覽器唸完不會通知
      this.#timer = setTimeout(() => this.#restart(), 8000 + item.text.length * 500);
    };
    u.onend = () => {
      // 沒有中文語音的裝置會「一開始就唸完」，其實沒出聲
      if (this.#current === item && item.text.length > 3 && Date.now() - item.startedAt < 150) this.#report('silent');
      this.#done(item);
    };
    u.onerror = (e) => {
      if (this.#current !== item) return;
      this.#report(e.error === 'not-allowed' ? 'blocked' : voices.length && !voice ? 'no-voice' : 'failed');
      this.#done(item);
    };
    this.#timer = setTimeout(() => {
      if (item.tries++ < 1) this.#queue.unshift(item);
      else this.#report(voices.length && !voice ? 'no-voice' : 'silent');
      this.#restart();
    }, START_MS);
    if (this.synth.paused) this.synth.resume();
    this.synth.speak(u);
  }
}

// 從 IG、LINE 等 App 點連結時，開的是它們內建的瀏覽器：常常不能唸文字、用麥克風或定位。
const APPS = [[/Instagram/, 'Instagram'], [/Barcelona/, 'Threads'], [/\bLine\//i, 'LINE'], [/FBAN|FBAV|FB_IAB|Messenger/, 'Facebook'], [/MicroMessenger/, '微信'], [/; wv\)/, '這個 App']];

/** 在內建瀏覽器裡就回傳 { app, href }；href 是能跳到外部瀏覽器的連結，沒有就是 null */
export function inApp(ua, url) {
  const app = APPS.find(([re]) => re.test(ua))?.[1];
  if (!app) return null;
  if (app === 'LINE') {
    const u = new URL(url);
    u.searchParams.set('openExternalBrowser', '1'); // LINE 看到這個就會改用手機的瀏覽器
    return { app, href: u.href };
  }
  const href = /Android/.test(ua)
    ? `intent://${url.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url)};end`
    : null;
  return { app, href };
}

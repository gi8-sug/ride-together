import test from 'node:test';
import assert from 'node:assert/strict';
import { inApp } from '../public/js/inapp.js';

const URL_ = 'https://ride.example/?r=ABC234';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; SM-S921B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36';
test('認得出 App 內建的瀏覽器，帶著車隊代碼跳到外部', () => {
  const ig = inApp(`${ANDROID} Instagram 400.0.0 Android`, URL_);
  assert.equal(ig.app, 'Instagram');
  assert.ok(ig.href.startsWith('intent://ride.example/?r=ABC234#Intent;scheme=https;package=com.android.chrome;'));
  assert.equal(inApp(`${ANDROID} Line/15.0.0/IAB`, URL_).href, `${URL_}&openExternalBrowser=1`);
  const ios = inApp('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 400.0.0', URL_);
  assert.deepEqual(ios, { app: 'Instagram', href: null });
  // 一般瀏覽器不能誤判
  for (const ua of [
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  ]) assert.equal(inApp(ua, URL_), null, ua);
});

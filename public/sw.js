'use strict';

/**
 * 길안심 서비스 워커
 * - 앱 셸(정적 파일)은 캐시해서 오프라인이거나 신호가 약한 곳에서도 화면이 열리도록 함
 * - API(/api/...)는 항상 네트워크를 우선 사용해서 최신 신고 데이터를 반영함
 *   (실시간 위험 정보이기 때문에 오래된 캐시를 보여주면 안전에 문제가 될 수 있음)
 */

const CACHE_VERSION = 'gilansim-v2';
const APP_SHELL = [
  '/',
  '/index.html',
  '/css/app.css',
  '/js/app.js',
  '/js/icons.js',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // API 요청: 네트워크 우선, 실패하면 에러를 그대로 전달 (오래된 위험 정보 캐시 방지)
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(request).catch(() =>
        new Response(JSON.stringify({ error: '오프라인 상태예요. 네트워크 연결을 확인해 주세요.' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' }
        })
      )
    );
    return;
  }

  // 정적 파일/화면: 네트워크 우선. 온라인 상태면 항상 최신 파일을 받아오고,
  // 완전히 오프라인이거나 요청이 실패할 때만 캐시로 대체함.
  // (캐시를 우선 사용하면, 서버가 재시작 중일 때 받은 느리거나 불완전한 응답이
  //  캐시에 그대로 남아 서버가 정상화된 뒤에도 깨진 화면이 계속 보이는 문제가 있었음)
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || caches.match('/index.html')))
  );
});

'use strict';

/**
 * 길안심 - 아이콘 세트
 * 외부 아이콘 폰트/CDN 없이, 직접 그린 심플한 선(line) 아이콘만 사용합니다.
 * (모바일 환경에서 외부 리소스 로딩 실패 위험을 없애기 위한 선택)
 */

(() => {
  const PATHS = {
    cane: '<circle cx="12" cy="6.2" r="2.1"/><path d="M12 8.3 8.8 18.5"/><path d="M8.8 18.5 6.5 21"/><path d="M12.6 8.6 15.6 15"/>',
    home: '<path d="M4 11.5 12 4l8 7.5"/><path d="M6 10.2V20h5v-6h2v6h5V10.2"/>',
    pin: '<path d="M12 21s7-6.7 7-11.8A7 7 0 0 0 5 9.2C5 14.3 12 21 12 21Z"/><circle cx="12" cy="9.3" r="2.3"/>',
    list: '<line x1="9" y1="6.5" x2="20" y2="6.5"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="17.5" x2="20" y2="17.5"/><circle cx="4.6" cy="6.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.6" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.6" cy="17.5" r="1.1" fill="currentColor" stroke="none"/>',
    gear: '<circle cx="12" cy="12" r="3.1"/><path d="M12 3v2.6M12 18.4V21M4.9 4.9l1.9 1.9M17.2 17.2l1.9 1.9M3 12h2.6M18.4 12H21M4.9 19.1l1.9-1.9M17.2 6.8l1.9-1.9"/>',
    play: '<path d="M7.5 4.8 19 12 7.5 19.2Z"/>',
    pause: '<rect x="6" y="4.8" width="4" height="14.4" rx="1.2"/><rect x="14" y="4.8" width="4" height="14.4" rx="1.2"/>',
    refresh: '<path d="M4.5 12a7.5 7.5 0 0 1 12.8-5.3L19.5 8.2"/><path d="M19.5 4.5v3.7h-3.7"/><path d="M19.5 12a7.5 7.5 0 0 1-12.8 5.3L4.5 15.8"/><path d="M4.5 19.5v-3.7h3.7"/>',
    camera: '<path d="M4 8.2h3L8.4 6h7.2L17 8.2h3a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.2a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3.2"/>',
    image: '<rect x="3.5" y="4.8" width="17" height="14.4" rx="2"/><circle cx="8.6" cy="9.6" r="1.5"/><path d="m4.3 16.8 4.6-4.6 3.3 3.3 4-4.6 3.5 3.9"/>',
    close: '<line x1="6.5" y1="6.5" x2="17.5" y2="17.5"/><line x1="17.5" y1="6.5" x2="6.5" y2="17.5"/>',
    shield: '<path d="M12 3.2 5.5 6v6.1c0 4.2 2.9 7.2 6.5 8.7 3.6-1.5 6.5-4.5 6.5-8.7V6L12 3.2Z"/>',
    compass: '<circle cx="12" cy="12" r="8.3"/><path d="m14.6 9.4-1.5 4.3-4.3 1.5 1.5-4.3Z"/>',
    'alert-triangle': '<path d="M12 4.2 2.8 19.8h18.4Z"/><line x1="12" y1="10.2" x2="12" y2="14.8"/><circle cx="12" cy="17.2" r="0.9" fill="currentColor" stroke="none"/>',
    'signal-off': '<line x1="3" y1="3" x2="21" y2="21"/><path d="M5.3 12.2a9.7 9.7 0 0 1 3.4-3.1M18.7 12.2a9.7 9.7 0 0 0-3.7-3.4M9.2 15.8a4.8 4.8 0 0 1 5.6 0"/><circle cx="12" cy="19" r="0.9" fill="currentColor" stroke="none"/>',
    broadcast: '<circle cx="12" cy="16.2" r="2"/><path d="M8.7 12.8a4.7 4.7 0 0 1 6.6 0M6 9.6a8.3 8.3 0 0 1 12 0"/>',
    grid: '<rect x="4" y="4" width="6.2" height="6.2" rx="1.1"/><rect x="13.8" y="4" width="6.2" height="6.2" rx="1.1"/><rect x="4" y="13.8" width="6.2" height="6.2" rx="1.1"/><rect x="13.8" y="13.8" width="6.2" height="6.2" rx="1.1" stroke-dasharray="2.4 2.4"/>',
    cone: '<path d="M12 3.5 7.8 19.5h8.4Z"/><line x1="9.1" y1="13.4" x2="14.9" y2="13.4"/><line x1="6.2" y1="19.5" x2="17.8" y2="19.5"/>',
    box: '<path d="M3.3 8 12 3.8 20.7 8 12 12.2Z"/><path d="M3.3 8v8.2L12 20.2l8.7-4V8"/><line x1="12" y1="12.2" x2="12" y2="20.2"/>',
    crack: '<circle cx="12" cy="12" r="8.3"/><path d="M8 10 10.3 12.6 8.7 15.2M14 9l1.9 3-1.4 3"/>',
    'alert-circle': '<circle cx="12" cy="12" r="8.3"/><line x1="12" y1="7.6" x2="12" y2="13"/><circle cx="12" cy="16.2" r="0.9" fill="currentColor" stroke="none"/>'
  };

  function svg(name) {
    const inner = PATHS[name] || PATHS['alert-circle'] || '';
    return `<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`;
  }

  function boot() {
    document.querySelectorAll('[data-icon]').forEach((el) => {
      el.innerHTML = svg(el.dataset.icon);
    });
  }

  window.Icons = { svg, names: Object.keys(PATHS), boot };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

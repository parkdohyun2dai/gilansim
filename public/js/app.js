'use strict';

/**
 * 길안심 - 클라이언트 앱 로직
 * 순수 Vanilla JS. 빌드 과정 없이 그대로 브라우저에서 동작합니다.
 */

(() => {
  // ===========================================================================
  // 공통 상수 / 헬퍼
  // ===========================================================================

  const TYPE_META = {
    TACTILE_BLOCK_DAMAGE: { label: '점자블록 파손', icon: 'grid' },
    CONSTRUCTION: { label: '공사 현장', icon: 'cone' },
    OBSTACLE: { label: '통행 장애물', icon: 'box' },
    ROAD_DAMAGE: { label: '보도 파손', icon: 'crack' },
    OTHER: { label: '기타 위험', icon: 'alert-triangle' }
  };

  const HERO_ICON_BY_MODE = {
    idle: 'compass',
    active: 'compass',
    warning: 'alert-triangle',
    degraded: 'signal-off'
  };

  const STATUS_META = {
    PENDING: { label: '대기', badge: 'badge--neutral' },
    VERIFIED: { label: '검증됨', badge: 'badge--success' },
    RESOLVED: { label: '해결됨', badge: 'badge--neutral' }
  };

  const SETTINGS_KEY = 'gilansim:settings';
  const DEFAULT_SETTINGS = {
    vibration: true,
    voice: true,
    radius: 150,
    alertDistance: 25
  };

  const BRACELET_CODE_KEY = 'gilansim:braceletCode';
  const ADMIN_TOKEN_KEY = 'gilansim:adminToken';
  const BRACELET_LOCATION_PUSH_INTERVAL_MS = 5000;
  const BRACELET_CONNECTION_POLL_INTERVAL_MS = 10000;

  const RING_CIRCUMFERENCE = 264;
  const NEARBY_POLL_INTERVAL_MS = 12000;
  const HEALTH_POLL_INTERVAL_MS = 15000;
  const ALERT_COOLDOWN_MS = 20000;

  const $ = (id) => document.getElementById(id);

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_SETTINGS, ...parsed };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(settings) {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* localStorage 를 사용할 수 없어도 앱은 계속 동작해야 함 */
    }
  }

  async function apiRequest(path, options = {}) {
    const response = await fetch(path, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      credentials: 'same-origin',
      ...options
    });
    let body = null;
    const text = await response.text();
    if (text) {
      try { body = JSON.parse(text); } catch { body = null; }
    }
    if (!response.ok) {
      const message = (body && body.error) || `요청이 실패했어요. (${response.status})`;
      const error = new Error(message);
      error.status = response.status;
      throw error;
    }
    return body;
  }

  function formatDistance(meters) {
    if (meters == null || Number.isNaN(meters)) return '-';
    if (meters < 1000) return `${Math.round(meters)}m`;
    return `${(meters / 1000).toFixed(1)}km`;
  }

  function formatRelativeTime(isoString) {
    const diffMs = Date.now() - new Date(isoString).getTime();
    const minutes = Math.floor(diffMs / 60000);
    if (minutes < 1) return '방금 전';
    if (minutes < 60) return `${minutes}분 전`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}시간 전`;
    const days = Math.floor(hours / 24);
    return `${days}일 전`;
  }

  function escapeHtml(text) {
    return String(text || '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  // GeolocationPositionError.code: 1=PERMISSION_DENIED, 2=POSITION_UNAVAILABLE, 3=TIMEOUT
  // 원인마다 사용자가 해야 할 행동이 다르기 때문에 메시지를 구분해서 안내한다.
  function describeGeolocationError(error) {
    if (!window.isSecureContext) {
      return '위치 확인은 보안 연결(https)에서만 가능해요. 주소가 https로 시작하는지 확인해 주세요.';
    }
    switch (error && error.code) {
      case 1:
        return '위치 권한이 거부됐어요. 브라우저 설정에서 이 사이트의 위치 접근을 허용해 주세요.';
      case 2:
        return '현재 위치를 확인할 수 없어요. GPS 신호가 약한 곳(실내, 지하 등)이라면 밖으로 나가서 다시 시도해 주세요.';
      case 3:
        return '위치 확인이 너무 오래 걸려요. 신호가 좋은 곳에서 다시 시도해 주세요.';
      default:
        return '위치 정보를 가져오지 못했어요. 위치 권한과 GPS 상태를 확인해 주세요.';
    }
  }

  // icons.js 로딩이 네트워크 문제 등으로 실패해도 앱 전체가 멈추지 않도록 하는 안전 장치.
  // (아이콘이 하나 안 보이는 것보다, 카메라/신고 등 핵심 기능이 먹통이 되는 게 훨씬 큰 문제이기 때문)
  function iconSvg(name) {
    if (window.Icons && typeof window.Icons.svg === 'function') {
      try {
        return window.Icons.svg(name);
      } catch {
        /* 아이콘 렌더링 실패는 무시하고 빈 아이콘으로 대체 */
      }
    }
    return '';
  }

  // ===========================================================================
  // 토스트 알림
  // ===========================================================================

  const Toast = {
    region: null,
    init() { this.region = $('toast-region'); },
    show(message, variant = 'default', duration = 3200) {
      if (!this.region) return;
      const el = document.createElement('div');
      el.className = `toast${variant !== 'default' ? ` toast--${variant}` : ''}`;
      el.textContent = message;
      this.region.appendChild(el);
      window.setTimeout(() => el.remove(), duration);
    }
  };

  // ===========================================================================
  // 탭 내비게이션
  // ===========================================================================

  const Tabs = {
    currentTarget: 'home',

    init() {
      document.querySelectorAll('.tab-bar__item').forEach((btn) => {
        btn.addEventListener('click', () => this.activate(btn.dataset.target));
      });
    },
    activate(target) {
      this.currentTarget = target;
      document.querySelectorAll('.tab-bar__item').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.target === target);
      });
      document.querySelectorAll('.screen').forEach((screen) => {
        screen.hidden = screen.dataset.screen !== target;
      });
      if (target === 'history') History.refresh();
      if (target === 'settings') Settings.refreshServerInfo();
      window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
    }
  };

  // ===========================================================================
  // 알림(진동/음성/팔찌)
  // ===========================================================================

  const Alerts = {
    lastSpokenAt: 0,

    vibrate(pattern) {
      if (!AppState.settings.vibration) return;
      if (navigator.vibrate) {
        try { navigator.vibrate(pattern); } catch { /* 일부 기기 미지원 */ }
      }
    },

    speak(text) {
      if (!AppState.settings.voice) return;
      if (!('speechSynthesis' in window)) return;
      const now = Date.now();
      if (now - this.lastSpokenAt < 4000) return; // 너무 잦은 발화 방지
      this.lastSpokenAt = now;
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = 'ko-KR';
        utter.rate = 1.02;
        window.speechSynthesis.speak(utter);
      } catch { /* 음성 합성 미지원 브라우저 대비 */ }
    },

    hazardWarning(hazard) {
      const meta = TYPE_META[hazard.type] || TYPE_META.OTHER;
      this.vibrate([220, 120, 220, 120, 220]);
      this.speak(`${Math.round(hazard.distanceMeters)}미터 앞, ${meta.label} 위험 지점이에요. 주의하세요.`);
      Toast.show(`${formatDistance(hazard.distanceMeters)} 앞 ${meta.label} 위험!`, 'warning', 4200);
    }
  };

  // ===========================================================================
  // 진동 팔찌 연동
  //
  // 팔찌(ESP32)는 앱과 직접 연결되지 않는다. 앱은 팔찌 코드를 등록해두고
  // 안전 동행 중 위치를 서버에 계속 올려두면, 팔찌는 그 코드로 서버에
  // "내 위치 기준 위험해?" 를 스스로 물어본다. 여기서는 (1) 코드 등록/해제,
  // (2) 최근 위치를 서버로 올려주기, (3) 팔찌가 최근에 서버에 접속했는지
  // (진짜 페어링은 아니지만 그와 비슷한 "연결됨" 표시)를 담당한다.
  // ===========================================================================

  const Bracelet = {
    code: null,
    connectionTimer: null,

    loadCode() {
      try {
        return localStorage.getItem(BRACELET_CODE_KEY) || null;
      } catch {
        return null;
      }
    },

    saveCode(code) {
      try {
        if (code) localStorage.setItem(BRACELET_CODE_KEY, code);
        else localStorage.removeItem(BRACELET_CODE_KEY);
      } catch { /* localStorage 미지원 환경에서도 앱은 계속 동작해야 함 */ }
    },

    init() {
      this.code = this.loadCode();
      const input = $('bracelet-code-input');
      const btn = $('bracelet-register-btn');
      if (input && this.code) input.value = this.code;
      if (btn) btn.addEventListener('click', () => this.onRegisterClick());
      this.renderStatus();
      if (this.code) this.startConnectionPolling();
    },

    onRegisterClick() {
      const input = $('bracelet-code-input');
      if (!input) return;
      const value = input.value.trim();

      if (this.code && value === this.code) {
        // 이미 등록된 코드를 다시 누르면 등록 해제로 처리한다.
        this.code = null;
        this.saveCode(null);
        this.stopConnectionPolling();
        this.renderStatus();
        Toast.show('팔찌 등록을 해제했어요.', 'default');
        return;
      }

      if (!/^[A-Za-z0-9_-]{1,40}$/.test(value)) {
        Toast.show('팔찌 코드는 영문/숫자/-/_ 조합으로 입력해 주세요.', 'danger');
        return;
      }

      this.code = value;
      this.saveCode(value);
      this.renderStatus();
      this.startConnectionPolling();
      Toast.show(`팔찌 코드 "${value}"를 등록했어요.`, 'success');
    },

    // 안전 동행을 끌 때 서버에 저장해둔 위치를 지운다. 위치를 지우지 않으면
    // 팔찌가 유효 시간(수 분)이 지나기 전까지 계속 마지막 위치 기준으로
    // 진동을 울려서, 사용자가 안전 동행을 껐는데도 팔찌만 계속 우는 문제가 있었다.
    async clearLocation() {
      if (!this.code) return;
      try {
        await apiRequest(`/api/bracelets/${encodeURIComponent(this.code)}/location`, { method: 'DELETE' });
      } catch { /* 위치 삭제 실패해도 일정 시간 뒤 자연스럽게 오래된 위치로 처리됨 */ }
    },

    // 안전 동행 중 확인된 최신 위치를 서버에 올려서, 팔찌가 이 위치 기준으로
    // 위험 여부를 물어볼 수 있게 한다.
    async pushLocation(position) {
      if (!this.code || !position) return;
      try {
        await apiRequest(`/api/bracelets/${encodeURIComponent(this.code)}/location`, {
          method: 'POST',
          body: JSON.stringify({
            latitude: position.latitude,
            longitude: position.longitude,
            accuracyMeters: position.accuracy,
            // 팔찌가 진동할 기준 거리를 앱의 "알림 시작 거리" 설정과 항상
            // 똑같이 맞추기 위해 매번 같이 보낸다.
            alertDistanceMeters: AppState.settings.alertDistance
          })
        });
      } catch { /* 위치 전송 실패는 조용히 무시하고 다음 주기에 다시 시도 */ }
    },

    // 안전 동행을 끌 때 서버에 남은 위치를 지운다. 지우지 않으면 서버가
    // 한동안(최대 몇 분) 예전 위치를 유효하다고 보고 팔찌에게 계속 위험
    // 여부를 답해줘서, 안전 동행을 꺼도 팔찌가 계속 진동하는 문제가 있었다.
    async clearLocation() {
      if (!this.code) return;
      try {
        await apiRequest(`/api/bracelets/${encodeURIComponent(this.code)}/location`, { method: 'DELETE' });
      } catch { /* 실패해도 앱 종료 흐름을 막지 않음 */ }
    },

    startConnectionPolling() {
      this.stopConnectionPolling();
      this.pollConnection();
      this.connectionTimer = window.setInterval(() => this.pollConnection(), BRACELET_CONNECTION_POLL_INTERVAL_MS);
    },

    stopConnectionPolling() {
      if (this.connectionTimer) {
        window.clearInterval(this.connectionTimer);
        this.connectionTimer = null;
      }
    },

    async pollConnection() {
      if (!this.code) return;
      try {
        const data = await apiRequest(`/api/bracelets/${encodeURIComponent(this.code)}/connection`);
        this.renderStatus(data.connected);
      } catch {
        this.renderStatus(null); // 조회 실패는 "알 수 없음"으로 표시
      }
    },

    renderStatus(connected) {
      const badge = $('bracelet-badge');
      const btn = $('bracelet-register-btn');
      const hint = $('bracelet-status-hint');
      if (!badge) return;

      if (!this.code) {
        badge.textContent = '등록 안 됨';
        badge.className = 'badge badge--neutral';
        if (btn) btn.textContent = '등록';
        if (hint) hint.textContent = '등록된 팔찌가 없어요.';
        return;
      }

      if (btn) btn.textContent = '등록 해제';

      if (connected === true) {
        badge.textContent = '연결됨';
        badge.className = 'badge badge--success';
        if (hint) hint.textContent = `팔찌 "${this.code}"가 서버에 정상 접속 중이에요.`;
      } else if (connected === false) {
        badge.textContent = '응답 없음';
        badge.className = 'badge badge--danger';
        if (hint) hint.textContent = `팔찌 "${this.code}"의 응답이 없어요. 핫스팟과 팔찌 전원을 확인해 주세요.`;
      } else {
        badge.textContent = '확인 중';
        badge.className = 'badge badge--neutral';
        if (hint) hint.textContent = `팔찌 "${this.code}" 등록됨. 연결 상태를 확인하고 있어요.`;
      }
    }
  };

  // ===========================================================================
  // 전역 상태
  // ===========================================================================

  const AppState = {
    settings: loadSettings(),
    guardActive: false,
    watchId: null,
    position: null, // { latitude, longitude, accuracy }
    nearestHazard: null,
    ringAnimId: null,
    ringOffset: RING_CIRCUMFERENCE,
    lastAlertAt: 0,
    lastBraceletPushAt: 0,
    nearbyTimer: null,
    braceletKeepAliveTimer: null
  };

  // ===========================================================================
  // 연결 상태 표시 (헤더 상태 점)
  // ===========================================================================

  const ConnectionStatus = {
    dot: null,
    label: null,

    init() {
      this.dot = $('conn-dot');
      this.label = $('conn-label');
      this.poll();
      window.setInterval(() => this.poll(), HEALTH_POLL_INTERVAL_MS);
    },

    async poll() {
      try {
        await apiRequest('/api/health');
        this.setState('online', '서버 연결됨');
      } catch {
        this.setState('offline', '서버 연결 끊김');
      }
    },

    setState(state, label) {
      if (this.dot) this.dot.dataset.state = state;
      if (this.label) this.label.textContent = label;
    }
  };

  // ===========================================================================
  // 홈 화면
  // ===========================================================================

  const Home = {
    init() {
      $('toggle-guard-btn').addEventListener('click', () => this.toggleGuard());
      $('refresh-nearby-btn').addEventListener('click', () => this.pollNearby(true));
      this.renderIdle();
    },

    toggleGuard() {
      if (AppState.guardActive) this.stopGuard();
      else this.startGuard();
    },

    startGuard() {
      if (!('geolocation' in navigator)) {
        Toast.show('이 기기에서는 위치 확인을 지원하지 않아요.', 'danger');
        return;
      }
      AppState.guardActive = true;
      this.setHeroMode('active', '안전 동행이 켜졌어요', '주변 위험을 실시간으로 확인하고 있어요.');
      this.setToggleButton('pause', '안전 동행 끄기');
      this.startRingAnimation();

      AppState.watchId = navigator.geolocation.watchPosition(
        (pos) => this.onPosition(pos),
        (err) => this.onPositionError(err),
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );

      this.pollNearby();
      AppState.nearbyTimer = window.setInterval(() => this.pollNearby(), NEARBY_POLL_INTERVAL_MS);

      // GPS 위치가 실제로 바뀔 때만 팔찌로 전송하면, 실내에서 가만히 있을 때
      // 위치가 오래돼서(stale) 팔찌가 "위치 없음"으로 오판할 수 있다.
      // 그래서 위치 변화와 무관하게, 마지막으로 알고 있는 위치를 주기적으로
      // 계속 다시 보내는 타이머를 별도로 둔다.
      AppState.braceletKeepAliveTimer = window.setInterval(() => {
        if (Bracelet.code && AppState.position) {
          Bracelet.pushLocation(AppState.position);
        }
      }, BRACELET_LOCATION_PUSH_INTERVAL_MS);

      Toast.show('안전 동행을 시작했어요.', 'success');
    },

    stopGuard() {
      AppState.guardActive = false;
      if (AppState.watchId != null) {
        navigator.geolocation.clearWatch(AppState.watchId);
        AppState.watchId = null;
      }
      if (AppState.nearbyTimer) {
        window.clearInterval(AppState.nearbyTimer);
        AppState.nearbyTimer = null;
      }
      if (AppState.braceletKeepAliveTimer) {
        window.clearInterval(AppState.braceletKeepAliveTimer);
        AppState.braceletKeepAliveTimer = null;
      }
      Bracelet.clearLocation();
      this.stopRingAnimation();
      this.renderIdle();
      this.setToggleButton('play', '안전 동행 시작하기');
      Toast.show('안전 동행을 종료했어요.', 'default');
    },

    renderIdle() {
      this.setHeroMode('idle', '안전 동행이 꺼져 있어요', '시작하면 위치를 확인해서 주변 위험을 자동으로 알려드려요.');
      $('stat-accuracy').textContent = '-';
      $('stat-nearest').textContent = '-';
      $('nearby-summary').textContent = '안전 동행을 시작하면 표시돼요.';
      $('nearby-list').innerHTML = '<li class="empty-hint">아직 확인된 위험이 없어요.</li>';
      $('ring-fg').style.strokeDashoffset = String(RING_CIRCUMFERENCE);
    },

    setToggleButton(icon, label) {
      const btn = $('toggle-guard-btn');
      btn.innerHTML = `<span class="btn__icon">${iconSvg(icon)}</span> <span>${label}</span>`;
    },

    setHeroMode(mode, title, desc) {
      $('hero-card').dataset.mode = mode;
      $('hero-title').textContent = title;
      $('hero-desc').textContent = desc;
      $('hero-icon').innerHTML = iconSvg(HERO_ICON_BY_MODE[mode] || 'compass');
    },

    startRingAnimation() {
      this.stopRingAnimation();
      let offset = RING_CIRCUMFERENCE;
      const ringEl = $('ring-fg');
      AppState.ringAnimId = window.setInterval(() => {
        offset -= 8;
        if (offset <= 0) offset = RING_CIRCUMFERENCE;
        ringEl.style.strokeDashoffset = String(offset);
      }, 60);
    },

    stopRingAnimation() {
      if (AppState.ringAnimId) {
        window.clearInterval(AppState.ringAnimId);
        AppState.ringAnimId = null;
      }
    },

    onPosition(pos) {
      const { latitude, longitude, accuracy } = pos.coords;
      AppState.position = { latitude, longitude, accuracy };
      $('stat-accuracy').textContent = accuracy ? `±${Math.round(accuracy)}m` : '-';
      if (AppState.guardActive && $('hero-card').dataset.mode !== 'warning') {
        this.setHeroMode('active', '안전 동행 작동 중', '주변 위험을 실시간으로 확인하고 있어요.');
      }

      // 등록된 팔찌가 있으면 최신 위치를 서버로 올려서, 팔찌가 그 위치 기준으로
      // 위험 여부를 물어볼 수 있게 한다. 너무 자주 보내지 않도록 주기를 둔다.
      const now = Date.now();
      if (Bracelet.code && now - AppState.lastBraceletPushAt > BRACELET_LOCATION_PUSH_INTERVAL_MS) {
        AppState.lastBraceletPushAt = now;
        Bracelet.pushLocation(AppState.position);
      }
    },

    onPositionError(error) {
      console.error('[geolocation]', error);
      const message = describeGeolocationError(error);
      this.setHeroMode('degraded', '위치를 확인할 수 없어요', message);
      Toast.show(message, 'danger', 5000);
    },

    async pollNearby(manual = false) {
      if (!AppState.position) {
        if (manual) Toast.show('먼저 위치를 확인해 주세요.', 'default');
        return;
      }
      try {
        const { latitude, longitude } = AppState.position;
        const radius = AppState.settings.radius;
        const query = new URLSearchParams({ lat: latitude, lng: longitude, radius });
        const data = await apiRequest(`/api/hazards/nearby?${query.toString()}`);
        this.renderNearby(data.hazards || []);
      } catch (error) {
        console.error('[nearby]', error);
        if (manual) Toast.show('주변 위험 정보를 불러오지 못했어요.', 'danger');
      }
    },

    renderNearby(hazards) {
      const listEl = $('nearby-list');
      const summaryEl = $('nearby-summary');

      if (!hazards.length) {
        listEl.innerHTML = '<li class="empty-hint">주변에 확인된 위험이 없어요. 안심하고 이동하세요.</li>';
        summaryEl.textContent = '주변 위험이 없어요.';
        $('stat-nearest').textContent = '없음';
        AppState.nearestHazard = null;
        if (AppState.guardActive && $('hero-card').dataset.mode === 'warning') {
          this.setHeroMode('active', '안전 동행 작동 중', '주변 위험을 실시간으로 확인하고 있어요.');
        }
        return;
      }

      summaryEl.textContent = `주변에 확인된 위험 ${hazards.length}건이 있어요.`;
      listEl.innerHTML = hazards.map((hazard) => {
        const meta = TYPE_META[hazard.type] || TYPE_META.OTHER;
        return `
          <li class="hazard-item">
            <span class="hazard-item__level" data-level="${hazard.dangerLevel}">${iconSvg(meta.icon)}</span>
            <span class="hazard-item__body">
              <strong>${escapeHtml(meta.label)}</strong>
              <small>${escapeHtml(hazard.description || '')}</small>
            </span>
            <span class="hazard-item__distance">${formatDistance(hazard.distanceMeters)}</span>
          </li>`;
      }).join('');

      const nearest = hazards[0];
      AppState.nearestHazard = nearest;
      $('stat-nearest').textContent = formatDistance(nearest.distanceMeters);

      if (AppState.guardActive && nearest.distanceMeters <= AppState.settings.alertDistance) {
        this.setHeroMode('warning', '위험 지점이 가까워요', `${formatDistance(nearest.distanceMeters)} 앞에 위험 지점이 있어요. 속도를 줄여 주세요.`);
        const now = Date.now();
        if (now - AppState.lastAlertAt > ALERT_COOLDOWN_MS) {
          AppState.lastAlertAt = now;
          Alerts.hazardWarning(nearest);
        }
      } else if (AppState.guardActive) {
        this.setHeroMode('active', '안전 동행 작동 중', '주변 위험을 실시간으로 확인하고 있어요.');
      }
    }
  };

  // ===========================================================================
  // 신고하기 화면
  // ===========================================================================

  const Report = {
    photoDataUrl: null,
    location: null, // { latitude, longitude, accuracy }

    init() {
      $('camera-btn').addEventListener('click', () => $('camera-input').click());
      $('gallery-btn').addEventListener('click', () => $('gallery-input').click());
      $('camera-input').addEventListener('change', (e) => this.handleFile(e.target.files[0]));
      $('gallery-input').addEventListener('change', (e) => this.handleFile(e.target.files[0]));
      $('photo-remove-btn').addEventListener('click', () => this.clearPhoto());
      $('locate-btn').addEventListener('click', () => this.locate());
      $('report-form').addEventListener('submit', (e) => this.submit(e));
    },

    async handleFile(file) {
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        Toast.show('이미지 파일만 등록할 수 있어요.', 'danger');
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        Toast.show('파일 용량이 너무 커요. 다른 사진을 선택해 주세요.', 'danger');
        return;
      }
      $('photo-hint').textContent = '사진을 처리하는 중이에요...';
      try {
        const dataUrl = await this.compressImage(file, 1280, 0.72);
        this.photoDataUrl = dataUrl;
        this.showPhotoPreview(dataUrl);
        $('photo-hint').textContent = 'JPG · PNG · WEBP, 최대 8MB (자동으로 용량이 줄어들어요)';
      } catch (error) {
        console.error('[photo compress]', error);
        Toast.show('사진을 처리하지 못했어요. 다시 시도해 주세요.', 'danger');
        $('photo-hint').textContent = 'JPG · PNG · WEBP, 최대 8MB (자동으로 용량이 줄어들어요)';
      } finally {
        $('camera-input').value = '';
        $('gallery-input').value = '';
      }
    },

    compressImage(file, maxDimension, quality) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error);
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error('이미지를 불러오지 못했어요.'));
          img.onload = () => {
            let { width, height } = img;
            if (width > maxDimension || height > maxDimension) {
              const scale = maxDimension / Math.max(width, height);
              width = Math.round(width * scale);
              height = Math.round(height * scale);
            }
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, width, height);
            resolve(canvas.toDataURL('image/jpeg', quality));
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      });
    },

    showPhotoPreview(dataUrl) {
      $('photo-preview').src = dataUrl;
      $('photo-preview').hidden = false;
      $('photo-placeholder').hidden = true;
      $('photo-remove-btn').hidden = false;
    },

    clearPhoto() {
      this.photoDataUrl = null;
      $('photo-preview').hidden = true;
      $('photo-preview').removeAttribute('src');
      $('photo-placeholder').hidden = false;
      $('photo-remove-btn').hidden = true;
    },

    locate() {
      if (!('geolocation' in navigator)) {
        Toast.show('이 기기에서는 위치 확인을 지원하지 않아요.', 'danger');
        return;
      }
      const box = $('location-box');
      box.dataset.state = 'idle';
      $('location-title').textContent = '위치를 확인하는 중이에요...';
      $('location-detail').textContent = '잠시만 기다려 주세요.';

      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const { latitude, longitude, accuracy } = pos.coords;
          this.location = { latitude, longitude, accuracy };
          box.dataset.state = 'ok';
          $('location-title').textContent = '현재 위치가 확인됐어요';
          $('location-detail').textContent = `정확도 약 ±${Math.round(accuracy)}m · ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
        },
        (error) => {
          console.error('[locate]', error);
          const message = describeGeolocationError(error);
          box.dataset.state = 'error';
          $('location-title').textContent = '위치를 확인하지 못했어요';
          $('location-detail').textContent = message;
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 }
      );
    },

    async submit(event) {
      event.preventDefault();

      if (!this.location) {
        Toast.show('먼저 위치를 측정해 주세요.', 'danger');
        return;
      }

      const type = document.querySelector('input[name="hazardType"]:checked')?.value;
      const dangerLevel = document.querySelector('input[name="dangerLevel"]:checked')?.value;
      const description = $('description-input').value.trim();

      const submitBtn = $('submit-report-btn');
      submitBtn.disabled = true;
      submitBtn.textContent = '등록하는 중...';

      try {
        await apiRequest('/api/reports', {
          method: 'POST',
          body: JSON.stringify({
            type,
            dangerLevel: Number(dangerLevel),
            description,
            latitude: this.location.latitude,
            longitude: this.location.longitude,
            accuracyMeters: this.location.accuracy,
            photo: this.photoDataUrl
          })
        });

        Toast.show('신고가 등록됐어요. 검증 후 다른 이용자에게 안내돼요.', 'success');
        this.resetForm();
        Tabs.activate('history');
      } catch (error) {
        console.error('[submit report]', error);
        Toast.show(error.message || '신고 등록에 실패했어요.', 'danger');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = '신고 등록하기';
      }
    },

    resetForm() {
      $('report-form').reset();
      this.clearPhoto();
      this.location = null;
      const box = $('location-box');
      box.dataset.state = 'idle';
      $('location-title').textContent = '위치를 아직 확인하지 않았어요';
      $('location-detail').textContent = '버튼을 눌러 현재 위치를 측정해 주세요.';
    }
  };

  // ===========================================================================
  // 신고 내역 화면
  // ===========================================================================

  const History = {
    currentFilter: '',
    reports: [],

    init() {
      document.querySelectorAll('#history-filter [data-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.currentFilter = btn.dataset.filter;
          document.querySelectorAll('#history-filter [data-filter]').forEach((b) => {
            b.classList.toggle('is-active', b === btn);
          });
          this.render();
        });
      });
    },

    render() {
      const listEl = $('history-list');
      const filtered = this.currentFilter
        ? this.reports.filter((r) => r.status === this.currentFilter)
        : this.reports;

      if (!filtered.length) {
        listEl.innerHTML = '<li class="empty-hint">해당하는 신고 내역이 없어요.</li>';
        return;
      }

      listEl.innerHTML = filtered.map((report) => this.renderCard(report)).join('');

      listEl.querySelectorAll('[data-action="verify"]').forEach((btn) => {
        btn.addEventListener('click', (e) => { e.stopPropagation(); this.updateStatus(btn.dataset.id, 'verify'); });
      });
      listEl.querySelectorAll('[data-action="resolve"]').forEach((btn) => {
        btn.addEventListener('click', (e) => { e.stopPropagation(); this.updateStatus(btn.dataset.id, 'resolve'); });
      });
      listEl.querySelectorAll('[data-action="delete"]').forEach((btn) => {
        btn.addEventListener('click', (e) => { e.stopPropagation(); this.deleteReport(btn.dataset.id); });
      });
      listEl.querySelectorAll('[data-open-detail]').forEach((card) => {
        card.addEventListener('click', () => ReportDetail.open(card.dataset.id));
        card.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            ReportDetail.open(card.dataset.id);
          }
        });
      });
    },

    async refresh() {
      if (!Admin.isEnabled()) return; // 내역 탭 자체가 관리자 전용이라, 꺼진 상태에서는 조회하지 않음
      const listEl = $('history-list');
      listEl.innerHTML = '<li class="empty-hint">불러오는 중이에요...</li>';
      try {
        const data = await apiRequest('/api/reports?includePhoto=false', {
          headers: Admin.authHeaders()
        });
        this.reports = data.reports || [];
        this.renderStats();
        this.render();
      } catch (error) {
        console.error('[history refresh]', error);
        listEl.innerHTML = '<li class="empty-hint">신고 내역을 불러오지 못했어요.</li>';
      }
    },

    renderStats() {
      if (!Admin.isEnabled()) return;
      const summary = { total: this.reports.length, pending: 0, verified: 0, resolved: 0 };
      for (const report of this.reports) {
        if (report.status === 'PENDING') summary.pending += 1;
        else if (report.status === 'VERIFIED') summary.verified += 1;
        else if (report.status === 'RESOLVED') summary.resolved += 1;
      }
      $('admin-stat-total').textContent = summary.total;
      $('admin-stat-pending').textContent = summary.pending;
      $('admin-stat-verified').textContent = summary.verified;
      $('admin-stat-resolved').textContent = summary.resolved;
    },

    renderCard(report) {
      const meta = TYPE_META[report.type] || TYPE_META.OTHER;
      const statusMeta = STATUS_META[report.status] || STATUS_META.PENDING;
      const thumb = report.hasPhoto
        ? `<div class="report-card__thumb-empty">${iconSvg('camera')}</div>`
        : `<div class="report-card__thumb-empty">${iconSvg(meta.icon)}</div>`;

      // 검증/해결 처리는 신고자 본인이 아니라 관리자만 할 수 있어야 하므로,
      // 관리자 모드가 켜져 있을 때만 버튼을 보여준다. (서버도 관리자 토큰을
      // 별도로 검증하므로, 이 버튼을 숨기는 것만으로 보안이 완성되지는 않지만
      // 일반 사용자 화면을 불필요하게 복잡하게 만들지 않기 위한 처리다.)
      let actions = '';
      if (Admin.isEnabled()) {
        if (report.status === 'PENDING') {
          actions += `<button class="btn btn--outline btn--sm" type="button" data-action="verify" data-id="${report.id}">검증 처리</button>`;
        } else if (report.status === 'VERIFIED') {
          actions += `<button class="btn btn--outline btn--sm" type="button" data-action="resolve" data-id="${report.id}">해결 처리</button>`;
        }
        actions += `<button class="btn btn--outline btn--sm btn--danger-text" type="button" data-action="delete" data-id="${report.id}">삭제</button>`;
      }

      return `
        <li class="report-card" data-id="${report.id}" data-open-detail="true" tabindex="0" role="button" aria-label="${escapeHtml(meta.label)} 신고 상세 보기">
          ${thumb}
          <div>
            <h3 class="report-card__title">${escapeHtml(meta.label)}</h3>
            <p class="report-card__meta">${formatRelativeTime(report.createdAt)} · 위험도 ${report.dangerLevel}</p>
            <p class="report-card__desc">${escapeHtml(report.description || '')}</p>
            <div class="report-card__tags">
              <span class="badge ${statusMeta.badge}">${statusMeta.label}</span>
            </div>
            ${actions ? `<div class="report-card__actions">${actions}</div>` : ''}
          </div>
        </li>`;
    },

    async updateStatus(id, action) {
      try {
        await apiRequest(`/api/reports/${id}/${action}`, {
          method: 'PATCH',
          headers: Admin.authHeaders()
        });
        Toast.show(action === 'verify' ? '신고를 검증 처리했어요.' : '위험 지점을 해결 처리했어요.', 'success');
        this.refresh();
      } catch (error) {
        console.error('[history update]', error);
        Toast.show(error.message || '처리하지 못했어요.', 'danger');
      }
    },

    async deleteReport(id) {
      if (!window.confirm('이 신고를 완전히 삭제할까요? 되돌릴 수 없어요.')) return;
      try {
        await apiRequest(`/api/reports/${id}`, {
          method: 'DELETE',
          headers: Admin.authHeaders()
        });
        Toast.show('신고를 삭제했어요.', 'success');
        this.refresh();
      } catch (error) {
        console.error('[history delete]', error);
        Toast.show(error.message || '삭제하지 못했어요.', 'danger');
      }
    }
  };

  // ===========================================================================
  // 신고 상세 팝업
  //
  // 목록 카드에는 요약 정보만 보이므로, 카드를 누르면 좌표·훼손 유형(설명)·
  // 사진·검증/해결 시각까지 전체 정보를 팝업으로 보여준다. 목록 API는 사진을
  // 빼고 가져오므로(용량 절약), 상세 조회 시에는 사진이 포함된 단건 API를
  // 다시 호출한다.
  // ===========================================================================

  const ReportDetail = {
    overlay: null,

    init() {
      this.overlay = $('report-detail-overlay');
      $('report-detail-close').addEventListener('click', () => this.close());
      this.overlay.addEventListener('click', (e) => {
        if (e.target === this.overlay) this.close();
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !this.overlay.hidden) this.close();
      });
    },

    async open(id) {
      this.overlay.hidden = false;
      $('report-detail-photo').hidden = true;
      $('report-detail-type').textContent = '불러오는 중...';
      ['danger', 'status', 'desc', 'location', 'created', 'verified', 'resolved'].forEach((key) => {
        $(`report-detail-${key}`).textContent = '-';
      });
      $('report-detail-actions').innerHTML = '';

      try {
        const data = await apiRequest(`/api/reports/${id}`, { headers: Admin.authHeaders() });
        this.render(data.report);
      } catch (error) {
        console.error('[report detail]', error);
        Toast.show(error.message || '상세 정보를 불러오지 못했어요.', 'danger');
        this.close();
      }
    },

    render(report) {
      const meta = TYPE_META[report.type] || TYPE_META.OTHER;
      const statusMeta = STATUS_META[report.status] || STATUS_META.PENDING;
      const dangerLabel = { 1: '낮음', 2: '보통', 3: '심각' }[report.dangerLevel] || report.dangerLevel;

      $('report-detail-title').textContent = meta.label;
      $('report-detail-type').textContent = meta.label; // 훼손/위험 유형
      $('report-detail-danger').textContent = `${dangerLabel} (${report.dangerLevel})`;
      $('report-detail-status').textContent = statusMeta.label;
      $('report-detail-desc').textContent = report.description || '설명 없음';
      $('report-detail-location').textContent = `${report.latitude.toFixed(6)}, ${report.longitude.toFixed(6)}` +
        (report.accuracyMeters != null ? ` (정확도 ±${Math.round(report.accuracyMeters)}m)` : '');
      $('report-detail-created').textContent = new Date(report.createdAt).toLocaleString('ko-KR');
      $('report-detail-verified').textContent = report.verifiedAt ? new Date(report.verifiedAt).toLocaleString('ko-KR') : '검증되지 않음';
      $('report-detail-resolved').textContent = report.resolvedAt ? new Date(report.resolvedAt).toLocaleString('ko-KR') : '해결되지 않음';

      const photoEl = $('report-detail-photo');
      if (report.photo) {
        photoEl.src = report.photo;
        photoEl.hidden = false;
      } else {
        photoEl.hidden = true;
        photoEl.removeAttribute('src');
      }

      const actionsEl = $('report-detail-actions');
      actionsEl.innerHTML = '';
      if (Admin.isEnabled()) {
        if (report.status === 'PENDING') {
          actionsEl.innerHTML += `<button class="btn btn--primary btn--sm" type="button" data-action="verify" data-id="${report.id}">검증 처리</button>`;
        } else if (report.status === 'VERIFIED') {
          actionsEl.innerHTML += `<button class="btn btn--primary btn--sm" type="button" data-action="resolve" data-id="${report.id}">해결 처리</button>`;
        }
        actionsEl.innerHTML += `<button class="btn btn--outline btn--sm btn--danger-text" type="button" data-action="delete" data-id="${report.id}">삭제</button>`;

        actionsEl.querySelectorAll('[data-action="verify"]').forEach((btn) => {
          btn.addEventListener('click', async () => { await History.updateStatus(btn.dataset.id, 'verify'); this.close(); });
        });
        actionsEl.querySelectorAll('[data-action="resolve"]').forEach((btn) => {
          btn.addEventListener('click', async () => { await History.updateStatus(btn.dataset.id, 'resolve'); this.close(); });
        });
        actionsEl.querySelectorAll('[data-action="delete"]').forEach((btn) => {
          btn.addEventListener('click', async () => { await History.deleteReport(btn.dataset.id); this.close(); });
        });
      }
    },

    close() {
      this.overlay.hidden = true;
    }
  };

  // ===========================================================================
  // 관리자 모드
  //
  // 신고 검증/해결/삭제처럼 되돌리기 어려운 작업은 관리자 토큰이 있어야만
  // 가능하다. 이 토큰은 서버의 ADMIN_TOKEN 환경변수와 같은 값이어야 한다.
  // 시연/운영 담당자만 이 모드를 켜서 사용하는 것을 전제로 한다.
  // ===========================================================================

  const Admin = {
    token: null,

    loadToken() {
      try {
        return localStorage.getItem(ADMIN_TOKEN_KEY) || null;
      } catch {
        return null;
      }
    },

    saveToken(token) {
      try {
        if (token) localStorage.setItem(ADMIN_TOKEN_KEY, token);
        else localStorage.removeItem(ADMIN_TOKEN_KEY);
      } catch { /* localStorage 미지원 환경에서도 앱은 계속 동작해야 함 */ }
    },

    isEnabled() {
      return Boolean(this.token);
    },

    authHeaders() {
      return this.token ? { 'X-Admin-Token': this.token } : {};
    },

    init() {
      this.token = this.loadToken();
      $('admin-login-btn').addEventListener('click', () => this.login());
      $('admin-logout-btn').addEventListener('click', () => this.logout());
      this.renderStatus();
    },

    login() {
      const input = $('admin-token-input');
      const value = input.value.trim();
      if (!value) {
        Toast.show('관리자 토큰을 입력해 주세요.', 'danger');
        return;
      }
      this.token = value;
      this.saveToken(value);
      input.value = '';
      this.renderStatus();
      Toast.show('관리자 모드를 켰어요.', 'success');
      History.refresh();
    },

    logout() {
      this.token = null;
      this.saveToken(null);
      this.renderStatus();
      Toast.show('관리자 모드를 껐어요.', 'default');
      Tabs.activate('home');
      History.refresh();
    },

    renderStatus() {
      const badge = $('admin-badge');
      const loginRow = $('admin-login-row');
      const logoutBtn = $('admin-logout-btn');
      const enabled = this.isEnabled();

      badge.textContent = enabled ? '켜짐' : '꺼짐';
      badge.className = enabled ? 'badge badge--success' : 'badge badge--neutral';
      loginRow.hidden = enabled;
      logoutBtn.hidden = !enabled;

      // 관리자 모드에서는 시민용 화면(신고하기 등)을 감추고 관리자 화면(내역)만
      // 다루게 한다. 서버 쪽도 관리자 토큰을 별도로 검증하지만, 화면 자체를
      // 분리해두면 관리자 담당자가 실수로 시민 화면을 조작할 일이 줄어든다.
      document.querySelectorAll('[data-tab-role="user"]').forEach((btn) => {
        btn.hidden = enabled;
      });
      document.querySelectorAll('[data-tab-role="admin"]').forEach((btn) => {
        btn.hidden = !enabled;
      });
      const tabBar = document.querySelector('.tab-bar');
      if (tabBar) tabBar.classList.toggle('tab-bar--admin', enabled);

      const brandTitle = $('brand-title');
      if (brandTitle) brandTitle.textContent = enabled ? '길안심 관리자' : '길안심';

      const adminStats = $('admin-stats');
      if (adminStats) adminStats.hidden = !enabled;

      const historyTitle = $('history-title');
      const historySubtitle = $('history-subtitle');
      if (historyTitle) historyTitle.textContent = enabled ? '관리자 - 신고 관리' : '신고 내역';
      if (historySubtitle) {
        historySubtitle.textContent = enabled
          ? '신고를 검증/해결/삭제할 수 있어요.'
          : '등록된 신고의 진행 상태를 확인할 수 있어요.';
      }

      // 관리자 모드를 켜는 순간, 시민용 화면(홈/신고하기)에 머물러 있으면
      // 안 되므로 관리자 화면(내역)으로 강제 전환한다.
      if (enabled && Tabs.currentTarget !== 'history' && Tabs.currentTarget !== 'settings') {
        Tabs.activate('history');
      }
    }
  };

  // ===========================================================================
  // 설정 화면
  // ===========================================================================

  const Settings = {
    deferredInstallPrompt: null,

    init() {
      const s = AppState.settings;
      $('setting-vibration').checked = s.vibration;
      $('setting-voice').checked = s.voice;
      $('setting-radius').value = s.radius;
      $('setting-radius-value').textContent = `${s.radius}m`;
      $('setting-alert-distance').value = s.alertDistance;
      $('setting-alert-distance-value').textContent = `${s.alertDistance}m`;

      $('setting-vibration').addEventListener('change', (e) => this.update('vibration', e.target.checked));
      $('setting-voice').addEventListener('change', (e) => this.update('voice', e.target.checked));
      $('setting-radius').addEventListener('input', (e) => {
        const value = Number(e.target.value);
        $('setting-radius-value').textContent = `${value}m`;
        this.update('radius', value);
      });
      $('setting-alert-distance').addEventListener('input', (e) => {
        const value = Number(e.target.value);
        $('setting-alert-distance-value').textContent = `${value}m`;
        this.update('alertDistance', value);
      });

      window.addEventListener('beforeinstallprompt', (event) => {
        event.preventDefault();
        this.deferredInstallPrompt = event;
        $('install-app-btn').hidden = false;
      });
      $('install-app-btn').addEventListener('click', () => this.promptInstall());

      this.refreshServerInfo();
    },

    update(key, value) {
      AppState.settings[key] = value;
      saveSettings(AppState.settings);
    },

    async promptInstall() {
      if (!this.deferredInstallPrompt) return;
      this.deferredInstallPrompt.prompt();
      await this.deferredInstallPrompt.userChoice;
      this.deferredInstallPrompt = null;
      $('install-app-btn').hidden = true;
    },

    async refreshServerInfo() {
      try {
        await apiRequest('/api/health');
        $('settings-server-status').textContent = '정상';
      } catch {
        $('settings-server-status').textContent = '연결 안 됨';
      }
      try {
        const stats = await apiRequest('/api/stats');
        $('settings-report-count').textContent = `${stats.total}건`;
      } catch {
        $('settings-report-count').textContent = '-';
      }
    }
  };

  // ===========================================================================
  // 부트스트랩
  // ===========================================================================

  // 각 화면 모듈을 독립적으로 초기화한다. 한 모듈에서 예상치 못한 오류가 나도
  // (예: 아이콘 로딩 지연, 특정 브라우저 API 미지원 등) 다른 화면/기능은
  // 영향을 받지 않고 계속 동작하도록 한다.
  function safeInit(name, moduleRef) {
    try {
      moduleRef.init();
    } catch (error) {
      console.error(`[init:${name}] 초기화 중 오류`, error);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    safeInit('Toast', Toast);
    safeInit('Tabs', Tabs);
    safeInit('ConnectionStatus', ConnectionStatus);
    safeInit('Home', Home);
    safeInit('Report', Report);
    safeInit('History', History);
    safeInit('ReportDetail', ReportDetail);
    safeInit('Admin', Admin);
    safeInit('Settings', Settings);
    safeInit('Bracelet', Bracelet);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch((error) => {
        console.warn('[service worker] 등록 실패', error);
      });
    }
  });
})();

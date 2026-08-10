'use strict';

/**
 * 길안심 - 시각장애인 보행 위험 알림 서버
 *
 * 표준 Node.js + Express 4 로 작성되어 있어서 Render, Railway, Fly.io,
 * Vercel(서버리스 제외 일반 Node 런타임), 또는 일반 VPS 어디에 올려도
 * 별도 설정 없이 `npm install && npm start` 만으로 동작합니다.
 *
 * 이전 PowerShell 버전에서 발생했던 문제들을 아래처럼 해결했습니다.
 *  - Host 헤더 불일치로 400/응답없음 → Express는 Host 헤더와 무관하게 응답
 *  - 정적 파일 경로/MIME 오류      → express.static 이 표준 방식으로 처리
 *  - 요청 본문 파싱 버그           → express.json() 내장 파서 사용
 *  - 배포 플랫폼 포트 인식 실패   → process.env.PORT 를 최우선으로 사용
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();

// 배포 플랫폼(Render, Railway 등)은 리버스 프록시 뒤에서 앱을 실행합니다.
// trust proxy 를 켜두면 실제 클라이언트 프로토콜/IP 를 올바르게 인식합니다.
app.set('trust proxy', 1);

const PORT = process.env.PORT || 8787;
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'reports.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const ALLOWED_TYPES = new Set([
  'TACTILE_BLOCK_DAMAGE',
  'CONSTRUCTION',
  'OBSTACLE',
  'ROAD_DAMAGE',
  'OTHER'
]);

const MAX_PHOTO_BASE64_LENGTH = 4 * 1024 * 1024; // base64 문자열 기준 약 4MB (원본 이미지 약 3MB 이하)
const REPORT_TTL_DAYS = 60;

// ---------------------------------------------------------------------------
// 데이터 저장소 준비 (파일 기반 JSON. 프로토타입 용도이며,
// 무료 배포 플랫폼은 재시작 시 파일이 초기화될 수 있습니다.)
// ---------------------------------------------------------------------------

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, '[]\n', 'utf8');
  }
}

function readReports() {
  ensureDataFile();
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8').trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.error('[data] reports.json 을 읽지 못했습니다. 빈 목록으로 시작합니다.', error.message);
    return [];
  }
}

function writeReports(reports) {
  ensureDataFile();
  const json = JSON.stringify(reports, null, 2);
  fs.writeFileSync(DATA_FILE, `${json}\n`, 'utf8');
}

// ---------------------------------------------------------------------------
// 유틸리티
// ---------------------------------------------------------------------------

function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function toFiniteNumber(value, fieldName) {
  const num = typeof value === 'string' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isFinite(num)) {
    throw new ValidationError(`${fieldName} 값이 올바르지 않습니다.`);
  }
  return num;
}

class ValidationError extends Error {}

function validateReportPayload(body) {
  if (!body || typeof body !== 'object') {
    throw new ValidationError('요청 본문이 올바르지 않습니다.');
  }

  const type = String(body.type || '').trim().toUpperCase();
  if (!ALLOWED_TYPES.has(type)) {
    throw new ValidationError(`type 은 ${Array.from(ALLOWED_TYPES).join(', ')} 중 하나여야 합니다.`);
  }

  const latitude = toFiniteNumber(body.latitude, 'latitude');
  const longitude = toFiniteNumber(body.longitude, 'longitude');
  if (latitude < -90 || latitude > 90) throw new ValidationError('latitude 는 -90~90 범위여야 합니다.');
  if (longitude < -180 || longitude > 180) throw new ValidationError('longitude 는 -180~180 범위여야 합니다.');

  let accuracyMeters = null;
  if (body.accuracyMeters !== undefined && body.accuracyMeters !== null && body.accuracyMeters !== '') {
    accuracyMeters = toFiniteNumber(body.accuracyMeters, 'accuracyMeters');
    if (accuracyMeters < 0 || accuracyMeters > 2000) {
      throw new ValidationError('accuracyMeters 는 0~2000 범위여야 합니다.');
    }
    accuracyMeters = Math.round(accuracyMeters * 10) / 10;
  }

  let dangerLevel = Number.parseInt(body.dangerLevel, 10);
  if (!Number.isInteger(dangerLevel) || dangerLevel < 1 || dangerLevel > 3) {
    dangerLevel = 2;
  }

  let description = String(body.description || '').trim();
  if (description.length > 500) {
    throw new ValidationError('설명은 500자를 넘을 수 없습니다.');
  }
  if (!description) {
    description = '시민이 신고한 보행 위험 지점입니다.';
  }

  let reporterName = String(body.reporterName || '').trim();
  if (reporterName.length > 50) {
    throw new ValidationError('제보자 이름은 50자를 넘을 수 없습니다.');
  }

  let photo = null;
  if (body.photo !== undefined && body.photo !== null && body.photo !== '') {
    if (typeof body.photo !== 'string') {
      throw new ValidationError('photo 형식이 올바르지 않습니다.');
    }
    if (body.photo.length > MAX_PHOTO_BASE64_LENGTH) {
      throw new ValidationError('사진 용량이 너무 큽니다. 앱에서 다시 촬영해 주세요.');
    }
    const isValidDataUrl = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(body.photo);
    if (!isValidDataUrl) {
      throw new ValidationError('photo 는 JPEG/PNG/WebP data URL 이어야 합니다.');
    }
    photo = body.photo;
  }

  return { type, latitude, longitude, accuracyMeters, dangerLevel, description, reporterName, photo };
}

function serializeReport(report, { includePhoto = true } = {}) {
  const clone = { ...report };
  if (!includePhoto) {
    clone.hasPhoto = Boolean(report.photo);
    delete clone.photo;
  }
  return clone;
}

// ---------------------------------------------------------------------------
// 미들웨어
// ---------------------------------------------------------------------------

app.use(express.json({ limit: '6mb' }));

// 같은 origin 에서 서빙하므로 필수는 아니지만, 다른 도구(curl, 테스트 페이지)에서
// API 를 호출해 볼 수 있도록 permissive CORS 헤더를 붙여둡니다.
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

// ---------------------------------------------------------------------------
// API 라우트
// ---------------------------------------------------------------------------

const apiRouter = express.Router();

apiRouter.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'gilansim-hazard-alert', time: new Date().toISOString() });
});

apiRouter.get('/reports', (req, res) => {
  const statusFilter = String(req.query.status || '').trim().toUpperCase();
  let reports = readReports();
  if (statusFilter) {
    reports = reports.filter((report) => report.status === statusFilter);
  }
  reports = reports.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const includePhoto = req.query.includePhoto !== 'false';
  res.json({
    count: reports.length,
    reports: reports.map((report) => serializeReport(report, { includePhoto }))
  });
});

apiRouter.get('/reports/:id', (req, res) => {
  const reports = readReports();
  const report = reports.find((item) => item.id === req.params.id);
  if (!report) {
    return res.status(404).json({ error: '해당 신고를 찾을 수 없습니다.' });
  }
  res.json({ report: serializeReport(report) });
});

apiRouter.post('/reports', (req, res) => {
  try {
    const validated = validateReportPayload(req.body);
    const now = new Date();
    const report = {
      id: crypto.randomUUID(),
      ...validated,
      status: 'PENDING',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      verifiedAt: null,
      resolvedAt: null,
      expiresAt: new Date(now.getTime() + REPORT_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString()
    };

    const reports = readReports();
    reports.push(report);
    writeReports(reports);

    res.status(201).json({
      message: '위험 신고가 접수되었습니다. 검증 후 주변 이용자에게 알림이 전송됩니다.',
      report: serializeReport(report, { includePhoto: false })
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(400).json({ error: error.message });
    }
    console.error('[POST /api/reports] 처리 중 오류', error);
    res.status(500).json({ error: '신고를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' });
  }
});

function updateReportStatus(req, res, nextStatus) {
  const reports = readReports();
  const index = reports.findIndex((item) => item.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ error: '해당 신고를 찾을 수 없습니다.' });
  }

  const report = reports[index];
  if (nextStatus === 'VERIFIED' && report.status !== 'PENDING') {
    return res.status(409).json({ error: '이미 처리된 신고입니다.' });
  }
  if (nextStatus === 'RESOLVED' && report.status !== 'VERIFIED') {
    return res.status(409).json({ error: '검증되지 않은 신고는 해결 처리할 수 없습니다.' });
  }

  const now = new Date().toISOString();
  report.status = nextStatus;
  report.updatedAt = now;
  if (nextStatus === 'VERIFIED') report.verifiedAt = now;
  if (nextStatus === 'RESOLVED') report.resolvedAt = now;

  reports[index] = report;
  writeReports(reports);

  const message = nextStatus === 'VERIFIED' ? '신고가 검증되었습니다.' : '위험 지점이 해결 처리되었습니다.';
  res.json({ message, report: serializeReport(report, { includePhoto: false }) });
}

apiRouter.patch('/reports/:id/verify', (req, res) => updateReportStatus(req, res, 'VERIFIED'));
apiRouter.patch('/reports/:id/resolve', (req, res) => updateReportStatus(req, res, 'RESOLVED'));

apiRouter.delete('/reports/:id', (req, res) => {
  const reports = readReports();
  const index = reports.findIndex((item) => item.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ error: '해당 신고를 찾을 수 없습니다.' });
  }
  reports.splice(index, 1);
  writeReports(reports);
  res.json({ message: '신고가 삭제되었습니다.' });
});

apiRouter.get('/hazards/nearby', (req, res) => {
  try {
    const latitude = toFiniteNumber(req.query.lat, 'lat');
    const longitude = toFiniteNumber(req.query.lng, 'lng');
    const radius = req.query.radius ? toFiniteNumber(req.query.radius, 'radius') : 150;

    if (latitude < -90 || latitude > 90) throw new ValidationError('lat 은 -90~90 범위여야 합니다.');
    if (longitude < -180 || longitude > 180) throw new ValidationError('lng 는 -180~180 범위여야 합니다.');
    if (radius < 1 || radius > 5000) throw new ValidationError('radius 는 1~5000 범위여야 합니다.');

    const now = Date.now();
    const hazards = readReports()
      .filter((report) => report.status === 'VERIFIED')
      .filter((report) => !report.expiresAt || new Date(report.expiresAt).getTime() > now)
      .map((report) => {
        const distanceMeters = haversineDistanceMeters(latitude, longitude, report.latitude, report.longitude);
        return { ...serializeReport(report, { includePhoto: false }), distanceMeters: Math.round(distanceMeters * 10) / 10 };
      })
      .filter((hazard) => hazard.distanceMeters <= radius)
      .sort((a, b) => a.distanceMeters - b.distanceMeters);

    res.json({
      location: { latitude, longitude },
      radiusMeters: radius,
      count: hazards.length,
      hazards
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(400).json({ error: error.message });
    }
    console.error('[GET /api/hazards/nearby] 처리 중 오류', error);
    res.status(500).json({ error: '주변 위험 정보를 불러오지 못했습니다.' });
  }
});

apiRouter.get('/stats', (req, res) => {
  const reports = readReports();
  const summary = { total: reports.length, pending: 0, verified: 0, resolved: 0 };
  for (const report of reports) {
    if (report.status === 'PENDING') summary.pending += 1;
    else if (report.status === 'VERIFIED') summary.verified += 1;
    else if (report.status === 'RESOLVED') summary.resolved += 1;
  }
  res.json(summary);
});

app.use('/api', apiRouter);

// API 경로인데 매칭되는 라우트가 없으면 JSON 404 로 응답
app.use('/api', (req, res) => {
  res.status(404).json({ error: '요청한 API 를 찾을 수 없습니다.' });
});

// 그 외 알 수 없는 경로는 SPA 진입점(index.html)으로 되돌려 새로고침 시에도
// 화면이 깨지지 않도록 합니다.
app.get('*', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// 최종 에러 핸들러 - 예상치 못한 예외로 서버가 죽지 않도록 방어
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (res.headersSent) return next(err);

  // express.json() 이 던지는 본문 파싱 오류(잘못된 JSON 등)는 클라이언트 잘못이므로 400으로 응답
  if (err.type === 'entity.parse.failed' || (err.statusCode >= 400 && err.statusCode < 500 && err.expose)) {
    return res.status(err.statusCode || 400).json({ error: '요청 본문 형식이 올바르지 않습니다.' });
  }

  console.error('[unhandled error]', err);
  res.status(500).json({ error: '서버 내부 오류가 발생했습니다.' });
});

process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});
process.on('uncaughtException', (error) => {
  console.error('[uncaughtException]', error);
});

ensureDataFile();

app.listen(PORT, () => {
  console.log('');
  console.log('========================================');
  console.log(' 길안심 서버가 실행되었습니다.');
  console.log(` 로컬 접속:  http://localhost:${PORT}`);
  console.log(' 종료하려면 Ctrl+C 를 누르세요.');
  console.log('========================================');
  console.log('');
});

/* ==========================================================================
   길안심 진동 팔찌 - ESP32-C3 Super Mini 펌웨어 (최종 버전: 팔찌 코드 사용)
   ==========================================================================

   [이 버전의 동작 방식]
   1. 휴대폰의 "개인 핫스팟"에 와이파이로 연결한다.
   2. 팔찌는 자기 GPS 위치를 모른다. 대신 앱이 미리 서버에 올려둔
      "이 팔찌 코드의 최신 위치"를 서버가 대신 갖고 있다.
   3. 팔찌는 자기 코드(BRACELET_CODE)로 서버에 "내 위치 기준 위험해?"라고
      5초마다 물어본다.
   4. 서버는 앱이 설정해둔 "알림 시작 거리"를 기준으로 위험 여부(alert)를
      직접 판단해서 응답한다. 팔찌는 그 결과만 보고 모터를 진동시킨다.
      (거리 기준은 앱 설정 화면의 "알림 시작 거리" 슬라이더로 조정한다.)

   [앱과 짝을 맞추는 방법]
   휴대폰 앱의 "진동 팔찌 연동"에서 등록한 코드와, 아래 BRACELET_CODE 값이
   정확히 똑같아야 한다. 다르면 서버가 "이 코드의 위치를 모른다"고 답한다.

   --------------------------------------------------------------------------
   [필요한 라이브러리]  Arduino IDE > 라이브러리 매니저에서 설치
     - ArduinoJson   (by Benoit Blanchon)  ※ 7.x 버전 기준

   [보드 설정]
     보드: "ESP32C3 Dev Module"
     USB CDC On Boot: "Enabled"

   --------------------------------------------------------------------------
   [배선]  진동모터 모듈(VCC/GND/SIG 3핀 타입) 기준
     VCC (+)      ->  3V3   ※ 모듈이 3.3V 동작인지 반드시 확인
     GND (-)      ->  GND
     SIG / IN / S ->  GPIO 5 (실제 배선한 핀)
   ========================================================================== */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>

// ===========================================================================
// 여기만 본인 환경에 맞게 수정하세요
// ===========================================================================

// 휴대폰 개인 핫스팟의 이름과 비밀번호
// [주의] 아이폰은 설정 > 개인용 핫스팟 > "최대 호환성"을 켜야 2.4GHz로 나온다.
const char* WIFI_SSID     = "여기에_핫스팟_이름";
const char* WIFI_PASSWORD = "여기에_핫스팟_비밀번호";

// 길안심 서버 주소
const char* SERVER_HOST = "gilansim.onrender.com";

// 이 팔찌의 코드. 휴대폰 앱의 "진동 팔찌 연동"에 등록한 코드와 반드시 같아야 한다.
const char* BRACELET_CODE = "oryang104";

// 서버에 위험 지점을 물어볼 반경(미터). 1~5000 사이 값.
const int SEARCH_RADIUS_METERS = 150;

// 서버에 물어보는 간격(밀리초). 8000 = 8초
// [주의] 앱도 5초마다 위치를 보내는데, 팔찌도 정확히 5초마다 물어보면
// 두 타이머가 어긋나는 순간 "앱이 아직 위치를 보내지 않았습니다"가 잠깐
// 뜰 수 있다. 팔찌 주기를 앱보다 넉넉하게 늘려서 항상 최근 위치가
// 이미 도착해 있는 상태로 물어보게 한다.
const unsigned long POLL_INTERVAL_MS = 8000;

// 같은 위험 지점에 대해 다시 진동하기까지 기다리는 시간(밀리초). 15000 = 15초
const unsigned long ALERT_COOLDOWN_MS = 15000;

// ===========================================================================
// 핀 설정 (ESP32-C3 Super Mini)
// ===========================================================================

const int PIN_MOTOR = 5;   // 진동 모터 신호 핀 (VCC/GND/SIG 모듈의 SIG). 실제 배선한 GPIO 번호에 맞춰 조정.

// ===========================================================================
// 전역 상태
// ===========================================================================

unsigned long lastPollAt = 0;
unsigned long lastAlertAt = 0;
bool wifiWasConnected = false;

// ===========================================================================
// 유틸리티
// ===========================================================================

void waitMs(unsigned long ms) {
  delay(ms);
}

/**
 * 위험도에 따라 다른 패턴으로 진동한다.
 *   0(연결 확인용) : 짧게 1번
 *   1(낮음)        : 짧게 2번
 *   2(보통)        : 보통 길이로 3번
 *   3(심각)        : 길게 4번
 */
void vibrate(int dangerLevel) {
  int repeatCount;
  int onMs;

  // onMs 를 늘려서 한 번 울릴 때 더 오래(길게) 진동하게 했다.
  switch (dangerLevel) {
    case 0:  repeatCount = 1; onMs = 200; break;
    case 1:  repeatCount = 2; onMs = 350; break;
    case 3:  repeatCount = 4; onMs = 800; break;
    default: repeatCount = 3; onMs = 550; break;
  }

  for (int i = 0; i < repeatCount; i++) {
    digitalWrite(PIN_MOTOR, HIGH);
    waitMs(onMs);
    digitalWrite(PIN_MOTOR, LOW);
    if (i < repeatCount - 1) {
      waitMs(200);
    }
  }
}

/**
 * 통신 오류(핫스팟 연결 끊김, 서버 응답 실패 등)를 알리는 진동.
 * 짧게 2번, 빠른 리듬으로 위험 알림과 구분한다.
 */
void vibrateError() {
  for (int i = 0; i < 2; i++) {
    digitalWrite(PIN_MOTOR, HIGH);
    waitMs(80);
    digitalWrite(PIN_MOTOR, LOW);
    waitMs(300);
  }
}

/**
 * 와이파이(휴대폰 핫스팟)에 연결한다.
 * 연결이 끊어졌을 때 다시 호출해서 재연결하는 데도 사용한다.
 */
void connectWifi() {
  Serial.print("[wifi] 핫스팟에 연결 중: ");
  Serial.println(WIFI_SSID);

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("[wifi] 연결 성공. IP 주소: ");
    Serial.println(WiFi.localIP());
    wifiWasConnected = true;
  } else {
    Serial.println("[wifi] 연결 실패. 핫스팟이 켜져 있는지, 2.4GHz인지 확인하세요.");
    wifiWasConnected = false;
    vibrateError();
  }
}

/**
 * 서버에 "내 팔찌 코드 기준으로 위험해?"를 물어본다.
 *
 * 거리 비교는 팔찌가 직접 하지 않는다. 서버가 앱이 설정해둔 "알림 시작 거리"
 * 기준으로 이미 판단해서 alert 값(진동해야 하는지 true/false)을 내려주므로,
 * 팔찌는 그 값만 그대로 따르면 된다. 이렇게 해야 앱에서 알림 거리를 조정해도
 * 팔찌가 항상 같은 기준으로 동작한다.
 *
 * 성공하면 true 를 반환하고, outAlert / outDangerLevel 에 값을 채운다.
 */
bool fetchBraceletStatus(bool* outAlert, int* outDangerLevel) {
  WiFiClientSecure client;
  client.setInsecure();

  String url = String("https://") + SERVER_HOST +
               "/api/bracelets/" + BRACELET_CODE +
               "/status?radius=" + String(SEARCH_RADIUS_METERS);

  HTTPClient http;
  if (!http.begin(client, url)) {
    Serial.println("[http] 요청을 시작할 수 없습니다.");
    return false;
  }
  http.setTimeout(10000);

  int statusCode = http.GET();
  if (statusCode != 200) {
    Serial.print("[http] 서버 응답 코드: ");
    Serial.println(statusCode);
    http.end();
    return false;
  }

  // http.getStream() 을 필터와 함께 바로 읽으면, 서버 응답이 청크(chunked)
  // 전송 방식일 때 가끔 응답을 일부만 읽은 상태로 파싱이 끝나버려
  // hasLocation 같은 필드가 실제로는 true인데 false로 잘못 읽히는 문제가
  // 있었다. http.getString() 으로 전체 응답을 먼저 통째로 받은 뒤 파싱하면
  // HTTPClient 가 청크를 내부적으로 다 풀어서 합쳐주기 때문에 훨씬 안정적이다.
  String body = http.getString();
  JsonDocument doc;
  DeserializationError error = deserializeJson(doc, body);

  http.end();

  if (error) {
    Serial.print("[http] 응답 해석 실패: ");
    Serial.println(error.c_str());
    return false;
  }

  bool hasLocation = doc["hasLocation"] | false;
  if (!hasLocation) {
    Serial.println("[status] 앱이 아직 위치를 보내지 않았습니다. 앱에서 안전 동행을 시작해 주세요.");
    *outAlert = false;
    *outDangerLevel = 0;
    return true;
  }

  *outAlert = doc["alert"] | false;
  *outDangerLevel = doc["nearestDangerLevel"] | 2;

  if (*outAlert) {
    float distance = doc["nearestDistanceMeters"] | -1.0f;
    Serial.print("[hazard] 위험 지점 감지: ");
    Serial.print(distance);
    Serial.print("m / 위험도 ");
    Serial.println(*outDangerLevel);
  }

  return true;
}

// ===========================================================================
// 초기화
// ===========================================================================

void setup() {
  Serial.begin(115200);
  delay(300);

  Serial.println();
  Serial.println("========================================");
  Serial.println(" 길안심 진동 팔찌 시작");
  Serial.print(" 팔찌 코드: ");
  Serial.println(BRACELET_CODE);
  Serial.println("========================================");

  pinMode(PIN_MOTOR, OUTPUT);
  digitalWrite(PIN_MOTOR, LOW);

  connectWifi();

  // 전원이 잘 들어왔다는 것을 알려주기 위해 한 번 짧게 진동한다.
  vibrate(0);
}

// ===========================================================================
// 메인 루프
// ===========================================================================

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    if (wifiWasConnected) {
      Serial.println("[wifi] 연결이 끊어졌습니다. 다시 연결합니다.");
      wifiWasConnected = false;
      vibrateError();
    }
    connectWifi();
    waitMs(2000);
    return;
  }

  if (millis() - lastPollAt < POLL_INTERVAL_MS) {
    delay(100);
    return;
  }
  lastPollAt = millis();

  bool alert = false;
  int dangerLevel = 2;

  if (!fetchBraceletStatus(&alert, &dangerLevel)) {
    vibrateError();
    return;  // 통신 실패. 다음 주기에 다시 시도한다.
  }

  if (alert && millis() - lastAlertAt > ALERT_COOLDOWN_MS) {
    lastAlertAt = millis();
    Serial.println("[alert] 위험 지점 접근! 진동 알림을 보냅니다.");
    vibrate(dangerLevel);
  }
}

/* ==========================================================================
   길안심 진동 팔찌 - ESP32-C3 Super Mini 펌웨어
   (핫스팟 정보를 코드에 직접 안 넣고, 폰으로 그때그때 입력하는 버전)
   ==========================================================================

   [기존 bracelet-final.ino 와의 차이]
   기존 버전은 WIFI_SSID / WIFI_PASSWORD 를 코드에 직접 써넣어야 해서,
   폰이 바뀌거나 핫스팟 이름/비밀번호가 바뀌면 매번 노트북으로 다시
   업로드해야 했다. 이 버전은 WiFiManager 라이브러리를 이용해서,
   ESP32가 처음 켜지거나 아는 핫스팟을 못 찾으면 스스로 "Gilansim-Setup"
   이라는 임시 와이파이를 켠다. 그 와이파이에 폰으로 접속하면 자동으로
   설정 화면이 뜨고, 거기서 원하는 핫스팟 이름/비밀번호를 입력하면 된다.
   그 이후로는 ESP32가 그 정보를 스스로 기억해서 다음에 켤 때도 자동으로
   그 핫스팟에 연결한다. (즉 매번 새로 입력할 필요는 없고, 핫스팟이
   바뀌었을 때만 다시 설정해주면 된다.)

   [사용 방법]
   1. ESP32에 전원을 넣는다.
   2. 아는 핫스팟이 없으면, 휴대폰의 와이파이 목록에 "Gilansim-Setup" 이라는
      이름이 새로 뜬다. 그 와이파이에 연결한다. (비밀번호 없음)
   3. 자동으로 설정 페이지가 뜨지 않으면, 브라우저에서 192.168.4.1 로 접속한다.
   4. "Configure WiFi" 를 누르고, 실제로 쓸 핫스팟 이름/비밀번호를 입력 후 저장한다.
   5. ESP32가 그 핫스팟으로 재연결을 시도한다. 연결되면 평소처럼 동작한다.

   핫스팟을 바꾸고 싶을 때는, 다시 "Gilansim-Setup" 화면에서 새 정보를
   입력하면 된다. (기존 정보를 완전히 지우고 싶으면 아래 RESET_WIFI_ON_BOOT
   를 true 로 바꾸고 한 번 업로드했다가, 다시 false 로 되돌려서 업로드하면 됨)

   --------------------------------------------------------------------------
   [필요한 라이브러리]  Arduino IDE > 라이브러리 매니저에서 설치
     - ArduinoJson   (by Benoit Blanchon)  ※ 7.x 버전 기준
     - WiFiManager   (by tzapu)            ※ 검색해서 설치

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
#include <WiFiManager.h>

// ===========================================================================
// 여기만 본인 환경에 맞게 수정하세요
// ===========================================================================

// 길안심 서버 주소
const char* SERVER_HOST = "gilansim.onrender.com";

// 이 팔찌의 코드. 휴대폰 앱의 "진동 팔찌 연동"에 등록한 코드와 반드시 같아야 한다.
const char* BRACELET_CODE = "oryang104";

// ESP32가 스스로 켜는 임시 설정용 와이파이 이름. 폰의 와이파이 목록에서
// 이 이름을 찾아서 접속하면 핫스팟 설정 화면이 뜬다.
const char* SETUP_AP_NAME = "Gilansim-Setup";

// true 로 바꿔서 한 번 업로드하면, 저장해둔 핫스팟 정보를 지우고
// 강제로 설정 화면부터 다시 시작한다. 지운 뒤에는 다시 false 로 바꿔서
// 재업로드해야 한다. (평소에는 항상 false)
const bool RESET_WIFI_ON_BOOT = false;

// 서버에 위험 지점을 물어볼 반경(미터). 1~5000 사이 값.
const int SEARCH_RADIUS_METERS = 150;

// 서버에 물어보는 간격(밀리초). 8000 = 8초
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
 * 설정 화면이 열렸을 때(=아직 핫스팟 정보를 모를 때) 알려주는 진동.
 * 아주 짧게 여러 번, 톡톡톡 두드리는 느낌으로 다른 진동과 구분한다.
 */
void vibrateSetupMode() {
  for (int i = 0; i < 5; i++) {
    digitalWrite(PIN_MOTOR, HIGH);
    waitMs(60);
    digitalWrite(PIN_MOTOR, LOW);
    waitMs(60);
  }
}

/**
 * 와이파이에 연결한다. 저장된 핫스팟 정보가 있으면 그걸로 바로 연결을
 * 시도하고, 없거나 연결에 실패하면 "Gilansim-Setup" 임시 와이파이를 켜서
 * 폰으로 새 핫스팟 정보를 입력받는다. (이 함수는 연결될 때까지, 또는
 * 사용자가 설정 화면에서 정보를 입력할 때까지 여기서 기다린다.)
 */
void connectWifi() {
  WiFiManager wm;

  if (RESET_WIFI_ON_BOOT) {
    Serial.println("[wifi] 저장된 핫스팟 정보를 초기화합니다.");
    wm.resetSettings();
  }

  // 설정 화면이 열려서 사용자 입력을 기다리는 동안 호출되는 콜백.
  // 폰에서 "Gilansim-Setup" 을 찾아 연결하면 이 상태가 된다.
  wm.setAPCallback([](WiFiManager* manager) {
    Serial.println("========================================");
    Serial.println(" 핫스팟 정보가 없습니다. 설정 모드로 전환합니다.");
    Serial.print(" 휴대폰 와이파이 목록에서 \"");
    Serial.print(SETUP_AP_NAME);
    Serial.println("\" 을 찾아 연결한 뒤, 뜨는 화면에서 핫스팟 정보를 입력하세요.");
    Serial.println(" (자동으로 화면이 안 뜨면 브라우저에서 192.168.4.1 로 접속)");
    Serial.println("========================================");
    vibrateSetupMode();
  });

  // 설정 화면에서 정보를 입력하고 저장을 눌렀을 때 호출되는 콜백.
  wm.setSaveConfigCallback([]() {
    Serial.println("[wifi] 새 핫스팟 정보가 저장되었습니다. 연결을 시도합니다.");
  });

  // 설정 화면이 3분 동안 응답이 없으면 일단 포기하고 loop() 로 넘어가서
  // 재시도하도록 한다. (여기서 영원히 멈춰있지 않도록)
  wm.setConfigPortalTimeout(180);

  Serial.println("[wifi] 저장된 핫스팟에 연결을 시도합니다...");
  bool connected = wm.autoConnect(SETUP_AP_NAME);

  if (connected) {
    Serial.print("[wifi] 연결 성공. IP 주소: ");
    Serial.println(WiFi.localIP());
    wifiWasConnected = true;
  } else {
    Serial.println("[wifi] 연결하지 못했습니다. 잠시 후 다시 시도합니다.");
    wifiWasConnected = false;
    vibrateError();
  }
}

/**
 * 서버에 "내 팔찌 코드 기준으로 위험해?"를 물어본다.
 *
 * 거리 비교는 팔찌가 직접 하지 않는다. 서버가 앱이 설정해둔 "알림 시작 거리"
 * 기준으로 이미 판단해서 alert 값(진동해야 하는지 true/false)을 내려주므로,
 * 팔찌는 그 값만 그대로 따르면 된다.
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

  // 서버 응답이 청크(chunked) 전송일 때 getStream()+필터 파싱이 응답을
  // 일부만 읽고 끝나버리는 문제가 있었다. getString() 으로 전체를 먼저
  // 통째로 받은 뒤 파싱하면 안정적으로 동작한다.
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
  Serial.println(" 길안심 진동 팔찌 시작 (핫스팟 폰 설정 버전)");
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
    waitMs(1000);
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

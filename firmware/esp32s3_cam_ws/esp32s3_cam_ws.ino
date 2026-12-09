/* =====================================================================
 *  ESP32-S3-CAM  ->  WebSocket livestream client
 *  ---------------------------------------------------------------------
 *  Board   : ESP32-S3 N16R8 (16 MB flash, 8 MB PSRAM OPI/octal) + OV2640
 *  Vai tro : WebSocket CLIENT. Ket noi RA server trung gian, nen khong
 *            can mo port tren router, khong bi NAT/firewall chan.
 *
 *  Thu vien can cai (Arduino IDE -> Library Manager):
 *    - "WebSockets" by Markus Sattler  (arduinoWebSockets)  >= 2.4.1
 *    - "WiFiManager" by tzapu                               >= 2.0.17
 *    Driver camera (esp_camera.h) da nam san trong board package esp32.
 *
 *  Cau hinh Tools trong Arduino IDE: xem file HUONGDAN.md
 * ===================================================================== */

#include <WiFi.h>
#include <WiFiManager.h>
#include <WebSocketsClient.h>
#include <HTTPUpdate.h>
#include <WiFiClientSecure.h>
#include "esp_camera.h"

/* =====================================================================
 *  1. CAU HINH NGUOI DUNG  -- sua phan nay
 * ===================================================================== */

/* ---------- Wi-Fi ----------
 * KHONG con hardcode SSID/mat khau o day nua. Lan dau chay (hoac sau khi
 * bam "Doi WiFi" tren app / khong vao duoc WiFi da luu), board tu mo mot
 * diem phat WiFi tam de ban nhap thong tin mang bang dien thoai; thong tin
 * duoc luu vao NVS nen lan sau tu vao, va doi WiFi KHONG phai nap lai
 * firmware nua.
 *
 * Cach dung: dien thoai -> ket noi WiFi "ESP32-CAM-Setup" (mat khau
 * 12345678) -> trang cau hinh tu hien ra -> chon WiFi nha va nhap mat khau.
 */
#define SETUP_AP_SSID  "ESP32-CAM-Setup"   // trung ten voi thiet ke cu trong esp32s3-cam-guard
#define SETUP_AP_PASS  "12345678"
#define PORTAL_TIMEOUT_SEC  180            // khong ai cau hinh trong 3 phut -> restart thu lai WiFi cu
#define WIFI_CONNECT_TIMEOUT_SEC 20        // cho WiFi da luu bao lau truoc khi mo portal

// ---------- Server trung gian ----------
// Chay thu tren may tinh trong cung mang LAN:
//   WS_HOST = "192.168.1.50"  (IP may tinh), WS_PORT = 8080, WS_USE_TLS = false
// Sau khi deploy len Render/Railway:
//   WS_HOST = "ten-app.onrender.com",        WS_PORT = 443,  WS_USE_TLS = true
// --- Dang tro len Render (xem duoc tu 4G, moi noi) ---
static const char *WS_HOST    = "esp32-cam-relay-tae4.onrender.com";
static const uint16_t WS_PORT = 443;
static const bool WS_USE_TLS  = true;    // true = wss:// (bat buoc khi len Internet)

// --- De test lai trong LAN thi doi 3 dong tren thanh: ---
//   WS_HOST = "192.168.1.209";   WS_PORT = 8080;   WS_USE_TLS = false;

// Token thiet bi. PHAI trung voi CAM_TOKEN tren server.
// Day la thu ngan nguoi la day anh gia vao luong cua ban.
//
// Token THAT nam trong secrets.h - file do bi .gitignore chan lai, nen no chi
// ton tai tren may ban va KHONG bao gio bi day len GitHub. Repo nay la public:
// neu viet token truc tiep vao file .ino thi ai cung doc duoc, va chi can
// token do la ho day anh gia vao luong cua ban duoc.
//
// Chua co secrets.h? Copy secrets.h.example thanh secrets.h roi dien gia tri
// lay o Render: service esp32-cam-relay -> tab Environment -> bien CAM_TOKEN.
#if __has_include("secrets.h")
  #include "secrets.h"
#endif
#ifndef CAM_TOKEN_VALUE
  // Khong co secrets.h -> van build duoc, nhung server se tu choi board (401).
  #define CAM_TOKEN_VALUE "THIEU_SECRETS_H"
#endif
static const char *CAM_TOKEN = CAM_TOKEN_VALUE;

// ---------- Chat luong luong video ----------
// FRAMESIZE_VGA  = 640x480  -> nhe, de dat 20-25 FPS
// FRAMESIZE_SVGA = 800x600  -> net hon, thuc te ~10-18 FPS qua Internet
#define STREAM_FRAMESIZE   FRAMESIZE_VGA
#define STREAM_JPEG_QUALITY 12          // 10..15. SO NHO = net hon + file to hon
#define TARGET_FPS          25          // tran FPS, tranh lam nghen Wi-Fi
#define LED_STATUS_PIN      -1          // GPIO LED bao trang thai, -1 = khong co

/* ---------- GPIO dieu khien tu xa ----------
 * Chan da bi chiem tren board nay:
 *   camera      : 4,5,6,7,8,9,10,11,12,13,15,16,17,18
 *   PSRAM octal : 33..37    <- TUYET DOI khong dung, board se reset lien tuc
 *   SPI flash   : 26..32
 *   USB native  : 19,20     <- Serial va nap code di qua day
 *   UART0       : 43,44
 *   strapping   : 0,3,45,46
 *   the SD      : 38,39,40  (neu board co khe SD)
 * Con lai an toan: GPIO 1, 2, 14, 21, 47, 48  (48 thuong la den RGB)
 */
#define PIN_RELAY_1     1
#define PIN_RELAY_2     2
#define RELAY_ACTIVE_HIGH 1     // module relay active-LOW thi doi thanh 0

// Board ESP32-S3-CAM thuong KHONG co den flash trang gan san.
// De -1 = tat chuc nang. Board co den thi dat chan vao (hay gap: 48, 21, 47).
#define PIN_FLASH_LED  -1
#define FLASH_LEDC_CHANNEL 2    // PHAI khac kenh 0: camera dung kenh 0 phat XCLK
#define FLASH_LEDC_FREQ 5000
#define FLASH_LEDC_BITS 8
#define FLASH_MAX_DUTY  200     // tran, de den khong keo sut nguon

/* =====================================================================
 *  2. SO DO CHAN CAMERA
 *  ---------------------------------------------------------------------
 *  BO COMMENT DUNG MOT dong duoi day cho board cua ban.
 *
 *  !! RANG BUOC CUA BAN N16R8 !!
 *  PSRAM octal (OPI) chiem GPIO33-GPIO37. Bat ky so do chan camera dung
 *  cac chan nay se lam board treo hoac reset lien tuc. Ca hai so do duoi
 *  day da duoc kiem tra la KHONG dung GPIO33-37.
 * ===================================================================== */

#define CAM_PINS_ESP32S3_EYE      // Freenove ESP32-S3-WROOM CAM, ESP32-S3-EYE,
                                  // va phan lon board ban le ghi "ESP32-S3-CAM"
//#define CAM_PINS_XIAO_ESP32S3   // Seeed XIAO ESP32S3 Sense

#if defined(CAM_PINS_ESP32S3_EYE)
  #define PWDN_GPIO_NUM   -1
  #define RESET_GPIO_NUM  -1
  #define XCLK_GPIO_NUM   15
  #define SIOD_GPIO_NUM    4      // SCCB / I2C SDA
  #define SIOC_GPIO_NUM    5      // SCCB / I2C SCL
  #define Y9_GPIO_NUM     16      // D7
  #define Y8_GPIO_NUM     17      // D6
  #define Y7_GPIO_NUM     18      // D5
  #define Y6_GPIO_NUM     12      // D4
  #define Y5_GPIO_NUM     10      // D3
  #define Y4_GPIO_NUM      8      // D2
  #define Y3_GPIO_NUM      9      // D1
  #define Y2_GPIO_NUM     11      // D0
  #define VSYNC_GPIO_NUM   6
  #define HREF_GPIO_NUM    7
  #define PCLK_GPIO_NUM   13

#elif defined(CAM_PINS_XIAO_ESP32S3)
  #define PWDN_GPIO_NUM   -1
  #define RESET_GPIO_NUM  -1
  #define XCLK_GPIO_NUM   10
  #define SIOD_GPIO_NUM   40
  #define SIOC_GPIO_NUM   39
  #define Y9_GPIO_NUM     48
  #define Y8_GPIO_NUM     11
  #define Y7_GPIO_NUM     12
  #define Y6_GPIO_NUM     14
  #define Y5_GPIO_NUM     16
  #define Y4_GPIO_NUM     18
  #define Y3_GPIO_NUM     17
  #define Y2_GPIO_NUM     15
  #define VSYNC_GPIO_NUM  38
  #define HREF_GPIO_NUM   47
  #define PCLK_GPIO_NUM   13

#else
  #error "Chua chon so do chan camera. Bo comment mot dong CAM_PINS_* o tren."
#endif

/* =====================================================================
 *  3. BIEN TRANG THAI
 * ===================================================================== */

static WebSocketsClient ws;
static WiFiManager      wm;

static bool     g_wsConnected   = false;
static bool     g_streamEnabled = true;   // server tat khi khong co ai xem
static bool     g_camReady      = false;

// Thong ke 1 giay
static uint32_t g_statFrames = 0;
static uint32_t g_statBytes  = 0;
static uint32_t g_statDrops  = 0;
static uint32_t g_statWindow = 0;
// Do rieng thoi gian CHUP va thoi gian GUI de biet diem nghen nam o dau.
// Khong co hai so nay thi chi doan mo: FPS thap co the do cam bien cham
// (fb_get) hoac do duong truyen cham (sendBIN), hai nguyen nhan khac han nhau.
static uint64_t g_statCapUs  = 0;
static uint64_t g_statSendUs = 0;

static uint32_t g_lastFrameMs = 0;
// Tran FPS chinh duoc tu app (var "targetfps"), khong con la hang so bien dich.
static uint8_t  g_targetFps = TARGET_FPS;
static uint8_t  g_xclkMhz   = 20;   // chinh duoc tu app (var "xclk")

// Gui header WebSocket + anh trong MOT lan ghi TCP (var "onetcp").
//
// Thu vien WebSockets co san toi uu "pack to one TCP package" nhung no chi
// chay khi khung < 1400 byte (WebSockets.cpp, cho WEBSOCKETS_USE_BIG_MEM).
// Khung VGA ~16 KB nen luon roi vao duong ghi HAI lan: mot segment header
// chi vai byte, roi moi den payload. Kieu ghi do de bi ben nhan tri hoan ACK
// (delayed ACK ~200 ms) nen moi khung ton hang tram ms du mang khong tai gi.
//
// Cach sua: tu chep anh vao buffer co chua san 14 byte dau cho header roi goi
// sendBIN(..., headerToPayload = true) -> thu vien ghi mot lan duy nhat.
// Doi lai: ton them mot memcpy 16 KB/khung (~1 ms, khong dang ke so voi 400 ms)
// va mot buffer trong PSRAM.
//
// De o dang BAT/TAT duoc luc chay de do A/B tren cung board, cung anh sang,
// cung chat luong song - neu hardcode thi moi lan so sanh lai phai nap lai.
// Phai dung dung WEBSOCKETS_MAX_HEADER_SIZE cua thu vien (14).
#define WS_HEADER_RESERVE 14
static bool     g_oneTcpWrite = true;
static uint8_t *g_txBuf = nullptr;   // PSRAM: [14 byte header] + [anh JPEG]
static size_t   g_txCap = 0;

static bool initCamera();           // dung trong applyCommand() ben duoi

static bool     g_relay[2]     = { false, false };
static uint8_t  g_flashDuty    = 0;
static const uint8_t kRelayPins[2] = { PIN_RELAY_1, PIN_RELAY_2 };

static void setStatusLed(bool on) {
#if LED_STATUS_PIN >= 0
  digitalWrite(LED_STATUS_PIN, on ? HIGH : LOW);
#else
  (void)on;
#endif
}
/* =====================================================================
 *  3b. DIEU KHIEN GPIO + DOC JSON toi gian
 * ===================================================================== */

static void setRelay(uint8_t idx, bool on) {
  if (idx > 1) return;
  g_relay[idx] = on;
#if RELAY_ACTIVE_HIGH
  digitalWrite(kRelayPins[idx], on ? HIGH : LOW);
#else
  digitalWrite(kRelayPins[idx], on ? LOW : HIGH);
#endif
}

static void setFlash(int val) {
  if (val < 0) val = 0;
  if (val > 255) val = 255;
  g_flashDuty = (uint8_t)val;
#if PIN_FLASH_LED >= 0
  ledcWrite(FLASH_LEDC_CHANNEL, (val * FLASH_MAX_DUTY) / 255);
#endif
}

// Doc JSON bang indexOf thay vi keo ca thu vien ArduinoJson vao.
// Du dung cho giao thuc co dinh vai khoa nhu o day.
static bool jsonStr(const String &s, const char *key, String &out) {
  String pat = String("\"") + key + "\":\"";
  int i = s.indexOf(pat);
  if (i < 0) return false;
  i += pat.length();
  int j = s.indexOf('"', i);
  if (j < 0) return false;
  out = s.substring(i, j);
  return true;
}

static bool jsonInt(const String &s, const char *key, int &out) {
  String pat = String("\"") + key + "\":";
  int i = s.indexOf(pat);
  if (i < 0) return false;
  i += pat.length();
  while (i < (int)s.length() && s[i] == ' ') i++;
  int j = i;
  if (j < (int)s.length() && (s[j] == '-' || s[j] == '+')) j++;
  while (j < (int)s.length() && isDigit(s[j])) j++;
  if (j == i) return false;
  out = s.substring(i, j).toInt();
  return true;
}

// Gui trang thai hien tai len server de cac nguoi xem dong bo giao dien
static void sendState() {
  if (!g_wsConnected) return;
  sensor_t *s = esp_camera_sensor_get();
  char buf[420];   // noi rong khi them "onetcp" vao goi state
  snprintf(buf, sizeof(buf),
    "{\"type\":\"state\",\"relay1\":%d,\"relay2\":%d,\"led\":%u,"
    "\"framesize\":%d,\"hmirror\":%d,\"vflip\":%d,"
    "\"gainceiling\":%d,\"aec\":%d,\"aec_value\":%d,\"targetfps\":%u,\"xclk\":%u,"
    "\"quality\":%d,\"brightness\":%d,\"onetcp\":%d,"
    "\"heap\":%u,\"psram\":%u,\"rssi\":%d,\"tempC\":%d,\"uptimeSec\":%u}",
    g_relay[0] ? 1 : 0, g_relay[1] ? 1 : 0, g_flashDuty,
    s ? (int)s->status.framesize : -1,
    s ? (int)s->status.hmirror : 0,
    s ? (int)s->status.vflip : 0,
    s ? (int)s->status.gainceiling : 0,
    s ? (int)s->status.aec : 1,
    s ? (int)s->status.aec_value : 0,
    (unsigned)g_targetFps, (unsigned)g_xclkMhz,
    s ? (int)s->status.quality : 0,
    s ? (int)s->status.brightness : 0,
    g_oneTcpWrite ? 1 : 0,
    (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getFreePsram(),
    WiFi.RSSI(), (int)temperatureRead(),
    (unsigned)(millis() / 1000));
  ws.sendTXT(buf);
}

// Ap dung mot lenh dieu khien tu server. Tra ve true neu nhan dang duoc.
static bool applyCommand(const String &msg) {
  String var;
  int val = 0;
  if (!jsonStr(msg, "var", var)) return false;
  jsonInt(msg, "val", val);

  sensor_t *s = esp_camera_sensor_get();

  if (var == "relay1")      setRelay(0, val != 0);
  else if (var == "relay2") setRelay(1, val != 0);
  else if (var == "led")    setFlash(val);
  else if (!s)              return false;
  else if (var == "framesize") {
    // Chan tren SVGA: XGA/UXGA lam FPS tut con 2-5 va de het heap
    if (val < (int)FRAMESIZE_QQVGA) val = (int)FRAMESIZE_QQVGA;
    if (val > (int)FRAMESIZE_SVGA)  val = (int)FRAMESIZE_SVGA;
    s->set_framesize(s, (framesize_t)val);
  }
  else if (var == "hmirror")    s->set_hmirror(s, val ? 1 : 0);
  else if (var == "vflip")      s->set_vflip(s, val ? 1 : 0);
  else if (var == "quality")    s->set_quality(s, constrain(val, 10, 30));
  else if (var == "brightness") s->set_brightness(s, constrain(val, -2, 2));

  /* ---- Nhom tham so anh huong truc tiep toi FPS khi thieu sang ----
   * Phoi sang lau = it khung/giay. Ba nut duoi day quyet dinh cam bien
   * duoc phep "bu sang" bang cach nao:
   *   gainceiling : tran khuech dai (0=2X .. 6=128X). Cao = phoi ngan
   *                 lai duoc -> FPS cao hon, doi lai anh nhieu hat hon.
   *   aec         : 1 = tu dong phoi sang (mac dinh), 0 = khoa tay
   *   aec_value   : thoi gian phoi khi aec=0. NHO = nhanh + toi,
   *                 LON = sang + cham. Chi co tac dung khi aec=0.
   */
  else if (var == "gainceiling")
    s->set_gainceiling(s, (gainceiling_t)constrain(val, 0, 6));
  else if (var == "aec") {
    s->set_exposure_ctrl(s, val ? 1 : 0);   // AEC tu dong
    s->set_aec2(s, val ? 1 : 0);            // AEC cua khoi DSP
  }
  else if (var == "aec_value")  s->set_aec_value(s, constrain(val, 0, 1200));
  else if (var == "targetfps")  g_targetFps = constrain(val, 1, 30);
  else if (var == "onetcp")     g_oneTcpWrite = (val != 0);

  // Tan so xung nhip cap cho cam bien (MHz). Anh huong truc tiep toc do doc
  // anh ra khoi cam bien -> thu 24 de xem FPS co len khong. Cao qua thi anh
  // bi soc/nhieu doc, tuy con cam bien.
  else if (var == "xclk") {
    int mhz = constrain(val, 8, 24);
    s->set_xclk(s, LEDC_TIMER_0, mhz);
    g_xclkMhz = mhz;
  }

  // Khoi tao lai camera - dung khi anh dung han ma khong muon reboot ca board
  else if (var == "camreinit") {
    Serial.println("[CAM] Khoi tao lai camera theo yeu cau");
    esp_camera_deinit();
    delay(100);
    g_camReady = initCamera();
    Serial.printf("[CAM] Ket qua khoi tao lai: %s\n", g_camReady ? "OK" : "THAT BAI");
  }
  else return false;

  Serial.printf("[CMD] %s = %d\n", var.c_str(), val);
  return true;
}


/* =====================================================================
 *  4. KHOI TAO CAMERA  -- toi uu cho 8 MB PSRAM
 * ===================================================================== */

static bool initCamera() {
  camera_config_t config = {};

  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer   = LEDC_TIMER_0;

  config.pin_d0 = Y2_GPIO_NUM;  config.pin_d1 = Y3_GPIO_NUM;
  config.pin_d2 = Y4_GPIO_NUM;  config.pin_d3 = Y5_GPIO_NUM;
  config.pin_d4 = Y6_GPIO_NUM;  config.pin_d5 = Y7_GPIO_NUM;
  config.pin_d6 = Y8_GPIO_NUM;  config.pin_d7 = Y9_GPIO_NUM;

  config.pin_xclk  = XCLK_GPIO_NUM;
  config.pin_pclk  = PCLK_GPIO_NUM;
  config.pin_vsync = VSYNC_GPIO_NUM;
  config.pin_href  = HREF_GPIO_NUM;
  config.pin_pwdn  = PWDN_GPIO_NUM;
  config.pin_reset = RESET_GPIO_NUM;

  // Ten truong nay doi theo phien ban driver. Core esp32 3.x dung
  // pin_sccb_*. Neu bao loi "has no member named", doi thanh pin_sscb_*.
  config.pin_sccb_sda = SIOD_GPIO_NUM;
  config.pin_sccb_scl = SIOC_GPIO_NUM;

  // 20 MHz la muc chuan cho OV2640. Neu anh bi soc/nhieu doc,
  // ha xuong 16000000 cho on dinh hon.
  config.xclk_freq_hz = 20000000;

  // JPEG = cam bien tu nen anh -> ESP32 khong phai nen bang CPU.
  // Day la dieu kien bat buoc de dat FPS cao.
  config.pixel_format = PIXFORMAT_JPEG;
  config.frame_size   = STREAM_FRAMESIZE;
  config.jpeg_quality = STREAM_JPEG_QUALITY;

  // ---- Phan tan dung 8 MB PSRAM ----
  // fb_location = PSRAM: frame buffer nam trong PSRAM thay vi SRAM noi bo
  //   (SRAM chi ~512 KB, khong du cho VGA/SVGA + stack WebSocket + TLS).
  // fb_count = 2: double buffer. Cam bien chup khung sau trong khi
  //   khung truoc dang duoc gui len mang -> het thoi gian cho, FPS cao hon.
  // GRAB_LATEST: khi mang cham, bo khung cu va lay khung moi nhat.
  //   Doi voi livestream, do tre thap quan trong hon la du khung hinh.
  config.fb_location = CAMERA_FB_IN_PSRAM;
  config.fb_count    = 2;
  config.grab_mode   = CAMERA_GRAB_LATEST;

  if (!psramFound()) {
    // Khong co PSRAM -> phai tu xuong cau hinh toi thieu, neu khong
    // esp_camera_init() se that bai vi khong cap duoc frame buffer.
    Serial.println("[CAM] CANH BAO: khong thay PSRAM! Kiem tra Tools > PSRAM = OPI PSRAM");
    config.frame_size   = FRAMESIZE_QVGA;
    config.jpeg_quality = 15;
    config.fb_location  = CAMERA_FB_IN_DRAM;
    config.fb_count     = 1;
  }

  esp_err_t err = esp_camera_init(&config);
  if (err != ESP_OK) {
    Serial.printf("[CAM] esp_camera_init() loi 0x%04x\n", err);
    Serial.println("[CAM] Thuong la: sai so do chan, cap camera long, hoac thieu nguon 3V3.");
    return false;
  }

  // Tinh chinh cam bien sau khi init
  sensor_t *s = esp_camera_sensor_get();
  if (s) {
    s->set_vflip(s, 0);        // 1 = lat doc, neu anh bi nguoc
    s->set_hmirror(s, 0);      // 1 = lat ngang
    s->set_brightness(s, 0);   // -2..2
    s->set_saturation(s, 0);   // -2..2
    // Tran khuech dai. DAY LA THAM SO QUYET DINH FPS KHI THIEU SANG:
    // phong toi thi cam bien phai chon giua "khuech dai manh" va "phoi sang
    // lau". Khoa tran o 2X nhu truoc = buoc no phoi lau = FPS tut con 1-3.
    // 16X cho phep bu bang gain -> phoi ngan lai -> FPS cao hon nhieu, doi
    // lai anh nhieu hat hon. Chinh lai song tu app bang var "gainceiling".
    s->set_gainceiling(s, GAINCEILING_16X);
    s->set_whitebal(s, 1);
    s->set_awb_gain(s, 1);
  }

  Serial.println("[CAM] Khoi tao camera OK");
  return true;
}

/* =====================================================================
 *  4b. CAP NHAT FIRMWARE QUA MANG (OTA)
 *  ---------------------------------------------------------------------
 *  Board tu tai /firmware.bin tu chinh server relay roi tu nap vao phan
 *  vung app con lai (bang phan vung default_16MB.csv co san app0 + app1 +
 *  otadata nen OTA chay duoc, khong phai doi partition).
 *
 *  Vi sao dang lam: nap qua day tren board nay rat cuc - cong CH343 khong
 *  tu vao duoc che do nap, phai giu BOOT roi nhap RST dung luc. Co OTA thi
 *  tu lan sau chi can bam mot nut tren web.
 *
 *  An toan: neu tai loi hoac file hong, Update huy giua chung va phan vung
 *  dang chay KHONG bi dung toi -> board van boot lai binh thuong.
 * ===================================================================== */

static void doOtaUpdate() {
  String url = String(WS_USE_TLS ? "https://" : "http://") + WS_HOST + ":" + WS_PORT
             + "/firmware.bin?token=" + CAM_TOKEN;
  Serial.printf("[OTA] Bat dau tai: %s\n", url.c_str());
  ws.sendTXT("{\"type\":\"state\",\"ota\":\"dang tai\"}");
  delay(200);

  // Ngung chup de nhuong RAM/bang thong cho qua trinh nap
  g_streamEnabled = false;

  httpUpdate.rebootOnUpdate(true);
  t_httpUpdate_return ret;

  if (WS_USE_TLS) {
    WiFiClientSecure client;
    client.setInsecure();        // cung mo hinh tin cay voi beginSSL() o tren
    ret = httpUpdate.update(client, url);
  } else {
    WiFiClient client;
    ret = httpUpdate.update(client, url);
  }

  // Toi day nghia la KHONG reboot -> that bai (thanh cong thi da khoi dong lai)
  switch (ret) {
    case HTTP_UPDATE_FAILED:
      Serial.printf("[OTA] That bai (%d): %s\n",
                    httpUpdate.getLastError(), httpUpdate.getLastErrorString().c_str());
      break;
    case HTTP_UPDATE_NO_UPDATES:
      Serial.println("[OTA] Server khong co ban moi");
      break;
    default:
      break;
  }
  g_streamEnabled = true;
}

/* =====================================================================
 *  5. XU LY SU KIEN WEBSOCKET
 * ===================================================================== */

static void onWsEvent(WStype_t type, uint8_t *payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED:
      g_wsConnected   = true;
      g_streamEnabled = true;
      Serial.println("[WS] Da ket noi server");
      ws.sendTXT("{\"type\":\"hello\",\"role\":\"camera\",\"dev\":\"esp32s3-n16r8\"}");
      break;

    case WStype_DISCONNECTED:
      g_wsConnected = false;
      Serial.println("[WS] Mat ket noi - thu viec se tu ket noi lai");
      break;

    case WStype_TEXT: {
      // Server dieu khien camera. Vi du:
      //   {"type":"stream","on":false}   <- khong con ai xem, tam dung
      //   {"type":"stream","on":true}    <- co nguoi xem, chay lai
      // Parse bang strstr de khong phai them thu vien JSON.
      String msg((const char *)payload, length);
      Serial.printf("[WS] <- %s\n", msg.c_str());

      // {"type":"stream","on":false}  -> khong con ai xem, tam dung chup
      if (msg.indexOf("\"stream\"") >= 0) {
        if (msg.indexOf("\"on\":true") >= 0) {
          g_streamEnabled = true;
          Serial.println("[WS] Bat luong (co nguoi xem)");
        } else if (msg.indexOf("\"on\":false") >= 0) {
          g_streamEnabled = false;
          Serial.println("[WS] Tam dung luong (khong ai xem)");
        }
      }
      // {"type":"cmd","var":"relay1","val":1}  -> lenh dieu khien tu nguoi xem.
      // Server da kiem token dieu khien truoc khi chuyen xuong day, nen
      // den duoc firmware la da duoc phep.
      else if (msg.indexOf("\"cmd\"") >= 0) {
        // wifiReset tach rieng khoi applyCommand() vi no khong "dat mot gia
        // tri" ma xoa WiFi da luu roi khoi dong lai thang vao portal cau hinh.
        if (msg.indexOf("\"wifiReset\"") >= 0) {
          Serial.println("[WiFi] Nhan lenh wifiReset -> xoa WiFi da luu, reboot vao portal");
          ws.sendTXT("{\"type\":\"state\",\"wifiResetting\":1}");
          delay(300);              // kip day goi tin ra truoc khi mat ket noi
          wm.resetSettings();
          ESP.restart();
        }
        // Khoi dong lai board, GIU NGUYEN WiFi da luu (khac han wifiReset)
        else if (msg.indexOf("\"reboot\"") >= 0) {
          Serial.println("[SYS] Nhan lenh reboot");
          ws.sendTXT("{\"type\":\"state\",\"rebooting\":1}");
          delay(300);
          ESP.restart();
        }
        // Tai firmware moi tu server va tu nap (OTA) - khong can cap day
        else if (msg.indexOf("\"otaupdate\"") >= 0) {
          doOtaUpdate();
        }
        else if (applyCommand(msg)) sendState();
      }
      // {"type":"getstate"}  -> nguoi xem moi vao, xin trang thai hien tai
      else if (msg.indexOf("\"getstate\"") >= 0) {
        sendState();
      }
      break;
    }

    case WStype_ERROR:
      Serial.println("[WS] Loi");
      break;

    default:
      break;
  }
}

static void startWebSocket() {
  String path = String("/ws/cam?token=") + CAM_TOKEN;

  if (WS_USE_TLS) {
    // wss:// -- dung khi server da co HTTPS (Render/Railway cap san).
    // beginSSL khong kiem tra chung chi CA. Du cho muc dich nay vi
    // token van duoc ma hoa tren duong truyen; muon chat hon thi dung
    // beginSslWithCA() va nhung chung chi goc vao firmware.
    ws.beginSSL(WS_HOST, WS_PORT, path.c_str());
    Serial.printf("[WS] wss://%s:%u%s\n", WS_HOST, WS_PORT, path.c_str());
  } else {
    ws.begin(WS_HOST, WS_PORT, path.c_str());
    Serial.printf("[WS] ws://%s:%u%s\n", WS_HOST, WS_PORT, path.c_str());
  }

  ws.onEvent(onWsEvent);

  // --- Tu dong ket noi lai ---
  ws.setReconnectInterval(3000);          // thu lai moi 3 giay khi roi
  ws.enableHeartbeat(15000, 3000, 2);     // ping 15s, timeout 3s, roi sau 2 lan truot
                                          // -> phat hien duoc ca truong hop mang
                                          //    "chet im" ma TCP chua kip bao
}

/* =====================================================================
 *  6. WI-FI + TU DONG KET NOI LAI
 * ===================================================================== */

/* Vao WiFi bang WiFiManager thay vi SSID/pass bien dich san.
 *   - Co WiFi da luu trong NVS  -> tu ket noi, khong hien gi them.
 *   - Chua co / sai / router doi -> tu mo AP "ESP32-CAM-Setup", dien thoai
 *     vao la hien trang chon WiFi (captive portal), nhap xong luu vao NVS.
 * Nho vay doi mang KHONG phai nap lai firmware.
 *
 * Luu y: khong goi WiFi.persistent(false) o day nhu ban cu. WiFiManager
 * dua vao co che luu cua lop WiFi ben duoi de nho thong tin mang; tat
 * persistent se lam no quen WiFi sau moi lan khoi dong lai.
 */
static void connectWifi() {
  WiFi.mode(WIFI_STA);

  // QUAN TRONG cho throughput: tat che do tiet kiem dien cua Wi-Fi.
  // De mac dinh (bat) thi FPS tut va do tre nhay rat manh.
  WiFi.setSleep(false);

  wm.setConfigPortalTimeout(PORTAL_TIMEOUT_SEC);
  wm.setConnectTimeout(WIFI_CONNECT_TIMEOUT_SEC);
  wm.setDarkMode(true);
  wm.setTitle("ESP32-S3-CAM");

  Serial.printf("[WiFi] autoConnect() - neu khong vao duoc se mo AP \"%s\"\n", SETUP_AP_SSID);
  bool ok = wm.autoConnect(SETUP_AP_SSID, SETUP_AP_PASS);

  if (!ok) {
    // Het thoi gian cho ma khong ai cau hinh: khoi dong lai de thu lai WiFi
    // cu tu dau, thay vi chay tiep voi trang thai nua voi.
    Serial.println("[WiFi] Het thoi gian portal, chua co mang -> restart thu lai");
    delay(1000);
    ESP.restart();
  }

  WiFi.setAutoReconnect(true);

  // Phai tat tiet kiem dien MOT LAN NUA o day, sau autoConnect.
  // Lan goi trong luc dau khong du: wm.autoConnect() ben trong co goi lai
  // WiFi.mode()/WiFi.begin(), va nhung ham do dat lai che do ngu ve mac dinh
  // (co bat). Hau qua do duoc that: RSSI manh (-48 dBm) nhung ping toi board
  // mat 12% goi, RTT trung binh 285 ms, dinh 1271 ms - trong khi laptop toi
  // router cung luc do 0% mat, 3 ms. Do tre kieu nay lam moi khung VGA 16 KB
  // ton hang tram ms o buoc gui.
  WiFi.setSleep(false);

  Serial.printf("[WiFi] OK  SSID=%s  IP=%s  RSSI=%d dBm  sleep=%d\n",
                WiFi.SSID().c_str(),
                WiFi.localIP().toString().c_str(), WiFi.RSSI(),
                (int)WiFi.getSleep());
}

// Goi tu loop(): chi theo doi va ghi log. Viec dung len lai do lop WiFi
// ben duoi lo (setAutoReconnect); mat qua lau thi restart de chay lai ca
// luong autoConnect (co ca duong mo portal neu router da doi mat khau).
static void superviseWifi() {
  static uint32_t lastCheck    = 0;
  static uint32_t offlineSince = 0;
  static bool     wasConnected = true;

  if (millis() - lastCheck < 1000) return;
  lastCheck = millis();

  bool nowConnected = (WiFi.status() == WL_CONNECTED);

  if (nowConnected) {
    if (!wasConnected) Serial.println("[WiFi] Da ket noi lai");
    offlineSince = 0;
  } else {
    if (wasConnected) {
      Serial.println("[WiFi] Mat ket noi - cho tu reconnect");
      offlineSince = millis();
    }
    // Mat mang qua 2 phut: nhieu kha nang WiFi da doi mat khau/bien mat.
    // Restart de vao lai autoConnect -> neu van khong duoc se mo portal.
    if (offlineSince && millis() - offlineSince > 120000) {
      Serial.println("[WiFi] Mat mang qua 2 phut -> restart de vao lai autoConnect/portal");
      delay(200);
      ESP.restart();
    }
  }
  wasConnected = nowConnected;
}

/* =====================================================================
 *  7. SETUP
 * ===================================================================== */

void setup() {
  Serial.begin(115200);
  delay(300);

#if LED_STATUS_PIN >= 0
  pinMode(LED_STATUS_PIN, OUTPUT);
  setStatusLed(false);
#endif

  Serial.println();
  Serial.println("========= ESP32-S3-CAM WebSocket livestream =========");
  Serial.printf("Chip        : %s rev%d, %d core @ %u MHz\n",
                ESP.getChipModel(), ESP.getChipRevision(),
                ESP.getChipCores(), ESP.getCpuFreqMHz());
  Serial.printf("Flash       : %u bytes (%u MB)  <-- mong doi 16 MB\n",
                ESP.getFlashChipSize(), ESP.getFlashChipSize() / (1024U * 1024U));
  if (psramFound()) {
    Serial.printf("PSRAM       : %u bytes (%.1f MB)  <-- mong doi 8 MB\n",
                  (unsigned)ESP.getPsramSize(), ESP.getPsramSize() / 1048576.0);
  } else {
    Serial.println("PSRAM       : KHONG THAY  <-- Tools > PSRAM phai la 'OPI PSRAM'");
  }
  Serial.printf("Heap free   : %u bytes\n", ESP.getFreeHeap());
  Serial.println("=====================================================");

  // ---- GPIO dieu khien ----
  // Dat muc truoc khi doi sang OUTPUT: tranh xung HIGH ngan lam relay
  // giat mot cai luc khoi dong.
  for (uint8_t i = 0; i < 2; i++) {
#if RELAY_ACTIVE_HIGH
    digitalWrite(kRelayPins[i], LOW);
#else
    digitalWrite(kRelayPins[i], HIGH);
#endif
    pinMode(kRelayPins[i], OUTPUT);
    setRelay(i, false);
  }
  Serial.printf("Relay       : GPIO%d, GPIO%d\n", PIN_RELAY_1, PIN_RELAY_2);

#if PIN_FLASH_LED >= 0
  // Kenh 2 (timer 1). KHONG dung kenh 0: camera dung kenh 0 phat XCLK,
  // dung lai se pha XCLK va camera chet.
  ledcSetup(FLASH_LEDC_CHANNEL, FLASH_LEDC_FREQ, FLASH_LEDC_BITS);
  ledcAttachPin(PIN_FLASH_LED, FLASH_LEDC_CHANNEL);
  setFlash(0);
  Serial.printf("Den flash   : GPIO%d (PWM kenh %d)\n", PIN_FLASH_LED, FLASH_LEDC_CHANNEL);
#else
  Serial.println(F("Den flash   : -1 (board khong co / chua dat chan)"));
#endif

  g_camReady = initCamera();
  if (!g_camReady) {
    Serial.println("[FATAL] Camera khong khoi tao duoc. Dung lai.");
    // Khong restart lien tuc de con doc duoc log tren Serial.
    while (true) { delay(1000); }
  }

  connectWifi();
  startWebSocket();
  g_statWindow = millis();
}

/* =====================================================================
 *  8. LOOP  -- vong gui khung hinh
 * ===================================================================== */

void loop() {
  ws.loop();          // phai goi lien tuc: xu ly RX, ping/pong, reconnect
  superviseWifi();

  setStatusLed(g_wsConnected && g_streamEnabled);

  // ---- In thong ke moi giay ----
  uint32_t now = millis();
  if (now - g_statWindow >= 1000) {
    float secs = (now - g_statWindow) / 1000.0f;
    Serial.printf("[STAT] %.1f FPS | %.0f kbps | avg %u B/frame | drop %u | heap %u | RSSI %d"
                  " | chup %lu ms | gui %lu ms\n",
                  g_statFrames / secs,
                  (g_statBytes * 8.0f / 1000.0f) / secs,
                  g_statFrames ? g_statBytes / g_statFrames : 0,
                  g_statDrops,
                  ESP.getFreeHeap(),
                  WiFi.RSSI(),
                  (unsigned long)(g_statFrames ? g_statCapUs  / g_statFrames / 1000 : 0),
                  (unsigned long)(g_statFrames ? g_statSendUs / g_statFrames / 1000 : 0));
    g_statFrames = g_statBytes = g_statDrops = 0;
    g_statCapUs = g_statSendUs = 0;
    g_statWindow = now;
  }

  // ---- Dieu kien de gui ----
  if (!g_wsConnected || !g_streamEnabled) {
    delay(20);        // nha CPU cho task Wi-Fi, tranh treo watchdog
    return;
  }

  // Tran FPS: khong chup nhanh hon g_targetFps
  if (now - g_lastFrameMs < (uint32_t)(1000 / g_targetFps)) {
    delay(1);
    return;
  }
  g_lastFrameMs = now;

  // ---- Chup va gui mot khung ----
  uint32_t tCap0 = micros();
  camera_fb_t *fb = esp_camera_fb_get();
  uint32_t capUs = micros() - tCap0;
  if (!fb) {
    g_statDrops++;
    Serial.println("[CAM] esp_camera_fb_get() tra ve NULL");
    delay(10);
    return;
  }

  if (fb->format == PIXFORMAT_JPEG) {
    // sendBIN gui header roi gui thang buffer, khong copy lai ca khung
    // -> khong ton them vai chuc KB heap moi frame.
    bool ok;
    uint32_t tSend0 = micros();

    if (g_oneTcpWrite) {
      // Bao dam buffer du cho: 14 byte header + anh. Cap phat trong PSRAM va
      // giu lai dung mot lan (khung sau thuong nho hon hoac bang) de khong
      // malloc/free moi khung.
      size_t need = fb->len + WS_HEADER_RESERVE;
      if (g_txCap < need) {
        uint8_t *nb = (uint8_t *)heap_caps_realloc(g_txBuf, need, MALLOC_CAP_SPIRAM);
        if (nb) { g_txBuf = nb; g_txCap = need; }
      }
      if (g_txBuf && g_txCap >= need) {
        memcpy(g_txBuf + WS_HEADER_RESERVE, fb->buf, fb->len);
        ok = ws.sendBIN(g_txBuf, fb->len, true);   // true = gop header vao payload
      } else {
        // Khong cap duoc PSRAM thi quay ve cach cu, van gui duoc anh.
        ok = ws.sendBIN(fb->buf, fb->len);
      }
    } else {
      ok = ws.sendBIN(fb->buf, fb->len);
    }

    uint32_t sendUs = micros() - tSend0;
    if (ok) {
      g_statFrames++;
      g_statBytes += fb->len;
      g_statCapUs  += capUs;
      g_statSendUs += sendUs;
    } else {
      g_statDrops++;
    }
  }

  // BAT BUOC tra frame buffer lai cho driver. Quen dong nay thi sau
  // fb_count khung camera se dung han.
  esp_camera_fb_return(fb);
}

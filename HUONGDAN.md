# ESP32-S3-CAM → WebSocket → App PWA quản lý camera cá nhân

Luồng JPEG trực tiếp từ board ESP32-S3-CAM lên một website công khai, cài được lên
điện thoại như app (PWA), kèm điều khiển relay/camera từ xa, tự lưu ảnh khi có
chuyển động và báo động qua Telegram.

```
┌──────────────┐  wss:// (client)   ┌──────────────┐  wss:// (client)  ┌──────────────┐
│ ESP32-S3-CAM │ ──── JPEG ───────▶ │ Server relay │ ──── JPEG ──────▶ │ App PWA      │
│              │ ◀─── lệnh ──────── │  (Node.js)   │ ◀─── lệnh ─────── │ (điện thoại) │
└──────────────┘  /ws/cam?token=…   └──────┬───────┘  /ws/view?token=… └──────────────┘
                                           │  phát hiện chuyển động          ▲
                                           │  (so khung hình)                │ /api/events
                                           ▼                                 │ /events/:file
                                  ┌────────────────┐                  ┌──────┴───────┐
                                  │ Telegram Bot   │                  │ Lưu ảnh trên │
                                  │ (báo + lưu bền)│                  │ đĩa (tạm)    │
                                  └────────────────┘                  └──────────────┘
```

**Tại sao không cần mở port router:** cả ESP32 và trình duyệt đều *đi ra* (outbound)
tới server. NAT nhà bạn cho phép kết nối ra tự do, chỉ chặn kết nối vào. Server trung
gian là bên duy nhất cần địa chỉ công khai — Render/Railway lo việc đó.

## Board này đã được kiểm tra thật

```
Chip is ESP32-S3 (revision v0.2)      MAC 80:b5:4e:c6:9e:b0
Detected flash size: 16MB             (chip ID 68 / 4018)
PSRAM : 8386295 bytes (8.0 MB)        cấu hình OPI đúng
Camera: PID=0x26  MIDH/MIDL=0x7F/0xA2 → OV2640
Pinout: ESP32S3_EYE / Freenove
        XCLK=15 SDA=4 SCL=5 VSYNC=6 HREF=7 PCLK=13
        D7..D0 = 16,17,18,12,10,8,9,11
```

```
esp32s3-cam-livestream/
├── render.yaml                      ← cấu hình deploy Render (PHẢI ở gốc repo)
├── README.md
├── firmware/
│   ├── platformio.ini
│   └── esp32s3_cam_ws/esp32s3_cam_ws.ino
├── scripts/
│   └── gen-icons.js              ← sinh icon PWA, chỉ dùng zlib có sẵn của Node
└── server/
    ├── server.js                 ← relay WebSocket + API lịch sử
    ├── motion.js                 ← phát hiện chuyển động (so khung hình)
    ├── events.js                 ← lưu ảnh sự kiện trên đĩa + giới hạn số lượng
    ├── telegram.js               ← gửi cảnh báo/ảnh qua Telegram Bot API
    ├── package.json, .env.example
    └── public/
        ├── index.html            ← app 3 tab: Xem trực tiếp / Lịch sử / Cài đặt
        ├── manifest.json, service-worker.js
        └── icons/*.png
```

---

## 1. Ba token, ba quyền

Đây là điểm thiết kế quan trọng nhất của bản này.

| Token | Dùng ở | Cho phép |
|---|---|---|
| `CAM_TOKEN` | `/ws/cam` | thiết bị **gửi** khung hình lên |
| `VIEW_TOKEN` | `/ws/view` | **xem** luồng |
| `CTRL_TOKEN` | gói `{"type":"auth"}` | **điều khiển** relay + camera |

Tách ra ba cái là có lý do cụ thể:

- Nếu `CAM_TOKEN` dùng chung với `VIEW_TOKEN`, người bạn cho xem có thể *đẩy ảnh giả*
  vào luồng của bạn.
- Nếu không có `CTRL_TOKEN` riêng, **chia sẻ link xem là chia sẻ luôn quyền bật/tắt
  relay nhà bạn**. Giờ bạn gửi link + `VIEW_TOKEN` cho ai cũng được, họ chỉ xem.

Quyền điều khiển được cấp cho **riêng từng kết nối**: client gửi `{"type":"auth","ctrl":"…"}`
một lần khi vào, server đánh dấu socket đó. Người xem thứ hai vào sau **không thừa
hưởng** quyền — đã kiểm thử.

Sinh token:
```bash
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

---

## 2. Chạy thử trong LAN trước

```bash
cd server
npm install
CAM_TOKEN=abc VIEW_TOKEN=xyz CTRL_TOKEN=qwe PORT=8080 npm start
```

PowerShell:
```powershell
cd server
npm install
$env:CAM_TOKEN="abc"; $env:VIEW_TOKEN="xyz"; $env:CTRL_TOKEN="qwe"; $env:PORT="8080"; npm start
```

Trong `.ino` đặt `WS_HOST` = IP máy tính (`ipconfig`), `WS_PORT = 8080`,
`WS_USE_TLS = false`, `CAM_TOKEN = "abc"`. Mở `http://localhost:8080`, vào tab
**Cài đặt** nhập `xyz` để xem, `qwe` để mở quyền điều khiển.

WiFi của board **không** đặt trong `.ino` nữa — xem mục 5 (cấu hình qua điện thoại).

---

## 2b. Cài app lên điện thoại (PWA)

Trang web là một PWA: cài lên màn hình chính rồi mở như app thật (toàn màn hình,
không thanh địa chỉ), có 3 tab — **Xem trực tiếp**, **Lịch sử**, **Cài đặt**.

| Máy | Cách cài |
|---|---|
| Android (Chrome) | Mở trang → menu ⋮ → **Cài ứng dụng** / Chrome tự gợi ý |
| iPhone (Safari) | Mở trang → nút Chia sẻ → **Thêm vào MH chính** |

**Phải chạy qua HTTPS** thì service worker mới hoạt động (Render cấp sẵn). Chạy thử
trong LAN qua `http://` thì iOS/Android vẫn mở được trang, nhưng không cài app được
— trừ `http://localhost` trên máy tính, trình duyệt coi là an toàn.

Icon nằm trong `server/public/icons/`. Muốn đổi icon khác, sửa hàm `drawIcon()` trong
[scripts/gen-icons.js](scripts/gen-icons.js) rồi chạy `node scripts/gen-icons.js`.
Script này tự đóng gói PNG bằng `zlib` có sẵn của Node, **không cần cài `sharp` hay
`canvas`** (hai thư viện này cần biên dịch native, rất hay lỗi trên Windows).

Service worker chỉ cache phần "vỏ" tĩnh (HTML/manifest/icon). Luồng video (WebSocket)
và các API dữ liệu sống (`/api/events`, `/events/:file`, `/api/stats`) **không bao giờ
được cache** — nếu cache sẽ hiện ảnh cũ và rò ảnh giữa các lần đổi token.

---

## 3. Đưa lên Internet (Render, miễn phí)

Repo: **https://github.com/s1gnuh/ESP32-CAM**

### Các bước tạo URL app

1. Đẩy folder này lên repo GitHub (đã xong).
2. Render Dashboard → **New → Blueprint**.
3. Bấm **Connect** cạnh repo `ESP32-CAM`. Lần đầu Render sẽ xin quyền đọc GitHub.
4. Đặt **Blueprint name** (tên gì cũng được, chỉ để bạn nhận ra) và chọn **branch**
   `main`. Về sau mỗi lần push vào branch này mà có sửa `render.yaml` thì Render tự
   deploy lại.
5. **Blueprint Path**: để trống. Render mặc định tìm `render.yaml` ở gốc repo, mà file
   đã nằm đúng ở gốc.
6. Render hiện danh sách tài nguyên sắp tạo. Nó cũng **hỏi giá trị cho
   `TELEGRAM_BOT_TOKEN` và `TELEGRAM_CHAT_ID`** ngay tại bước này, vì hai biến đó khai
   `sync: false`. Chưa có bot thì để trống cũng được — nhưng xem cảnh báo ở dưới.
7. Bấm **Deploy Blueprint**. Lần đầu mất vài phút để `npm install` và khởi động.
8. Mở service `esp32-cam-relay` vừa tạo. **URL app nằm ngay đầu trang service**, dạng
   `https://<ten-gi-do>.onrender.com`. Đó chính là URL bạn cần — mở nó trên điện thoại,
   vào tab Cài đặt nhập `VIEW_TOKEN` là xem được.
9. Tab **Environment** của service → copy ba token `CAM_TOKEN`, `VIEW_TOKEN`,
   `CTRL_TOKEN` mà Render đã tự sinh.
10. Trong `.ino`:
   ```c
   WS_HOST     = "ten-app.onrender.com";
   WS_PORT     = 443;
   WS_USE_TLS  = true;         // Render cấp HTTPS/WSS sẵn
   CAM_TOKEN   = "<token vừa copy>";
   ```
11. Nạp lại firmware. **Lần này phải nạp qua dây** (mục 10), vì nút OTA trên app vẫn
    đang trỏ về server LAN cũ. Từ lần sau trở đi mới dùng OTA được.
12. Chia sẻ URL + `VIEW_TOKEN`. Giữ `CTRL_TOKEN` cho riêng mình.

> ⚠️ **Hai biến Telegram chỉ nhập được lúc Render TẠO service.** Tài liệu Render nói rõ:
> *"Render accepts values for `sync: false` variables only when it first creates a
> service."* Nếu bước 6 bạn để trống thì sau này **không** điền qua Blueprint được nữa,
> phải vào tab Environment của service đặt tay. Không mất gì, chỉ là thêm một bước.

Trang web tự chọn `wss://` theo `location.protocol`, không phải sửa code:
```js
const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
```

### Gói free ngủ sau 15 phút — và điều đó tương tác với thiết kế của project này

Tài liệu Render: *"Render **spins down** a Free web service that goes 15 minutes without
receiving any inbound traffic. This includes both HTTP requests and WebSocket messages
from existing connections."* Thức lại: *"spins back **up** whenever it next receives an
HTTP request or new WebSocket connection. This process takes about one minute."*

**Không tuỳ chỉnh được con số 15 phút.** Render không có thiết lập nào cho nó, và cũng
không tắt được tính năng ngủ trên gói free. Muốn service không bao giờ ngủ thì phải lên
gói trả phí.

Nhưng với project này, **rất có thể nó sẽ không ngủ**, nhờ một thứ đã có sẵn: server
ping xuống mọi kết nối **mỗi 20 giây** (`setInterval(..., 20000)` ở cuối `server.js`),
và thư viện WebSocket trên ESP32 **tự trả pong** (`WebSockets.cpp`: nhận `WSop_ping` →
`sendFrame(client, WSop_pong, ...)`). Tức là cứ 20 giây lại có một frame đi vào service,
kể cả khi camera đã ngừng chụp vì không ai xem.

> **Chỗ chưa chắc, cần quan sát sau khi deploy:** tài liệu Render nói "WebSocket
> **messages** from existing connections" tính là traffic, nhưng **không nói rõ** frame
> điều khiển như `pong` có được tính hay không. Nếu Render chỉ đếm frame dữ liệu thì
> pong sẽ không cứu được và service vẫn ngủ.
>
> Cách xử lý nếu điều đó xảy ra: cho firmware gửi một gói JSON bé xíu
> (`{"type":"keepalive"}`) mỗi 30–60 giây kể cả khi đang ngừng chụp. Đó là frame **dữ
> liệu**, chắc chắn được tính là message, và tốn vài chục byte mỗi phút — không đáng kể
> so với 16 KB một khung hình.

Nếu service có ngủ thật thì chuỗi sự việc sẽ là: mở app → kết nối mới đánh thức service
(~1 phút) → ESP32 nối lại → xem được. Tức chỉ chậm lần mở đầu tiên, không mất dữ liệu gì.

**Quota giờ:** Render free cho **750 giờ instance mỗi tháng cho cả workspace**. Một
service chạy liên tục cả tháng ≈ 730 giờ, tức vừa đủ **một** service. Nếu bạn tạo thêm
service free khác thì sẽ hết quota giữa tháng và service bị tạm ngưng tới tháng sau.

**Vài giới hạn khác của free**, lấy từ tài liệu: không có đĩa lưu bền (xem mục 3b),
chỉ một instance, và *"Render might restart a Free web service at any time"* — restart
sẽ làm rụng kết nối đang mở, nhưng cả ESP32 và trang web đều đã có cơ chế tự kết nối
lại nên không cần làm gì thêm.

---

## 3b. Phát hiện chuyển động + báo động Telegram

Mặc định **tắt**. Bật bằng `MOTION_ENABLED=true`.

### Đánh đổi phải biết trước khi bật

Trước giờ server bảo ESP32 **ngừng chụp khi không ai xem** để tiết kiệm băng thông,
điện và nhiệt. Nhưng phát hiện chuyển động cần khung hình **liên tục**, nhất là lúc
không ai mở app — đó mới là lúc cần camera an ninh. Hai cái này xung đột trực tiếp.

Cách giải quyết: bật `MOTION_ENABLED` thì server coi như luôn có "người xem ảo", camera
chạy 24/7. Nghĩa là **mất hẳn phần tiết kiệm băng thông**, tính ra ≈ 2–4 GB/ngày ở VGA
— cân nhắc nếu đang dùng Render free. Muốn vừa có báo động vừa đỡ băng thông thì xem
mục "Hướng phát triển tiếp theo" (hạ chất lượng khi chỉ có người xem ảo).

### Cách hoạt động

Server giải mã khung hình (thư viện `jpeg-js`, thuần JS không cần build native), lấy
mẫu thưa thành lưới ~60×48 điểm, so độ sáng với khung trước. Lấy mẫu thưa thay vì so
từng pixel vì rẻ hơn ~100 lần về CPU và lọc được nhiễu nén JPEG.

Phát hiện chuyển động → lưu ảnh vào `server/data/events/` **và** gửi ảnh qua Telegram.

### Biến môi trường

| Biến | Mặc định | Việc |
|---|---|---|
| `MOTION_ENABLED` | `false` | Công tắc chính. Tắt là không giải mã khung nào, không tốn CPU |
| `DEF_PIXEL_DELTA` | `28` | Độ lệch sáng (0–255) để tính một điểm là "đổi" |
| `DEF_MOTION_PERCENT` | `6` | % điểm đổi để coi là có chuyển động |
| `DEF_COOLDOWN_SEC` | `45` | Khoảng nghỉ tối thiểu giữa hai lần báo động |
| `MOTION_CHECKS_PER_SEC` | `3` | Số lần giải mã/giây. Tăng = nhạy hơn + tốn CPU hơn |
| `MOTION_WARMUP_SEC` | `8` | Bỏ qua N giây đầu sau khi camera online (cảm biến còn chỉnh AWB) |
| `MAX_EVENTS` | `200` | Giữ tối đa N ảnh, vượt thì xóa ảnh cũ nhất |
| `CAM_OFFLINE_CONFIRM_SEC` | `30` | Mất kết nối quá N giây mới báo Telegram (chống dội tin) |
| `TELEGRAM_BOT_TOKEN` | — | Để trống = không gửi Telegram, chỉ log ra console |
| `TELEGRAM_CHAT_ID` | — | ID chat nhận cảnh báo |

Nhạy quá (báo cả khi mây che nắng) thì tăng `DEF_MOTION_PERCENT` lên 10–15. Bỏ sót thì
giảm xuống 3–4 và giảm `DEF_PIXEL_DELTA` xuống ~18.

### Tạo bot Telegram

1. Chat với **@BotFather** → `/newbot` → đặt tên → copy token dạng `123456:AAH…`.
2. Nhắn một tin bất kỳ cho bot vừa tạo (bot không nhắn trước cho người lạ được).
3. Mở `https://api.telegram.org/bot<TOKEN>/getUpdates` → tìm `"chat":{"id":…}`.
   (Hoặc chat với **@userinfobot** để lấy nhanh ID của mình. Chat nhóm thì ID là số âm.)
4. Đặt `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` trong Render → Environment.

Tin nhắn bot gửi: ảnh kèm giờ khi có chuyển động, `🔴 Camera mất kết nối` khi board
rớt quá `CAM_OFFLINE_CONFIRM_SEC`, `✅ Camera đã online trở lại` khi vào lại. Chớp mạng
vài giây **không** sinh ra cặp tin thừa — hẹn giờ bị hủy nếu board quay lại kịp.

### ⚠️ Đĩa của Render free bị xóa sạch mỗi lần restart/redeploy

`server/data/events/` chỉ là **cache tạm** cho tab Lịch sử trong app. Nơi lưu **bền**
là chính cuộc chat Telegram — ảnh gửi qua bot nằm đó vĩnh viễn, không phụ thuộc vòng
đời container. Muốn lịch sử bền ngay trên server thì cần gói trả phí có persistent
disk, hoặc đẩy lên object storage (xem roadmap).

---

## 4. Nạp firmware

ESP32-S3 có USB native nên **không cần module USB-TTL, không cần nối GPIO0 xuống GND**.

```bash
cd firmware
pio run -t upload
pio device monitor
```

### ⚠️ Nếu upload lỗi `Unable to verify flash chip connection`

Ngoại vi **USB-Serial-JTAG** của board này hay làm esptool chết ở bước nạp stub hoặc
đổi baud. `upload_speed = 115200` (đã đặt sẵn) giúp một phần. Vẫn lỗi thì gọi esptool
trực tiếp với `--no-stub` — PlatformIO **không chèn được** flag này vì nó append sau
`write_flash`:

```powershell
$py = "C:\Users\trieu\.platformio\penv\Scripts\python.exe"
$et = "C:\Users\trieu\.platformio\packages\tool-esptoolpy\esptool.py"
$b  = ".pio\build\esp32s3-cam-n16r8"
$ba = "C:\Users\trieu\.platformio\packages\framework-arduinoespressif32\tools\partitions\boot_app0.bin"
& $py $et --chip esp32s3 --port COM6 --baud 115200 --no-stub --before default_reset --after hard_reset `
    write_flash -z --flash_mode dio --flash_freq 80m --flash_size 16MB `
    0x0 "$b\bootloader.bin" 0x8000 "$b\partitions.bin" 0xe000 "$ba" 0x10000 "$b\firmware.bin"
```

### Cổng nào, flag nào

| Cổng | Hiện ra là | Flag |
|---|---|---|
| **USB** (native) | `USB JTAG/serial debug unit`, `VID_303A&PID_1001` | `ARDUINO_USB_MODE=1` + `ARDUINO_USB_CDC_ON_BOOT=1` ← mặc định |
| **COM/UART** | `USB-Enhanced-SERIAL CH343`, `VID_1A86&PID_55D3` | `ARDUINO_USB_CDC_ON_BOOT=0`, bỏ `ARDUINO_USB_MODE` |

Đặt sai là **Serial Monitor im lặng hoàn toàn**, không phải lỗi code.

### Đọc được bản in lúc boot

Với USB native, cổng COM bị tạo lại khi board reset nên Serial Monitor thường bỏ mất
phần in trong `setup()`. Toggle DTR/RTS bằng pyserial **không** reset được chip này
(đã thử 3 biến thể). Cách chạy được: reset bằng `esptool --no-stub … read_mac` rồi mở
lại cổng ngay, vòng retry không sleep.

### Thư viện

| Thư viện | Ghi chú |
|---|---|
| `links2004/WebSockets@^2.4.1` | PlatformIO tự cài theo `lib_deps` |
| `tzapu/WiFiManager@^2.0.17` | cổng cấu hình WiFi, PlatformIO tự cài |
| `esp_camera.h` | có sẵn trong board package, không cần cài |

---

## 4b. Đổi WiFi không cần nạp lại firmware

SSID/mật khẩu **không còn nằm trong `.ino`**. Board dùng WiFiManager: thông tin mạng
nhập một lần qua điện thoại rồi lưu vào NVS.

**Lần đầu, hoặc khi không vào được WiFi đã lưu:**

1. Board tự mở điểm phát WiFi **`ESP32-CAM-Setup`** (mật khẩu **`12345678`**).
2. Điện thoại kết nối vào WiFi đó → trang cấu hình tự hiện ra (captive portal).
   Không hiện thì mở trình duyệt vào `192.168.4.1`.
3. Chọn WiFi nhà, nhập mật khẩu → board lưu lại và tự kết nối. Lần sau tự vào.

**Đổi WiFi khi board vẫn đang chạy:** tab **Cài đặt** trong app → mở quyền bằng
`CTRL_TOKEN` → nút **Đổi WiFi**. Board xóa WiFi cũ và reboot thẳng vào cổng cấu hình.

**Ba lớp tự phục hồi khi mạng chập chờn** (vấn đề hay gặp nhất với camera ở nhà):

| Tình huống | Board xử lý |
|---|---|
| Router reboot, WiFi mất vài chục giây | `WiFi.setAutoReconnect(true)` tự vào lại, không cần làm gì |
| Mất mạng quá 2 phút | Tự `ESP.restart()` → chạy lại `autoConnect()`, hỏng nữa thì mở portal |
| Không ai cấu hình trong 3 phút ở portal | Tự restart để thử lại WiFi cũ (phòng khi router chỉ tạm chết) |
| Camera "treo": socket còn nhưng 5s không ra khung hình | Server tự `terminate()` để ép kết nối lại sạch |

Hằng số chỉnh trong `.ino`: `PORTAL_TIMEOUT_SEC`, `WIFI_CONNECT_TIMEOUT_SEC`,
`SETUP_AP_SSID`, `SETUP_AP_PASS`.

> **Không** gọi `WiFi.persistent(false)` như bản cũ nữa — WiFiManager dựa vào cơ chế
> lưu của lớp WiFi bên dưới, tắt đi là board quên mạng sau mỗi lần khởi động lại.

---

## 4c. Cập nhật firmware qua mạng (OTA) + bộ công cụ kiểm tra

Nạp qua dây trên board này rất cực (xem mục 4 và 10), nên sau lần nạp đầu tiên thì
**mọi cập nhật sau đều làm qua web**.

**Cách dùng:** build xong (`cd firmware && pio run`) → mở app → tab **Cài đặt** → mục
**Firmware** hiện kích thước và giờ build của bản đang có trên server → bấm **Cập nhật
firmware qua mạng (OTA)**. Board tải `/firmware.bin` về, tự nạp vào phân vùng app còn
trống rồi khởi động lại. Mất khoảng 1–2 phút.

Chạy được là nhờ bảng phân vùng `default_16MB.csv` có sẵn hai vùng app + `otadata`:

```
otadata,  data, ota,     0xe000,  0x2000
app0,     app,  ota_0,   0x10000, 0x640000     <- đang chạy
app1,     app,  ota_1,   0x650000,0x640000     <- ghi bản mới vào đây
```

**An toàn:** firmware mới ghi vào vùng *đang không chạy*. Tải lỗi giữa chừng, mất điện
hay file hỏng thì `Update` huỷ bỏ và `otadata` không được cập nhật → board vẫn khởi
động bằng bản cũ nguyên vẹn. Không có cách nào hỏng board bằng OTA thất bại.

> Khi server chạy HTTPS (Render), firmware dùng `WiFiClientSecure` + `setInsecure()` —
> cùng mô hình tin cậy với `beginSSL()` của WebSocket, tức là có mã hoá nhưng không
> kiểm chứng chỉ CA. Xem mục 9.

### Bộ công cụ trong tab Cài đặt

| Nút | Việc | Chạy ở đâu |
|---|---|---|
| **Chụp ngay & gửi Telegram** | Lưu khung hiện tại vào Lịch sử + bắn Telegram | Server (dùng khung mới nhất đang giữ trong RAM) |
| **Gửi tin thử Telegram** | Kiểm tra `TELEGRAM_BOT_TOKEN`/`CHAT_ID` có đúng không | Server |
| **Thử relay 1 giây** | Bật relay 1 rồi tự tắt | App (gửi 2 lệnh cách nhau 1 s) |
| **Khởi tạo lại camera** | `esp_camera_deinit()` + init lại, khi ảnh đứng mà chưa muốn reboot | Firmware |
| **Khởi động lại board** | Reboot, giữ nguyên WiFi | Firmware |
| **Đổi WiFi** | Xoá WiFi rồi reboot vào cổng cấu hình | Firmware |
| **Cập nhật OTA** | Tải firmware mới và tự nạp | Firmware |

"Chụp ngay" là cách nhanh nhất để thử **toàn bộ** đường báo động (lưu ảnh → Lịch sử →
Telegram) mà không phải chờ có chuyển động thật hay chỉnh ngưỡng.

---

## 5. GPIO điều khiển

| Chức năng | Chân | Ghi chú |
|---|---|---|
| Relay 1 | **GPIO 1** | ADC1_CH0, an toàn làm output |
| Relay 2 | **GPIO 2** | ADC1_CH1, an toàn làm output |
| Đèn flash | **−1 (tắt)** | board không có đèn gắn sẵn |

Chân đã bị chiếm: camera `4,5,6,7,8,9,10,11,12,13,15,16,17,18` · **PSRAM octal
`33–37`** · SPI flash `26–32` · USB native `19,20` · UART0 `43,44` · strapping
`0,3,45,46` · thẻ SD `38,39,40`. Còn lại an toàn: **1, 2, 14, 21, 47, 48**
(48 thường là đèn RGB).

> **GPIO33–37 là vùng PSRAM octal.** Đụng vào là board treo hoặc reset liên tục, và
> lỗi **không hiện lúc compile**.

Board có đèn flash thì đặt `PIN_FLASH_LED` trong `.ino` (hay gặp: 48, 21, 47). PWM dùng
**LEDC kênh 2**, không phải kênh 0 — driver `esp_camera` dùng kênh 0 + timer 0 phát XCLK
cho cảm biến, dùng lại kênh 0 sẽ **phá XCLK và camera chết**.

---

## 6. Giao thức

Nhị phân: khung JPEG, cả hai chiều camera→server→viewer.

| Gói text | Hướng | Việc |
|---|---|---|
| `{"type":"auth","ctrl":"…"}` | viewer → server | xin quyền điều khiển |
| `{"type":"authres","canControl":bool}` | server → viewer | kết quả |
| `{"type":"subscribe","on":bool}` | viewer → server | Play/Pause |
| `{"type":"cmd","var":"…","val":N}` | viewer → server → camera | lệnh điều khiển |
| `{"type":"stream","on":bool}` | server → camera | bật/tắt chụp theo số người xem |
| `{"type":"getstate"}` | server → camera | xin trạng thái |
| `{"type":"state",…}` | camera → server → viewer | trạng thái thật của thiết bị |
| `{"type":"stats",…}` | server → viewer | FPS, kbps, số người xem |
| `{"type":"err","msg":"…"}` | server → viewer | lỗi |

Server **lọc theo danh sách trắng** và không chuyển nguyên gói của client xuống thiết
bị; `val` phi số bị ép về `0`. Các `var` hợp lệ:

| Nhóm | `var` | Ghi chú |
|---|---|---|
| Thiết bị | `relay1`, `relay2`, `led` | `led` chỉ có tác dụng khi đã đặt `PIN_FLASH_LED` |
| Ảnh | `framesize`, `hmirror`, `vflip`, `quality`, `brightness` | `framesize`: `5`=QVGA, `8`=VGA, `9`=SVGA (chặn trên ở SVGA) |
| Độ nhạy sáng / FPS | `gainceiling` (0=2X…6=128X), `aec`, `aec_value` (0–1200), `targetfps` (1–30), `xclk` (8–24 MHz) | xem mục 8 |
| Đo đạc | `onetcp` (0/1) | Gộp header + ảnh vào một lần ghi TCP. Bật sẵn; để tắt được chỉ nhằm đo A/B (mục 8) |
| Công cụ | `camreinit`, `reboot`, `wifiReset`, `otaupdate` | ba cái sau làm board khởi động lại |

Ba lệnh `reboot` / `wifiReset` / `otaupdate` không đi qua `applyCommand()` như các `var`
khác, vì chúng không "đặt một giá trị" mà làm board khởi động lại. Khác nhau:

| Lệnh | Giữ WiFi đã lưu? | Việc |
|---|---|---|
| `reboot` | **Có** | Khởi động lại bình thường |
| `wifiReset` | Không | Xoá WiFi rồi reboot vào cổng cấu hình (mục 4b) |
| `otaupdate` | Có | Tải firmware mới từ server rồi tự nạp (mục 4c) |

`wifiReset` khác các `var` còn lại: firmware không "đặt giá trị" mà xóa WiFi đã lưu
rồi `ESP.restart()` vào cổng cấu hình (mục 4b). Vì board mất kết nối ngay sau đó nên
không có gói `state` trả về — app chỉ báo đã gửi lệnh.

### HTTP API

| Đường dẫn | Token | Trả về |
|---|---|---|
| `GET /healthz` | — | `{ok, uptime}` cho health check của Render |
| `GET /api/stats` | — | thống kê tổng quan (không có ảnh, không lộ gì) |
| `GET /api/events?token=…&limit=50` | `VIEW_TOKEN` | danh sách sự kiện chuyển động, mới nhất trước |
| `GET /events/:file?token=…` | `VIEW_TOKEN` | một ảnh sự kiện |
| `GET /api/firmware?token=…` | `VIEW_TOKEN` | kích thước + thời điểm build của firmware trên server |
| `GET /firmware.bin?token=…` | `CAM_TOKEN` | file firmware cho board tải về khi OTA |
| `POST /api/snapshot?token=…` | `CTRL_TOKEN` | lưu khung hiện tại vào Lịch sử + gửi Telegram |
| `POST /api/telegram-test?token=…` | `CTRL_TOKEN` | gửi một tin thử để kiểm tra bot |

Hai đường `POST` dùng `CTRL_TOKEN` chứ không phải `VIEW_TOKEN`, vì chúng **gây tác
động thật** (ghi file, bắn tin nhắn) chứ không chỉ đọc. `/firmware.bin` dùng
`CAM_TOKEN` vì người gọi nó là thiết bị, không phải người xem.

Lịch sử dùng lại `VIEW_TOKEN` thay vì thêm loại token thứ tư: ai xem được luồng trực
tiếp thì cũng xem được ảnh đã chụp — tách ra chỉ thêm thứ để quên.

`/events/:file` **chỉ** phục vụ file có tên nằm trong index đang giữ trong RAM, không
bao giờ ghép chuỗi người dùng gửi vào đường dẫn filesystem — chặn `../` path traversal.

---

## 7. Vì sao code được viết như thế này

**Bỏ khung thay vì xếp hàng (backpressure).**
```js
if (viewer.bufferedAmount > MAX_BUFFERED) { stats.framesDropped++; continue; }
```
Người xem mạng chậm thì bỏ khung của *riêng họ*. Không có dòng này, Node xếp hàng frame
trong RAM: độ trễ phình dần và server hết bộ nhớ. Với video trực tiếp, khung cũ vô giá
trị — bỏ là đúng.

**Tự tắt camera khi không ai xem.** Server đếm người xem đang thực sự xem và gửi
`{"type":"stream","on":false}` xuống ESP32. Camera ngừng chụp → đỡ điện, đỡ nóng, đỡ
băng thông (quan trọng với gói free). Bấm "Tạm dừng" trên web cũng dừng tận nguồn.

**Giao diện vẽ lại theo trạng thái THẬT từ thiết bị**, không theo cái vừa bấm. Sau khi
board reset, panel tự khớp lại.

**`GRAB_LATEST` + `fb_count = 2` trong PSRAM.** Mạng chậm thì bỏ khung cũ, lấy khung mới
nhất — độ trễ thấp quan trọng hơn đủ khung hình.

**`WiFi.setSleep(false)`.** Không tắt là FPS tụt và độ trễ nhảy rất mạnh.

**Thanh trượt đèn gửi ở `change`** (nhả chuột) chứ không phải `input` — kéo thanh không
bắn hàng chục lệnh/giây làm nghẽn chip.

**Heartbeat ping/pong.** Socket mất mạng đột ngột không gửi FIN; không ping chủ động thì
server giữ kết nối ảo mãi mãi. Firmware: `ws.enableHeartbeat(15000, 3000, 2)`.

**Tự kết nối lại:** WiFi `setAutoReconnect` + giám sát mỗi giây; WebSocket
`setReconnectInterval(3000)`; trình duyệt backoff giãn dần 1 s → 15 s.

---

## 8. FPS thực tế

### Kết luận: nút thắt là CHẤT LƯỢNG ĐƯỜNG WIFI, không phải camera

Đây là kết quả sau một chuỗi đo trên board thật ngày 2026-12-09. Đã thử và **loại trừ
được bốn giả thuyết** trước khi tìm ra nguyên nhân thật — chi tiết ở phần dưới, vì
bản thân các phép loại trừ cũng hữu ích nếu sau này bạn gặp lại triệu chứng tương tự.

Số liệu quyết định:

| Phép đo | Kết quả |
|---|---|
| Đồng hồ trong firmware: thời gian **chụp** một khung | **0 ms** |
| Đồng hồ trong firmware: thời gian **gửi** một khung | **250 – 2 900 ms** |
| `ping` laptop → board (40 gói) | **mất 12% gói**, RTT tb **285 ms**, đỉnh **1 271 ms**, thấp nhất 9 ms |
| `ping` laptop → router (30 gói, cùng lúc) | **mất 0%**, RTT tb **3 ms** |
| RSSI lúc đó | **−48 dBm** (sóng rất mạnh) |

Đọc hai dòng ping cạnh nhau là thấy ngay: chặng laptop ↔ router hoàn hảo, chặng
router ↔ ESP32 mới là chỗ tệ. Và `chup 0 ms` chứng minh cảm biến hoàn toàn vô tội —
toàn bộ thời gian nằm ở `ws.sendBIN()`.

Sóng mạnh (−48 dBm) mà vẫn mất 12% gói là điều bất thường. RSSI chỉ đo **cường độ
tín hiệu**, không đo **nhiễu**; nên sóng mạnh vẫn có thể kèm độ trễ cao nếu bật tiết
kiệm điện WiFi hoặc băng 2,4 GHz đang bị nhiễu nặng.

Một con số nữa cho thấy đúng là nghẽn đường truyền chứ không phải nghẽn khung hình:
băng thông gần như **không đổi** khi đổi độ phân giải — VGA ~3 FPS × 16,5 KB ≈ 49 KB/s,
QVGA ~10 FPS × 4 KB ≈ 40 KB/s. Cùng khoảng 350–400 kbps. Khi giới hạn là **byte mỗi
giây** chứ không phải khung mỗi giây, hạ độ phân giải chỉ đổi FPS mà không đổi tổng tải.

> **Điều này cũng giải thích luôn vụ đèn pin.** Rọi đèn vào ống kính cho ảnh trắng xoá,
> nén JPEG xuống rất nhẹ → ít byte → ít vòng chờ ACK → FPS vọt lên 20. Lúc đó tưởng là
> "đủ sáng thì nhanh", thực ra là "ảnh nhẹ thì nhanh". Cùng một quan sát, nguyên nhân
> hoàn toàn khác.

### Firmware: đã sửa một lỗi thật tìm ra từ đây

`WiFi.setSleep(false)` (tắt tiết kiệm điện WiFi) ban đầu được gọi **trước**
`wm.autoConnect()`. Nhưng `autoConnect()` bên trong gọi lại `WiFi.mode()` và
`WiFi.begin()`, và những hàm đó **đặt lại chế độ ngủ về mặc định (có bật)** — nên lệnh
tắt kia bị xoá sạch. Đã chuyển xuống gọi **sau** `autoConnect()`, và dòng log WiFi giờ
in thêm `sleep=` để kiểm tra được bằng mắt:

```
[WiFi] OK  SSID=...  IP=...  RSSI=-48 dBm  sleep=0      <- sleep=0 la dung
```

Bài học chung: với WiFiManager, mọi thiết lập WiFi cấp thấp phải đặt **sau**
`autoConnect()`, không phải trước.

### Gộp một lần ghi TCP (`onetcp`) — có giúp, nhưng ít

Thư viện WebSockets có sẵn tối ưu "pack to one TCP package" nhưng **chỉ dùng khi khung
< 1400 byte**; khung VGA 16 KB luôn rơi vào đường ghi **hai lần** (một segment header
vài byte, rồi mới tới ảnh). Firmware giờ tự chép ảnh vào buffer PSRAM có chừa sẵn 14
byte đầu rồi gọi `sendBIN(..., headerToPayload = true)` để ghi một lần duy nhất.

Đo A/B thật (3 vòng xen kẽ bật/tắt, mỗi lần 10 giây lấy mẫu, cùng board cùng điều kiện):
**chỉ nhanh hơn 1,11 lần** — tức gần như không đáng kể, và phần lớn dãy mẫu bị chính
vấn đề mất gói ở trên làm loạn. Vẫn giữ lại vì không có mặt trái (tốn 1 memcpy ~1 ms và
~16 KB PSRAM), nhưng **đây không phải cách chữa**. Tắt được bằng `onetcp=0` nếu cần
đo lại.

### Việc nên làm, theo thứ tự đáng công

### Đã khoanh vùng tiếp: không phải kênh router, mà là liên kết riêng của board

Bảng ping dưới đây là phần quan trọng nhất của cả mục này. Tất cả đo cùng một lúc,
cùng một router:

| Đường đo | Mất gói | RTT trung bình |
|---|---|---|
| Laptop (5 GHz) → router | **0%** | **3 ms** |
| Laptop (2,4 GHz, **đúng kênh 3 mà board đang dùng**) → router | **0%** | **4 ms** |
| Laptop → board, board đang stream VGA | 12 – 30% | 285 – 640 ms |
| Laptop → board, board gần như không gửi gì (QQVGA, 1 FPS) | 3% | 218 ms |

Hai dòng đầu **loại trừ việc đổi kênh router**: laptop chạy trên đúng kênh 3 đó, cùng
băng 2,4 GHz, mà vẫn hoàn hảo. Băng tần và kênh không bị nghẽn. Vấn đề nằm riêng ở
liên kết của con ESP32.

Hai dòng cuối cho thấy mất gói **phụ thuộc tải**: board càng gửi nhiều thì càng mất
nhiều. Nhưng ngay cả khi gần như rỗi, độ trễ vẫn 218 ms so với 4 ms của laptop.

Phân bố độ trễ từng gói lúc rỗi: 11, 25, 29, 46, 55, 63, 75, 91, 101, 102, 133, 143,
337, 392, 439, 483, 492, 531, 883, 1582, 1735, 2093 ms — **trải đều và đuôi dài**, chứ
không tụ thành cụm quanh bội số của 100 ms. Điều này **loại trừ tiết kiệm điện WiFi**
(chế độ ngủ theo beacon sẽ cho các cụm ~100/200/300 ms rất đặc trưng), và đúng là dấu
hiệu của **xếp hàng + truyền lại nhiều lần** ở tầng sóng.

> Lưu ý: lỗi `WiFi.setSleep(false)` gọi sai chỗ **vẫn là lỗi thật và đã sửa** (xác nhận
> `sleep=0` trong log boot sau khi nạp OTA), nhưng sửa xong FPS không khá lên. Nó không
> phải nguyên nhân chính.

### ĐÃ CHỮA ĐƯỢC MỘT PHẦN: nguồn riêng + để xa laptop

Đây là thay đổi **vật lý**, không sửa một dòng code nào, và là cải thiện lớn nhất tìm
được cho tới giờ. Rút board khỏi cổng USB laptop, cắm vào **củ sạc điện thoại**, đặt
cách laptop **1–2 m**. Đo lại:

| | Cắm vào laptop | Nguồn riêng, xa laptop |
|---|---|---|
| FPS ở VGA | 2,3 (dao động 0–3, **hay đứng hẳn**) | **3,8** (dao động 3–5, **không còn cửa sổ 0 FPS**) |
| Băng thông | ~300 kbps | **~540 kbps** |
| Mất gói khi stream VGA | 12 – 30% | **7%** |
| Mất gói khi rỗi | 3% | **0%** |

Nhanh hơn ~1,65 lần và quan trọng hơn là **hết hiện tượng đứng hình hàng chục giây**.
Đo lại sau đó còn thấy **12–26 FPS** (trung bình 14) ở VGA, tức tới 5–7 lần so với mốc
2,3 ban đầu.

> **FPS dao động rất mạnh theo thời gian.** Cùng một cấu hình, cùng vị trí, các lần đo
> cách nhau vài chục phút cho 4,5 / 6 / 14 FPS. Đây không phải sai sót đo mà chính là
> bản chất của vấn đề: FPS bám theo chất lượng liên kết WiFi tại thời điểm đó. Vì vậy
> **đừng kết luận gì từ một lần đo** — mỗi lần so sánh phải đo xen kẽ hai cấu hình
> trong cùng một khoảng thời gian, như cách làm ở phần A/B `onetcp` và `quality`.

Vì sao: ăng-ten của board là ăng-ten PCB, trước đó nằm sát cổng USB 3 và sát chính card
WiFi 2,4 GHz của laptop — cả hai đều phát nhiễu mạnh đúng dải 2,4 GHz. Cộng thêm dòng
đỉnh lúc WiFi phát mà cổng USB laptop cấp không đủ khoẻ. **Bài học: đừng bao giờ đánh
giá FPS khi board còn cắm vào máy tính để nạp code.**

### Còn lại: độ trễ ~250 ms chưa giải thích được

Mất gói đã hết nhưng RTT khi rỗi vẫn **251 ms** (min 5 ms, max 1567 ms), so với **4 ms**
của laptop trên cùng băng cùng kênh. Chênh lệch ~60 lần này là phần chưa truy ra.

**Hướng khả nghi nhất, chưa thử:** băng 2,4 GHz của router đang chạy **802.11ax (WiFi 6)**
— thấy qua `netsh wlan show interfaces` báo `Radio type: 802.11ax` cho card 2,4 GHz của
laptop. ESP32-S3 chỉ là **802.11n**. Router ax trên 2,4 GHz với OFDMA bật thường đối xử
rất tệ với client n cũ. Nên thử trong trang quản trị router:

| Thiết lập | Đổi thành |
|---|---|
| Chế độ không dây 2,4 GHz | `802.11b/g/n` (tắt ax / WiFi 6 ở riêng băng 2,4 GHz) |
| OFDMA / MU-MIMO trên 2,4 GHz | Tắt |
| Độ rộng kênh 2,4 GHz | 20 MHz |
| Airtime Fairness / Smart Connect | Tắt |

Đây là hướng đáng thử hơn hẳn việc đổi kênh, vì **đổi kênh đã bị loại trừ bằng đo thật**.

### Việc nên làm, theo thứ tự đáng công

| Việc | Vì sao |
|---|---|
| ✅ **Nguồn riêng + xa laptop** | **Đã làm, FPS 2,3 → 3,8.** Luôn giữ như vậy |
| Đổi chế độ 2,4 GHz router sang `b/g/n`, tắt OFDMA | Hướng khả nghi nhất cho 250 ms còn lại (bảng trên) |
| Tăng `quality` (nén mạnh hơn) trong app | **Đã đo: `quality` 12 → 4,5 FPS, `quality` 25 → 6,1 FPS (nhanh 1,36 lần).** Đúng chiều dự đoán vì nút thắt là số byte. Có thanh trượt sẵn trong tab Cài đặt |
| Xoay hướng ăng-ten, tránh vật kim loại | Giảm số lần truyền lại |
| ~~Đổi kênh 2,4 GHz của router~~ | **Đã loại trừ bằng đo thật** — laptop trên đúng kênh đó vẫn 0% mất gói |
| Nhớ rằng đo trong LAN **không** đại diện cho khi chạy thật | Lên Render thì đường đi là ESP32 → router → Internet, khác hẳn |

### Một cấu hình mạng nên dọn (không liên quan FPS nhưng sẽ gây lỗi khó hiểu)

Laptop đang bật **hai card WiFi cùng lúc, cùng một dải mạng**:

| Card | Mạng | Băng tần | IP |
|---|---|---|---|
| `Wi-Fi` | `VietHungVjpPro` | 5 GHz, kênh 52 | `192.168.1.209` |
| `Wi-Fi 2` | `D0412A` | 2,4 GHz, kênh 3 | `192.168.1.208` |

Hai BSSID gần như trùng nhau nên đây là **cùng một router phát hai tên khác nhau cho
hai băng tần**. Hai card cùng dải `192.168.1.0/24` làm Windows phải chọn đường theo
metric, dễ sinh đường đi/về không đối xứng. Hiện `WS_HOST` trong firmware trỏ
`192.168.1.209` (card 5 GHz) — chạy được, nhưng nếu bạn tắt/bật card thì IP server đổi
và board sẽ mất kết nối mà không rõ lý do. Nên tắt một card khi test, hoặc tốt hơn là
cắm laptop vào dây LAN.

### Bốn giả thuyết đã bị loại trừ (giữ lại để khỏi đi lại đường cũ)

> #### 1 & 2. KHÔNG phải thiếu sáng, cũng KHÔNG phải thời gian phơi sáng
>
> Lần đo đầu thấy rọi đèn pin vào thì FPS nhảy 2 → 21, nên ban đầu kết luận là thiếu
> sáng. **Kết luận đó sai.** Đo lại bằng cách khoá tay thời gian phơi sáng cho thấy
> phơi sáng gần như không ảnh hưởng gì:
>
> | Thiết lập | FPS |
> |---|---|
> | AEC tự động | 3,8 |
> | AEC tắt, `aec_value` = 300 | 2,7 |
> | AEC tắt, `aec_value` = 100 (phơi rất ngắn) | 2,9 |
>
> Phơi ngắn đi 3 lần mà FPS không nhúc nhích → nút thắt nằm chỗ khác. Lần đo đèn pin
> trước nhiều khả năng chỉ trùng với nhiễu đo (dãy mẫu lúc đó dao động 1–21 rất loạn).
>
> #### 3. KHÔNG phải tốc độ đọc cảm biến (XCLK)
>
> Giả thuyết kế tiếp là tốc độ đọc cảm biến, vì FPS tỉ lệ khá sát với số điểm ảnh
> (VGA ~3 so với QVGA ~10, đúng tỉ lệ 1/4 dữ liệu). Đã thử bằng thanh **XCLK**:
> nâng 20 → 24 MHz, camera khởi tạo lại thành công (`xclk` trong gói `state` đổi
> đúng) nhưng **FPS không nhúc nhích**, vẫn 1–3. Thậm chí ở 24 MHz dãy mẫu loạn hơn
> (có cả những giây 0 FPS), nên 24 MHz là hại chứ không lợi — **để nguyên 20 MHz**.
>
> Phép đo nền sạch sau khi reset (VGA, mặc định, RSSI −55): **2,3 FPS**,
> 16,8 KB/khung, ~300 kbps, `drop 0`. Tức mỗi khung mất khoảng **430 ms**.
>
> **Cách đo dứt điểm:** không đoán nữa — firmware đã được thêm đồng hồ đo riêng cho
> hai nửa của vòng lặp, in ra ngay trong dòng `[STAT]`:
>
> ```
> [STAT] 2.3 FPS | 300 kbps | ... | chup 123 ms | gui 456 ms
> ```
>
> - `chup` lớn → nghẽn ở `esp_camera_fb_get()`, tức cảm biến/DMA/PSRAM.
> - `gui` lớn → nghẽn ở `ws.sendBIN()`, tức WiFi/TCP/WebSocket.
>
> Kết quả: **`chup 0 ms`, `gui` 250–2 900 ms.** Đây là phép đo chấm dứt mọi phỏng đoán
> về cảm biến và là lý do phần kết luận ở đầu mục này nói về WiFi. Bản firmware có đồng
> hồ này được đẩy lên board **bằng OTA**, không phải nạp dây.
>
> #### 4. KHÔNG phải cách ghi TCP của thư viện WebSocket
>
> Xem phần "Gộp một lần ghi TCP" ở trên: sửa đúng chỗ thư viện ghi hai lần, đo A/B
> cẩn thận, nhưng chỉ được 1,11 lần. Nguyên nhân thật nằm thấp hơn một tầng — ở chính
> chất lượng liên kết WiFi.

Các núm chỉnh có sẵn trong app (không cần nạp lại firmware):

| Cách | Đánh đổi |
|---|---|
| Hạ xuống QVGA | FPS cao hơn vì khung nhẹ hơn, nhưng ảnh nhỏ khó nhận mặt. Tổng băng thông gần như không đổi |
| ~~Nâng XCLK 20 → 24 MHz~~ | **Đã thử, không có tác dụng** và còn làm FPS loạn hơn. Để 20 MHz |
| Tăng `quality` (số lớn hơn = nén mạnh hơn) | **Đáng thử nhất trong bảng này**: nút thắt là số byte, nên khung nhẹ đi thì FPS lên thật. Đổi lại ảnh rỗ hơn |
| Gắn LED trắng vào GPIO 21/47/48 | Ảnh đêm sáng và sạch hơn hẳn — đáng làm dù không vì FPS. Firmware đã có sẵn điều khiển `led` (PWM kênh 2), chỉ cần đặt `PIN_FLASH_LED` |
| Chấp nhận FPS thấp | Với camera an ninh thì 2–3 FPS vẫn đủ phát hiện người đi qua |

**Lưu ý cho tính năng phát hiện chuyển động:** khi đường WiFi đang kém, camera chỉ về
được 1–3 khung/giây, nên dù đặt `MOTION_CHECKS_PER_SEC=3` thì thực tế chỉ kiểm tra được
1–3 lần/giây. Vẫn hoạt động, chỉ là phản ứng chậm hơn.

Khi đường truyền sạch, giới hạn kế tiếp là **băng thông upload mạng nhà bạn** và
throughput WiFi thực của ESP32-S3 (~10–20 Mbps). SVGA q12 ở 20 FPS cần 4–8 Mbps upload
liên tục. Vì vậy mặc định vẫn là **VGA**.

---

## 9. Nâng cấp bảo mật

Render/Railway cấp HTTPS/WSS sẵn. Một điểm cần nói rõ: **`beginSSL()` trên ESP32 không
kiểm tra chứng chỉ CA**. Dữ liệu vẫn được mã hóa nên token không bị đọc lén trên đường
truyền, nhưng về lý thuyết vẫn có thể bị man-in-the-middle. Chặt hơn thì nhúng chứng chỉ
gốc vào firmware và dùng `ws.beginSslWithCA(host, port, path, root_ca)`.

| Việc | Cách |
|---|---|
| Token hết hạn | JWT ký HMAC, kiểm `exp` trong `server.on('upgrade')` |
| Chống dò token | Giới hạn số lần upgrade thất bại theo IP |
| Nhiều camera | Thêm `?id=cam1`, đổi `camSocket` thành `Map<id, ws>` |

**Quyền riêng tư:** khi deploy lên Render/Railway, hình ảnh nhà bạn chạy qua hạ tầng của
họ ở dạng **đã giải mã TLS** tại lớp proxy. Camera đặt chỗ riêng tư thì nên tự chạy
server trên VPS của mình, hoặc chỉ bật khi cần.

---

## 10. Trạng thái kiểm thử

**Server + frontend: 32/32 mục đạt** trên máy này.

Luồng cơ bản (18/18): chặn token sai bằng 401 cả hai đường, chuyển tiếp 10 khung JPEG
đúng từng byte, pause/resume lan tới camera, viewer gửi binary bị bỏ qua, gói stats theo
giây, `/healthz` + `/api/stats`, thông báo khi camera rớt.

Kênh điều khiển (14/14): lệnh khi chưa auth bị chặn và **không rò xuống camera**, token
điều khiển sai → `canControl:false`, token đúng → mở quyền + server tự xin trạng thái,
lệnh hợp lệ xuống camera đúng định dạng, `var` lạ bị lọc và không rò xuống thiết bị,
`val` phi số bị ép về `0`, **viewer thứ hai không thừa hưởng quyền**, camera offline thì
trả lỗi rõ thay vì treo.

**Firmware: đã nạp và chạy thật trên board** (2026-12-09, RAM 15.8%, Flash 15.8%).

| Kiểm tra trên phần cứng thật | Kết quả |
|---|---|
| Boot: camera init, 16 MB flash, 8 MB PSRAM | OK |
| WiFiManager thử WiFi cũ trong NVS (`BLD Kcavina`) rồi thất bại | tự mở AP `ESP32-CAM-Setup` tại 192.168.4.1 sau 20,5 s |
| Cấu hình WiFi qua portal bằng điện thoại | vào mạng, nhận IP DHCP 192.168.1.211 |
| Kết nối WebSocket tới server LAN kèm `CAM_TOKEN` | `[CAM] Camera online`, gửi gói `hello` đúng |
| Luồng JPEG tới người xem | khung hợp lệ (SOI+EOI), VGA, ~15,5 KB/khung, `drop 0` |
| `CTRL_TOKEN` + đổi `framesize` từ xa | `canControl:true`, VGA↔QVGA đổi được ngay |
| Gói `state` có trường `uptimeSec` mới | OK (`rssi -59`, `tempC 45`, `psram 8.2 MB`) |
| Tự dừng chụp khi không ai xem | OK — `[STAT] 0.0 FPS` khi viewer ngắt |

### Nạp firmware qua dây cho board này

Cổng CH343 (COM7) **không tự vào được chế độ nạp**. Đã đo ra lý do chính xác:

| Thử | Kết quả | Kết luận |
|---|---|---|
| `--before no_reset` khi board đang chạy | `No serial data received` | board không ở chế độ nạp |
| `--before default_reset` khi board đang chạy | `Wrong boot mode detected (0x8)` | **chip ĐÃ reset** nhưng GPIO0 không bị kéo xuống |

Lỗi `0x8` chứ không phải `No serial data` là chi tiết quyết định: nó chứng minh cổng
CH343 **có** dây RTS → chân EN (reset được chip bằng software), chỉ **thiếu** dây
DTR → GPIO0. Vì thế công thức dễ nhất là:

> **Giữ nút BOOT và giữ luôn** (không cần bấm RST, không cần canh thời điểm thả) →
> chạy esptool với `--before default_reset`. esptool tự nhấp EN, chip khởi động lại
> trong lúc GPIO0 đang bị bạn kéo xuống → vào download mode.

```bash
python esptool.py --chip esp32s3 --port COM7 --baud 115200 \
  --no-stub --before default_reset --after hard_reset \
  write_flash -z --flash_mode keep --flash_freq keep --flash_size keep \
  0x0 bootloader.bin  0x8000 partitions.bin  0xe000 boot_app0.bin  0x10000 firmware.bin
```

Hai cờ bắt buộc khác, tìm ra bằng thử nghiệm:

- `--no-stub` — nạp bằng stub hay chết giữa chừng ở `The chip stopped responding`
  khi ghi `0x10000` (lần đầu phải thử tới 5 lượt mới xong).
- `--flash_mode/freq/size keep` — không để esptool tự ghi đè header, vì bootloader
  do PlatformIO build đã đặt đúng cho OPI PSRAM rồi.

Cách cũ (giữ BOOT → nhấp RST → thả BOOT, rồi mới chạy esptool với `default_reset`)
**không ổn định**, vì `default_reset` reset chip *lần nữa* ngay sau khi bạn đã thả BOOT,
đẩy nó ra khỏi download mode. Nếu muốn dùng cách cũ thì phải đổi sang `--before no_reset`.

Sau lần nạp đầu tiên thì không cần làm lại cái này nữa — dùng **OTA qua web** (mục 4c).

### Phần PWA + chuyển động + Telegram: đã kiểm thử trên máy này

| Mục | Kết quả |
|---|---|
| `manifest.json`, `service-worker.js`, 4 icon PNG | phục vụ HTTP 200, PNG hợp lệ (IHDR/IDAT/IEND, CRC đúng) |
| Giả lập camera gửi khung hình đổi nội dung | sinh đúng 1 sự kiện, ghi file + `index.ndjson` |
| `GET /api/events` | token sai → 401, token đúng → trả danh sách |
| `GET /events/:file` | file thật → 200, `../` path traversal → 404, token sai → 401 |
| `MOTION_ENABLED=true` khi 0 người xem | server vẫn bảo camera `stream ON` (đúng thiết kế) |
| Camera rớt với `CAM_OFFLINE_CONFIRM_SEC=1` | gọi Telegram đúng lúc; token sai chỉ log cảnh báo, server không chết |

### Còn phải làm

1. Mở app trên điện thoại, cài lên màn hình chính (cần HTTPS — xem mục 2b).
2. Thử nút **Đổi WiFi** trong tab Cài đặt → board phải reboot vào portal.
3. Tắt router vài phút → board phải tự restart và mở lại portal (cơ chế mục 4b).
4. Bật `MOTION_ENABLED=true` + đặt token Telegram, đi qua trước camera để thử báo động
   thật (ngưỡng mặc định có thể cần chỉnh theo ánh sáng phòng).
5. Đưa lên Render và **đổi `CAM_TOKEN` trong `.ino`** — hiện đang để `"abc"`, chỉ là
   token thử trong LAN.

Board hiện đang chạy **dashboard LAN** của project `esp32s3-cam-dashboard` (AP
`ESP32-CAM-Live` / `12345678` → `http://192.168.4.1`). Nạp firmware này sẽ thay thế nó.

---

## 11. Hướng phát triển tiếp theo

Xếp theo thứ tự "đáng làm trước" cho một camera cá nhân:

| Việc | Vì sao / làm thế nào |
|---|---|
| **Hạ chất lượng khi chỉ có "người xem ảo"** | Lấy lại phần băng thông đã mất khi bật motion: server gửi `framesize`/`quality` thấp khi không ai xem thật, nâng lại ngay khi có người mở app. Dùng kênh `cmd` đã có, không cần giao thức mới |
| **Đẩy sự kiện mới qua WebSocket** | Hiện tab Lịch sử phải tự bấm làm mới. Server đã có sẵn đường broadcast tới viewer, thêm một loại gói `{"type":"event"}` là đủ |
| **Lưu ảnh lên object storage** (S3/R2/Backblaze) | Giải quyết triệt để chuyện đĩa Render free bị xóa, lịch sử giữ được hàng tháng thay vì vài trăm ảnh |
| **Cảm biến PIR thay cho so khung hình** | Rẻ hơn nhiều về CPU/băng thông và tin cậy hơn ban đêm — camera chỉ chụp khi PIR báo. Ý tưởng này đã phác trong `esp32s3-cam-guard/include/config.h` nhưng chưa làm |
| **Nhiều camera** | `?id=cam1` trên cả hai đường WS, đổi `camSocket` thành `Map<id, ws>`, app thêm danh sách thiết bị |
| **Tài khoản thật thay token tĩnh** | Hiện chia sẻ token là chia sẻ vĩnh viễn, không thu hồi riêng từng người được. JWT có `exp` + trang đăng nhập |
| **Ghim chứng chỉ (`beginSslWithCA`)** | `beginSSL()` không kiểm CA — xem mục 9 |
| **Cấu hình `WS_HOST`/`CAM_TOKEN` qua portal** | Thêm `WiFiManagerParameter` + lưu `Preferences`, để một board nạp sẵn dùng được với server bất kỳ mà không cần build lại |
| **Ghi video clip thay vì ảnh tĩnh** | Gom ~5 giây khung hình quanh thời điểm báo động thành MJPEG/MP4. Tốn đĩa và CPU hơn nhiều, nên để sau khi đã chuyển sang object storage |

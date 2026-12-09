# ESP32-S3-CAM — camera cá nhân xem qua app PWA

Biến một board **ESP32-S3-CAM (N16R8)** thành camera cá nhân xem được từ điện thoại:
board tự gọi ra ngoài tới một server trung gian, nên **không cần mở port trên router**
và không cần IP tĩnh.

> Tài liệu đầy đủ bằng tiếng Việt, kèm toàn bộ số liệu đo trên phần cứng thật:
> **[HUONGDAN.md](HUONGDAN.md)**

## Có gì

| Tính năng | Mô tả |
|---|---|
| Xem trực tiếp | JPEG qua WebSocket, độ trễ thấp, xem trên điện thoại hoặc máy tính |
| App PWA | Cài được lên màn hình chính như app thật (cần HTTPS) |
| Phát hiện chuyển động | So khung hình trên server, tự lưu ảnh vào Lịch sử |
| Báo động Telegram | Gửi ảnh khi có chuyển động, báo khi camera offline/online lại |
| Cấu hình WiFi không cần nạp lại | Cổng cấu hình (captive portal) — đổi WiFi từ điện thoại |
| Cập nhật firmware qua mạng | Nút OTA trong app; không phải cắm dây lại |
| Điều khiển từ xa | Relay, đèn, độ phân giải, mức nén, phơi sáng, reboot |
| Phân quyền 3 token | Riêng biệt cho thiết bị / người xem / người điều khiển |

## Kiến trúc

```
   ESP32-S3-CAM                  Server trung gian (Render)              Điện thoại
  ┌──────────────┐              ┌──────────────────────────┐          ┌────────────┐
  │   OV2640     │  WebSocket   │  relay WebSocket         │   WSS    │  PWA       │
  │   + WiFi     ├─────────────►│  + phát hiện chuyển động ├─────────►│  (trình    │
  │              │  (gọi RA)    │  + lưu sự kiện           │          │   duyệt)   │
  └──────────────┘              └────────────┬─────────────┘          └────────────┘
                                             │
                                             ▼  ảnh báo động
                                      Telegram Bot API
```

Cả board và trình duyệt đều **chủ động gọi ra** server, nên vượt được NAT ở hai đầu.

## Cấu trúc thư mục

```
render.yaml                    cấu hình deploy Render (phải ở gốc repo)
server/                        server Node.js (Express + ws)
  server.js                    relay, API, phân quyền token
  motion.js                    phát hiện chuyển động bằng so khung hình
  events.js                    lưu và liệt kê sự kiện
  telegram.js                  gửi tin/ảnh qua Telegram Bot API
  public/                      app PWA (1 file HTML + manifest + service worker)
firmware/esp32s3_cam_ws/       firmware Arduino cho ESP32-S3
scripts/gen-icons.js           sinh icon PWA, không cần thư viện ngoài
HUONGDAN.md                    hướng dẫn chi tiết + kết quả đo thật
```

## Chạy thử trong mạng nhà

```bash
cd server
npm install
CAM_TOKEN=abc VIEW_TOKEN=xyz CTRL_TOKEN=qwe npm start
```

Mở `http://<IP-máy-tính>:8080`, vào tab **Cài đặt** nhập `VIEW_TOKEN` để xem và
`CTRL_TOKEN` để điều khiển.

Trong `firmware/esp32s3_cam_ws/esp32s3_cam_ws.ino`, sửa `WS_HOST` thành IP máy tính
rồi nạp firmware (cách nạp cho board này khá đặc thù — xem HUONGDAN.md mục 10).

## Đưa lên Internet (Render)

1. Trên Render: **New → Blueprint**, trỏ vào repo này. Render đọc `render.yaml`.
2. Render tự sinh ba token và cấp HTTPS. Vào Environment copy ba token ra.
3. Sửa trong `.ino`: `WS_HOST` = `ten-app.onrender.com`, `WS_PORT` = `443`,
   `WS_USE_TLS` = `true`, `CAM_TOKEN` = token Render vừa sinh. Nạp lại firmware.

Chi tiết từng bước, kể cả cách lấy token bot Telegram: **HUONGDAN.md mục 2 và 3b**.

> ⚠️ Ba token `abc` / `xyz` / `qwe` trong repo chỉ là **giá trị thử trong mạng nhà**.
> Trước khi dùng thật phải đổi hết sang chuỗi ngẫu nhiên, gồm cả `CAM_TOKEN` trong
> file `.ino`.

## Phần cứng

- ESP32-S3-CAM N16R8 (16 MB flash, 8 MB PSRAM octal) + cảm biến OV2640
- Pinout: ESP32S3_EYE / Freenove
- `platform = espressif32@6.7.0` (Arduino core 2.0.16)

## Ghi chú về FPS

FPS thực tế phụ thuộc **chất lượng liên kết WiFi của board**, không phụ thuộc cảm biến.
Đã đo: thời gian chụp một khung là **0 ms**, toàn bộ thời gian nằm ở bước gửi. Chỉ riêng
việc **cấp nguồn bằng củ sạc rời và để board xa máy tính** đã đưa FPS từ 2,3 lên 14 ở
VGA. Toàn bộ quá trình truy nguyên, gồm cả bốn giả thuyết sai đã bị loại trừ, nằm ở
**HUONGDAN.md mục 8**.

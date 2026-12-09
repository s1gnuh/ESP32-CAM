/* =====================================================================
 *  Server trung gian cho luong video ESP32-S3-CAM
 *  ---------------------------------------------------------------------
 *  ESP32  --(WebSocket client)-->  SERVER NAY  <--(WebSocket)--  Browser
 *
 *  Ca hai ben deu KET NOI RA server nay, nen khong ben nao can mo port
 *  tren router. Do la ly do kien truc nay vuot duoc NAT/firewall.
 *
 *  Hai duong rieng biet, moi duong mot token:
 *    /ws/cam?token=CAM_TOKEN    - chi thiet bi duoc GUI anh len
 *    /ws/view?token=VIEW_TOKEN  - chi nguoi xem duoc NHAN anh
 *  Them CTRL_TOKEN (gui trong goi {"type":"auth"}) moi dieu khien duoc
 *  relay/camera. Chia se link xem khong keo theo quyen dieu khien.
 *  Tach ra nhu vay thi lo token xem cung khong cho phep day anh gia vao.
 * ===================================================================== */

'use strict';

const fs      = require('fs');
const path    = require('path');
const http    = require('http');
const crypto  = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const { createMotionDetector } = require('./motion');
const { createEventStore }     = require('./events');
const { createTelegram }       = require('./telegram');

/* ---------------------------------------------------------------------
 *  Cau hinh (qua bien moi truong - KHONG hardcode token vao code)
 * ------------------------------------------------------------------ */
const PORT       = Number(process.env.PORT || 8080);   // Render/Railway tu dat PORT
const CAM_TOKEN  = process.env.CAM_TOKEN  || 'doi-token-nay-cam';
const VIEW_TOKEN = process.env.VIEW_TOKEN || 'doi-token-nay-view';
// Token THU BA, rieng cho dieu khien (relay, camera). Nho tach ra nhu vay,
// chia se link xem cho nguoi khac KHONG keo theo quyen bat/tat relay nha ban.
const CTRL_TOKEN = process.env.CTRL_TOKEN || 'doi-token-nay-ctrl';

// Nguong backpressure. Neu socket cua mot nguoi xem con un hon so byte nay
// chua gui xong thi BO khung moi thay vi xep hang.
// Voi video truc tiep, bo khung la dung: xep hang chi lam do tre phinh ra
// va server an het RAM khi mang nguoi xem cham.
const MAX_BUFFERED = Number(process.env.MAX_BUFFERED || 512 * 1024);

if ([CAM_TOKEN, VIEW_TOKEN, CTRL_TOKEN].some((t) => t.startsWith('doi-token'))) {
  console.warn('[!] Dang dung token mac dinh. Dat CAM_TOKEN, VIEW_TOKEN va CTRL_TOKEN truoc khi dua len Internet.');
}

/* ---------------------------------------------------------------------
 *  Phat hien chuyen dong + luu su kien + bao dong Telegram.
 *  Tat ca deu tuy chon qua env - mac dinh TAT de khong doi hanh vi cu.
 * ------------------------------------------------------------------ */
const MOTION_ENABLED = /^(1|true)$/i.test(process.env.MOTION_ENABLED || '');
const MAX_EVENTS      = Number(process.env.MAX_EVENTS || 200);
const CAM_OFFLINE_CONFIRM_SEC = Number(process.env.CAM_OFFLINE_CONFIRM_SEC || 30);

// Khung hinh moi nhat nhan duoc tu camera, de nut "Chup ngay" dung lai
// thay vi phai doi co chuyen dong that.
let lastFrame = null;

const eventStore = createEventStore({ maxEvents: MAX_EVENTS });
const telegram = createTelegram({
  botToken: process.env.TELEGRAM_BOT_TOKEN,
  chatId:   process.env.TELEGRAM_CHAT_ID,
});

const motionDetector = MOTION_ENABLED
  ? createMotionDetector({
      pixelDelta:    Number(process.env.DEF_PIXEL_DELTA    || 28),
      motionPercent: Number(process.env.DEF_MOTION_PERCENT || 6),
      cooldownSec:   Number(process.env.DEF_COOLDOWN_SEC   || 45),
      checksPerSec:  Number(process.env.MOTION_CHECKS_PER_SEC || 3),
      warmupSec:     Number(process.env.MOTION_WARMUP_SEC  || 8),
    }, (jpegBuffer, motionPercent) => {
      const entry = eventStore.add(jpegBuffer, motionPercent);
      console.log(`[MOTION] ${motionPercent.toFixed(1)}% -> ${entry.file}`);
      telegram.sendPhoto(jpegBuffer, `⚠️ Phát hiện chuyển động lúc ${new Date(entry.ts).toLocaleString('vi-VN')}`);
    })
  : null;

if (MOTION_ENABLED) {
  console.log('[MOTION] Da bat phat hien chuyen dong. Luu y: camera se chay LIEN TUC '
    + 'ke ca khi khong ai xem (xem tellCameraStreamState) - mat kha nang tiet kiem '
    + 'bang thong/dien khi khong co ai mo app.');
}

/* ---------------------------------------------------------------------
 *  So sanh token chong timing attack
 * ------------------------------------------------------------------ */
function tokenOk(given, expected) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  // timingSafeEqual doi hai buffer cung do dai -> bam SHA256 truoc cho deu
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/* ---------------------------------------------------------------------
 *  HTTP (express) - phuc vu trang xem + API trang thai
 * ------------------------------------------------------------------ */
const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public')));

const stats = {
  startedAt:    Date.now(),
  camOnline:    false,
  viewers:      0,
  framesIn:     0,
  bytesIn:      0,
  framesOut:    0,
  framesDropped: 0,
  fps:          0,
  kbps:         0,
  lastFrameAt:  0,
};

// Moc thoi gian tam tat dong ho giam sat "5s khong co khung" (dung khi nap OTA).
let otaQuietUntil = 0;

app.get('/healthz', (req, res) => res.json({ ok: true, uptime: process.uptime() }));

// Dung VIEW_TOKEN: so lieu nay tiet lo ban co camera, no dang online hay khong
// va may nguoi dang xem. Tren LAN thi vo hai, nhung khi deploy ra Internet thi
// bat ky ai co URL cung doc duoc neu khong chan. /healthz o tren thi de mo that:
// Render can goi duoc no de kiem tra suc khoe service, va no khong tiet lo gi
// ve camera.
app.get('/api/stats', (req, res) => {
  if (!tokenOk(req.query.token, VIEW_TOKEN)) return res.sendStatus(401);
  res.json({
    camOnline: stats.camOnline,
    viewers:   stats.viewers,
    fps:       stats.fps,
    kbps:      stats.kbps,
    framesIn:  stats.framesIn,
    uptimeSec: Math.round(process.uptime()),
  });
});

// Lich su su kien chuyen dong. Dung lai VIEW_TOKEN - cung quyen xem luong
// thi cung duoc xem lai anh da chup, khong them loai token moi.
app.get('/api/events', (req, res) => {
  if (!tokenOk(req.query.token, VIEW_TOKEN)) return res.sendStatus(401);
  const limit = Math.min(200, Number(req.query.limit) || 50);
  res.json(eventStore.list(limit));
});

/* ---------------------------------------------------------------------
 *  Phuc vu firmware cho OTA.
 *  Board tu goi duong nay (kem CAM_TOKEN) de tai ban moi ve tu nap, nho
 *  vay khong phai cap day + bam BOOT/RST moi lan sua firmware nua.
 *  Doc thang tu thu muc build cua PlatformIO - build xong la deploy duoc.
 * ------------------------------------------------------------------ */
const FIRMWARE_BIN = path.join(__dirname, '..', 'firmware', '.pio', 'build',
                               'esp32s3-cam-n16r8', 'firmware.bin');

app.get('/firmware.bin', (req, res) => {
  if (!tokenOk(req.query.token, CAM_TOKEN)) return res.sendStatus(401);
  if (!fs.existsSync(FIRMWARE_BIN)) {
    console.warn('[OTA] Chua co firmware.bin - chay "pio run" truoc');
    return res.sendStatus(404);
  }
  console.log('[OTA] Thiet bi dang tai firmware');
  // Trong luc nap OTA, camera ngung chup la DUNG - no dang tai va ghi flash.
  // Tat dong ho giam sat "5s khong co khung" trong 3 phut, neu khong server se
  // ngat WebSocket cua chinh thiet bi dang tu cap nhat.
  otaQuietUntil = Date.now() + 180000;
  res.sendFile(FIRMWARE_BIN);
});

// Thong tin ban firmware dang co tren server, de app hien cho nguoi dung xem
app.get('/api/firmware', (req, res) => {
  if (!tokenOk(req.query.token, VIEW_TOKEN)) return res.sendStatus(401);
  if (!fs.existsSync(FIRMWARE_BIN)) return res.json({ available: false });
  const st = fs.statSync(FIRMWARE_BIN);
  res.json({ available: true, bytes: st.size, builtAt: st.mtimeMs });
});

/* ---------------------------------------------------------------------
 *  Cong cu kiem tra (deu doi CTRL_TOKEN vi chung gay tac dong that)
 * ------------------------------------------------------------------ */

// Chup ngay khung hinh moi nhat -> luu vao Lich su + gui Telegram.
// Dung de thu toan bo duong bao dong ma khong phai cho co chuyen dong that.
app.post('/api/snapshot', (req, res) => {
  if (!tokenOk(req.query.token, CTRL_TOKEN)) return res.sendStatus(401);
  if (!lastFrame) return res.status(409).json({ error: 'Chua co khung hinh nao' });
  const entry = eventStore.add(lastFrame, 0);
  telegram.sendPhoto(lastFrame, `📸 Chụp tay lúc ${new Date(entry.ts).toLocaleString('vi-VN')}`);
  console.log(`[SNAP] Chup tay -> ${entry.file}`);
  res.json(entry);
});

// Gui mot tin nhan thu qua Telegram de kiem tra token/chat_id
app.post('/api/telegram-test', async (req, res) => {
  if (!tokenOk(req.query.token, CTRL_TOKEN)) return res.sendStatus(401);
  if (!telegram.enabled) {
    return res.status(409).json({ error: 'Chua dat TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID' });
  }
  await telegram.sendMessage('🔔 Tin nhắn thử từ server camera — nếu bạn đọc được dòng này thì bot đã nối đúng.');
  res.json({ ok: true });
});

app.get('/events/:file', (req, res) => {
  if (!tokenOk(req.query.token, VIEW_TOKEN)) return res.sendStatus(401);
  // filePath() chi tra duong dan neu ten file co trong index trong RAM -
  // khong bao gio ghep truc tiep req.params.file vao filesystem, de chan
  // path traversal (vd "../../.env").
  const full = eventStore.filePath(req.params.file);
  if (!full) return res.sendStatus(404);
  res.sendFile(full);
});

const server = http.createServer(app);

/* ---------------------------------------------------------------------
 *  Hai WebSocketServer rieng, dung noServer:true de tu kiem tra token
 *  TRUOC khi bat tay. Ket noi sai token bi chan ngay o tang HTTP,
 *  khong bao gio tro thanh WebSocket.
 * ------------------------------------------------------------------ */
const camWss  = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
const viewWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

function rejectUpgrade(socket, code, msg) {
  socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

server.on('upgrade', (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    return rejectUpgrade(socket, 400, 'Bad Request');
  }

  const token = url.searchParams.get('token') || '';

  if (url.pathname === '/ws/cam') {
    if (!tokenOk(token, CAM_TOKEN)) {
      console.warn(`[AUTH] Tu choi camera tu ${socket.remoteAddress} - token sai`);
      return rejectUpgrade(socket, 401, 'Unauthorized');
    }
    return camWss.handleUpgrade(req, socket, head, (ws) =>
      camWss.emit('connection', ws, req));
  }

  if (url.pathname === '/ws/view') {
    if (!tokenOk(token, VIEW_TOKEN)) {
      console.warn(`[AUTH] Tu choi nguoi xem tu ${socket.remoteAddress} - token sai`);
      return rejectUpgrade(socket, 401, 'Unauthorized');
    }
    return viewWss.handleUpgrade(req, socket, head, (ws) =>
      viewWss.emit('connection', ws, req));
  }

  return rejectUpgrade(socket, 404, 'Not Found');
});

/* ---------------------------------------------------------------------
 *  Phia CAMERA
 * ------------------------------------------------------------------ */
let camSocket = null;

// Chong doi tin bao offline/online qua Telegram: mot lan WiFi chop choang
// vai giay khong duoc bao thanh hai tin nhan. Chi bao offline that su sau
// khi da cho CAM_OFFLINE_CONFIRM_SEC ma van chua thay camera quay lai, va
// chi bao "da online lai" neu truoc do THUC SU da gui canh bao offline.
let camOfflineTimer     = null;
let camOfflineAlertSent = false;

camWss.on('connection', (ws, req) => {
  // Chi cho mot camera. Camera moi vao thi dong cai cu -- tranh truong hop
  // ESP32 reset, ket noi cu chua kip timeout va hai luong tron vao nhau.
  if (camSocket && camSocket.readyState === camSocket.OPEN) {
    console.log('[CAM] Camera moi ket noi -> dong ket noi cu');
    camSocket.close(1012, 'replaced');
  }

  clearTimeout(camOfflineTimer);
  camOfflineTimer = null;
  if (camOfflineAlertSent) {
    telegram.sendMessage('✅ Camera đã online trở lại.');
    camOfflineAlertSent = false;
  }
  motionDetector?.reset();

  camSocket = ws;
  ws.isAlive = true;
  stats.camOnline = true;
  // Bat buoc: dat lai moc khung cuoi khi camera vao. lastFrameAt la bien
  // toan cuc song qua nhieu phien - khong reset thi dong ho giam sat "5s
  // khong co khung" ben duoi dung ngay moc cua phien TRUOC (co the vai phut
  // truoc) va ngat camera ngay giay dau, tao vong reconnect vo tan.
  stats.lastFrameAt = Date.now();
  console.log(`[CAM] Camera online tu ${req.socket.remoteAddress}`);

  // Bat buoc: xoa trang thai luong da nho. Camera vua khoi dong lai luon bat
  // dau voi g_streamEnabled = false, nhung lastStreamState o day la bien toan
  // cuc song qua moi lan ket noi. Khong xoa thi tellCameraStreamState() thay
  // "on === lastStreamState" roi khong gui gi ca -> camera khong bao gio chup
  // -> dong ho giam sat "5s khong co khung" ngat -> vong reconnect vo tan.
  // Gap dung loi nay sau khi cap nhat OTA.
  lastStreamState = null;

  // Cho camera biet co nguoi xem hay khong, de no tam dung khi khong ai xem
  tellCameraStreamState();
  broadcastStatus();

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data, isBinary) => {
    ws.isAlive = true;

    if (!isBinary) {
      // Camera bao trang thai (relay/camera/heap) -> chuyen cho nguoi xem
      // de giao dien dong bo voi thuc te tren thiet bi.
      const txt = data.toString();
      console.log(`[CAM] text: ${txt.slice(0, 200)}`);
      if (txt.includes('"state"')) {
        for (const v of viewWss.clients) {
          if (v.readyState === v.OPEN) v.send(txt);
        }
      }
      return;
    }

    // ---- Mot khung JPEG vua den ----
    stats.framesIn++;
    stats.bytesIn += data.length;
    stats.lastFrameAt = Date.now();
    lastFrame = data;              // giu lai cho nut "Chup ngay" o tab Cai dat

    motionDetector?.feed(data);

    // Chuyen tiep cho tat ca nguoi xem
    for (const viewer of viewWss.clients) {
      if (viewer.readyState !== viewer.OPEN) continue;
      if (!viewer.wantsStream) continue;              // nguoi xem dang bam Pause

      if (viewer.bufferedAmount > MAX_BUFFERED) {
        stats.framesDropped++;                         // mang nguoi xem cham -> bo khung
        continue;
      }
      viewer.send(data, { binary: true });
      stats.framesOut++;
    }
  });

  ws.on('close', () => {
    if (camSocket === ws) {
      camSocket = null;
      stats.camOnline = false;
      console.log('[CAM] Camera offline');
      broadcastStatus();

      clearTimeout(camOfflineTimer);
      camOfflineTimer = setTimeout(() => {
        if (!stats.camOnline) {
          camOfflineAlertSent = true;
          telegram.sendMessage('🔴 Camera mất kết nối với server.');
        }
      }, CAM_OFFLINE_CONFIRM_SEC * 1000);
    }
  });

  ws.on('error', (err) => console.warn('[CAM] loi socket:', err.message));
});

/* ---------------------------------------------------------------------
 *  Phia NGUOI XEM
 * ------------------------------------------------------------------ */
viewWss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.wantsStream = true;
  stats.viewers = viewWss.clients.size;
  console.log(`[VIEW] +1 nguoi xem (tong ${stats.viewers})`);

  ws.send(JSON.stringify({ type: 'status', camOnline: stats.camOnline, viewers: stats.viewers }));
  tellCameraStreamState();

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data, isBinary) => {
    ws.isAlive = true;
    if (isBinary) return;                 // nguoi xem khong duoc gui anh len

    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }

    // Nut Play/Pause tren trang web
    if (msg.type === 'subscribe') {
      ws.wantsStream = msg.on !== false;
      tellCameraStreamState();
      return;
    }

    // Mo quyen dieu khien cho RIENG socket nay bang token thu ba.
    // Kiem mot lan khi vao, thay vi gui token kem theo tung lenh.
    if (msg.type === 'auth') {
      ws.canControl = tokenOk(msg.ctrl, CTRL_TOKEN);
      console.log(`[VIEW] auth dieu khien: ${ws.canControl ? 'DUOC' : 'TU CHOI'}`);
      ws.send(JSON.stringify({ type: 'authres', canControl: ws.canControl }));
      if (ws.canControl) askCameraState();
      return;
    }

    // Lenh dieu khien -> chuyen xuong camera. Chi socket da auth moi duoc.
    if (msg.type === 'cmd') {
      if (!ws.canControl) {
        ws.send(JSON.stringify({ type: 'err', msg: 'Chua co quyen dieu khien' }));
        return;
      }
      if (!camSocket || camSocket.readyState !== camSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'err', msg: 'Camera dang offline' }));
        return;
      }
      // Loc tham so, khong chuyen nguyen goi cua client xuong thiet bi
      const allowed = ['relay1', 'relay2', 'led', 'framesize',
                       'hmirror', 'vflip', 'quality', 'brightness', 'wifiReset',
                       // nhom anh huong FPS (xem HUONGDAN.md muc 8)
                       'gainceiling', 'aec', 'aec_value', 'targetfps', 'xclk',
                       // onetcp: gop header+anh vao mot lan ghi TCP. Day moi la
                       // nut that that su cua FPS - de bat/tat duoc de do A/B.
                       'onetcp',
                       // cong cu: khoi dong lai, khoi tao lai camera, cap nhat OTA
                       'reboot', 'camreinit', 'otaupdate'];
      if (!allowed.includes(msg.var)) {
        ws.send(JSON.stringify({ type: 'err', msg: `var khong ho tro: ${msg.var}` }));
        return;
      }
      const val = Number.isFinite(msg.val) ? Math.trunc(msg.val) : 0;

      // Cac lenh khien thiet bi ngung chup mot luc: phai tat dong ho giam sat
      // "5s khong co khung" NGAY TU LUC GUI LENH, khong doi den khi thiet bi
      // tai file. Da gap that: lenh otaupdate gui xong thi watchdog ngat luon
      // WebSocket cua board truoc khi no kip goi /firmware.bin, lam OTA chet
      // va board roi vao vong reconnect.
      if (msg.var === 'otaupdate') otaQuietUntil = Date.now() + 180000;
      else if (msg.var === 'reboot' || msg.var === 'wifiReset'
               || msg.var === 'camreinit') otaQuietUntil = Date.now() + 30000;

      camSocket.send(JSON.stringify({ type: 'cmd', var: msg.var, val }));
      console.log(`[CMD] -> camera  ${msg.var}=${val}`);
      return;
    }
  });

  ws.on('close', () => {
    stats.viewers = viewWss.clients.size;
    console.log(`[VIEW] -1 nguoi xem (tong ${stats.viewers})`);
    tellCameraStreamState();
  });

  ws.on('error', (err) => console.warn('[VIEW] loi socket:', err.message));
});

/* ---------------------------------------------------------------------
 *  Bao camera bat/tat luong theo so nguoi dang thuc su xem.
 *  Khong ai xem -> ESP32 ngung chup -> do dien, do nong, do bang thong.
 * ------------------------------------------------------------------ */
let lastStreamState = null;

function tellCameraStreamState() {
  if (!camSocket || camSocket.readyState !== camSocket.OPEN) return;

  let active = 0;
  for (const v of viewWss.clients) {
    if (v.readyState === v.OPEN && v.wantsStream) active++;
  }
  // MOTION_ENABLED coi nhu luon co "nguoi xem ao": phat hien chuyen dong
  // can khung hinh lien tuc ke ca khi khong ai mo app xem. Danh doi: mat
  // kha nang tiet kiem bang thong/dien khi bat tinh nang nay (xem HUONGDAN.md).
  const on = active > 0 || MOTION_ENABLED;

  if (on === lastStreamState) return;      // chi gui khi trang thai thay doi
  lastStreamState = on;
  // Cho camera thoi gian khoi dong lai viec chup truoc khi dong ho giam sat
  // "5s khong co khung" bat dau tinh - nhat la khi thieu sang, khung dau co
  // the mat hon mot giay moi ra.
  if (on) stats.lastFrameAt = Date.now();
  camSocket.send(JSON.stringify({ type: 'stream', on }));
  console.log(`[CAM] -> stream ${on ? 'ON' : 'OFF'} (${active} nguoi dang xem)`);
}

// Xin camera bao trang thai hien tai (dung khi co nguoi xem moi vao)
function askCameraState() {
  if (!camSocket || camSocket.readyState !== camSocket.OPEN) return;
  camSocket.send(JSON.stringify({ type: 'getstate' }));
}

function broadcastStatus() {
  const payload = JSON.stringify({
    type: 'status', camOnline: stats.camOnline, viewers: stats.viewers,
  });
  for (const v of viewWss.clients) {
    if (v.readyState === v.OPEN) v.send(payload);
  }
}

/* ---------------------------------------------------------------------
 *  Dong ho 1 giay: tinh FPS/kbps va gui thong ke cho nguoi xem
 * ------------------------------------------------------------------ */
let prevFramesIn = 0;
let prevBytesIn  = 0;

setInterval(() => {
  stats.fps  = stats.framesIn - prevFramesIn;
  stats.kbps = Math.round((stats.bytesIn - prevBytesIn) * 8 / 1000);
  prevFramesIn = stats.framesIn;
  prevBytesIn  = stats.bytesIn;

  stats.viewers = viewWss.clients.size;

  // Socket con "online" nhung 5s khong co khung nao TRONG KHI dang bao la
  // phai chup (lastStreamState=true) -> vong lap chup tren ESP32 co the da
  // treo. Terminate socket de buoc no qua lai dung mot con duong offline/
  // reconnect da co (ws.on('close') o tren), thay vi tu viet them mot
  // nhanh canh bao Telegram rieng cho truong hop nay.
  if (stats.camOnline && lastStreamState && stats.lastFrameAt
      && Date.now() > otaQuietUntil
      && Date.now() - stats.lastFrameAt > 5000) {
    console.warn('[CAM] 5s khong co khung du dang bao chup -> nghi treo, terminate');
    camSocket?.terminate();
  }

  const payload = JSON.stringify({
    type: 'stats',
    camOnline: stats.camOnline,
    viewers:   stats.viewers,
    srcFps:    stats.fps,
    srcKbps:   stats.kbps,
    dropped:   stats.framesDropped,
  });
  for (const v of viewWss.clients) {
    if (v.readyState === v.OPEN) v.send(payload);
  }
}, 1000);

/* ---------------------------------------------------------------------
 *  Heartbeat: dap ket noi "chet im".
 *  Mot socket bi mat mang khong gui FIN, server se treo ket noi ao mai mai
 *  neu khong co ping/pong kiem tra.
 * ------------------------------------------------------------------ */
setInterval(() => {
  for (const wss of [camWss, viewWss]) {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        console.log('[HB] Khong tra loi ping -> terminate');
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }
}, 20000);

/* ------------------------------------------------------------------ */
server.listen(PORT, () => {
  console.log(`[HTTP] Trang xem      : http://localhost:${PORT}`);
  console.log(`[WS]   Duong camera   : ws://localhost:${PORT}/ws/cam?token=...`);
  console.log(`[WS]   Duong nguoi xem: ws://localhost:${PORT}/ws/view?token=...`);
});

process.on('SIGTERM', () => {
  console.log('SIGTERM -> dong server');
  server.close(() => process.exit(0));
});

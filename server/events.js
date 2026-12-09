/* =====================================================================
 *  Luu tru su kien chuyen dong tren dia: anh JPEG + metadata di kem.
 *  ---------------------------------------------------------------------
 *  CHI la mot cache xoay vong cho tab Lich su trong app. Dia cua Render
 *  free bi xoa moi lan redeploy/restart - noi luu ben thuc su la kenh
 *  Telegram (server/telegram.js), anh gui qua do ton tai vinh vien trong
 *  lich su chat, doc lap voi vong doi cua container server.
 * ===================================================================== */
'use strict';

const fs   = require('fs');
const path = require('path');

const DATA_DIR    = path.join(__dirname, 'data', 'events');
const INDEX_FILE  = path.join(DATA_DIR, 'index.ndjson');

function createEventStore({ maxEvents = 200 } = {}) {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  function loadIndex() {
    if (!fs.existsSync(INDEX_FILE)) return [];
    const lines = fs.readFileSync(INDEX_FILE, 'utf8').split('\n').filter(Boolean);
    const items = [];
    for (const line of lines) {
      try { items.push(JSON.parse(line)); } catch { /* dong hong -> bo qua */ }
    }
    // Chi giu lai muc co file anh thuc su con ton tai tren dia
    return items.filter((e) => fs.existsSync(path.join(DATA_DIR, e.file)));
  }

  let index = loadIndex();

  function persistIndex() {
    const body = index.map((e) => JSON.stringify(e)).join('\n');
    fs.writeFileSync(INDEX_FILE, body ? body + '\n' : '');
  }

  function add(jpegBuffer, motionPercent) {
    const ts   = Date.now();
    const file = `${ts}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    fs.writeFileSync(path.join(DATA_DIR, file), jpegBuffer);

    const entry = { file, ts, motionPercent: Math.round(motionPercent * 10) / 10 };
    index.unshift(entry);

    while (index.length > maxEvents) {
      const old = index.pop();
      try { fs.unlinkSync(path.join(DATA_DIR, old.file)); } catch { /* da bi xoa san */ }
    }
    persistIndex();
    return entry;
  }

  function list(limit = 50) {
    return index.slice(0, Math.max(0, limit));
  }

  // Tra duong dan file CHI neu ten file co trong index trong RAM - khong
  // bao gio ghep chuoi nguoi dung gui truc tiep vao duong dan filesystem,
  // de chan path traversal (vd "../../.env").
  function filePath(file) {
    const entry = index.find((e) => e.file === file);
    return entry ? path.join(DATA_DIR, entry.file) : null;
  }

  return { add, list, filePath };
}

module.exports = { createEventStore, DATA_DIR };

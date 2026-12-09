/* =====================================================================
 *  Gui canh bao qua Telegram Bot API.
 *  ---------------------------------------------------------------------
 *  Dung fetch/FormData/Blob co san trong Node >=18 (da ghi trong
 *  package.json "engines") - KHONG them dependency nao.
 *
 *  Telegram vua la kenh bao dong (nhan ngay tren dien thoai du app PWA
 *  khong mo), vua la noi luu tru anh ben vung thay cho dia cua server
 *  (xem events.js) - anh gui qua sendPhoto ton tai trong lich su chat
 *  Telegram vinh vien, khong phu thuoc vong doi container.
 * ===================================================================== */
'use strict';

function createTelegram({ botToken, chatId }) {
  const enabled = Boolean(botToken && chatId);
  const base = `https://api.telegram.org/bot${botToken}`;

  if (!enabled) {
    console.warn('[Telegram] Chua cau hinh TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID - bo qua gui canh bao.');
  }

  async function sendMessage(text) {
    if (!enabled) return;
    try {
      const res = await fetch(`${base}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
      });
      if (!res.ok) console.warn('[Telegram] sendMessage tra loi HTTP', res.status);
    } catch (err) {
      console.warn('[Telegram] loi sendMessage:', err.message);
    }
  }

  async function sendPhoto(jpegBuffer, caption) {
    if (!enabled) return;
    try {
      const form = new FormData();
      form.append('chat_id', chatId);
      if (caption) form.append('caption', caption);
      form.append('photo', new Blob([jpegBuffer], { type: 'image/jpeg' }), 'event.jpg');
      const res = await fetch(`${base}/sendPhoto`, { method: 'POST', body: form });
      if (!res.ok) console.warn('[Telegram] sendPhoto tra loi HTTP', res.status);
    } catch (err) {
      console.warn('[Telegram] loi sendPhoto:', err.message);
    }
  }

  return { enabled, sendMessage, sendPhoto };
}

module.exports = { createTelegram };

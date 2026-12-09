/* =====================================================================
 *  Phat hien chuyen dong bang cach so sanh khung JPEG lien tiep.
 *  ---------------------------------------------------------------------
 *  Khong phu thuoc Express/ws - chi nhan buffer JPEG va goi callback khi
 *  phat hien chuyen dong. Giai ma bang 'jpeg-js' (thuan JS, khong build
 *  native) nen chay duoc tren moi may khong can toolchain gi them.
 *
 *  Thuat toan: lay mau thua anh thanh luoi nho (vd 60x48 diem), tinh do
 *  sang (luma) tai moi diem, so voi luoi cua khung truoc. Ty le diem lech
 *  qua nguong DEF_PIXEL_DELTA vuot DEF_MOTION_PERCENT% -> coi la co chuyen
 *  dong. Lay mau thua thay vi so tung pixel vi:
 *    - Re hon nhieu lan ve CPU (60x48=2880 diem thay vi 640x480=307200).
 *    - Loc duoc nhieu nho (vi du nen JPEG dao dong vai gia tri mau) vi
 *      moi diem mau dai dien ca mot vung.
 * ===================================================================== */
'use strict';

const jpeg = require('jpeg-js');

function createMotionDetector(opts, onMotion) {
  const {
    pixelDelta    = 28,   // do lech luma (0-255) de tinh la "doi"
    motionPercent = 6,    // % diem mau doi de coi la co chuyen dong
    cooldownSec   = 45,   // khong bao dong hai lan lien tiep trong khoang nay
    checksPerSec  = 3,    // so lan giai ma/giay toi da (theo moc thoi gian, khong theo so khung)
    warmupSec     = 8,    // bo qua N giay dau sau khi camera moi online (cam bien con chinh AWB)
    sampleCols    = 60,
    sampleRows    = 48,
  } = opts;

  const minIntervalMs = 1000 / checksPerSec;
  let lastCheckAt  = 0;
  let lastGrid     = null;
  let lastEventAt  = 0;
  let onlineSince  = 0;

  function reset() {
    lastGrid    = null;
    onlineSince = Date.now();
  }

  function sampleGrid(rgba, width, height) {
    const grid = new Uint8ClampedArray(sampleCols * sampleRows);
    const stepX = width  / sampleCols;
    const stepY = height / sampleRows;
    let gi = 0;
    for (let gy = 0; gy < sampleRows; gy++) {
      const y = Math.min(height - 1, (gy * stepY) | 0);
      for (let gx = 0; gx < sampleCols; gx++) {
        const x = Math.min(width - 1, (gx * stepX) | 0);
        const idx = (y * width + x) * 4;
        // luma (ITU-R BT.601) - du de phan biet sang/toi, khong can mau
        grid[gi++] = (rgba[idx] * 0.299 + rgba[idx + 1] * 0.587 + rgba[idx + 2] * 0.114) | 0;
      }
    }
    return grid;
  }

  function feed(buf) {
    const now = Date.now();
    if (!onlineSince) onlineSince = now;
    if (now - lastCheckAt < minIntervalMs) return;
    lastCheckAt = now;
    if (now - onlineSince < warmupSec * 1000) return;

    let decoded;
    try {
      decoded = jpeg.decode(buf, { useTArray: true });
    } catch {
      return; // khung loi/khong trien khai duoc -> bo qua, khung sau se den
    }

    const grid = sampleGrid(decoded.data, decoded.width, decoded.height);
    if (!lastGrid) { lastGrid = grid; return; }

    let changed = 0;
    for (let i = 0; i < grid.length; i++) {
      if (Math.abs(grid[i] - lastGrid[i]) > pixelDelta) changed++;
    }
    lastGrid = grid;

    const pct = (changed / grid.length) * 100;
    if (pct >= motionPercent && now - lastEventAt >= cooldownSec * 1000) {
      lastEventAt = now;
      onMotion(buf, pct);
    }
  }

  return { feed, reset };
}

module.exports = { createMotionDetector };

// 图标提取子进程（utilityProcess 运行）
// 某些 exe（PNG 压缩 256px 图标）会让 PrivateExtractIconsW 原生崩溃，
// 放在子进程里隔离：崩溃只损失该图标，主程序不受影响。
// 协议：parentPort 收 { seq, paths:[], sizes:[] } → 回 { seq, dataUrl|null }
const flog = (m) => { try { require('fs').appendFileSync(require('path').join(require('os').tmpdir(), 'extractor.log'), Date.now() + ' ' + m + String.fromCharCode(10)); } catch {} };
flog('child start');
const koffi = require('koffi');
flog('koffi loaded');
const { PNG } = require('pngjs');
flog('pngjs loaded');

const user32 = koffi.load('user32.dll');
const gdi32 = koffi.load('gdi32.dll');
const PrivateExtractIconsW = user32.func('PrivateExtractIconsW', 'uint32', ['str16', 'int', 'int', 'int', 'void *', 'void *', 'uint32', 'uint32']);
const GetIconInfo = user32.func('GetIconInfo', 'int', ['intptr', 'void *']);
const DestroyIcon = user32.func('DestroyIcon', 'int', ['intptr']);
const GetObjectW = gdi32.func('GetObjectW', 'int', ['intptr', 'int', 'void *']);
const GetDIBits = gdi32.func('GetDIBits', 'int', ['intptr', 'intptr', 'uint32', 'uint32', 'void *', 'void *', 'uint32']);
const DeleteObject = gdi32.func('DeleteObject', 'int', ['intptr']);
const GetDC = user32.func('GetDC', 'intptr', ['intptr']);
const ReleaseDC = user32.func('ReleaseDC', 'int', ['intptr', 'intptr']);

function d8(buf, len) { return koffi.decode(buf, 'uint8', len); }
function ptr(b, off) { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[off + i]); return v; }
function i32(b, off) { return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) | 0; }

function hiconToPngDataUrl(hicon) {
  const ii = koffi.alloc('uint8', 32);
  if (!GetIconInfo(hicon, ii)) return null;
  const iib = d8(ii, 32);
  const hbmMask = ptr(iib, 16), hbmColor = ptr(iib, 24);
  const bm = koffi.alloc('uint8', 32);
  if (!GetObjectW(hbmColor, 32, bm)) { DeleteObject(hbmMask); DeleteObject(hbmColor); return null; }
  const bmb = d8(bm, 32);
  const w = i32(bmb, 4), h = Math.abs(i32(bmb, 8));
  if (w <= 0 || h <= 0 || w > 512 || h > 512) { DeleteObject(hbmMask); DeleteObject(hbmColor); return null; }
  const bmi = new Uint8Array(40);
  const dv = new DataView(bmi.buffer);
  dv.setUint32(0, 40, true); dv.setInt32(4, w, true); dv.setInt32(8, -h, true);
  dv.setUint16(12, 1, true); dv.setUint16(14, 32, true);
  const px = koffi.alloc('uint8', w * h * 4);
  const hdc = GetDC(0);
  const ok = GetDIBits(hdc, hbmColor, 0, h, px, bmi, 0);
  ReleaseDC(0, hdc);
  DeleteObject(hbmMask); DeleteObject(hbmColor);
  if (!ok) return null;
  const pxb = d8(px, w * h * 4);
  const out = new PNG({ width: w, height: h });
  let opaque = 0;
  for (let i = 0, j = 0; i < w * h * 4; i += 4, j += 4) {
    out.data[j] = pxb[i + 2]; out.data[j + 1] = pxb[i + 1]; out.data[j + 2] = pxb[i];
    out.data[j + 3] = pxb[i + 3];
    if (pxb[i + 3] > 16) opaque++;
  }
  if (opaque < w * h * 0.02) return null; // 全透明 = 提取失败
  return 'data:image/png;base64,' + PNG.sync.write(out).toString('base64');
}

// 从文件提取指定尺寸图标；原生崩溃 = 子进程死亡（由父进程兜底）
function extractAt(p, iconIndex, size) {
  const hBuf = koffi.alloc('uint8', 64);
  const nBuf = koffi.alloc('uint8', 4);
  const n = PrivateExtractIconsW(p, iconIndex, size, size, hBuf, nBuf, 4, 0);
  if (!n) return null;
  const hicon = ptr(d8(hBuf, 64), 0);
  if (!hicon || hicon === -1n) return null;
  try { return hiconToPngDataUrl(hicon); } finally { DestroyIcon(hicon); }
}

process.parentPort.on('message', (e) => {
  flog('message received: ' + JSON.stringify(e.data && e.data.seq));
  const { seq, items, sizes } = e.data || {};
  let dataUrl = null;
  try {
    outer:
    for (const it of (items || [])) {
      for (const size of (sizes || [96, 48, 32, 24])) {
        try {
          const r = extractAt(it.p, it.idx || 0, size);
          if (r) { dataUrl = r; break outer; }
        } catch { /* 本尺寸失败，试下一个 */ }
      }
    }
  } catch { /* 全部失败 */ }
  flog('posting result: ' + (dataUrl ? String(dataUrl.length) : 'null'));
  process.parentPort.postMessage({ seq, dataUrl });
});

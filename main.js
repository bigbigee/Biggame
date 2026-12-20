const { app, BrowserWindow, ipcMain, globalShortcut, shell, nativeImage, Tray, Menu, dialog, screen, net } = require('electron');

const debugLog = (m) => { try { require('fs').appendFileSync(require('path').join(process.resourcesPath || __dirname, 'diag2.log'), new Date().toISOString() + ' ' + m + '\n'); } catch {} };

// ---------------- 单实例锁（最先执行） ----------------
// 重复启动（如点击任务栏固定图标）时第二进程立即退出并转发唤出，
// 放在所有其他 require 之前，让"点击→弹出"的延迟最小化
// APGA_USERDATA=<目录>：调试用，换一个 userData（不干扰正在运行的正式版）
if (process.env.APGA_USERDATA) {
  try { app.setPath('userData', process.env.APGA_USERDATA); } catch { /* ignore */ }
}
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  // 已运行实例被再次启动（如点击任务栏固定图标）→ 立刻唤出窗口
  app.on('second-instance', () => { showWindow(); });
}
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const BRAND = 'Biggame';

// ---------------- 内存精简（启动开关） ----------------
// 本应用为纯本地启动台：V8 堆限制 256MB、关掉用不到的 BackForwardCache/翻译、
// 网络缓存压到 8MB（utility 网络进程占内存随缓存上限下降）
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=256');
app.commandLine.appendSwitch('disable-features', 'BackForwardCache,Translate,TranslateUI');
app.commandLine.appendSwitch('disk-cache-size', '8388608');

// 隐藏后修剪物理内存：渲染层 webFrame.clearCache + 各进程 EmptyWorkingSet。
// 启动台大部分时间处于隐藏状态，这是实际收益最大的一步。
const memTrim = (() => {
  let api = null;
  function ensure() {
    if (api) return api;
    const koffi = require('koffi');
    const psapi = koffi.load('psapi.dll');
    const k32 = koffi.load('kernel32.dll');
    api = {
      EmptyWorkingSet: psapi.func('EmptyWorkingSet', 'int', ['intptr']),
      OpenProcess: k32.func('OpenProcess', 'intptr', ['uint32', 'int', 'uint32']),
      CloseHandle: k32.func('CloseHandle', 'int', ['intptr']),
      GetCurrentProcess: k32.func('GetCurrentProcess', 'intptr', [])
    };
    return api;
  }
  function trim(pid) {
    try {
      const a = ensure();
      const PROCESS_SET_QUOTA = 0x0100, PROCESS_QUERY_INFORMATION = 0x0400;
      const h = pid ? a.OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_INFORMATION, 0, pid) : a.GetCurrentProcess();
      if (!h) return;
      a.EmptyWorkingSet(h);
      if (pid) a.CloseHandle(h);
    } catch { /* koffi 不可用就跳过 */ }
  }
  return { trim };
})();

let hideTrimTimer = null;
let lastHideAt = 0;   // 上次窗口隐藏完成时刻
let blurAt = 0;       // 上次失焦时刻（任务栏点击去抖）

// ---------------- 窗口显隐：完全交给 Windows 原生窗口动画 ----------------
// 任务栏有按钮的窗口，点击任务栏图标时系统自动播放
// 「最小化到图标 / 从图标恢复」动画（DWM 合成器，与文件资源管理器同款，绝对丝滑）。
// 窗口最小化后由系统原生处理点击行为，我们只在 minimize/restore 事件里收尾。



// 窗口不得越过工作区（任务栏之下）：否则底部页点条会被任务栏遮住
function clampToWorkArea(w) {
  try {
    if (!w || w.isDestroyed() || w.isMinimized() || w.isMaximized()) return;
    const wa = screen.getWorkArea();
    const b = w.getBounds();
    const nb = {
      x: Math.max(wa.x, Math.min(b.x, wa.x + wa.width - b.width)),
      y: Math.max(wa.y, Math.min(b.y, wa.y + wa.height - b.height)),
      width: Math.min(b.width, wa.width),
      height: Math.min(b.height, wa.height)
    };
    if (nb.x !== b.x || nb.y !== b.y || nb.width !== b.width || nb.height !== b.height) w.setBounds(nb);
  } catch { /* ignore */ }
}

function showWindow() {
  if (!gameWin || gameWin.isDestroyed()) { createGameWindow(); return; }
  if (gameWin.isMinimized()) gameWin.restore();
  gameWin.show();
  gameWin.focus();
}

function toggleWindow() {
  if (!gameWin || gameWin.isDestroyed()) { showWindow(); return; }
  if (gameWin.isVisible() && !gameWin.isMinimized()) gameWin.minimize();
  else showWindow();
}

let win = null;        // 旧「应用中心」窗口已移除，保留变量让既有判空自然失效
let tray = null;
let uiBusy = false; // 原生菜单/对话框打开期间，禁止失焦隐藏

// ---------------- 配置持久化 ----------------

const DEFAULT_CONFIG = {
  hidden: [],
  renames: {},
  icons: {},
  order: [],
  customCategories: [],
  hiddenCategories: [],   // 被删除（隐藏）的内置分组，可在设置里恢复
  customApps: [],        // 手动添加的应用/文件入口
  removedCustomIds: [],  // 用户主动移除过的条目 id（防止它们被「丢资产自动补回」重新加回来）
  removedSteamIds: [],   // 用户主动移除过的 Steam 游戏 id（再次导入时先询问）
  assignments: {},
  gameStats: {},         // 游戏中心：id -> { lastRun, playSeconds, running }
  gameArt: {},           // 游戏中心：id -> { cover, hero } 自定义封面/背景图
  gameOrder: { list: [], locks: {} }, // 游戏中心：手动排序 list=[id...]（空=按最近游玩自动排序）；locks 为旧版遗留字段已弃用
  gameSort: 'lastRun',   // 游戏中心排序：lastRun | playtime | name
  settings: {
    theme: 'light',      // 游戏中心：light | dark | auto（跟随系统）
    uiTheme: 'mist',     // 应用中心六套主题：mist | cloud | glacier | lilac | acrylic | stripe
    sortMode: 'name',    // name | custom | auto
    iconSize: 64,        // 图标边长 px（44-88）
    homeLayout: 'classic', // 游戏中心主页风格：classic（经典封面带）| arc（环形轮播）
    arcCardScale: 1,      // 环形主页封面放大比例（0.8 - 1.5）
    gameBgOpacity: 0.62, // 游戏中心背景图/视频亮度（不透明度）
    gameVideoBg: true,   // 游戏中心：是否播放视频背景
    columns: 6,
    rows: 2,             // 每页行数
    showName: true,
    autoStart: false,
    contextMenu: false,
    taskbar: {            // 任务栏外观（内置 TranslucentTB 引擎，单一恒定外观）
      enabled: false,
      accent: 'clear',    // clear | acrylic | opaque | blur | normal
      color: '#1F1F1F66', // #RRGGBBAA
      showLine: true      // 任务栏顶部细线（全透明时建议关闭）
    }
  }
};
let config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));

const configPath = () => path.join(app.getPath('userData'), 'config.json');

function loadConfig() {
  // 主文件损坏/丢失时回退到备份（.bak），避免更新或异常退出把用户设置清空
  const readCfg = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  let raw = null;
  for (const f of [configPath(), configPath() + '.bak']) {
    try { raw = readCfg(f); if (raw && typeof raw === 'object') break; } catch { /* 试下一个 */ }
  }
  if (!raw) { config = { ...DEFAULT_CONFIG }; return; }
  try {
    config = { ...DEFAULT_CONFIG, ...raw, settings: { ...DEFAULT_CONFIG.settings, ...(raw.settings || {}) } };
    // 任务栏配置：旧版多状态结构（states.*）迁移为单一外观
    let rawTb = (raw.settings || {}).taskbar || {};
    if (rawTb.states) {
      const d = rawTb.states.desktop || {};
      rawTb = { enabled: rawTb.enabled, accent: d.accent, color: d.color };
    }
    config.settings.taskbar = { ...DEFAULT_CONFIG.settings.taskbar, ...rawTb };
    // 图标大小：旧版小/中/大 字符串 → 数字 px
    if (typeof config.settings.iconSize === 'string') {
      config.settings.iconSize = { small: 48, medium: 64, large: 80 }[config.settings.iconSize] || 64;
    }
    delete config.settings.glass;   // 毛玻璃开关已移除
    if (!Array.isArray(config.removedCustomIds)) config.removedCustomIds = [];
    if (!Array.isArray(config.removedSteamIds)) config.removedSteamIds = [];
  } catch { config = { ...DEFAULT_CONFIG }; }
  // 从历史备份/快照补回意外丢失的用户资产（自定义游戏、封面背景图）
  healUserAssets();
}

// 用户资产自愈：config.json / .bak / 每日快照 里出现过的条目，若当前缺失就补回。
// 排除用户主动移除的（removedCustomIds），也不会覆盖现有值。
function healUserAssets() {
  try {
    const dir = path.dirname(configPath());
    const sources = [configPath() + '.bak'];
    try {
      fs.readdirSync(dir)
        .filter(f => /^config\.snap-\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .forEach(f => sources.push(path.join(dir, f)));
    } catch { /* ignore */ }
    const removed = new Set([...(config.removedCustomIds || []), ...(config.removedSteamIds || [])]);
    if (!Array.isArray(config.customApps)) config.customApps = [];
    // 历史遗留的同 id 重复条目：会让「移除」一次性删掉多张卡 → 启动时去重
    const seenAppId = new Set();
    let pruned = 0;
    config.customApps = config.customApps.filter(a => {
      if (!a || !a.id) return false;
      if (seenAppId.has(a.id)) { pruned++; return false; }
      seenAppId.add(a.id);
      return true;
    });
    if (!config.gameArt || typeof config.gameArt !== 'object') config.gameArt = {};
    const haveApps = new Set(config.customApps.map(a => a.id));
    let healed = 0;
    for (const src of sources) {
      let old;
      try { old = JSON.parse(fs.readFileSync(src, 'utf8')); } catch { continue; }
      for (const a of (old.customApps || [])) {
        if (!a || !a.id || haveApps.has(a.id) || removed.has(a.id)) continue;
        config.customApps.push(a);
        haveApps.add(a.id);
        healed++;
      }
      for (const [id, v] of Object.entries(old.gameArt || {})) {
        if (!v || config.gameArt[id]) continue;
        config.gameArt[id] = v;
        healed++;
      }
    }
    if (healed > 0 || pruned > 0) {
      if (healed > 0) console.log('[config] 已从历史备份补回用户资产 ' + healed + ' 项');
      if (pruned > 0) console.log('[config] 已清理重复条目 ' + pruned + ' 条');
      saveConfig();
    }
  } catch (e) { console.error('healUserAssets failed:', e); }
}

const audio = require('./audio.js');

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    // 备份上一份（损坏可恢复）+ 原子写（先写临时文件再改名，防止写一半被杀）
    try { if (fs.existsSync(configPath())) fs.copyFileSync(configPath(), configPath() + '.bak'); } catch { /* ignore */ }
    const tmp = configPath() + '.tmp';
    const json = JSON.stringify(config, null, 2);
    fs.writeFileSync(tmp, json, 'utf8');
    fs.renameSync(tmp, configPath());
    // 每日快照：用户资产（自定义游戏 / 封面背景 / 重命名 / 分类）只增不丢，误删也能追回
    try { writeDailySnapshot(json); } catch { /* ignore */ }
  } catch (e) { console.error('saveConfig failed:', e); }
}

// 每天最多写一份配置快照，仅保留最近 7 份（config.snap-YYYY-MM-DD.json）
function writeDailySnapshot(json) {
  try {
    const dir = path.dirname(configPath());
    const day = new Date();
    const stamp = day.getFullYear() + '-' + String(day.getMonth() + 1).padStart(2, '0') + '-' + String(day.getDate()).padStart(2, '0');
    const file = path.join(dir, 'config.snap-' + stamp + '.json');
    if (fs.existsSync(file)) {
      // 当天已存在：条目变少了才覆盖（保留更完整的那份）
      try {
        const old = JSON.parse(fs.readFileSync(file, 'utf8'));
        const now = JSON.parse(json);
        const oc = (old.customApps || []).length, nc = (now.customApps || []).length;
        const oa = Object.keys(old.gameArt || {}).length, na = Object.keys(now.gameArt || {}).length;
        if (nc < oc || na < oa) return;   // 新内容更少 → 不动，保住旧快照
      } catch { /* 旧快照损坏则直接覆盖 */ }
    }
    fs.writeFileSync(file, json, 'utf8');
    const snaps = fs.readdirSync(dir).filter(f => /^config\.snap-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    while (snaps.length > 7) {
      const old = snaps.shift();
      try { fs.unlinkSync(path.join(dir, old)); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function send(channel, ...args) {
  if (gameWin && !gameWin.isDestroyed()) gameWin.webContents.send(channel, ...args);
}

// ---------------- 窗口 ----------------

// 页面缩放必须恒为 100%：一旦被 Ctrl+滚轮改小，页面就小于窗口，
// 右侧/底部会露出仍属于窗口、但透明又能拖动改大小的那一条
function pinZoom(w) {
  try {
    w.webContents.setVisualZoomLevelLimits(1, 1);
    const reset = () => {
      try {
        if (w.isDestroyed()) return;
        // 缩放一旦不是 100%，页面就小于窗口，右侧/底部立刻露出属于窗口的透明可拖拽带
        if (Math.abs(w.webContents.getZoomFactor() - 1) > 0.001) w.webContents.setZoomFactor(1);
        if (w.webContents.getZoomLevel() !== 0) w.webContents.setZoomLevel(0);
      } catch { /* ignore */ }
    };
    reset();
    w.webContents.on('did-finish-load', reset);
    w.webContents.on('zoom-changed', reset);
    w.webContents.on('before-input-event', (e, input) => {
      // 拦掉 Ctrl+滚轮 / Ctrl+加号减号 的页面缩放（这是那条透明带最常见的来源）
      if (!input.control) return;
      const zoomKey = input.type === 'mouseWheel' ? !!input.deltaY
        : (input.type === 'keyDown' && ['+', '=', '-', '_', '0'].includes(input.key));
      if (!zoomKey) return;
      e.preventDefault();
      reset();
    });
    ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'focus']
      .forEach((ev) => w.on(ev, reset));
    const t = setInterval(reset, 1500);
    if (t.unref) t.unref();
    w.on('closed', () => clearInterval(t));
    try {
      // 换显示器 / 改缩放比例后，窗口 DIP 与渲染层会短暂不同步（右/下露透明带）→ 触发一次重排
      require('electron').screen.on('display-metrics-changed', () => {
        reset();
        try {
          const b = w.getBounds();
          w.setBounds({ ...b, width: b.width + 1 });
          w.setBounds(b);
        } catch { /* ignore */ }
      });
    } catch { /* ignore */ }
  } catch { /* ignore */ }
}

// ---------------- 图标提取 ----------------

// 通用图标指纹（空文件的图标）：getFileIcon 返回它说明没取到真图标，视为失败
let genericProbes = null;

async function getGenericProbes() {
  if (genericProbes) return genericProbes;
  genericProbes = [];
  for (const ext of ['xyz', 'exe', 'lnk']) {
    try {
      const pf = path.join(app.getPath('temp'), '__icon_probe__.' + ext);
      try { fs.writeFileSync(pf, ''); } catch { /* ignore */ }
      const img = await app.getFileIcon(pf, { size: 'large' });
      if (img && !img.isEmpty()) genericProbes.push(img.toPNG().toString('base64'));
    } catch { /* probe failed */ }
  }
  return genericProbes;
}

// ---------- Win32 高清图标提取（utilityProcess 隔离） ----------
// 某些 exe（PNG 压缩的 256px 图标）会让 PrivateExtractIconsW 原生崩溃，
// 放在 utilityProcess 子进程里隔离：崩溃只损失单个图标，主程序不受影响。
let extractorSeq = 0;
let peQueue = Promise.resolve();   // PrivateExtractIconsW 并发不安全 → 全局串行

// 单尺寸单子进程：{ok:true, dataUrl} = 子进程正常返回；{ok:false} = 崩溃/超时
function peChildOnce(p, idx, size, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { if (child) child.kill(); } catch { /* ignore */ }
      resolve(v);
    };
    const timer = setTimeout(() => finish({ ok: false, dataUrl: null }), timeoutMs || 8000);
    try {
      const { utilityProcess } = require('electron');
      const seq = ++extractorSeq;
      child = utilityProcess.fork(path.join(__dirname, 'icon-extractor.js'), [], {
        serviceName: 'icon-extractor-' + seq,
        stdio: 'ignore'
      });
      child.on('message', (msg) => {
        if (msg && msg.seq === seq) finish({ ok: true, dataUrl: msg.dataUrl || null });
      });
      child.on('exit', () => finish({ ok: false, dataUrl: null }));   // 崩溃或无消息退出
      child.postMessage({ seq, items: [{ p, idx: idx || 0 }], sizes: [size] });
    } catch (e) { finish({ ok: false, dataUrl: null }); }
  });
}

// 串行队列 + 逐尺寸重试（PNG 压缩图标会让某些尺寸偶发原生崩溃，崩溃重试一次再换尺寸）
function peExtractInChild(items, sizes, timeoutMs) {
  const run = async () => {
    for (const it of items) {
      for (const size of sizes) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const res = await peChildOnce(it.p, it.idx, size, timeoutMs);
          if (res.ok && res.dataUrl) return res.dataUrl;
          if (res.ok) break;   // 干净返回 null（该尺寸无图标）→ 换下一个尺寸
        }
      }
    }
    return null;
  };
  const out = peQueue.then(run, run);
  peQueue = out.then(() => undefined, () => undefined);
  return out;
}

async function iconFor(lnkPath, targetPath, iconPath, iconIndex) {
  const candidates = [];
  const ip = (iconPath || '').trim();
  if (ip && fs.existsSync(ip)) candidates.push({ p: ip, idx: iconIndex || 0 });
  if (targetPath && fs.existsSync(targetPath)) candidates.push({ p: targetPath, idx: 0 });
  // 首选：Win32 PrivateExtractIconsW（子进程隔离）——资源管理器同源，支持图标索引与
  // PNG 压缩大图标；getFileIcon 对新式图标（Office/剪映/任务管理器等）会返回通用图标
  for (const c of candidates) {
    const r = await peExtractInChild([c], [96, 48, 32, 24, 16]);
    if (r) return r;
  }
  // 兜底：getFileIcon（老式 exe 有效），通用图标视为失败
  const probes = await getGenericProbes();
  const fallback = candidates.map(c => c.p);
  if (lnkPath && fs.existsSync(lnkPath)) fallback.push(lnkPath);
  for (const p of fallback) {
    try {
      const img = await app.getFileIcon(p, { size: 'large' });
      if (!img || img.isEmpty()) continue;
      const b64 = img.toPNG().toString('base64');
      if (probes.includes(b64)) continue; // 通用图标 → 视为提取失败
      return img.toDataURL();
    } catch { /* next candidate */ }
  }
  return null;
}

// 从路径构建应用条目（对话框添加与桌面右键菜单共用）
async function buildItemFromPath(p) {
  const ext = path.extname(p).toLowerCase();
  const id = 'custom:' + p.toLowerCase();
  let name = path.basename(p, path.extname(p));
  let targetPath = '';
  let iconPath = '';

  if (ext === '.lnk') {
    try {
      const s = shell.readShortcutLink(p);
      targetPath = s.target || '';
      iconPath = s.icon || '';
    } catch { /* keep defaults */ }
  } else if (ext === '.url') {
    try {
      const txt = fs.readFileSync(p, 'utf8');
      const m = txt.match(/URL=(.+)/i);
      targetPath = m ? m[1].trim() : '';
    } catch { /* keep defaults */ }
  } else {
    targetPath = p;
  }

  const icon = await iconFor(p, targetPath || p, iconPath);
  return { id, name, icon, target: p, targetPath, iconPath, category: '' };
}

function setupScan() {
  // 手动添加应用/文件入口
  ipcMain.handle('add-app', async () => {
    uiBusy = true;
    try {
      const r = await dialog.showOpenDialog(gameWin || undefined, {
        title: '选择要添加的应用或文件',
        filters: [
          { name: '应用与文件', extensions: ['lnk', 'exe', 'url', 'bat', 'cmd'] },
          { name: '所有文件', extensions: ['*'] }
        ],
        properties: ['openFile']
      });
      if (r.canceled || !r.filePaths.length) return null;
      return await buildItemFromPath(r.filePaths[0]);    } catch (e) {
      return null;
    } finally {
      uiBusy = false;
    }
  });

  // 配置读写
  ipcMain.handle('config:get', () => config);

  // 背景亮度采样：游戏中心据此自适应控件配色（亮底 → 深色按钮/文字）
  // 放在主进程做，避免渲染层 canvas 读跨源/file:// 图片被污染（getImageData 会抛 SecurityError）
  ipcMain.handle('bg:tone', async (_e, src) => {
    try {
      if (!src || typeof src !== 'string') return null;
      let buf;
      if (/^https?:/i.test(src)) {
        const res = await net.fetch(src);
        if (!res.ok) return null;
        buf = Buffer.from(await res.arrayBuffer());
      } else {
        let p = src.replace(/^file:\/\//i, '');
        try { p = decodeURIComponent(p); } catch { /* ignore */ }
        if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);   // /C:/xx → C:/xx
        buf = fs.readFileSync(p);
      }
      let img = nativeImage.createFromBuffer(buf);
      if (img.isEmpty()) return null;
      if (img.getSize().width > 240) img = img.resize({ width: 240, quality: 'good' });
      const { width: w, height: h } = img.getSize();
      const bmp = img.getBitmap();          // Windows: BGRA
      if (!bmp || !w || !h) return null;
      const lum = (x0, x1, y0, y1) => {
        let sum = 0, n = 0;
        for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
          for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
            const i = (y * w + x) * 4;
            sum += 0.2126 * bmp[i + 2] + 0.7152 * bmp[i + 1] + 0.0722 * bmp[i];
            n++;
          }
        }
        return n ? sum / n / 255 : 0;
      };
      const band = Math.max(2, Math.round(h * 0.14));
      return {
        left: lum(0, Math.round(w * 0.46), 0, band),
        right: lum(Math.round(w * 0.74), w, 0, band),
        hero: lum(0, Math.round(w * 0.58), Math.round(h * 0.24), Math.round(h * 0.64)),
      };
    } catch { return null; }
  });
  ipcMain.handle('config:set', (_e, patch) => {
    // 用户主动移除的条目要记账，避免自愈逻辑把它重新加回来
    if (Array.isArray(patch.customApps)) {
      const prevIds = new Set((config.customApps || []).map(a => a.id));
      const nextIds = new Set(patch.customApps.map(a => a.id));
      const removed = new Set(config.removedCustomIds || []);
      const removedSteam = new Set(config.removedSteamIds || []);
      for (const id of prevIds) {
        if (nextIds.has(id)) continue;
        removed.add(id);
        // Steam 游戏单独记账：下次「导入 Steam 游戏」时先问一句要不要再导回来
        if (String(id).startsWith('steam:')) removedSteam.add(id);
      }
      for (const id of nextIds) {
        removed.delete(id);
        removedSteam.delete(id);   // 又被导回来了 → 不再算「已移除」
      }
      config.removedCustomIds = [...removed].slice(-500);
      config.removedSteamIds = [...removedSteam].slice(-500);
    }
    for (const k of Object.keys(patch)) {
      if (k === 'settings') config.settings = { ...config.settings, ...patch.settings };
      else config[k] = patch[k];
    }
    saveConfig();
    if (patch.audio || (patch.settings && patch.settings.audio)) refreshAudioTargets();
    return config;
  });

}

// ---------------- 游戏中心}

// ---------------- 游戏中心（独立窗口，参考主机游戏平台布局） ----------------

let gameWin = null;

function createGameWindow() {
  if (gameWin && !gameWin.isDestroyed()) { gameWin.show(); gameWin.focus(); return; }
  // 每次打开游戏中心同步一次 Steam 时长（Steam 退出游戏后才写盘，这里保证显示最新值）
  try { syncSteamPlaytime(); } catch { /* ignore */ }
  gameWin = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 940,
    minHeight: 640,
    frame: false,
    show: false,
    backgroundColor: '#0a0f1e',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    title: BRAND + ' 游戏中心',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });
  pinZoom(gameWin);
  gameWin.loadFile(path.join(__dirname, 'renderer', 'game.html'));
  // 调试：APGA_ATEST=1 走一遍真实切换并还原（验证 audio.js → 脚本 → 设备）
  if (process.env.APGA_ATEST === '1') {
    setTimeout(async () => {
      try {
        const l = await audio.list();
        const cur = l.devices.find((d) => d.default);
        console.log('[atest] devices=' + l.devices.length + ' current=' + (cur ? cur.name : '?'));
        const spk = l.devices.find((d) => /扬声器 \(Realtek/i.test(d.name));
        if (spk) {
          const r1 = await audio.setById(spk.id);
          console.log('[atest] set→' + JSON.stringify(r1));
          await new Promise((r) => setTimeout(r, 1200));
          if (cur) {
            const r2 = await audio.setById(cur.id);
            console.log('[atest] restore→' + JSON.stringify(r2));
          }
        } else console.log('[atest] 没找到扬声器设备');
        const st = (config.games || []).find((g) => g.steam);
        if (st) {
          const ap = /rungameid\/(\d+)/.exec(st.target);
          const d = ap ? steamGameDir(ap[1]) : null;
          console.log('[atest] steam示例 ' + st.name + ' dir=' + d + ' exes=' + JSON.stringify(d ? gameExeNames(d) : []));
        }
      } catch (e) { console.log('[atest] fail ' + ((e && e.message) || e)); }
    }, 3000);
  }

  // 调试：APGA_GSET=1 打开游戏中心设置面板并回读音频区状态（验证 IPC / 设备枚举 / UI 全链路）
  if (process.env.APGA_GSET === '1') {
    gameWin.webContents.on('did-finish-load', async () => {
      try {
        await new Promise((r) => setTimeout(r, 1600));
        // 可选：APGA_GSIZE=1100x660 先缩窗，验证小窗口下弹窗是否还顶到边
        if (process.env.APGA_GSIZE) {
          const m = /^(\d+)x(\d+)$/.exec(process.env.APGA_GSIZE);
          if (m) { gameWin.setSize(Number(m[1]), Number(m[2])); await new Promise((r) => setTimeout(r, 700)); }
        }
        await gameWin.webContents.executeJavaScript("document.getElementById('gsetBtn').click()");
        await new Promise((r) => setTimeout(r, 3000));
        const info = await gameWin.webContents.executeJavaScript(
          "JSON.stringify({devs:[...document.querySelectorAll('#setAudioIdle option')].map(function(o){return o.textContent})," +
          "rows:document.querySelectorAll('#setAudioGames .agame').length," +
          "on:document.getElementById('setAudioOn').textContent," +
          "note:document.getElementById('setAudioNote').textContent," +
          "curGame:document.getElementById('setAudioGame').value," +
          "checked:document.querySelectorAll('#setAudioGames input:checked').length})"
        );
        console.log('[gset] ' + info);
        if (process.env.APGA_GSHOT) {
          const img = await gameWin.webContents.capturePage();
          require('fs').writeFileSync(process.env.APGA_GSHOT, img.toPNG());
          console.log('[gset] shot saved');
        }
      } catch (e) { console.error('[gset] fail: ' + ((e && e.message) || e)); }
    });
  }

  if (process.env.APGA_DIAG === '1') {
    gameWin.webContents.on('did-finish-load', () => {
      setTimeout(() => {
        const diagJs = "(function(){" +
          "window.__tl=[];window.addEventListener('error',function(e){window.__tl.push('ERR '+e.message+' @ '+e.filename+':'+e.lineno)});" +
          "window.__tl.push('start heroName=' + document.getElementById('heroName').textContent);" +
          "var n=0;var iv=setInterval(function(){n++;" +
          "var el=document.getElementById('heroBg');" +
          "window.__tl.push('t'+n+' cls=['+el.className+'] inlineBg='+el.style.backgroundImage.slice(0,60)+' opacity='+el.style.opacity+" +
          "' csOpacity='+getComputedStyle(el).opacity+' bgSize='+getComputedStyle(el).backgroundSize);" +
          "if(n>=20){clearInterval(iv);" +
          "var mm=el.style.backgroundImage.match(/url..?'?([^')]+)/);" +
          "var p=(mm? new Promise(function(res){var im=new Image();im.onload=function(){res('IMGOK '+im.naturalWidth+'x'+im.naturalHeight)};im.onerror=function(){res('IMGERROR')};im.src=mm[1];setTimeout(function(){res('IMGTIMEOUT')},3000)}):Promise.resolve('no-url'));" +
          "p.then(function(r){window.__tl.push('final '+r);require('fs').writeFileSync(process.env.TEMP+'\\gdiag_timeline.json',JSON.stringify(window.__tl,null,1))});}" +
          "},500);" +
          "})()";
        gameWin.webContents.executeJavaScript(diagJs, true)
          .then(() => console.error('[diag] poll started'))
          .catch(e => require('fs').writeFileSync(process.env.TEMP + '\gdiag_timeline.json', 'EXC ' + e.message));
      }, 1500);
    });
  }
  gameWin.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) console.error('[game renderer]', msg);
  });
  gameWin.once('ready-to-show', () => {
    gameWin.show();
    // 强制刷新 DWM 窗口表面：修复任务栏预览缩略图残留入场中间帧的问题
    setTimeout(() => {
      try {
        if (!gameWin || gameWin.isDestroyed()) return;
        const b = gameWin.getBounds();
        gameWin.setBounds({ ...b, width: b.width + 1 });
        gameWin.setBounds(b);
      } catch { /* ignore */ }
    }, 350);
  });
  gameWin.on('closed', () => {
    gameWin = null;
    // 只剩游戏中心一个窗口：关掉它就退出应用（window-all-closed → app.quit）
  });
}

// 解析 Steam 游戏安装目录：注册表 SteamPath → libraryfolders.vdf → appmanifest_<appid>.acf
function steamRoots() {
  const roots = [];
  // 注册表拿主安装目录（HKCU\Software\Valve\Steam\SteamPath）
  try {
    const koffi = require('koffi');
    const adv = koffi.load('advapi32.dll');
    const RegGetValueW = adv.func('RegGetValueW', 'long', ['intptr', 'str16', 'str16', 'uint32', 'void *', 'void *', 'void *']);
    const buf = koffi.alloc('uint8', 520);
    const sz = koffi.alloc('uint32', 4);
    sz[0] = 520;
    // HKCU=0x80000001, RRF_RT_REG_SZ=2
    if (RegGetValueW(0x80000001n, 'Software\\Valve\\Steam', 'SteamPath', 2, null, buf, sz) === 0) {
      const bytes = koffi.decode(buf, 'uint8', 520);
      let s = '';
      for (let i = 0; i + 1 < bytes.length && bytes[i] !== 0; i += 2) s += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
      if (s) roots.push(s);
    }
  } catch { /* ignore */ }
  // 常见位置兜底
  for (const cand of [
    process.env['ProgramFiles(x86)'] + '\\Steam',
    'C:\\Program Files\\Steam', 'D:\\Steam', 'C:\\Steam', 'E:\\Steam'
  ]) {
    try { if (fs.existsSync(path.join(cand, 'steamapps'))) roots.push(cand); } catch { /* ignore */ }
  }
  return roots;
}

// 从游戏安装目录里收集可监控的 exe 名（跳过安装器 / 运行库），供无 pid 的启动方式兜底。
// 先只往 bin/win64/game/binaries 这类目录钻，再退化成全量扫描——CS2 的主程序在 game/bin/win64 三层下，
// 无脑深搜会撞上 csgo 里上万个小文件，所以用白名单目录 + 条数上限把耗时压在 10ms 内。
function gameExeNames(dir) {
  const SKIP = /^(unins|vcredist|dxsetup|directx|setup|install|crashreport|report|ue4prereq|dotnet|physx|touchup|activation|launcher_?helper)/i;
  const OKDIR = /^(bin|win64|x64|x86|binaries|game|retail|client|build|release|engine)$/i;
  const BADDIR = /^(redist|_commonredist|support|docs?|tools|sdk|steamworks|csgo)$/i;
  const out = [];
  let seen = 0;
  const walk = (d, lv, restricted) => {
    if (seen > 1500) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (++seen > 1500) return;
      const full = path.join(d, e.name);
      if (e.isFile()) {
        if (/\.exe$/i.test(e.name) && !SKIP.test(e.name)) out.push(e.name);
        continue;
      }
      if (e.isDirectory() && lv > 1 && !BADDIR.test(e.name) && (!restricted || OKDIR.test(e.name))) walk(full, lv - 1, true);
    }
  };
  walk(dir, 4, false);
  return [...new Set(out)].slice(0, 16);
}

// 把「设置里勾选自动切换的游戏」翻译成进程监视表。
// 直接按 audio.games 的键解析，不依赖游戏中心那次扫描的缓存（那份列表只在窗口里存在）。
function steamGameName(appid) {
  try {
    for (const root of steamRoots()) {
      const f = path.join(root, 'steamapps', 'appmanifest_' + appid + '.acf');
      if (!fs.existsSync(f)) continue;
      const n = (fs.readFileSync(f, 'utf8').match(/"name"\s+"([^"]*)"/) || [])[1];
      if (n) return n;
    }
  } catch { /* ignore */ }
  return 'Steam ' + appid;
}

function refreshAudioTargets() {
  try {
    const picked = (config.audio && config.audio.games) || {};
    const list = [];
    for (const key of Object.keys(picked)) {
      if (!picked[key]) continue;
      const names = [];
      let label = key;
      const sm = /^steam:(\d+)$/.exec(key);
      if (sm) {
        const dir = steamGameDir(sm[1]);
        if (dir) names.push(...gameExeNames(dir));
        label = steamGameName(sm[1]);
      } else {
        const app = (config.customApps || []).find((a) => a.id === key) || (config.games || []).find((g) => g.id === key);
        if (app) {
          label = app.name || key;
          const t = String(app.target || app.path || '');
          if (/\.exe$/i.test(t)) names.push(path.basename(t.replace(/"/g, '')));
        }
      }
      if (names.length) list.push({ key, label, names: [...new Set(names)] });
      else console.warn('[audio] 拿不到进程名，跳过监视：' + key);
    }
    audio.setTargets(list);
  } catch (e) { console.warn('[audio] 构建监视表失败：' + ((e && e.message) || e)); }
}

function steamGameDir(appid) {
  for (const root of steamRoots()) {
    try {
      const vdf = path.join(root, 'steamapps', 'libraryfolders.vdf');
      const libs = [root];
      if (fs.existsSync(vdf)) {
        const txt = fs.readFileSync(vdf, 'utf8');
        for (const m of txt.matchAll(/"path"\s+"([^"]+)"/g)) libs.push(m[1].split('\\\\').join('\\'));
      }
      for (const lib of libs) {
        const manifest = path.join(lib, 'steamapps', 'appmanifest_' + appid + '.acf');
        if (!fs.existsSync(manifest)) continue;
        const m = /"installdir"\s+"([^"]+)"/.exec(fs.readFileSync(manifest, 'utf8'));
        if (m) {
          const dir = path.join(lib, 'steamapps', 'common', m[1]);
          if (fs.existsSync(dir)) return dir;
        }
      }
    } catch { /* ignore */ }
  }
  return null;
}

// ---------- Steam 游玩时长（读本机 userdata，无需联网 / 无需 API key） ----------
// Steam 把每个游戏的累计时长写在 userdata/<账号>/config/localconfig.vdf：
//   "Software" { "Valve" { "Steam" { "apps" { "730" { "LastPlayed" "..." "Playtime" "32609" } } } } }
// Playtime 单位：分钟；LastPlayed：Unix 秒。
function matchBraceAt(s, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {                      // 跳过字符串字面量（避免其中括号干扰）
      i++;
      while (i < s.length && s[i] !== '"') { if (s[i] === '\\') i++; i++; }
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

// 取出 localconfig.vdf 里所有 "apps" 块中的 appid 子块
// 注意：文件里可能有多个 "apps" 块（Software/valve/steam/apps 存时长，其他只存启动项），全部解析后合并
function extractSteamApps(txt) {
  const out = [];
  const keyRe = /"apps"\s*\{/g;
  let m;
  const seen = new Set();
  while ((m = keyRe.exec(txt))) {
    const open = m.index + m[0].length - 1;
    const end = matchBraceAt(txt, open);
    if (end < 0) continue;
    const block = txt.slice(open + 1, end);
    const idRe = /"(\d+)"\s*\{/g;
    let k;
    while ((k = idRe.exec(block))) {
      const bOpen = k.index + k[0].length - 1;
      const bEnd = matchBraceAt(block, bOpen);
      if (bEnd < 0) break;
      const body = block.slice(bOpen + 1, bEnd);
      const key = k[1] + '|' + bOpen;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([k[1], body]);
      idRe.lastIndex = bEnd;
    }
    keyRe.lastIndex = end;   // 跳过已解析的块，避免重复
  }
  return out;
}

// appid -> { minutes, lastPlayed(ms) }；多个账号时优先最近使用的账号
function steamPlaytimes() {
  const res = {};
  const accounts = [];
  for (const root of steamRoots()) {
    const ud = path.join(root, 'userdata');
    try {
      if (!fs.existsSync(ud)) continue;
      for (const acc of fs.readdirSync(ud)) {
        const p = path.join(ud, acc, 'config', 'localconfig.vdf');
        try { accounts.push({ p, mtime: fs.statSync(p).mtimeMs }); } catch { /* 该账号无配置 */ }
      }
    } catch { /* ignore */ }
  }
  accounts.sort((a, b) => b.mtime - a.mtimeMs);
  for (const { p } of accounts) {
    let txt;
    try { txt = fs.readFileSync(p, 'utf8'); } catch { continue; }
    for (const [appid, body] of extractSteamApps(txt)) {
      if (res[appid]) continue;
      const pm = /"Playtime"\s+"(\d+)"/.exec(body);
      if (!pm) continue;
      const lm = /"LastPlayed"\s+"(\d+)"/.exec(body);
      res[appid] = {
        minutes: Number(pm[1]) || 0,
        lastPlayed: lm ? (Number(lm[1]) || 0) * 1000 : 0
      };
    }
  }
  return res;
}

// 合并进 gameStats：只增不减（不会把已有记录改小），返回变更条数
function syncSteamPlaytime() {
  try {
    const data = steamPlaytimes();
    const ids = Object.keys(data);
    if (!ids.length) return 0;
    // 只同步游戏库里已知的 Steam 游戏，避免往配置里塞无用数据
    const known = new Set((config.customApps || []).map(a => a.id));
    if (!config.gameStats || typeof config.gameStats !== 'object') config.gameStats = {};
    let changed = 0;
    for (const appid of ids) {
      const id = 'steam:' + appid;
      if (!known.has(id) && !known.has('steam:' + appid)) continue;
      const cur = config.gameStats[id] || {};
      const sec = Math.max(0, Math.round((data[appid].minutes || 0) * 60));
      const next = { ...cur };
      let dirty = false;
      if (sec > (cur.playSeconds || 0)) { next.playSeconds = sec; dirty = true; }
      const lp = data[appid].lastPlayed || 0;
      if (lp > (cur.lastRun || 0)) { next.lastRun = lp; dirty = true; }
      if (dirty) { config.gameStats[id] = next; changed++; }
    }
    if (changed) saveConfig();
    if (changed) console.log('[steam] 已同步 ' + changed + ' 个游戏的时长');
    return changed;
  } catch (e) { console.error('syncSteamPlaytime failed:', e); return 0; }
}

function setupGameCenter() {
  ipcMain.handle('open-game-center', () => { createGameWindow(); return true; });
  // 音频输出切换：给设置页用
  ipcMain.handle('audio:info', async () => {
    const l = await audio.list();
    return { ok: l.ok, error: l.error || '', devices: l.devices, state: audio.state() };
  });
  ipcMain.handle('audio:set', async (_e, id) => audio.setById(id));
  ipcMain.handle('game:is-full', () => !!(gameWin && !gameWin.isDestroyed() && gameWin.isFullScreen()));

  ipcMain.on('game-win', (_e, action) => {
    if (!gameWin || gameWin.isDestroyed()) return;
    if (action === 'min') gameWin.minimize();
    else if (action === 'max') gameWin.isMaximized() ? gameWin.unmaximize() : gameWin.maximize();
    else if (action === 'full') gameWin.setFullScreen(!gameWin.isFullScreen());
    else if (action === 'close') gameWin.close();
  });

  // 左上角 logo / Esc：直接退出游戏中心（不再有应用中心可返回）
  ipcMain.on('game:back', () => {
    if (gameWin && !gameWin.isDestroyed()) gameWin.close();
  });

  // 扫描过滤规则（仅用于「扫描文件夹」时的自动识别，绝不用于删除已有条目）
  const GAME_EXCLUDE_RE = /unins|uninstall|卸载|setup|install|redist|vcredist|dxsetup|directx|crash|report|helper|updater|update|eula|readme|createdump|gpu[_-]?detect|bootstrapper|dotnet|vcruntime|msvcp|concrt|openal|physxloader|cef|cefclient|(^|[ _-])browser($|[ _.-])|assistant|UnityCrashHandler|qtinstaller|registry|debug|errorlog|benchmark|crashreport|settings|配置|设置|帮助|license|activation|steam_[a-z]+\.(exe|dll)/i;
  const GAME_SKIP_DIR_RE = /_?commonredist|redist|directx|dotnet|\.net|mono|crashreport|plugins|thirdparty|unity.*support|vcredist/i;
  // 判断一个 exe/lnk 是否像游戏主程序（仅用于扫描新文件夹，阈值 256KB，小体积独立游戏也要能识别）
  const looksLikeGame = (p) => {
    if (GAME_EXCLUDE_RE.test(path.basename(p))) return false;
    if (p.toLowerCase().endsWith('.exe')) {
      try { if (fs.statSync(p).size < 256 * 1024) return false; } catch { return false; }
    }
    return true;
  };

  // 注意：这里【故意不再有任何自动清理】。
  // 用户亲手添加的条目（哪怕 exe 很小、哪怕路径暂时失效）属于用户数据，程序无权自动删除。
  // 历史事故：曾有 cleanCustomApps() 按「exe < 8MB 即视为垃圾」在每次启动时静默删除用户条目，
  // 导致小体积独立游戏（Nomad Drive 0.64MB 等）在更新/重启后被"弄没了"。已彻底移除。

  // 扫描文件夹识别游戏（参考迅雷游戏助手）
  ipcMain.handle('scan-games-folder', async () => {
    const parent = gameWin && !gameWin.isDestroyed() ? gameWin : (win || undefined);
    const r = await dialog.showOpenDialog(parent, {
      title: '选择文件夹，自动识别其中的游戏',
      properties: ['openDirectory']
    });
    if (r.canceled || !r.filePaths.length) return { items: [], dir: '' };
    const dir = r.filePaths[0];
    const found = [];
    const walk = (d, depth) => {
      if (depth > 3) return;
      const dname = d.split(/[\\/]/).pop() || '';
      if (depth > 0 && GAME_SKIP_DIR_RE.test(dname)) return;
      let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p, depth + 1);
        else if (e.isFile() && /\.(exe|lnk)$/i.test(e.name) && looksLikeGame(p)) found.push(p);
      }
    };
    walk(dir, 0);

    const items = [];
    for (const p of found.slice(0, 80)) {
      const base = path.basename(p, path.extname(p));
      const id = 'custom:' + p.toLowerCase();
      let targetPath = p, iconPath = '';
      if (p.toLowerCase().endsWith('.lnk')) {
        try { const s = shell.readShortcutLink(p); targetPath = s.target || p; iconPath = s.icon || ''; } catch { /* keep */ }
      }
      const icon = await iconFor(p, targetPath, iconPath);
      items.push({ id, name: base, icon, target: p, targetPath, iconPath, category: '游戏' });
    }
    return { items, dir };
  });

  // 启动游戏并追踪时长
  ipcMain.handle('launch-game', async (_e, item) => {
    try {
      // Steam 游戏：steam:// 协议唤起（无法追踪 pid，只记录最近运行）
      if (item.target.startsWith('steam://')) {
        // 音频：Steam 协议起不了子进程，只能按安装目录里的 exe 名做退出兜底
        try {
          if (audio.gameWanted(item.id)) {
            const vid = /rungameid\/(\d+)/.exec(item.target);
            const dir = vid ? steamGameDir(vid[1]) : null;
            const names = dir ? gameExeNames(dir) : [];
            if (names.length) { await audio.onGameStart(item.id, item.name); audio.watchByName(names, item.id); }
          }
        } catch { /* 音频失败不影响启动 */ }
        await shell.openExternal(item.target);
        const st = (config.gameStats = config.gameStats || {});
        st[item.id] = { ...(st[item.id] || {}), lastRun: Date.now(), running: false };
        saveConfig();
        send('game:stats', { ...config.gameStats });
        return { ok: true, tracked: false };
      }
      let exe = item.target, args = [], cwd = path.dirname(item.target);
      if (item.target.toLowerCase().endsWith('.lnk')) {
        try {
          const s = shell.readShortcutLink(item.target);
          exe = s.target || exe; args = s.args || ''; cwd = s.cwd || path.dirname(exe);
        } catch { /* fallthrough */ }
      }
      if (exe.toLowerCase().endsWith('.exe')) {
        // 先切音频设备再起进程：避免游戏已经用旧端点初始化音频后再被切走（会爆音/静音）
        try { await audio.onGameStart(item.id, item.name); } catch { /* 音频失败不影响启动 */ }
        const child = spawn(exe, args, { cwd, detached: true, stdio: 'ignore' });
        let errored = false;
        child.on('error', () => { errored = true; untrackGameProcess(item.id); });
        child.unref();
        if (!errored) trackGameProcess(item.id, child.pid);
        return errored ? { ok: false, error: '进程启动失败' } : { ok: true, tracked: true };
      }
      const err = await shell.openPath(item.target);
      if (err) return { ok: false, error: err };
      return { ok: true, tracked: false };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // Steam 游戏导入：读 libraryfolders.vdf + appmanifest + 本地封面缓存
  ipcMain.handle('scan-steam-games', async () => {
    const steamPath = findSteamPath();
    if (!steamPath) return { items: [], error: '未找到 Steam 安装目录' };

    // 收集所有库目录（大小写归一去重）
    const libs = [steamPath];
    const libSeen = new Set([steamPath.toLowerCase()]);
    try {
      const vdf = fs.readFileSync(path.join(steamPath, 'steamapps', 'libraryfolders.vdf'), 'utf8');
      for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) {
        const p = m[1].replace(/\\\\/g, '\\');
        if (!libSeen.has(p.toLowerCase())) { libSeen.add(p.toLowerCase()); libs.push(p); }
      }
    } catch { /* 只有主库 */ }

    const JUNK = /steamworks|redistributab|runtime|proton|dedicated.?server|linux.?runtime|workshop download|steam client|bootstrapper|steam link|remote play| Validates|未完成|下载中/i;
    const items = [];
    // 同一个游戏可能在多个库目录里残留 appmanifest（重复安装/迁移没清干净），
    // 也会出现 appid 不同但同名的条目 → 都只保留一条，避免游戏库里出现两张一模一样
    const seenId = new Set();
    const seenName = new Set();
    for (const lib of libs) {
      const sa = path.join(lib, 'steamapps');
      let manifests = [];
      try { manifests = fs.readdirSync(sa).filter(f => /^appmanifest_\d+\.acf$/i.test(f)); } catch { continue; }

      for (const mf of manifests) {
        let appid = '', name = '', size = 0, lastPlayed = 0;
        try {
          const txt = fs.readFileSync(path.join(sa, mf), 'utf8');
          appid = (txt.match(/"appid"\s+"(\d+)"/) || [])[1] || '';
          name = (txt.match(/"name"\s+"([^"]*)"/) || [])[1] || '';
          size = Number((txt.match(/"SizeOnDisk"\s+"(\d+)"/) || [])[1] || 0);
          lastPlayed = Number((txt.match(/"LastPlayed"\s+"(\d+)"/) || [])[1] || 0);
        } catch { continue; }
        if (!appid || !name || JUNK.test(name)) continue;
        if (size && size < 50 * 1024 * 1024) continue;   // 小于 50MB 的多为运行库
        const nameKey = name.trim().toLowerCase();
        if (seenId.has(appid) || seenName.has(nameKey)) continue;
        seenId.add(appid);
        seenName.add(nameKey);

        // 本地封面缓存：优先中文版本
        const artDir = path.join(steamPath, 'appcache', 'librarycache', appid);
        const flat = path.join(steamPath, 'appcache', 'librarycache');
        const pick = (names, flatNames) => {
          for (const n of names) {
            const p = path.join(artDir, n);
            if (fs.existsSync(p)) return p;
          }
          for (const n of flatNames) {
            const p = path.join(flat, n);
            if (fs.existsSync(p)) return p;
          }
          return null;
        };
        const coverRaw = pick(
          ['header_schinese.jpg', 'header.jpg', 'library_600x900_schinese.jpg', 'library_600x900.jpg'],
          [`${appid}_header.jpg`, `${appid}_library_600x900.jpg`, `${appid}_capsule_616x353.jpg`]
        );
        const heroRaw = pick(
          ['library_hero_schinese.jpg', 'library_hero.jpg', 'library_hero_blur_schinese.jpg'],
          [`${appid}_library_hero.jpg`, `${appid}_hero.jpg`, `${appid}_2560x1024.jpg`]
        );

        items.push({
          id: 'steam:' + appid,
          name,
          icon: null,
          target: 'steam://rungameid/' + appid,
          targetPath: '',
          category: '游戏',
          steam: true,
          lastPlayed: lastPlayed * 1000 || 0,
          cover: coverRaw ? saveGameArt(appid, 'cover', coverRaw) : null,
          hero: heroRaw ? saveGameArt(appid, 'hero', heroRaw) : null
        });
      }
    }
    return { items, dir: steamPath };
  });

  // 导入时碰到「之前被手动移除过」的 Steam 游戏：先问一句要不要再导回来
  ipcMain.handle('ask-restore-removed', async (_e, names) => {
    const list = (Array.isArray(names) ? names : []).filter(Boolean);
    if (!list.length) return false;
    const parent = gameWin && !gameWin.isDestroyed() ? gameWin : (win || undefined);
    const detail = list.slice(0, 10).map(n => '· ' + n).join('\n') +
      (list.length > 10 ? '\n…等共 ' + list.length + ' 款' : '');
    const r = await dialog.showMessageBox(parent, {
      type: 'question',
      buttons: ['一并导入', '跳过'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: '发现之前移除过的游戏',
      message: list.length === 1
        ? '「' + list[0] + '」之前被你从游戏库移除过，这次还要导入吗？'
        : '有 ' + list.length + ' 款游戏之前被你从游戏库移除过，这次还要导入吗？',
      detail
    });
    return r.response === 0;
  });

  // 游戏卡片右键菜单
  ipcMain.handle('game-menu', (_e, item) => {
    const acts = (a, v) => send('game-menu-action', { action: a, value: v, id: item.id });
    const isUrl = /^[a-z][a-z0-9+.-]*:/i.test(item.target || '') && !/^[a-z]:[\\/]/i.test(item.target || '');
    // Steam 游戏：从 libraryfolders.vdf + appmanifest 解析安装目录，让它也有「打开所在文件夹」
    let steamDir = null;
    const sm = /^steam:(\d+)$/.exec(item.id || '');
    if (sm) { try { steamDir = steamGameDir(sm[1]); } catch { steamDir = null; } }
    const menu = Menu.buildFromTemplate([
      { label: '启动游戏', click: () => acts('launch') },
      // steam:// 协议目标用解析到的安装目录；真实路径直接显示
      ...(steamDir
        ? [{ label: '打开所在文件夹', click: () => shell.openPath(steamDir) }]
        : (isUrl ? [] : [{ label: '打开所在文件夹', click: () => shell.showItemInFolder(item.target) }])),
      { type: 'separator' },
      { label: '自定义图片', click: () => acts('adjust-art') },
      // 仅本地游戏支持换启动器（Steam 游戏版本由 Steam 管理）
      ...(String(item.id || '').startsWith('custom:')
        ? [{ label: '更新游戏版本…', click: () => acts('update-version') }]
        : []),
      { type: 'separator' },
      { label: '重命名', click: () => acts('rename') },
      { type: 'separator' },
      { label: '从游戏库移除', click: () => acts('remove') }
    ]);
    menu.popup({ window: gameWin && !gameWin.isDestroyed() ? gameWin : undefined });
  });

  // 更新游戏版本：选新的启动程序，只换 target，id 保持不变
  // （游玩时长 gameStats、封面背景 gameArt、自定义名称 renames 都按 id 存 → 记录自动沿用）
  ipcMain.handle('update-game-target', async (_e, id) => {
    try {
      const parent = gameWin && !gameWin.isDestroyed() ? gameWin : (win || undefined);
      const r = await dialog.showOpenDialog(parent, {
        title: '选择新版本的启动程序',
        buttonLabel: '使用此程序',
        properties: ['openFile'],
        filters: [
          { name: '启动程序', extensions: ['exe', 'bat', 'cmd', 'lnk'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
      if (r.canceled || !r.filePaths.length) return { canceled: true };
      const p = r.filePaths[0];
      const apps = config.customApps || [];
      const idx = apps.findIndex(a => a.id === id);
      if (idx < 0) return { error: '该游戏不在自定义游戏库中' };
      const oldTarget = apps[idx].target || '';
      if (path.resolve(oldTarget) === path.resolve(p)) return { error: '选择的就是当前启动程序' };
      apps[idx] = { ...apps[idx], target: p, targetPath: p };
      saveConfig();
      // 尝试提取新图标（失败则保留原图标）
      let icon = null;
      try {
        const img = await app.getFileIcon(p, { size: 'large' });
        if (img && !img.isEmpty()) icon = img.toDataURL();
      } catch { /* ignore */ }
      if (icon) {
        config.icons = { ...(config.icons || {}), [id]: icon };
        saveConfig();
      }
      return { ok: true, name: path.basename(p, path.extname(p)), target: p, icon };
    } catch (e) {
      return { error: String((e && e.message) || e) };
    }
  });

  // 选择并保存自定义封面 / 背景图（存 userData/game-art，避免 dataURL 撑爆配置）
  // kind: 'cover' | 'hero' | 未传(同时写两份)；背景图支持视频（mp4/webm）
  ipcMain.handle('save-game-art', (_e, id, fileName, u8, kind) => {
    try {
      const ext = path.extname(String(fileName || '')).toLowerCase();
      const imgExts = ['.jpg', '.jpeg', '.png', '.webp', '.bmp'];
      const videoExts = ['.mp4', '.webm'];
      const allowed = (kind === 'hero' || kind === undefined || kind === null)
        ? imgExts.concat(videoExts) : imgExts;
      if (!allowed.includes(ext)) return { error: '不支持的文件格式' };
      if (!u8 || !u8.length) return { error: '空文件' };
      const dir = path.join(app.getPath('userData'), 'game-art');
      fs.mkdirSync(dir, { recursive: true });
      const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(-80);
      const kinds = (kind === 'cover' || kind === 'hero') ? [kind] : ['cover', 'hero'];
      const urls = {};
      for (const k of kinds) {
        const dest = path.join(dir, `custom_${safeId}_${k}${ext}`);
        fs.writeFileSync(dest, Buffer.from(u8));
        // 清掉同类型旧扩展名文件
        for (const f of fs.readdirSync(dir)) {
          if (f.startsWith(`custom_${safeId}_${k}.`) && f !== path.basename(dest)) {
            try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
          }
        }
        urls[k] = 'file:///' + dest.replace(/\\/g, '/');
      }
      return urls;
    } catch (e) {
      return { error: String((e && e.message) || e) };
    }
  });

  ipcMain.handle('pick-game-art', async (_e, id, kind) => {
    const parent = gameWin && !gameWin.isDestroyed() ? gameWin : (win || undefined);
    const r = await dialog.showOpenDialog(parent, {
      title: kind === 'hero' ? '选择背景图（建议宽幅横图）' : '选择封面图（建议横版图，如 460x215 以上）',
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }],
      properties: ['openFile']
    });
    if (r.canceled || !r.filePaths.length) return null;
    try {
      const dir = path.join(app.getPath('userData'), 'game-art');
      fs.mkdirSync(dir, { recursive: true });
      const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(-80);
      const src = r.filePaths[0];
      const dest = path.join(dir, `custom_${safeId}_${kind}${path.extname(src).toLowerCase() || '.jpg'}`);
      fs.copyFileSync(src, dest);
      // 清掉同类型旧扩展名文件
      for (const f of fs.readdirSync(dir)) {
        if (f.startsWith(`custom_${safeId}_${kind}.`) && f !== path.basename(dest)) {
          try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
        }
      }
      return 'file:///' + dest.replace(/\\/g, '/');
    } catch (e) {
      return null;
    }
  });
}

// ---------------- 游戏运行时长追踪 ----------------

const gameProcs = new Map(); // id -> timer

function untrackGameProcess(id) {
  const t = gameProcs.get(id);
  if (t) { clearInterval(t); gameProcs.delete(id); }
  const st = (config.gameStats = config.gameStats || {});
  st[id] = { ...(st[id] || {}), running: false };
  saveConfig();
  send('game:stats', { ...config.gameStats });
}

function findSteamPath() {
  // 先试注册表（应用进程内不受本会话沙箱限制）
  for (const key of ['HKCU\\Software\\Valve\\Steam', 'HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam']) {
    try {
      const out = execSync(`reg query "${key}" /v SteamPath`, { encoding: 'utf8', timeout: 4000 });
      const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/i);
      if (m) { const p = m[1].trim(); if (fs.existsSync(p)) return p; }
    } catch { /* next */ }
  }
  // 兜底：常见安装路径探测
  const common = [
    'C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam',
    'D:\\Steam', 'D:\\steam', 'E:\\Steam', 'F:\\Steam',
    'D:\\SteamLibrary', 'E:\\SteamLibrary'
  ];
  for (const p of common) {
    if (fs.existsSync(path.join(p, 'steamapps'))) return p;
  }
  return null;
}

// 游戏封面图存到 userData/game-art，避免 dataURL 撑爆配置文件
function saveGameArt(appid, kind, srcPath) {
  try {
    const dir = path.join(app.getPath('userData'), 'game-art');
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(srcPath).toLowerCase() || '.jpg';
    const dest = path.join(dir, `${appid}_${kind}${ext}`);
    fs.copyFileSync(srcPath, dest);
    // file:// URL 需要 / 分隔
    return 'file:///' + dest.replace(/\\/g, '/');
  } catch { return null; }
}

function trackGameProcess(id, pid) {
  if (gameProcs.has(id)) return;   // 已在追踪
  const st = (config.gameStats = config.gameStats || {});
  st[id] = { ...(st[id] || {}), lastRun: Date.now(), running: true };
  saveConfig();
  send('game:stats', { ...config.gameStats });

  const timer = setInterval(() => {
    let alive = true;
    try { process.kill(pid, 0); }
    catch (e) { alive = e.code !== 'ESRCH'; }   // ESRCH=不存在，EPERM=存在但无权限
    const s2 = (config.gameStats = config.gameStats || {});
    if (alive) {
      s2[id] = { ...(s2[id] || {}), running: true, playSeconds: (s2[id].playSeconds || 0) + 5 };
    } else {
      clearInterval(timer);
      gameProcs.delete(id);
      s2[id] = { ...(s2[id] || {}), running: false };
      try { audio.onGameEnd(id); } catch { /* ignore */ }
    }
    saveConfig();
    send('game:stats', { ...config.gameStats });
  }, 5000);
  gameProcs.set(id, timer);
}

// ---------------- 生命周期 ----------------

// （单实例锁已在文件最顶部申请：第二进程立即退出并转发唤出）
if (gotLock) app.whenReady().then(() => {
    loadConfig();
    audio.init({ getCfg: () => config, save: saveConfig });
    refreshAudioTargets();
    // 修复：上次运行中退出遗留的 running 标记，启动时全部重置
    const st0 = (config.gameStats = config.gameStats || {});
    let dirty = false;
    for (const k of Object.keys(st0)) {
      if (st0[k].running) { st0[k].running = false; dirty = true; }
    }
    if (dirty) saveConfig();
    // 本应用只剩游戏中心：启动直接开游戏中心窗口
    setupScan();        // 配置读写 / 添加游戏 / 背景亮度采样
    setupGameCenter();
    createGameWindow();
});

app.on('window-all-closed', () => app.quit());

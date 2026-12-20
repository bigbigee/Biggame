/* App Center 游戏中心 —— 单一大界面版 */

let cfg = null;
let raw = [];        // 全部扫描到的应用
let stats = {};      // id -> { lastRun, playSeconds, running }
let games = [];
let sel = 0;
let renameTargetId = null;

const coversEl = document.getElementById('covers');
const heroNameEl = document.getElementById('heroName');
const gstatsEl = document.getElementById('gstats');
const heroBtnsEl = document.getElementById('heroBtns');
const statPlayEl = document.getElementById('statPlay');
const statLastEl = document.getElementById('statLast');
const countAllEl = document.getElementById('countAll');
const totalPlayEl = document.getElementById('totalPlay');
const modalMaskEl = document.getElementById('modalMask');
const renameInputEl = document.getElementById('renameInput');

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

let toastTimer = null;
function toast(msg) {
  let el = document.querySelector('.gtoast');
  if (!el) { el = document.createElement('div'); el.className = 'gtoast'; document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

// ---------- 格式化 ----------

function fmtPlay(sec) {
  const s = Math.floor(sec || 0);
  if (s <= 0) return '0小时';
  if (s < 3600) return '不足1小时';
  return Math.round(s / 3600) + '小时';   // 只要小时，不显示分钟
}

function fmtLast(ts) {
  if (!ts) return '-';
  const diff = Date.now() - ts;
  if (diff < 60e3) return '刚刚';
  if (diff < 3600e3) return Math.floor(diff / 60e3) + '分钟前';
  if (diff < 86400e3) return Math.floor(diff / 3600e3) + '小时前';
  if (diff < 86400e3 * 7) return Math.floor(diff / 86400e3) + '天前';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ---------- 封面底色 ----------

const COVER_GRADS = [
  ['#1d2d5e', '#3f7bff'], ['#2a1d5e', '#7c5cff'], ['#0e3a4a', '#2aa5c9'],
  ['#3a1d3f', '#c952ab'], ['#123a2a', '#2ac98f'], ['#40260f', '#c98a2a'],
  ['#3a1420', '#e05252'], ['#1c2f12', '#7ac34b']
];
function coverGrad(name) {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COVER_GRADS[h % COVER_GRADS.length];
}

// ---------- 数据 ----------

function rebuildGames() {
  const hidden = new Set(cfg.hidden || []);
  const art = cfg.gameArt || {};
  const merged = raw.concat(cfg.customApps || []);
  games = merged
    .map(a => ({
      ...a,
      name: cfg.renames[a.id] || a.name,
      icon: cfg.icons[a.id] || a.icon,
      cat: cfg.assignments[a.id] || a.category || '',
      cover: (art[a.id] && art[a.id].cover) || a.cover || null,
      hero: (art[a.id] && art[a.id].hero) || a.hero || null,
      coverAdj: (art[a.id] && art[a.id].coverAdj) || null,
      heroAdj: (art[a.id] && art[a.id].heroAdj) || null
    }))
    .filter(a => !hidden.has(a.id) && a.cat === '游戏');
  resort();
  if (sel >= games.length) sel = 0;
  render();
  syncArcView();
}

// 把当前游戏列表同步给环形主页（如果已启用）
function syncArcView() {
  if (!window.ArcView) return;
  ArcView.setGames(games);
  ArcView.setStats(stats);
}

// 应用「主页风格」设置：经典 / 环形
function applyHomeLayout() {
  const mode = (cfg && cfg.settings && cfg.settings.homeLayout) === 'arc' ? 'arc' : 'classic';
  const seg = document.getElementById('setLayout');
  if (seg) seg.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('on', b.dataset.v === mode));
  if (!window.ArcView) return;
  if (mode === 'arc') {
    ArcView.setScale((cfg.settings && cfg.settings.arcCardScale) || 1);
    ArcView.setGames(games);
    ArcView.setStats(stats);
    ArcView.show();
  } else {
    ArcView.hide();
  }
}

// ---------- 排序算法：锁定优先 + 未锁定按最近 3 天游玩 ----------

const RECENT_WINDOW = 72 * 3600 * 1000;   // 3 天

// 计算完整显示顺序：
// 1. 锁定的游戏按锁定的顺序号排前
// 2. 未锁定的游戏：最近 3 天内玩过的按最后运行时间倒序排前
//    超过 3 天 / 从未玩过的按最后运行时间倒序，其次累计时长，最后名称
// ---------- 排序规则 ----------
// 优先级：
//   ① 用户手动顺序 gameOrder.list（拖动 / 置顶后保存的完整顺序，谁的顺序就是谁的）
//   ② 没有手动顺序时按自动规则：3 天内玩过的优先 → 最后运行时间倒序 → 时长多在前 → 名称
// 手动顺序里没有的游戏（新导入/新添加）按自动规则排到末尾，不会打乱已排好的顺序。
function autoCompare(a, b) {
  const now = Date.now();
  const A = stats[a.id] || {}, B = stats[b.id] || {};
  const la = A.lastRun || 0, lb = B.lastRun || 0;
  const ra = la > 0 && (now - la) < RECENT_WINDOW;
  const rb = lb > 0 && (now - lb) < RECENT_WINDOW;
  if (ra !== rb) return ra ? -1 : 1;
  if (la !== lb) return lb - la;
  const pa = A.playSeconds || 0, pb = B.playSeconds || 0;
  if (pa !== pb) return pb - pa;
  return String(a.name || '').localeCompare(String(b.name || ''), 'zh');
}

function computeOrderedGames(source) {
  const auto = [...source].sort(autoCompare);
  const list = (cfg.gameOrder && Array.isArray(cfg.gameOrder.list)) ? cfg.gameOrder.list : [];
  if (!list.length) return auto;
  const rank = new Map();
  list.forEach((id, i) => rank.set(id, i));
  const ordered = auto.filter(g => rank.has(g.id)).sort((a, b) => rank.get(a.id) - rank.get(b.id));
  const rest = auto.filter(g => !rank.has(g.id));
  return ordered.concat(rest);
}

function hasManualOrder() {
  return !!(cfg.gameOrder && Array.isArray(cfg.gameOrder.list) && cfg.gameOrder.list.length);
}

function resort() {
  const idx = new Map(computeOrderedGames(games).map((g, i) => [g.id, i]));
  games.sort((a, b) => idx.get(a.id) - idx.get(b.id));
}

function visibleGames() {
  return games;
}

// ---------- 渲染 ----------

const heroBgEl = document.getElementById('heroBg');
const heroInnerEl = document.querySelector('.ghero-inner');

// 封面带（只在数据/筛选/排序变化时整体重建）
function renderCovers() {
  const list = visibleGames();
  if (sel >= list.length) sel = 0;
  coversEl.innerHTML = list.length
    ? list.map((g, i) => {
        const st = stats[g.id] || {};
        const [c1, c2] = coverGrad(g.name);
        // 背景：Steam 封面图 > 放大模糊的应用图标 > 渐变
        let bg;
        if (g.cover) {
          bg = `<div class="cover-bg" style="background-image:url('${g.cover}')${bgStyleInline(g.coverAdj)}"></div>`;
        } else {
          const iconSrc = g.icon || '';
          bg = iconSrc
            ? `<div class="cover-fallback" style="background:linear-gradient(155deg, ${c1}, ${c2})">
                 <img src="${iconSrc}" draggable="false" alt="" />
               </div>`
            : `<div class="cover-fallback" style="background:linear-gradient(155deg, ${c1}, ${c2})">
                 <span class="fallback-letter">${escapeHtml((g.name || '?').slice(0, 1))}</span>
               </div>`;
        }
        // 封面卡只显示游戏名（时长统一在英雄区显示，避免封面信息过挤）
        return `<div class="gcover${i === sel ? ' selected' : ''}" data-i="${i}" title="${escapeHtml(g.name)}">
                  ${bg}
                  <div class="cover-info">
                    <div class="cover-name">${escapeHtml(g.name)}</div>
                  </div>
                </div>`;
      }).join('')
    : `<div class="gcovers-empty">游戏库还是空的 —— 点右上角「导入 Steam / 扫描文件夹 / 添加游戏」添加你的游戏</div>`;
  // 重建后立即应用选中卡片的邻居避让
  applyHoverPush();
}

// 只更新数字类文本（时长实时刷新用，不重建 DOM 不闪烁）
function updateCounts() {
  countAllEl.textContent = games.length;
  if (totalPlayEl) totalPlayEl.textContent = fmtPlay(games.reduce((s, g) => s + ((stats[g.id] || {}).playSeconds || 0), 0));
}

// 英雄区：切游戏时淡出换图再淡入 + 文字弹性入场动画
let heroBgToken = 0;

// ---------- 背景自适应配色 ----------
// 亮底（用户上传白色/浅色背景）→ 顶栏控件与英雄区文字自动转深色，避免白底白字看不见。
// 采样在渲染层做：本地 file:// 的图片/视频画进 canvas 不会被判成跨源污染，图片和视频背景都能取到真实亮度；
// 远程图（Steam CDN 无 CORS）会抛 SecurityError，此时退回主进程 nativeImage/net 采样。
let toneToken = 0;
let toneTimer = null;
let lastRaw = null;      // 最近一次原始测量值（背景亮度滑块变化时不用重新采样）
const toneNow = { left: 'dark', right: 'dark', hero: 'dark' };

function applyTone(t) {
  lastRaw = t;
  const op = gameBgOpacity();
  // 背景层半透明，实际观感 ≈ 图片亮度 × 不透明度 + 深色底
  const lum = (v) => v * op + 0.06 * (1 - op);
  // 带迟滞：亮→暗要低于 0.44 才切、暗→亮要高于 0.62 才切，避免视频里云飘过就闪一下
  const pick = (v, cur) => (lum(v) > (cur === 'light' ? 0.44 : 0.62) ? 'light' : 'dark');
  const next = {
    left: pick(t.left, toneNow.left),
    right: pick(t.right, toneNow.right),
    hero: pick(t.hero, toneNow.hero),
  };
  const changed = next.left !== toneNow.left || next.right !== toneNow.right || next.hero !== toneNow.hero;
  Object.assign(toneNow, next);
  if (changed) {
    document.body.dataset.toneLeft = next.left;
    document.body.dataset.toneRight = next.right;
    document.body.dataset.toneHero = next.hero;
  }
}

// 把 drawable（图片/视频当前帧）缩到 160px 宽后分区求平均亮度
function measureTone(src, w, h) {
  const W = 160;
  const H = Math.max(1, Math.round(W * h / w));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  const lumOf = (x0, x1, y0, y1) => {
    let sum = 0, n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * W + x) * 4;
        sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i];
        n++;
      }
    }
    return n ? sum / n / 255 : 0;
  };
  const band = Math.max(2, Math.round(H * 0.14));
  return {
    left: lumOf(0, Math.round(W * 0.46), 0, band),
    right: lumOf(Math.round(W * 0.74), W, 0, band),
    hero: lumOf(0, Math.round(W * 0.58), Math.round(H * 0.24), Math.round(H * 0.64)),
  };
}

function toneFromMain(src) {
  if (!window.appcenter || !window.appcenter.bgTone) return;
  const token = toneToken;
  Promise.resolve(window.appcenter.bgTone(src))
    .then((t) => { if (token === toneToken && t) applyTone(t); })
    .catch(() => {});
}

function stopToneWatch() {
  if (toneTimer) { clearInterval(toneTimer); toneTimer = null; }
  toneNow.left = toneNow.right = toneNow.hero = 'dark';
  document.body.dataset.toneLeft = 'dark';
  document.body.dataset.toneRight = 'dark';
  document.body.dataset.toneHero = 'dark';
}

function syncTone(src) {
  const token = ++toneToken;
  stopToneWatch();
  if (!src) return;

  const vidEl = document.getElementById('heroVid');
  const useVideo = isVideoUrl(src) && gameVideoBgOn();

  if (useVideo) {
    // 视频背景：跟着播放进度低频采样（1.4s 一次），画面整体变亮/变暗时控件跟着换色
    const grab = () => {
      if (token !== toneToken || !vidEl || !vidEl.videoWidth) return;
      try { applyTone(measureTone(vidEl, vidEl.videoWidth, vidEl.videoHeight)); } catch { /* 跨源则放弃 */ }
    };
    vidEl.addEventListener('loadeddata', grab, { once: true });
    grab();
    toneTimer = setInterval(grab, 1400);
    return;
  }

  const im = new Image();
  im.onload = () => {
    if (token !== toneToken) return;
    try { applyTone(measureTone(im, im.naturalWidth, im.naturalHeight)); }
    catch { toneFromMain(src); }
  };
  im.onerror = () => { if (token === toneToken) toneFromMain(src); };
  im.src = src;
}

function renderHero(animate) {
  const list = visibleGames();
  if (sel >= list.length) sel = 0;
  const g = list[sel];
  const token = ++heroBgToken;

  // 先淡出当前背景
  // 注意：两个背景层的透明度是 inline 设置的，inline 会压过 CSS 的 opacity:0，
  // 切游戏时必须一起清掉，否则「给某个游戏设了视频 → 换别的游戏背景不变」。
  heroBgEl.classList.remove('show', 'blurred');
  heroBgEl.style.opacity = '';
  const vid0 = document.getElementById('heroVid');
  if (vid0) { vid0.classList.remove('show'); vid0.style.opacity = ''; }

  if (g) {
    const st = stats[g.id] || {};
    heroNameEl.textContent = g.name;
    gstatsEl.hidden = false;
    heroBtnsEl.hidden = false;
    statPlayEl.textContent = fmtPlay(st.playSeconds);
    statLastEl.textContent = fmtLast(st.lastRun || g.lastPlayed);
    // 稍等淡出完成再换图淡入
    setTimeout(() => {
      if (token !== heroBgToken) return;
      const heroVidEl = document.getElementById('heroVid');
      const useVideo = isVideoUrl(g.hero) && gameVideoBgOn();
      if (useVideo) {
        // 视频背景：铺满全窗循环播放
        heroBgEl.classList.remove('show', 'blurred');
        applyRectTo(heroBgEl, null, heroAspect());
        if (heroVidEl.getAttribute('src') !== g.hero) heroVidEl.src = g.hero;
        heroVidEl.classList.add('show');
        heroVidEl.style.opacity = gameBgOpacity();
        heroVidEl.play && heroVidEl.play().catch(() => {});
        syncTone(g.hero);        // 视频背景：按播放画面实时采样亮度
      } else {
        // 换成非视频背景：彻底停掉视频，避免它留在最上面挡住新背景
        if (heroVidEl) {
          heroVidEl.classList.remove('show');
          heroVidEl.style.opacity = '';
          heroVidEl.pause();
          heroVidEl.removeAttribute('src');
          try { heroVidEl.load(); } catch { /* ignore */ }
        }
        applyRectTo(heroBgEl, g.heroAdj, heroAspect());
        if (g.hero && !isVideoUrl(g.hero)) {
          heroBgEl.style.backgroundImage = `url('${g.hero}')`;
          heroBgEl.classList.add('show');
          syncTone(g.hero);
        } else if (g.cover) {
          heroBgEl.style.backgroundImage = `url('${g.cover}')`;
          heroBgEl.classList.add('show', 'blurred');
          syncTone(g.cover);
        } else if (g.icon) {
          heroBgEl.style.backgroundImage = `url('${g.icon}')`;
          heroBgEl.classList.add('show', 'blurred');
          syncTone(g.icon);
        } else {
          syncTone(null);
        }
        heroBgEl.style.opacity = gameBgOpacity();
      }
    }, 180);
  } else {
    heroNameEl.textContent = '游戏中心';
    gstatsEl.hidden = true;
    heroBtnsEl.hidden = true;
    heroBgEl.style.backgroundImage = '';
    syncTone(null);
  }
  if (animate) {
    heroInnerEl.classList.remove('hero-anim');
    void heroInnerEl.offsetWidth;   // 强制重排以重播动画
    heroInnerEl.classList.add('hero-anim');
  }
}

// 全量渲染（数据/筛选/排序/配置变化时）
function render() {
  updateCounts();
  renderCovers();
  renderHero(false);
}

// 选中游戏：只切选中态 + 英雄区动画过渡，不重建 DOM（无闪烁）
function selectCover(i) {
  if (i !== sel) {
    sel = i;
    coversEl.querySelectorAll('.gcover').forEach(c => {
      c.classList.toggle('selected', Number(c.dataset.i) === sel);
    });
    renderHero(true);
    applyHoverPush();   // 新选中的卡片放大，邻居重新避让
  }
  const el = coversEl.querySelector(`.gcover[data-i="${i}"]`);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
}

// 时长实时刷新：只更新文本和卡片 meta，不重排不闪烁
function refreshStatsUi() {
  updateCounts();
  const list = visibleGames();
  const g = list[sel];
  if (g) statPlayEl.textContent = fmtPlay((stats[g.id] || {}).playSeconds);
  list.forEach((gg, i) => {
    const el = coversEl.querySelector(`.gcover[data-i="${i}"] .cover-meta`);
    if (el) el.textContent = (stats[gg.id] || {}).playSeconds ? fmtPlay(stats[gg.id].playSeconds) : '';
  });
}

// ---------- 启动 ----------

async function doLaunch(g) {
  // 上锁：这一下按键不要因为窗口后面的焦点变化再触发一次启动
  if (window.__gpLock) window.__gpLock(1600);
  const res = await window.appcenter.launchGame(g);
  if (res && res.ok === false) toast('启动失败：' + (res.error || '未知错误'));
  else toast('正在启动 ' + g.name + ' ...');
}

// ---------- 事件 ----------

coversEl.addEventListener('click', (e) => {
  const c = e.target.closest('.gcover');
  if (c) selectCover(Number(c.dataset.i));
});

// 封面右键菜单
coversEl.addEventListener('contextmenu', (e) => {
  const c = e.target.closest('.gcover');
  if (!c) return;
  e.preventDefault();
  const g = visibleGames()[Number(c.dataset.i)];
  if (g) window.appcenter.gameMenu(g);
});

document.getElementById('launchBtn').addEventListener('click', () => {
  const g = visibleGames()[sel];
  if (g) doLaunch(g);
});

// ··· 更多菜单
document.getElementById('moreBtn').addEventListener('click', () => {
  const g = visibleGames()[sel];
  if (g) window.appcenter.gameMenu(g);
});

// 主进程菜单动作
window.appcenter.onGameMenuAction(async ({ action, id }) => {
  const list = visibleGames();
  const g = list.find(x => x.id === id);
  if (!g) return;
  if (action === 'launch') doLaunch(g);
  else if (action === 'rename') openRename(g);
  else if (action === 'remove') removeGame(g);
  else if (action === 'set-cover' || action === 'set-hero') {
    const kind = action === 'set-cover' ? 'cover' : 'hero';
    const url = await window.appcenter.pickGameArt(g.id, kind);
    if (!url) return;
    const ga = { ...(cfg.gameArt || {}) };
    ga[g.id] = { ...(ga[g.id] || {}), [kind]: url };
    await window.appcenter.setConfig({ gameArt: ga });
    cfg = await window.appcenter.getConfig();
    rebuildGames();
    toast(kind === 'cover' ? '封面已更新' : '背景图已更新');
  }
  else if (action === 'clear-art') {
    if (!cfg.gameArt || !cfg.gameArt[g.id]) return toast('该游戏没有自定义封面/背景');
    const ga = { ...cfg.gameArt };
    delete ga[g.id];
    await window.appcenter.setConfig({ gameArt: ga });
    cfg = await window.appcenter.getConfig();
    rebuildGames();
    toast('已恢复默认封面/背景');
  }
  if (action === 'adjust-art') {
    openArtAdjust(g);
  }
  else if (action === 'update-version') {
    updateGameTarget(g);
  }
});

// 更新游戏版本：换新的启动程序，id 不变 → 游玩时长 / 封面背景 / 自定义名称全部沿用
async function updateGameTarget(g) {
  const r = await window.appcenter.updateGameTarget(g.id);
  if (!r || r.canceled) return;
  if (r.error) return toast('更新失败：' + r.error);
  cfg = await window.appcenter.getConfig();
  rebuildGames();
  toast('已切换到新版本：' + r.name + '（游玩时长与封面已保留）');
}

function openRename(g) {
  renameTargetId = g.id;
  renameInputEl.value = g.name;
  modalMaskEl.classList.add('show');
  setTimeout(() => { renameInputEl.focus(); renameInputEl.select(); }, 60);
}

function closeRename() {
  modalMaskEl.classList.remove('show');
  renameTargetId = null;
}

async function applyRename() {
  const name = renameInputEl.value.trim();
  if (renameTargetId && name) {
    await window.appcenter.setConfig({ renames: { ...cfg.renames, [renameTargetId]: name } });
    cfg = await window.appcenter.getConfig();
    rebuildGames();
    toast('已重命名');
  }
  closeRename();
}

document.getElementById('renameOk').addEventListener('click', applyRename);
document.getElementById('renameCancel').addEventListener('click', closeRename);
renameInputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') applyRename();
  if (e.key === 'Escape') closeRename();
});
modalMaskEl.addEventListener('click', (e) => { if (e.target === modalMaskEl) closeRename(); });

// ---------- 调整图片（封面 + 背景图合并，方框可移动/缩放） ----------

const artMaskEl = document.getElementById('artMask');
const artModalEl = document.getElementById('artModal');
const stages = {
  cover: {
    stage: document.getElementById('cropStageCover'),
    img: document.getElementById('cropImgCover'),
    box: document.getElementById('cropBoxCover'),
    none: document.getElementById('noneCover')
  },
  hero: {
    stage: document.getElementById('cropStageHero'),
    img: document.getElementById('cropImgHero'),
    box: document.getElementById('cropBoxHero'),
    none: document.getElementById('noneHero')
  }
};
let artGameId = null;
const rects = { cover: null, hero: null };   // { x, y, w, h, ar } 归一化框选区域
let artDrag = null;      // 方框交互状态
let modalDrag = null;    // 弹窗拖动状态

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const COVER_CARD_ASPECT = 132 / 176;   // 3:4 竖版卡片（与推荐封面 600×800 一致）
const heroAspect = () => window.innerWidth / window.innerHeight;

function imgAspectOf(kind) {
  const im = stages[kind].img;
  return (im.naturalWidth && im.naturalHeight) ? im.naturalWidth / im.naturalHeight : 16 / 9;
}

// 没有保存过框选时的初始方框：图片比例与容器一致时完整显示，否则按容器比例取最大居中区域
function defaultRect(kind) {
  const imgA = imgAspectOf(kind);
  const contA = kind === 'cover' ? COVER_CARD_ASPECT : heroAspect();
  const k = imgA / contA;
  if (Math.abs(k - 1) < 0.02) return { x: 0, y: 0, w: 1, h: 1, ar: imgA };  // 比例匹配 → 完整显示
  let w = 0.96, h = w * k;
  if (h > 0.96) { h = 0.96; w = h / k; }
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h, ar: imgA };
}

// 框选区域 -> CSS background-size / background-position（稳定映射）
// 框选的区域永远原样显示（cover 缩放、不变形、不随窗口比例重锁）
function rectToBg(adj, containerAspect) {
  const clampP = (v) => Math.min(100, Math.max(0, v));
  const { x, y, w, h } = adj;
  const k = adj.ar ? adj.ar / containerAspect : 1;   // 图片宽高比(相对容器)
  const X = Math.max(100 / w, (100 * k) / h);
  let px = 0, py = 0;
  if (X > 100.001) {
    px = clampP((100 * x * X) / (X - 100));
    py = clampP((100 * y * X) / (X - 100 * k));
  }
  return { size: X.toFixed(3) + '% auto', pos: px.toFixed(3) + '% ' + py.toFixed(3) + '%' };
}

// 把框选区域应用到元素的 background-size / position（不变形、不漂移）
function applyRectTo(el, adj, containerAspect) {
  if (!adj || adj.w == null || adj.w >= 0.999) {
    el.style.backgroundSize = '';
    el.style.backgroundPosition = '';
    el.style.setProperty('--z', 1);
    return;
  }
  const { size, pos } = rectToBg(adj, containerAspect);
  el.style.backgroundSize = size;
  el.style.backgroundPosition = pos;
  el.style.setProperty('--z', 1);
}

function bgStyleInline(adj) {
  if (!adj || adj.w == null || adj.w >= 0.999) return '';
  const { size, pos } = rectToBg(adj, COVER_CARD_ASPECT);
  return `;background-size:${size};background-position:${pos}`;
}

function setBoxUi(kind) {
  const st = stages[kind];
  const rect = rects[kind];
  if (!rect || rect.w == null || st.stage.classList.contains('disabled')) {
    st.box.hidden = true;
    return;
  }
  st.box.hidden = false;
  st.box.style.left = rect.x * 100 + '%';
  st.box.style.top = rect.y * 100 + '%';
  st.box.style.width = rect.w * 100 + '%';
  st.box.style.height = rect.h * 100 + '%';
}

// 拖动方框时实时预览实际显示效果
function artPreview() {
  applyRectTo(document.getElementById('heroBg'), rects.hero, heroAspect());
  const el = coversEl.querySelector(`.gcover[data-i="${sel}"] .cover-bg`);
  if (el) applyRectTo(el, rects.cover, COVER_CARD_ASPECT);
}

const isVideoUrl = (u) => !!u && /\.(mp4|webm)(\?|$)/i.test(u);

// 弹窗里的背景预览：图片走 <img>，视频走 <video> 直接播（之前视频只有一行占位文字，看不到画面）
function syncHeroPreview(url, isVideo) {
  const wrap = document.getElementById('videoHero');
  const vid = document.getElementById('videoHeroEl');
  if (!wrap || !vid) return;
  wrap.hidden = !isVideo;
  if (isVideo && url) {
    if (vid.getAttribute('src') !== url) vid.src = url;
    vid.play && vid.play().catch(() => {});
  } else {
    vid.pause();
    vid.removeAttribute('src');
    try { vid.load(); } catch { /* ignore */ }
  }
}

function openArtAdjust(g) {
  const hasCover = !!g.cover;
  const heroIsVideo = isVideoUrl(g.hero);
  const hasHero = !!(g.hero || g.cover || g.icon);
  artGameId = g.id;
  rects.cover = (hasCover && g.coverAdj && g.coverAdj.w != null) ? { ...g.coverAdj } : null;
  rects.hero = (!heroIsVideo && hasHero && g.heroAdj && g.heroAdj.w != null) ? { ...g.heroAdj } : null;
  stages.cover.stage.classList.toggle('disabled', !hasCover);
  stages.cover.none.hidden = hasCover;
  stages.cover.none.textContent = hasCover ? '' : '未设置封面图\n点击下方「上传」添加';
  if (hasCover) stages.cover.img.src = g.cover;
  stages.hero.stage.classList.toggle('disabled', !hasHero || heroIsVideo);
  stages.hero.none.hidden = hasHero;
  stages.hero.none.textContent = '未设置背景图\n点击下方「上传」添加（支持视频）';
  document.getElementById('videoHero').hidden = !heroIsVideo;
  stages.hero.stage.classList.toggle('video-mode', heroIsVideo);
  syncHeroPreview(g.hero, heroIsVideo);
  if (hasHero && !heroIsVideo) stages.hero.img.src = g.hero || g.cover || g.icon;
  else if (heroIsVideo) stages.hero.img.removeAttribute('src');   // 别让上一个游戏的大图残留在视频下面
  // 重置弹窗位置（居中）
  artModalEl.style.left = '';
  artModalEl.style.top = '';
  artModalEl.style.position = '';
  artModalEl.style.margin = '';
  artModalEl.style.transform = '';
  // 图片加载完成后：没有保存过框选的生成初始方框（比例按容器锁定）
  const pending = ['cover', 'hero'].filter(k => !stages[k].stage.classList.contains('disabled'));
  Promise.all(pending.map(k => new Promise(res => {
    const im = stages[k].img;
    if (im.complete && im.naturalWidth) return res();
    im.onload = res;
    im.onerror = res;
  }))).then(() => {
    for (const k of pending) {
      if (!rects[k]) rects[k] = defaultRect(k);
      setBoxUi(k);
    }
    artPreview();
  });
  artMaskEl.classList.add('show');
}

function closeArtAdjust(restore) {
  artMaskEl.classList.remove('show');
  syncHeroPreview(null, false);   // 关弹窗就停掉预览视频，别在后台继续解码
  if (restore) render();   // 放弃预览，恢复原状态
  artGameId = null;
  artDrag = null;
}

// 方框交互：拖动移动 / 四角手柄缩放（比例锁定）
function attachCrop(kind) {
  stages[kind].stage.addEventListener('mousedown', (e) => {
    if (stages[kind].stage.classList.contains('disabled') || !rects[kind]) return;
    e.preventDefault();
    e.stopPropagation();
    const r = stages[kind].stage.getBoundingClientRect();
    const cx = clamp01((e.clientX - r.left) / r.width);
    const cy = clamp01((e.clientY - r.top) / r.height);
    const handle = ['h-tl', 'h-tr', 'h-bl', 'h-br'].find(c => e.target.classList && e.target.classList.contains(c));
    if (handle) {
      const rect = rects[kind];
      const anchors = {
        'h-tl': [rect.x + rect.w, rect.y + rect.h],
        'h-tr': [rect.x, rect.y + rect.h],
        'h-bl': [rect.x + rect.w, rect.y],
        'h-br': [rect.x, rect.y]
      };
      artDrag = { kind, mode: 'resize', ax: anchors[handle][0], ay: anchors[handle][1] };
    } else {
      artDrag = { kind, mode: 'move', offX: cx - rects[kind].x, offY: cy - rects[kind].y };
    }
  });
}
['cover', 'hero'].forEach(attachCrop);

window.addEventListener('mousemove', (e) => {
  // 弹窗标题栏拖动
  if (modalDrag) {
    artModalEl.style.position = 'fixed';
    artModalEl.style.margin = '0';
    artModalEl.style.transform = 'none';
    artModalEl.style.left = Math.max(0, Math.min(window.innerWidth - 220, modalDrag.left + (e.clientX - modalDrag.mx))) + 'px';
    artModalEl.style.top = Math.max(0, Math.min(window.innerHeight - 100, modalDrag.top + (e.clientY - modalDrag.my))) + 'px';
    return;
  }
  if (!artDrag || !artGameId) return;
  const kind = artDrag.kind;
  const st = stages[kind];
  const r = st.stage.getBoundingClientRect();
  const cx = clamp01((e.clientX - r.left) / r.width);
  const cy = clamp01((e.clientY - r.top) / r.height);
  const imgA = imgAspectOf(kind);
  const contA = kind === 'cover' ? COVER_CARD_ASPECT : heroAspect();
  const k = imgA / contA;
  if (artDrag.mode === 'move') {
    const rect = rects[kind];
    rects[kind] = {
      ...rect,
      x: Math.min(Math.max(cx - artDrag.offX, 0), 1 - rect.w),
      y: Math.min(Math.max(cy - artDrag.offY, 0), 1 - rect.h)
    };
  } else {
    // 从锚点角向光标方向扩展，横纵比锁定
    let w = Math.max(Math.abs(cx - artDrag.ax), 0.05);
    let h = Math.max(Math.abs(cy - artDrag.ay), 0.05);
    if (w * k >= h) { h = w * k; } else { w = h / k; }
    if (h > 1) { h = 1; w = h / k; }
    if (w > 1) { w = 1; h = w * k; }
    const x = Math.min(Math.max(cx >= artDrag.ax ? artDrag.ax : artDrag.ax - w, 0), 1 - w);
    const y = Math.min(Math.max(cy >= artDrag.ay ? artDrag.ay : artDrag.ay - h, 0), 1 - h);
    rects[kind] = { x, y, w, h, ar: imgA };
  }
  setBoxUi(kind);
  artPreview();
});

window.addEventListener('mouseup', () => { artDrag = null; modalDrag = null; });

// 标题栏拖动整个弹窗
document.getElementById('artDrag').addEventListener('mousedown', (e) => {
  if (e.target.closest('button')) return;
  const r = artModalEl.getBoundingClientRect();
  modalDrag = { mx: e.clientX, my: e.clientY, left: r.left, top: r.top };
  e.preventDefault();
});

document.getElementById('artOk').addEventListener('click', async () => {
  if (!artGameId) return closeArtAdjust(false);
  const ga = { ...(cfg.gameArt || {}) };
  const entry = ga[artGameId] = { ...(ga[artGameId] || {}) };
  for (const [kind, key] of [['cover', 'coverAdj'], ['hero', 'heroAdj']]) {
    const rect = rects[kind];
    const full = !rect || (rect.w >= 0.999 && rect.h >= 0.999);
    if (full || stages[kind].stage.classList.contains('disabled')) delete entry[key];
    else entry[key] = { ...rect };
  }
  await window.appcenter.setConfig({ gameArt: ga });
  cfg = await window.appcenter.getConfig();
  rebuildGames();
  closeArtAdjust(false);
  toast('显示范围已保存');
});

document.getElementById('artCancel').addEventListener('click', () => closeArtAdjust(true));
document.getElementById('artReset').addEventListener('click', () => {
  for (const k of ['cover', 'hero']) {
    if (!stages[k].stage.classList.contains('disabled')) {
      rects[k] = (stages[k].img.complete && stages[k].img.naturalWidth) ? defaultRect(k) : null;
      setBoxUi(k);
    }
  }
  artPreview();
});
artMaskEl.addEventListener('click', (e) => { if (e.target === artMaskEl) closeArtAdjust(true); });

// ---------- 弹窗内上传：封面（图片）/ 背景图（图片或视频） ----------
function pickGameArtFile(inputEl, kind, g) {
  const f = inputEl.files && inputEl.files[0];
  inputEl.value = '';
  if (!f || !artGameId) return;
  const textEl = document.getElementById(kind === 'cover' ? 'upCoverText' : 'upHeroText');
  const orig = textEl.textContent;
  textEl.textContent = '保存中…';
  (async () => {
    try {
      const buf = new Uint8Array(await f.arrayBuffer());
      const res = await window.appcenter.saveGameArt(artGameId, f.name, buf, kind);
      if (!res || res.error) { textEl.textContent = orig; return toast('保存失败：' + ((res && res.error) || '未知错误')); }
      // 文件名不变会导致渲染层缓存旧图 → URL 加时间戳破坏缓存
      const bust = '?v=' + Date.now();
      if (res.cover) res.cover += bust;
      if (res.hero) res.hero += bust;
      const list = visibleGames();
      const gg = list.find(x => x.id === artGameId) || g;
      // 立即持久化到配置：上传即生效，不依赖弹窗的「保存」按钮（那只保存裁剪范围）
      const ga = { ...(cfg.gameArt || {}) };
      ga[artGameId] = { ...(ga[artGameId] || {}), [kind]: kind === 'cover' ? res.cover : res.hero };
      await window.appcenter.setConfig({ gameArt: ga });
      cfg = await window.appcenter.getConfig();
      if (kind === 'cover') {
        gg.cover = res.cover;
        stages.cover.img.src = res.cover;
        stages.cover.stage.classList.remove('disabled');
        stages.cover.none.hidden = true;
        rects.cover = null;
        await new Promise(r2 => { if (stages.cover.img.complete && stages.cover.img.naturalWidth) return r2(); stages.cover.img.onload = r2; });
        rects.cover = defaultRect('cover');
        setBoxUi('cover');
      } else {
        gg.hero = res.hero;
        if (isVideoUrl(res.hero)) {
          stages.hero.stage.classList.add('disabled', 'video-mode');
          document.getElementById('videoHero').hidden = false;
          syncHeroPreview(res.hero, true);
          stages.hero.img.removeAttribute('src');
          rects.hero = null;
        } else {
          stages.hero.stage.classList.remove('disabled', 'video-mode');
          document.getElementById('videoHero').hidden = true;
          syncHeroPreview(null, false);
          stages.hero.img.src = res.hero;
          stages.hero.none.hidden = true;
          rects.hero = null;
          await new Promise(r2 => { if (stages.hero.img.complete && stages.hero.img.naturalWidth) return r2(); stages.hero.img.onload = r2; });
          rects.hero = defaultRect('hero');
          setBoxUi('hero');
        }
      }
      artPreview();
      textEl.textContent = '已保存，可重新上传覆盖';
      toast(kind === 'cover' ? '封面已更新' : '背景图已更新');
    } catch (e) {
      textEl.textContent = orig;
      toast('保存失败：' + (e && e.message));
    }
  })();
}
document.getElementById('upCoverFile').addEventListener('change', function () {
  const g = visibleGames().find(x => x.id === artGameId);
  if (g) pickGameArtFile(this, 'cover', g);
});
document.getElementById('upHeroFile').addEventListener('change', function () {
  const g = visibleGames().find(x => x.id === artGameId);
  if (g) pickGameArtFile(this, 'hero', g);
});

// ---------- 游戏中心设置（背景亮度 / 视频背景开关） ----------
const setMaskEl = document.getElementById('setMask');
const setOpacityEl = document.getElementById('setOpacity');
const setOpacityValEl = document.getElementById('setOpacityVal');
const setVideoEl = document.getElementById('setVideo');

function gameBgOpacity() {
  const v = Number(cfg.settings && cfg.settings.gameBgOpacity);
  return (v > 0.05 && v <= 1) ? v : 0.62;
}
function gameVideoBgOn() { return !(cfg.settings && cfg.settings.gameVideoBg === false); }

function applyBgVisual() {
  const op = gameBgOpacity();
  const bg = document.getElementById('heroBg');
  const vid = document.getElementById('heroVid');
  if (bg.classList.contains('show')) bg.style.opacity = op;
  if (vid.classList.contains('show')) vid.style.opacity = op;
  setOpacityEl.value = op;
  setOpacityValEl.textContent = Math.round(op * 100) + '%';
  setVideoEl.textContent = gameVideoBgOn() ? '开启' : '关闭';
  setVideoEl.classList.toggle('on', gameVideoBgOn());
  // 亮度滑块变了，背景实际明暗也跟着变：用上次的测量值重算配色，不必重新采样
  if (lastRaw) applyTone(lastRaw);
}

document.getElementById('gsetBtn').addEventListener('click', () => {
  applyBgVisual();
  applyHomeLayout();
  syncCardScaleUi();
  loadAudioUi();
  setMaskEl.classList.add('show');
});

/* ---------- 音频输出自动切换 ---------- */
let audioDevs = [];
function audioCfgLocal() {
  const d = { on: false, idleId: '', idleName: '', gameId: '', gameName: '', games: {}, gameDev: {}, pegasus: true, restoreDelayMs: 0 };
  cfg.audio = Object.assign(d, cfg.audio || {});
  cfg.audio.games = cfg.audio.games || {};
  cfg.audio.gameDev = cfg.audio.gameDev || {};
  return cfg.audio;
}
async function saveAudio(patch) {
  const a = Object.assign(audioCfgLocal(), patch || {});
  await window.appcenter.setConfig({ audio: a });
  cfg = await window.appcenter.getConfig();
}
function devName(id) {
  const d = audioDevs.find((x) => x.id === id);
  return d ? d.name : '';
}
async function loadAudioUi() {
  const onEl = document.getElementById('setAudioOn');
  const idleEl = document.getElementById('setAudioIdle');
  const gameEl = document.getElementById('setAudioGame');
    const dlyEl = document.getElementById('setAudioDelay');
  const listEl = document.getElementById('setAudioGames');
  const cntEl = document.getElementById('setAudioCount');
  const noteEl = document.getElementById('setAudioNote');
  if (!onEl) return;
  const A = audioCfgLocal();

  const info = await window.appcenter.audioInfo().catch(() => null);
  audioDevs = (info && info.devices) || [];
  noteEl.textContent = info && info.ok ? '' : ('读不到音频设备' + (info && info.error ? '：' + info.error : ''));

  const fillSel = (sel, cur) => {
    sel.innerHTML = '';
    if (!audioDevs.length) { const o = document.createElement('option'); o.textContent = '未读到设备'; sel.appendChild(o); return; }
    audioDevs.forEach((d) => {
      const o = document.createElement('option');
      o.value = d.id;
      o.textContent = d.name + (d.default ? '（当前）' : '');
      sel.appendChild(o);
    });
    if (cur && audioDevs.some((d) => d.id === cur)) sel.value = cur;
    else {
      const i = audioDevs.findIndex((d) => d.default);
      sel.selectedIndex = i >= 0 ? i : 0;
    }
  };
  // 首次进入：按名字猜一组默认（耳机类给"游戏运行时"，扬声器类给"无游戏时"）
  if ((!A.idleId || !A.gameId) && audioDevs.length) {
    const isSpk = (n) => /扬声器|speaker|喇叭|display audio|hdmi/i.test(String(n));
    const real = audioDevs.filter((d) => !/steam streaming|virtual|vb-audio/i.test(d.name));
    const spk = real.find((d) => isSpk(d.name)) || real[0];
    const head = real.find((d) => !isSpk(d.name)) || (audioDevs.find((d) => d.default) || real[0]);
    if (!A.gameId && head) { A.gameId = head.id; A.gameName = head.name; }
    if (!A.idleId && spk && spk.id !== A.gameId) { A.idleId = spk.id; A.idleName = spk.name; }
    if (A.idleId && A.gameId) saveAudio({ idleId: A.idleId, idleName: A.idleName, gameId: A.gameId, gameName: A.gameName });
  }
  fillSel(idleEl, A.idleId);
  fillSel(gameEl, A.gameId);

  const paintToggles = () => {
    onEl.classList.toggle('on', !!A.on);
    onEl.setAttribute('aria-pressed', A.on ? 'true' : 'false');
    const card = document.getElementById('aset');
    if (card) card.classList.toggle('dim', !A.on);
    [...dlyEl.querySelectorAll('.seg-btn')].forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === Number(A.restoreDelayMs || 0)));
    cntEl.textContent = Object.keys(A.games).filter((k) => A.games[k]).length + ' / ' + games.length;
  };

  onEl.onclick = async () => {
    A.on = !A.on;
    await saveAudio({ on: A.on });
    paintToggles();
  };
  idleEl.onchange = async () => {
    A.idleId = idleEl.value; A.idleName = devName(A.idleId);
    await saveAudio({ idleId: A.idleId, idleName: A.idleName });
  };
  gameEl.onchange = async () => {
    A.gameId = gameEl.value; A.gameName = devName(A.gameId);
    await saveAudio({ gameId: A.gameId, gameName: A.gameName });
  };
  dlyEl.onclick = async (e) => {
    const b = e.target.closest('.seg-btn');
    if (!b) return;
    A.restoreDelayMs = Number(b.dataset.v) || 0;
    await saveAudio({ restoreDelayMs: A.restoreDelayMs });
    paintToggles();
  };
  document.getElementById('setAudioTest').onclick = async () => {
    const cur = (audioDevs.find((d) => d.default) || {}).id;
    if (!A.gameId) return;
    await window.appcenter.audioSet(A.gameId);
    setTimeout(() => { if (cur) window.appcenter.audioSet(cur); }, 2200);
  };

  // 逐游戏勾选
  listEl.innerHTML = '';
  if (!games.length) { listEl.innerHTML = '<em>游戏库为空</em>'; paintToggles(); return; }
  games.forEach((g) => {
    const row = document.createElement('label');
    row.className = 'agame';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!A.games[g.id];
    cb.onchange = async () => {
      if (cb.checked) A.games[g.id] = true; else delete A.games[g.id];
      await saveAudio({ games: A.games });
      paintToggles();
    };
    const nm = document.createElement('span');
    nm.className = 'n';
    nm.textContent = g.name;
    nm.title = g.name;
    const dv = document.createElement('select');
    dv.className = 'set-sel';
    const o0 = document.createElement('option');
    o0.value = ''; o0.textContent = '全局设备';
    dv.appendChild(o0);
    audioDevs.forEach((d) => {
      const o = document.createElement('option');
      o.value = d.id; o.textContent = d.name;
      dv.appendChild(o);
    });
    dv.value = (A.gameDev && A.gameDev[g.id]) || '';
    dv.onclick = (e) => e.preventDefault();
    dv.onchange = async (e) => {
      e.stopPropagation();
      if (dv.value) A.gameDev[g.id] = dv.value; else delete A.gameDev[g.id];
      await saveAudio({ gameDev: A.gameDev });
    };
    row.append(cb, nm, dv);
    listEl.appendChild(row);
  });
  paintToggles();
}

document.getElementById('setClose').addEventListener('click', () => setMaskEl.classList.remove('show'));
// 封面大小：拖动实时预览，松手保存
const setCardScaleEl = document.getElementById('setCardScale');
const setCardScaleValEl = document.getElementById('setCardScaleVal');
function syncCardScaleUi() {
  const v = Math.round(((cfg.settings && cfg.settings.arcCardScale) || 1) * 100);
  if (setCardScaleEl) setCardScaleEl.value = String(v);
  if (setCardScaleValEl) setCardScaleValEl.textContent = v + '%';
}
if (setCardScaleEl) {
  setCardScaleEl.addEventListener('input', () => {
    const v = Number(setCardScaleEl.value) || 100;
    if (setCardScaleValEl) setCardScaleValEl.textContent = v + '%';
    if (window.ArcView) ArcView.setScale(v / 100);
  });
  setCardScaleEl.addEventListener('change', async () => {
    await window.appcenter.setConfig({ settings: { arcCardScale: (Number(setCardScaleEl.value) || 100) / 100 } });
    cfg = await window.appcenter.getConfig();
  });
}

// 主页风格：经典 / 环形
document.getElementById('setLayout').addEventListener('click', async (e) => {
  const b = e.target.closest('.seg-btn');
  if (!b || b.classList.contains('on')) return;
  await window.appcenter.setConfig({ settings: { homeLayout: b.dataset.v } });
  cfg = await window.appcenter.getConfig();
  applyHomeLayout();
  toast(b.dataset.v === 'arc' ? '已切换到环形主页' : '已切换到经典主页');
});
setMaskEl.addEventListener('click', (e) => { if (e.target === setMaskEl) setMaskEl.classList.remove('show'); });
setOpacityEl.addEventListener('input', () => {
  cfg.settings.gameBgOpacity = Number(setOpacityEl.value);
  applyBgVisual();
});
setOpacityEl.addEventListener('change', async () => {
  await window.appcenter.setConfig({ settings: { ...cfg.settings, gameBgOpacity: Number(setOpacityEl.value) } });
  cfg = await window.appcenter.getConfig();
});
setVideoEl.addEventListener('click', async () => {
  cfg.settings.gameVideoBg = !gameVideoBgOn();
  await window.appcenter.setConfig({ settings: { ...cfg.settings, gameVideoBg: cfg.settings.gameVideoBg } });
  cfg = await window.appcenter.getConfig();
  applyBgVisual();
  renderHero(false);
});

function findGameById(id) {
  return games.find(x => x.id === id);
}

async function removeGame(g) {
  const patch = {};
  if ((cfg.customApps || []).some(a => a.id === g.id)) {
    patch.customApps = cfg.customApps.filter(a => a.id !== g.id);
  } else {
    patch.hidden = [...cfg.hidden, g.id];
  }
  // Steam 游戏额外记账：下次「导入 Steam 游戏」时会被问一句，不再悄悄回来
  if (String(g.id || '').startsWith('steam:')) {
    patch.removedSteamIds = [...new Set([...(cfg.removedSteamIds || []), g.id])];
  }
  await window.appcenter.setConfig(patch);
  cfg = await window.appcenter.getConfig();
  rebuildGames();
  toast('已从游戏库移除');
}

// 添加游戏（exe/快捷方式）
document.getElementById('addGameBtn').addEventListener('click', async () => {
  const item = await window.appcenter.addApp();
  if (!item) return;
  if ((cfg.customApps || []).some(a => a.id === item.id)) return toast('该项已在游戏库中');
  await window.appcenter.setConfig({ customApps: [...(cfg.customApps || []), { ...item, category: '游戏' }] });
  cfg = await window.appcenter.getConfig();
  rebuildGames();
  toast('已添加到游戏库');
});

// 扫描文件夹识别游戏
document.getElementById('scanBtn').addEventListener('click', async () => {
  toast('扫描文件夹内的游戏...');
  const { items, dir } = await window.appcenter.scanGamesFolder();
  if (!dir) return;
  const existing = new Set((cfg.customApps || []).map(a => a.id).concat(raw.map(a => a.id)));
  const fresh = items.filter(it => !existing.has(it.id));
  if (!fresh.length) return toast('扫描完成，暂无新增');
  await window.appcenter.setConfig({ customApps: [...(cfg.customApps || []), ...fresh] });
  cfg = await window.appcenter.getConfig();
  rebuildGames();
  toast(`扫描完成，新增 ${fresh.length} 款`);
});

// 导入 Steam 游戏（读本机 Steam 库 + 本地封面缓存）
document.getElementById('steamBtn').addEventListener('click', async () => {
  toast('正在读取 Steam 游戏库...');
  const { items, error } = await window.appcenter.scanSteamGames();
  if (error) return toast(error);
  // 同 id / 同名的只留一条（多库残留 appmanifest、或同名的版本条目，避免出现两张一模一样的卡）
  const seenIds = new Set((cfg.customApps || []).map(a => a.id).concat(raw.map(a => a.id)));
  const seenNames = new Set((cfg.customApps || []).map(a => String(a.name || '').trim().toLowerCase())
    .concat(raw.map(a => String(a.name || '').trim().toLowerCase())));
  const removedSet = new Set(cfg.removedSteamIds || []);
  const fresh = [];
  const back = [];   // 之前被手动移除过的，先存着，问过用户再决定
  for (const it of items) {
    const key = String(it.name || '').trim().toLowerCase();
    if (seenIds.has(it.id) || seenNames.has(key)) continue;
    seenIds.add(it.id);
    seenNames.add(key);
    (removedSet.has(it.id) ? back : fresh).push(it);
  }
  let add = fresh;
  if (back.length) {
    const ok = await window.appcenter.askRestoreRemoved(back.map(x => x.name));
    if (ok) add = fresh.concat(back);
  }
  if (!add.length) {
    return toast(back.length ? '已跳过之前移除的游戏' : '没有新的 Steam 游戏');
  }
  // Steam 清单里的"最后游玩时间"并入统计，保证最近筛选/排序可用
  const newStats = { ...stats };
  for (const it of add) {
    if (it.lastPlayed) newStats[it.id] = { ...(newStats[it.id] || {}), lastRun: it.lastPlayed };
  }
  // 重新导回来的，要从 hidden 里摘掉，否则依旧不显示
  const addIds = new Set(add.map(a => a.id));
  const nextHidden = (cfg.hidden || []).filter(id => !addIds.has(id));
  await window.appcenter.setConfig({ customApps: [...(cfg.customApps || []), ...add], gameStats: newStats, hidden: nextHidden });
  cfg = await window.appcenter.getConfig();
  stats = cfg.gameStats || {};
  rebuildGames();
  toast(`已导入 ${add.length} 款 Steam 游戏`);
});

// 悬停/选中卡片放大时，同侧卡片整体平移相同量（= 放大溢出的半宽），
// 保证所有间隙均匀一致（不是越近推得越多）
let hoverIdx = -1;

// 溢出半宽 = 卡宽 132 * (scale - 1) / 2
const PUSH_SEL = 132 * (1.16 - 1) / 2;   // ≈ 10.6px
const PUSH_HOV = 132 * (1.05 - 1) / 2;   // ≈ 3.3px

function applyHoverPush() {
  coversEl.querySelectorAll('.gcover').forEach((c, i) => {
    c.classList.toggle('hovered', i === hoverIdx);
    let push = 0;
    if (i !== sel) push += Math.sign(i - sel) * PUSH_SEL;
    if (hoverIdx !== -1 && i !== hoverIdx) push += Math.sign(i - hoverIdx) * PUSH_HOV;
    c.style.setProperty('--push', push.toFixed(1) + 'px');
  });
}

coversEl.addEventListener('mousemove', (e) => {
  // 跟随滚动期间不悬停放大（避免卡顿），并清掉已有避让
  if (coversEl.classList.contains('scrolling')) {
    if (hoverIdx !== -1) { hoverIdx = -1; applyHoverPush(); }
    return;
  }
  const c = e.target.closest('.gcover');
  const idx = c ? Number(c.dataset.i) : -1;
  if (idx !== hoverIdx) { hoverIdx = idx; applyHoverPush(); }
});

coversEl.addEventListener('mouseleave', () => {
  if (hoverIdx !== -1) { hoverIdx = -1; applyHoverPush(); }
});

// 鼠标左右移动时封面带跟随滚动（边缘区间渐加速/渐减速，丝滑不卡顿）
const coversWrap = document.querySelector('.gcovers-wrap');
const EDGE_ZONE = 110, MAX_VEL = 15;
let targetVel = 0, curVel = 0, edgeRaf = null, scrollIdleTimer = null;

function edgeFrame() {
  // 缓动插值：速度平滑逼近目标值，无突变
  curVel += (targetVel - curVel) * 0.16;
  if (targetVel === 0 && Math.abs(curVel) < 0.25) {
    curVel = 0;
    edgeRaf = null;
    return;
  }
  coversEl.scrollLeft += curVel;
  edgeRaf = requestAnimationFrame(edgeFrame);
}

function startEdge() {
  coversEl.classList.add('scrolling');
  clearTimeout(scrollIdleTimer);
  if (!edgeRaf) edgeRaf = requestAnimationFrame(edgeFrame);
}coversWrap.addEventListener('mousemove', (e) => {
  const r = coversWrap.getBoundingClientRect();
  const x = e.clientX - r.left;
  // 只有真正有横向溢出、且当前方向还有可滚动空间时才启用跟随滚动，
  // 否则边缘悬停会误触发 scrolling 抑制（卡片缩小、悬停失效）
  const hasOverflow = coversEl.scrollWidth > coversEl.clientWidth + 4;
  const canLeft = hasOverflow && coversEl.scrollLeft > 1;
  const canRight = hasOverflow && coversEl.scrollLeft < coversEl.scrollWidth - coversEl.clientWidth - 1;
  if (hasOverflow && x < EDGE_ZONE && canLeft) {
    targetVel = -MAX_VEL * (1 - x / EDGE_ZONE);
  } else if (hasOverflow && x > r.width - EDGE_ZONE && canRight) {
    targetVel = MAX_VEL * (1 - (r.width - x) / EDGE_ZONE);
  } else {
    targetVel = 0;
    if (coversEl.classList.contains('scrolling')) {
      clearTimeout(scrollIdleTimer);
      scrollIdleTimer = setTimeout(() => coversEl.classList.remove('scrolling'), 250);
    }
  }
  if (targetVel !== 0) startEdge();
});

coversWrap.addEventListener('mouseleave', () => {
  targetVel = 0;
  // 滚动完全停止后再恢复悬停放大
  scrollIdleTimer = setTimeout(() => coversEl.classList.remove('scrolling'), 350);
});

// 封面带滚轮横向滚动
coversWrap.addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    coversEl.scrollLeft += e.deltaY;
    e.preventDefault();
  }
}, { passive: false });

// 「全部」：弹出底部抽屉（游戏库排序）
document.getElementById('chipAll').addEventListener('click', () => {
  openDrawer();
});

// 窗口控制
document.getElementById('winFull').addEventListener('click', () => window.appcenter.gameWinControl('full'));
document.getElementById('winMin').addEventListener('click', () => window.appcenter.gameWinControl('min'));
document.getElementById('winMax').addEventListener('click', () => window.appcenter.gameWinControl('max'));
document.getElementById('winClose').addEventListener('click', () => window.appcenter.gameWinControl('close'));

// ---------- 键盘 / 手柄焦点导航：主页上所有按钮都能按到 ----------
// 三排：顶栏 bar（游戏库/导入/扫描/添加/设置/全屏/最小化/最大化/关闭）
//      英雄区 hero（启动游戏 / ···）
//      封面带 covers（左右选游戏，A 直接启动）
const NAV_BAR = ['chipAll', 'steamBtn', 'scanBtn', 'addGameBtn',
  'gsetBtn', 'winFull', 'winMin', 'winMax', 'winClose'];
const NAV_HERO = ['launchBtn', 'moreBtn'];
let navRow = 'covers';
let navIdx = 0;

function navOpenLayer() {
  return setMaskEl.classList.contains('show') || drawerMaskEl.classList.contains('show') ||
    artMaskEl.classList.contains('show') || modalMaskEl.classList.contains('show');
}
// 弹层（设置 / 游戏库排序 / 自定义封面 / 重命名）：把里面的控件串成一条线，上下或左右移动、A 执行
function activeLayer() {
  if (setMaskEl.classList.contains('show')) return setMaskEl;
  if (drawerMaskEl.classList.contains('show')) return drawerMaskEl;
  if (artMaskEl.classList.contains('show')) return artMaskEl;
  if (modalMaskEl.classList.contains('show')) return modalMaskEl;
  return null;
}
function layerItems(root) {
  return Array.from(root.querySelectorAll('button, input[type=range], select'))
    .filter(el => el.offsetParent !== null && !el.disabled);
}
function layerPaint(el) {
  document.querySelectorAll('.gp-focus').forEach(x => x.classList.remove('gp-focus'));
  if (el) { el.classList.add('gp-focus'); el.scrollIntoView({ block: 'nearest' }); }
}
function layerArrow(dir) {
  const root = activeLayer();
  if (!root) return false;
  const items = layerItems(root);
  if (!items.length) return false;
  const cur = items.indexOf(document.querySelector('.gp-focus'));
  const curEl = cur >= 0 ? items[cur] : null;
  // 滑块：左右直接改值（不用退出去用鼠标拖）
  if (curEl && curEl.type === 'range' && (dir === 'left' || dir === 'right')) {
    const step = Number(curEl.step) || 1;
    const min = Number(curEl.min), max = Number(curEl.max);
    const v = Number(curEl.value) + (dir === 'right' ? step : -step);
    curEl.value = Math.min(max, Math.max(min, v));
    curEl.dispatchEvent(new Event('input', { bubbles: true }));
    curEl.dispatchEvent(new Event('change', { bubbles: true }));
    layerPaint(curEl);
    return true;
  }
  // 下拉框：左右切换选项
  if (curEl && curEl.tagName === 'SELECT' && (dir === 'left' || dir === 'right') && curEl.options.length) {
    const n = curEl.options.length;
    curEl.selectedIndex = (curEl.selectedIndex + (dir === 'right' ? 1 : n - 1)) % n;
    curEl.dispatchEvent(new Event('change', { bubbles: true }));
    layerPaint(curEl);
    return true;
  }
  let i = cur < 0 ? 0 : cur;
  if (dir === 'up' || dir === 'left') i = Math.max(0, i - 1);
  else i = Math.min(items.length - 1, i + 1);
  layerPaint(items[i]);
  return true;
}
function layerEnter() {
  const root = activeLayer();
  if (!root) return false;
  const el = document.querySelector('.gp-focus') || layerItems(root)[0];
  if (!el) return false;
  if (el.type === 'range') return true;
  if (el.tagName === 'SELECT' && el.options.length) {
    el.selectedIndex = (el.selectedIndex + 1) % el.options.length;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    layerPaint(el);
    return true;
  }
  el.click();
  layerPaint(el);
  return true;
}
function navList(row) {
  if (row === 'covers') return [];
  return (row === 'bar' ? NAV_BAR : NAV_HERO)
    .map(id => document.getElementById(id))
    .filter(el => el && el.offsetParent !== null);
}
function navPaint() {
  document.querySelectorAll('.gp-focus').forEach(el => el.classList.remove('gp-focus'));
  if (navRow === 'covers') return;
  const list = navList(navRow);
  if (!list.length) { navRow = 'covers'; return; }
  navIdx = Math.max(0, Math.min(list.length - 1, navIdx));
  list[navIdx].classList.add('gp-focus');
}
function navClear() {
  document.querySelectorAll('.gp-focus').forEach(el => el.classList.remove('gp-focus'));
  navRow = 'covers';
  navIdx = 0;
}
function navArrow(dir) {
  const n = visibleGames().length;
  if (navRow === 'covers') {
    if (dir === 'left') { if (n) selectCover(Math.max(0, sel - 1)); return; }
    if (dir === 'right') { if (n) selectCover(Math.min(n - 1, sel + 1)); return; }
    if (dir === 'up') { navRow = navList('hero').length ? 'hero' : 'bar'; navIdx = 0; navPaint(); }
    return;
  }
  const list = navList(navRow);
  if (dir === 'left') navIdx = Math.max(0, navIdx - 1);
  else if (dir === 'right') navIdx = Math.min(list.length - 1, navIdx + 1);
  else if (dir === 'up') { if (navRow === 'hero') { navRow = 'bar'; navIdx = 0; } }
  else if (dir === 'down') { navRow = (navRow === 'bar' && navList('hero').length) ? 'hero' : 'covers'; navIdx = 0; }
  navPaint();
}
function navEnter() {
  if (navRow === 'covers') {
    if (visibleGames().length) document.getElementById('launchBtn').click();
    return;
  }
  const el = navList(navRow)[navIdx];
  if (el) el.click();
  navPaint();
  // 如果点开的是弹层入口，焦点直接落到弹层里的第一个控件
  setTimeout(() => {
    const root = activeLayer();
    if (!root) return;
    const first = layerItems(root)[0];
    if (first) layerPaint(first);
  }, 60);
}

// 键盘：Esc 关闭弹层（顶层不再有应用中心可返回）
document.addEventListener('keydown', (e) => {
  if (e.key === 'F11') { e.preventDefault(); window.appcenter.gameWinControl('full'); return; }
  if (e.key === 'Escape') {
    navClear();
    if (setMaskEl.classList.contains('show')) return setMaskEl.classList.remove('show');
    if (drawerMaskEl.classList.contains('show')) return closeDrawer();
    if (artMaskEl.classList.contains('show')) return closeArtAdjust(true);
    if (modalMaskEl.classList.contains('show')) return closeRename();
    // 全屏状态下 Esc 退出全屏（与 F11 / 手柄 B 一致）
    if (window.appcenter.isFullScreen) {
      window.appcenter.isFullScreen().then((f) => { if (f) window.appcenter.gameWinControl('full'); }).catch(() => {});
    }
    return;
  }
  // 弹层打开时：方向键在弹层控件之间移动，A 执行（滑块左右调值、下拉左右换项）
  if (navOpenLayer()) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); layerArrow('left'); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); layerArrow('right'); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); layerArrow('up'); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); layerArrow('down'); }
    else if (e.key === 'Enter') { e.preventDefault(); layerEnter(); }
    return;
  }
  if (window.ArcView && ArcView.isEnabled()) return;   // 环形主页自己处理 ←→ / Enter
  if (e.key === 'ArrowLeft') { e.preventDefault(); navArrow('left'); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); navArrow('right'); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); navArrow('up'); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); navArrow('down'); }
  else if (e.key === 'Enter') { e.preventDefault(); navEnter(); }
});

// 鼠标一动就收掉焦点环（纯键盘/手柄操作时才显示）
document.addEventListener('mousemove', () => {
  if (document.querySelector('.gp-focus')) navClear();
}, { passive: true });

// ---------- 数据流 ----------


// 运行时长实时更新（只刷新数值，不重排，避免正在玩的游戏跳动）
window.appcenter.onGameStats((s) => {
  stats = s || {};
  refreshStatsUi();
  if (window.ArcView && ArcView.isEnabled()) ArcView.setStats(stats);
});

(async () => {
  cfg = await window.appcenter.getConfig();
  stats = cfg.gameStats || {};
  if (window.ArcView) ArcView.init();
  applyHomeLayout();
  rebuildGames();
})();

// 环形主页发起的操作
window.addEventListener('arc-launch', (e) => { if (e.detail) doLaunch(e.detail); });
window.addEventListener('arc-menu', (e) => { if (e.detail) window.appcenter.gameMenu(e.detail); });

// ---------- 游戏库排序抽屉 ----------

const drawerMaskEl = document.getElementById('drawerMask');
const drawerListEl = document.getElementById('drawerList');
let drawerDragRow = null;

function openDrawer() {
  renderDrawer();
  drawerMaskEl.classList.add('show');
}

function closeDrawer() {
  drawerMaskEl.classList.remove('show');
}

function renderDrawer() {
  const ordered = computeOrderedGames(games);
  const now = Date.now();
  const PIN_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
  drawerListEl.innerHTML = ordered.length
    ? ordered.map((g, i) => {
        const st = stats[g.id] || {};
        const recent = st.lastRun > 0 && (now - st.lastRun) < RECENT_WINDOW;
        let bg;
        if (g.cover) bg = `<img class="glib-img" src="${escapeHtml(g.cover)}" draggable="false" alt="" />`;
        else if (g.icon) bg = `<img class="glib-icon" src="${escapeHtml(g.icon)}" draggable="false" alt="" />`;
        else bg = `<span class="glib-letter">${escapeHtml((g.name || '?').slice(0, 1))}</span>`;
        const play = st.playSeconds ? escapeHtml(fmtPlay(st.playSeconds)) : '未玩过';
        return `<div class="glib-card" data-id="${escapeHtml(g.id)}" draggable="true">
                  <div class="glib-cover">${bg}
                    <span class="glib-num">${i + 1}</span>
                    <button class="dpin" title="置顶到第一位">${PIN_SVG}</button>
                  </div>
                  <div class="glib-name">${escapeHtml(g.name)}</div>
                  <div class="glib-meta">${play}${recent ? '<em class="drecent">3 天内</em>' : ''}</div>
                </div>`;
      }).join('')
    : '<div class="gcovers-empty">游戏库是空的</div>';
}

// 保存手动顺序（拖动 / 置顶后调用）；清空则恢复自动排序
async function saveManualOrder(ids) {
  await window.appcenter.setConfig({ gameOrder: { list: ids, locks: {} } });
  cfg = await window.appcenter.getConfig();
  resort();
  render();
  renderDrawer();
}

// 保存锁定表并刷新界面（主界面顺序 = 抽屉顺序）
// 点卡片右上角 ↑：置顶到第一位
drawerListEl.addEventListener('click', async (e) => {
  const pinBtn = e.target.closest('.dpin');
  if (!pinBtn) return;
  const card = pinBtn.closest('.glib-card');
  if (!card) return;
  const id = card.dataset.id;
  const ids = Array.from(drawerListEl.querySelectorAll('.glib-card')).map(el => el.dataset.id);
  if (ids[0] === id) return;
  await saveManualOrder([id, ...ids.filter(x => x !== id)]);
  toast('已置顶');
});

// 拖动排序：松手时把当前显示顺序整体保存（不锁定、不影响其他游戏）
drawerListEl.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.glib-card');
  if (!row) return;
  drawerDragRow = row;
  row.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  try { e.dataTransfer.setData('text/plain', row.dataset.id); } catch { /* ignore */ }
});

drawerListEl.addEventListener('dragover', (e) => {
  if (!drawerDragRow) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const cards = Array.from(drawerListEl.querySelectorAll('.glib-card'));
  const target = cards.find(r => r !== drawerDragRow && e.target.closest('.glib-card') === r);
  if (!target) return;
  const r = target.getBoundingClientRect();
  const sameRow = e.clientY < r.bottom && e.clientY > r.top;
  const before = sameRow ? (e.clientX < r.left + r.width / 2) : (e.clientY < r.top + r.height / 2);
  drawerListEl.insertBefore(drawerDragRow, before ? target : target.nextSibling);
});

drawerListEl.addEventListener('drop', async (e) => {
  e.preventDefault();
  if (!drawerDragRow) return;
  const ids = Array.from(drawerListEl.querySelectorAll('.glib-card')).map(el => el.dataset.id);
  drawerDragRow.classList.remove('dragging');
  drawerDragRow = null;
  await saveManualOrder(ids);
  toast('排序已保存');
});

drawerListEl.addEventListener('dragend', () => {
  if (drawerDragRow) { drawerDragRow.classList.remove('dragging'); drawerDragRow = null; }
});

document.getElementById('drawerClose').addEventListener('click', closeDrawer);
document.getElementById('autoSortBtn').addEventListener('click', async () => {
  await saveManualOrder([]);
  toast('已恢复自动排序（最近游玩优先）');
});
drawerMaskEl.addEventListener('click', (e) => { if (e.target === drawerMaskEl) closeDrawer(); });

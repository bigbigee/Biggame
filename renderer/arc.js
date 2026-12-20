/* 游戏中心 · 环形主页（第二种主页风格）
   封面沿一条弧线铺开：中间最大、两端下沉并缩小淡出；拖拽 / 滚轮 / ←→ 切换。
   与经典布局共用同一份 games 数据（自定义封面优先，其次图标，最后渐变兜底）。
   由 game.js 调用 ArcView.setGames(list) / show() / hide() 驱动。 */

(function () {
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const $ = (id) => document.getElementById(id);

  const A = {
    enabled: false,
    built: false,
    el: null,
    rail: null,
    cards: [],
    games: [],
    pos: 0,
    target: 0,        // 目标位置：滚轮 / 键盘 / 点选只改 target，pos 平滑追上（无极滚动）
    vel: 0,           // 松手瞬间的甩动速度（卡片/秒），指数衰减叠加到 target
    moving: false,    // 是否处于滑行/收拢动画中
    lastT: 0,
    anim: null,
    drag: null,
    shown: -1,
    bgPending: false,
    bgFlip: false,
    raf: null,
    V: { cardW: 110, cardH: 165, pitch: 140, arc: 42, shrink: 10, yaw: 6.5, yawMax: 36, visible: 6.6 }
  };

  let railEl, bgA, bgB, heroEl, titleEl, subEl, curEl, totalEl, playBtn;

  /* ---------- 工具 ---------- */
  const GRADS = [
    ['#1d2d5e', '#3f7bff'], ['#2a1d5e', '#7c5cff'], ['#0e3a4a', '#2aa5c9'],
    ['#3a1d3f', '#c952ab'], ['#123a2a', '#2ac98f'], ['#40260f', '#c98a2a'],
    ['#3a1420', '#e05252'], ['#1c2f12', '#7ac34b']
  ];
  function gradOf(name) {
    let h = 0;
    for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const c = GRADS[h % GRADS.length];
    return 'linear-gradient(155deg, ' + c[0] + ', ' + c[1] + ')';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmtPlay(sec) {
    const s = Math.floor(sec || 0);
    if (s <= 0) return '0小时';
    if (s < 3600) return '不足1小时';
    return Math.round(s / 3600) + '小时';
  }
  function fmtLast(ts) {
    if (!ts) return '从未运行';
    const diff = Date.now() - ts;
    if (diff < 60e3) return '刚刚';
    if (diff < 3600e3) return Math.floor(diff / 60e3) + '分钟前';
    if (diff < 86400e3) return Math.floor(diff / 3600e3) + '小时前';
    if (diff < 86400e3 * 7) return Math.floor(diff / 86400e3) + '天前';
    const d = new Date(ts);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /* ---------- 初始化 ---------- */
  function init() {
    A.el = $('arcView');
    if (!A.el || A.built) return;
    A.built = true;
    railEl = $('arcRail');
    bgA = $('arcBgA');
    bgB = $('arcBgB');
    heroEl = $('arcHero');
    titleEl = $('arcTitle');
    subEl = $('arcSub');
    curEl = $('arcCur');
    totalEl = $('arcTotal');
    playBtn = $('arcPlay');

    A.rail = railEl;
    A.el.addEventListener('pointerdown', onDown);
    A.el.addEventListener('pointermove', onMove);
    A.el.addEventListener('pointerup', onUp);
    A.el.addEventListener('pointercancel', onUp);
    A.el.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', () => {
      if (!A.enabled) return;
      layout();
      render();
    });

    if (playBtn) playBtn.addEventListener('click', () => {
      const g = A.games[curIndex()];
      if (g) window.dispatchEvent(new CustomEvent('arc-launch', { detail: g }));
    });
    // 右键卡片 / 封面：打开该游戏的菜单（重命名、自定义图片、更新版本等）
    A.el.addEventListener('contextmenu', (e) => {
      const card = e.target.closest('.arc-card');
      if (!card) return;
      e.preventDefault();
      const g = A.games[+card.dataset.i];
      if (g) window.dispatchEvent(new CustomEvent('arc-menu', { detail: g }));
    });
  }

  /* ---------- 布局 ---------- */
  function layout() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const portrait = vh > vw * 1.1;
    const baseW = portrait ? clamp(vw * 0.16, 54, 78) : clamp(vw * 0.075, 84, 128);
    const w = baseW * (A.V.scale || 1);
    A.V.cardW = Math.round(w);
    A.V.cardH = Math.round(w * 1.5);
    const halfW = vw / 2;
    // 间距按可用宽度 + 游戏数量分配：让最外侧卡片贴近窗口边缘，左右不留大片空白
    const N = Math.max(1, A.games.length);
    const slots = clamp(N / 2, 2, 8);
    const ideal = (halfW - A.V.cardW * 0.45) / (slots * 0.95);
    A.V.pitch = Math.round(clamp(ideal, A.V.cardW * 1.06, A.V.cardW * 1.8));
    // 弧度：跟随卡片高度；但必须保证卡片在滑到左右边缘时还没沉到窗口底下，
    // 否则看起来像「从底部冒出来」——用户要的是从侧面进出
    const bottomGap = (portrait ? 0.20 : 0.25) * vh;          // 轨道下沿到窗口底的余量
    const dEdge = halfW / (A.V.pitch * 0.95);                  // 窗口左右边缘对应的格数
    const wantArc = A.V.cardH * (portrait ? 0.42 : 0.9);
    A.V.arc = Math.min(wantArc, (bottomGap * 0.86) / Math.max(1, dEdge * dEdge / 10));
    // 可见范围：卡片一直撑到窗口边缘，最后不到一格才淡出（淡出点贴着边缘＝从侧面进出）
    const usable = (halfW + A.V.cardW * 0.3) / (A.V.pitch * 0.92);
    A.V.visible = clamp(Math.ceil(usable * 10) / 10, 2.4, Math.min(N / 2 - 0.05, portrait ? 6 : 9));
    A.V.fadeStart = Math.max(1.6, A.V.visible - 0.6);
    const st = A.el.style;
    st.setProperty('--arc-card-w', A.V.cardW + 'px');
    st.setProperty('--arc-card-h', A.V.cardH + 'px');
    st.setProperty('--arc-bottom', portrait ? '20vh' : '25vh');
  }

  /* ---------- 卡片 ---------- */
  function buildCards() {
    if (!railEl) return;
    railEl.innerHTML = '';
    A.cards = A.games.map((g, i) => {
      const el = document.createElement('div');
      el.className = 'arc-card';
      el.dataset.i = String(i);
      el.setAttribute('role', 'option');
      el.setAttribute('aria-label', g.name || '');
      const inner = g.cover
        ? '<img src="' + esc(g.cover) + '" alt="" draggable="false" />'
        : (g.icon
          ? '<img src="' + esc(g.icon) + '" alt="" draggable="false" class="arc-ico" />'
          : '<span class="arc-letter" style="background:' + gradOf(g.name) + '">' + esc((g.name || '?').slice(0, 1)) + '</span>');
      el.innerHTML = inner;
      railEl.appendChild(el);
      return { el, i };
    });
    if (totalEl) totalEl.textContent = String(A.games.length).padStart(2, '0');
  }

  /* ---------- 渲染 ---------- */
  // 每帧只写真正变化的值：频繁改 z-index / aria / filter 会触发额外样式重算与重排，
  // 是无极滚动里主要的掉帧来源
  function render() {
    const N = A.games.length;
    if (!N) return;
    const f = A.pos;
    const moving = !!(A.drag || A.moving);
    // 运动时关掉封面的混合态渐变（mix-blend-mode 每帧都要和背景重新混合，很吃 GPU）
    if (A.rail && A._mcls !== moving) { A.rail.classList.toggle('moving', moving); A._mcls = moving; }
    for (const c of A.cards) {
      let d = (c.i - f) % N;
      if (d > N / 2) d -= N;
      if (d < -N / 2) d += N;
      const ad = Math.abs(d);
      const s = Math.max(0.40, 1 - A.V.shrink / 100 * ad) + 0.07 * clamp(1 - ad, 0, 1);
      const gapF = 0.86 + 0.14 * s;                       // 远端略收拢（收得太狠两端会空）
      const x = d * A.V.pitch * gapF;
      const y = A.V.arc * d * d / 10;                      // 拱形轨道
      const rot = clamp(-d * A.V.yaw, -A.V.yawMax, A.V.yawMax);
      const fs2 = A.V.fadeStart || 2.9;
      const op = ad > A.V.visible ? 0 : (ad <= fs2 ? 1 : clamp(1 - (ad - fs2) / Math.max(0.4, A.V.visible - fs2), 0, 1));
      const el = c.el;
      const st = el.style;

      st.transform = 'translate3d(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px,0) rotateY(' + rot.toFixed(2) + 'deg) scale(' + s.toFixed(3) + ')';
      st.opacity = op.toFixed(3);

      // z 值按 1/4 格量化：视觉无差别，但每帧改动次数降一个数量级
      const z = String(1000 - Math.round(ad * 4));
      if (c._z !== z) { st.zIndex = z; c._z = z; }
      const pe = (ad < 1 || op > 0.5) ? 'auto' : 'none';
      if (c._pe !== pe) { st.pointerEvents = pe; c._pe = pe; }

      let flt;
      if (moving) {
        // 运动中只留便宜的亮度/饱和度，不做 blur（blur 每帧重算最贵）
        const dim2 = Math.min(1, ad / 3.2);
        flt = ad < 0.4 ? 'none' : 'brightness(' + (1 - 0.32 * dim2).toFixed(3) + ')';
      } else {
        const dim = Math.min(1, ad / 3.2);
        flt = ad < 0.4 ? 'none'
          : 'brightness(' + (1 - 0.32 * dim).toFixed(3) + ') saturate(' + (1 - 0.2 * dim).toFixed(3) + ') blur(' + (ad > 1.5 ? (ad - 1.5) * 0.42 : 0).toFixed(2) + 'px)';
      }
      if (c._f !== flt) { st.filter = flt; c._f = flt; }

      const focused = ad < 0.5;
      if (c._fo !== focused) {
        el.classList.toggle('focus', focused);
        el.setAttribute('aria-selected', focused ? 'true' : 'false');
        c._fo = focused;
      }
    }
  }

  function curIndex() {
    const N = A.games.length;
    if (!N) return -1;
    return ((Math.round(A.pos) % N) + N) % N;
  }

  /* ---------- 英雄区（只在整数索引变化时更新，避免拖动时文字乱跳） ---------- */
  function updateHero(force) {
    const i = curIndex();
    if (i < 0 || (i === A.shown && !force)) return;
    A.shown = i;
    const g = A.games[i];
    if (!g) return;
    if (titleEl) titleEl.textContent = g.name || '';
    const st = (window.__arcStats && window.__arcStats[g.id]) || {};
    if (subEl) {
      const kind = String(g.id || '').startsWith('steam:') ? 'STEAM' : 'LOCAL GAME';
      subEl.textContent = [kind, '最后运行 ' + fmtLast(st.lastRun), '游戏时长 ' + fmtPlay(st.playSeconds)].join('  ·  ');
    }
    if (curEl) curEl.textContent = String(i + 1).padStart(2, '0');
    if (totalEl) totalEl.textContent = String(A.games.length).padStart(2, '0');

    // 快速滑动时不做入场动画：每穿越一张就起一个动画，反而更费
    if (heroEl && !force && !A.moving && !A.drag) {
      try {
        heroEl.animate(
          [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'translateY(0)' }],
          { duration: 340, easing: 'cubic-bezier(.22,.7,.3,1)' }
        );
      } catch { /* 老内核不支持就算了 */ }
    }

    // 运动过程中不切背景：每次交叉淡入都要重算 72px 的 blur，滚动时最吃 GPU；
    // 标记 pending，等停稳后由 settle() 一次性补上
    if (A.drag || A.moving) { A.bgPending = true; return; }

    // 背景交叉淡入（有自定义封面才显示图，否则用深色底的径向渐变）
    if (bgA && bgB) {
      const next = A.bgFlip ? bgA : bgB;
      const prev = A.bgFlip ? bgB : bgA;
      if (g.cover) {
        next.style.backgroundImage = 'url("' + String(g.cover).replace(/"/g, '%22') + '")';
        next.classList.add('has-img');
      } else {
        next.style.backgroundImage = '';
        next.classList.remove('has-img');
      }
      next.style.opacity = '1';
      prev.style.opacity = '0';
      A.bgFlip = !A.bgFlip;
      // 环形主页的背景是游戏封面，同样要做亮度自适应（亮封面 → 顶栏/标题转深色）
      if (typeof syncTone === 'function') syncTone(g.cover || null);
    }
  }

  /* ---------- 无极滚动：target 目标位 + pos 帧间指数收敛（不吸附到整格） ---------- */
  const DAMP = 12;        // 收敛阻尼：越大越跟手，越小越绵（12 ≈ 80ms 时间常数）
  const FLING_DECAY = 3.4; // 松手甩动的速度衰减（1/s）

  // 设定目标位并启动平滑追赶；snap=true 时精确停在整数格（点选/键盘用）
  function glideTo(target) {
    A.target = target;
    A.moving = true;
    A.lastT = 0;
    startLoop();
  }

  function startLoop() {
    if (!A.raf) A.raf = requestAnimationFrame(tick);
  }

  // 动画期间把背景交叉淡入推迟到停下再做：穿越多次卡片时 blur 重算非常吃 GPU
  function settle() {
    A.moving = false;
    A.vel = 0;
    A.lastT = 0;
    if (A.bgPending) { A.bgPending = false; A.shown = -1; }
    render();
    updateHero(true);
  }

  function tick(now) {
    A.raf = null;
    if (A.drag) { A.lastT = now; A.raf = requestAnimationFrame(tick); return; }
    const dt = clamp((now - (A.lastT || now)) / 1000, 0.001, 0.05);
    A.lastT = now;

    if (A.vel) {
      A.target += A.vel * dt;
      A.vel *= Math.exp(-FLING_DECAY * dt);
      if (Math.abs(A.vel) < 0.04) A.vel = 0;
    }
    const diff = A.target - A.pos;
    if (!A.vel && Math.abs(diff) < 0.0015) {
      A.pos = A.target;
      settle();
      return;
    }
    A.pos += diff * (1 - Math.exp(-DAMP * dt));
    render();
    updateHero();
    A.raf = requestAnimationFrame(tick);
  }

  /* ---------- 指针 ---------- */
  function onDown(e) {
    if (!A.enabled) return;
    if (e.target.closest('.arc-btn')) return;
    A.el.setPointerCapture(e.pointerId);
    A.vel = 0;
    A.moving = false;
    A.drag = {
      x0: e.clientX, pos0: A.pos, moved: 0, v: 0,
      lastX: e.clientX, lastT: e.timeStamp,
      hit: e.target.closest('.arc-card')
    };
    A.el.classList.add('dragging');
  }

  function onMove(e) {
    const d = A.drag;
    if (!d) return;
    const dx = e.clientX - d.x0;
    d.moved = Math.max(d.moved, Math.abs(dx));
    A.pos = d.pos0 - dx / A.V.pitch;
    A.target = A.pos;                 // 拖动时目标位跟着手指走，松手后从这里接管
    const dt = (e.timeStamp - d.lastT) / 1000;
    if (dt > 0.004) {
      d.v = -(e.clientX - d.lastX) / A.V.pitch / dt;
      d.lastX = e.clientX;
      d.lastT = e.timeStamp;
    }
    render();
    updateHero();
  }

  function onUp() {
    const d = A.drag;
    if (!d) return;
    A.drag = null;
    A.el.classList.remove('dragging');
    const N = A.games.length;
    if (d.moved < 6) {
      const card = d.hit;
      if (card && N) {
        const i = +card.dataset.i;
        let delta = ((i - A.pos) % N + N) % N;
        if (delta > N / 2) delta -= N;
        if (Math.abs(delta) >= 0.5) glideTo(A.pos + delta);
        // 点中间那张也只聚焦，不启动——避免误触直接拉起游戏
      }
      render();   // 拖动期间关掉的 filter 要恢复
      return;
    }
    // 松手：只把速度交给惯性，不吸附到整格 → 停在哪儿就是哪儿
    A.vel = clamp(d.v, -18, 18);
    A.moving = true;
    A.lastT = 0;
    startLoop();
  }

  /* ---------- 滚轮：只改目标位，帧间平滑追赶（无极） ---------- */
  function onWheel(e) {
    if (!A.enabled || !A.games.length) return;
    e.preventDefault();
    const dlt = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    A.vel = 0;
    A.target += dlt / 260;
    A.moving = true;
    A.lastT = 0;
    startLoop();
  }

  /* ---------- 键盘：一次一格，精确停在整数位 ---------- */
  function onKey(e) {
    if (!A.enabled || !A.games.length) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      A.vel = 0;
      glideTo(Math.round(A.target) + dir);
    } else if (e.key === 'Enter') {
      const g = A.games[curIndex()];
      if (g) window.dispatchEvent(new CustomEvent('arc-launch', { detail: g }));
    }
  }

  /* ---------- 对外 ---------- */
  const ArcView = {
    init,
    setGames(list) {
      A.games = Array.isArray(list) ? list.slice() : [];
      if (!A.built) init();
      buildCards();
      // 保持当前聚焦项（如果有）
      if (!A.games.length) { A.pos = 0; A.shown = -1; return; }
      if (A.enabled) {
        layout();
        render();
        updateHero(true);
      }
    },
    setStats(map) {
      window.__arcStats = map || {};
      if (A.enabled) updateHero(true);
    },
    show() {
      if (!A.built) init();
      A.enabled = true;
      A.el.hidden = false;
      document.body.classList.add('layout-arc');
      layout();
      // 打开时对齐到最近一格，避免以「半张卡」的偏移开场
      A.pos = A.target = Math.round(A.pos);
      A.vel = 0;
      A.moving = false;
      render();
      updateHero(true);
    },
    hide() {
      A.enabled = false;
      if (A.el) A.el.hidden = true;
      document.body.classList.remove('layout-arc');
      if (A.raf) { cancelAnimationFrame(A.raf); A.raf = null; }
      A.vel = 0;
      A.moving = false;
      A.drag = null;
    },
    isEnabled() { return A.enabled; },
    // 封面大小：0.8 ~ 1.5 倍
    setScale(v) {
      const next = clamp(Number(v) || 1, 0.7, 1.8);
      if (next === A.V.scale) return;
      A.V.scale = next;
      if (A.enabled) { layout(); render(); }
    },
    currentIndex: curIndex
  };

  window.ArcView = ArcView;
})();

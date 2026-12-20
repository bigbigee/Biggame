/* 手柄 / 摇杆操控：把标准 Gamepad 映射成键盘事件。
   这样游戏中心、天马G 游戏库原有的 keydown 逻辑（方向键选、Enter 启动、Esc 返回）零改动就能用手柄。
   按键：十字键/左摇杆 = 方向，A = Enter(确认/启动)，B = Esc(返回)，LB/RB = 左右，Start = 全屏(F11)。

   两个关键保护（解决「按 A 退出游戏后又被自动启动一次」）：
   1) 只有方向键连发，A/B/Start 只在「按下的那一帧」触发一次，按住不会重复；
   2) 窗口重新获得焦点（游戏退出、切回本窗口）时先 disarm，
      必须等所有键回中且过了锁定期才重新接受输入 —— 手柄还按着的那一下不会漏进来。 */
(function () {
  const DEAD = 0.55;          // 摇杆死区
  const FIRST = 380;          // 按住后首次重复延迟（ms）
  const AGAIN = 135;          // 之后每次重复间隔（ms）
  const AXES = [
    [0, 'ArrowLeft', 'ArrowRight'],
    [1, 'ArrowUp', 'ArrowDown'],
  ];
  const BTN_DIRS = [
    [12, 'ArrowUp'], [13, 'ArrowDown'], [14, 'ArrowLeft'], [15, 'ArrowRight'],
    [4, 'ArrowLeft'], [5, 'ArrowRight'],
  ];
  const BTN_KEYS = [
    [0, 'Enter'], [1, 'Escape'], [9, 'F11'],
  ];
  // 只有方向键允许连发；Enter/Escape 连发正是「按住 A 连续启动游戏」的元凶
  const REPEATABLE = { ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1 };

  const held = Object.create(null);   // key -> { next }
  const DIRS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'];

  let armed = true;                   // 是否接受输入（必须所有键回中才重新武装）
  let lockUntil = 0;

  function lock(ms) {
    armed = false;
    lockUntil = performance.now() + (ms || 700);
  }
  window.__gpLock = lock;             // 页面在「启动游戏」后可主动上锁

  function fire(code) {
    const el = document.activeElement;
    const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
    // 正在输入框里打字时只放行 Esc / F11，别把方向键和回车吃掉
    if (typing && DIRS.indexOf(code) >= 0) return;
    document.dispatchEvent(new KeyboardEvent('keydown', {
      key: code, code: code, keyCode: 0, bubbles: true, cancelable: true
    }));
  }

  function poll() {
    const now = performance.now();
    const map = Object.create(null);
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (let n = 0; n < pads.length; n++) {
      const p = pads[n];
      if (!p || !p.connected) continue;
      for (let k = 0; k < AXES.length; k++) {
        const v = p.axes[AXES[k][0]] || 0;
        if (v < -DEAD) map[AXES[k][1]] = true;
        else if (v > DEAD) map[AXES[k][2]] = true;
      }
      for (let k = 0; k < BTN_DIRS.length; k++) {
        const b = p.buttons[BTN_DIRS[k][0]];
        if (b && b.pressed) map[BTN_DIRS[k][1]] = true;
      }
      for (let k = 0; k < BTN_KEYS.length; k++) {
        const b = p.buttons[BTN_KEYS[k][0]];
        if (b && b.pressed) map[BTN_KEYS[k][1]] = true;
      }
    }

    const anyPressed = Object.keys(map).length > 0;
    if (!armed) {
      // 必须「全部松开 + 过了锁定期」才重新武装；松手前按下的输入一律丢掉
      if (!anyPressed && now >= lockUntil) armed = true;
      else {
        for (const c in held) delete held[c];
        requestAnimationFrame(poll);
        return;
      }
    }

    // 按下的：首次立即触发；只有方向键在按住时连发
    for (const code in map) {
      const h = held[code];
      if (!h) { fire(code); held[code] = { next: now + FIRST }; }
      else if (REPEATABLE[code] && now >= h.next) { fire(code); h.next = now + AGAIN; }
    }
    // 松开的：清掉重复状态
    for (const code in held) if (!map[code]) delete held[code];

    requestAnimationFrame(poll);
  }

  // 焦点变化最容易出事：刚退出游戏 / 刚切回窗口，先上锁等玩家松手
  window.addEventListener('blur', () => lock(1200));
  window.addEventListener('focus', () => lock(450));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) lock(450); });

  window.addEventListener('gamepadconnected', (e) => {
    try { console.log('[gamepad] 已连接：' + (e.gamepad && e.gamepad.id)); } catch { /* ignore */ }
    lock(500);
  });
  requestAnimationFrame(poll);
})();

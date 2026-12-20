/* APGA 液态玻璃 —— 基于 apple-liquid-glass-webgl 的统一初始化
 * 页面通过 <body data-page="app|game"> 声明身份；
 * WebGL2 不可用时库自动降级（元素标记 data-liquid-glass="fallback"，CSS 原样保留）。
 */
import { LiquidGlass } from './liquid-glass/index.js';

const page = document.body.dataset.page || 'app';

const CONFIG = {
  app: {
    host: '.panel',
    targets: '.searchbox',
    zIndex: 1,
    tint: 0.26,
    tintTone: 'dark',   // 深色面板上用浅色 tint 会糊成一块白斑，搜索框文字都看不清
    frost: 0.22,
  },
  game: {
    host: '.gapp',
    targets: '.glogo, .gchip, .gadd, .gmore, .glaunch',
    zIndex: 2,
    tint: 0.3,
    tintTone: 'dark',
    frost: 0.2,
  }
};

function init() {
  // 液态玻璃层整体停用：它的接触阴影会在封面带上方糊出一条横贯全窗的暗带，
  // 且 V2 材质没有可关掉阴影的参数。按钮统一走 game.css 里的纯 CSS 玻璃，观感一致、更省 GPU。
  return;
  const cfg = CONFIG[page];
  const host = document.querySelector(cfg.host);
  if (!host) return;
  if (typeof LiquidGlass.isSupported !== 'function' || !LiquidGlass.isSupported()) return;

  try {
    const glass = new LiquidGlass(host, {
      targets: cfg.targets,
      tint: cfg.tint,
      tintTone: cfg.tintTone,
      frost: cfg.frost,
      zIndex: cfg.zIndex,
      maxDpr: 1.5,
      material: { refraction: 72, dispersion: 2, shadow: 0 },   // shadow:0 去掉玻璃底部的投影带
    });
    window.__apgaGlass = glass;
    glass.ready.then(() => {
      document.documentElement.classList.add('liquid-glass-on');
      // 首次扫描图标落位后重绘一次折射
      setTimeout(() => LiquidGlass.refreshAll(), 600);
    }).catch(() => { /* ignore */ });
  } catch (e) {
    console.warn('liquid glass init failed:', e);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

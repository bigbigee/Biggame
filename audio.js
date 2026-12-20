/* audio.js —— 系统默认音频输出自动切换（游戏启动切耳机、退出切回）
 *
 * 依赖：vendor/audio/AudioDeviceCmdlets.dll（MIT，PowerShell 模块，内部走 PolicyConfig COM，
 *       一次调用同时设置 eConsole / eMultimedia / eCommunications 三个角色）。
 * 为什么要拉 PowerShell：Electron 没有 COM 绑定，切默认端点必须用未文档化的 IPolicyConfig，
 *       直接 Add-Type 编译 C# 会被安全策略拦；这里用现成的托管 DLL，免编译。
 *
 * 设计要点：
 *   - 只在「游戏开始 / 结束」的边界动手，游戏运行期间绝不纠正用户的手动修改
 *   - 目标设备不存在（耳机没插）→ 跳过并记日志，不强行接管
 *   - 每次切换都会先记下「切换前的设备」，恢复时优先回它（其次是配置里的 idleDevice）
 */
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');
const { app } = require('electron');

const VENDOR = app.isPackaged
  ? path.join(process.resourcesPath, 'app.asar.unpacked', 'vendor', 'audio')
  : path.join(__dirname, 'vendor', 'audio');
const DLL = path.join(VENDOR, 'AudioDeviceCmdlets.dll');

let getCfg = () => ({});
let saveCfg = () => {};
let session = null;          // { key, label, prevId, prevName, at }
let queue = Promise.resolve(); // PowerShell 调用串行化，避免并发抢设备

function logPath() {
  try { return path.join(app.getPath('userData'), 'audio-switch.log'); } catch { return ''; }
}
function log(msg) {
  const line = '[' + new Date().toISOString().replace('T', ' ').slice(0, 19) + '] ' + msg;
  try {
    const p = logPath();
    if (p) {
      // 只留最近 300 行，避免无限增长
      let old = '';
      try { old = fs.readFileSync(p, 'utf8'); } catch { /* 首次 */ }
      const lines = (old + line + '\n').split('\n');
      fs.writeFileSync(p, lines.slice(Math.max(0, lines.length - 301)).join('\n'));
    }
  } catch { /* 日志失败不影响功能 */ }
  console.log('[audio] ' + msg);
}

function ps(script) {
  return new Promise((resolve) => {
    const env = Object.assign({}, process.env, { APGA_AUDIO_ID: process.env.APGA_AUDIO_ID || '' });
    const p = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, env });
    let out = '', err = '';
    const timer = setTimeout(() => { try { p.kill(); } catch { /* ignore */ } }, 12000);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: String(e.message || e) }); });
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, out: out.trim(), err: err.trim() });
    });
  });
}

function q(p) { return "'" + String(p).replace(/'/g, "''") + "'"; }

// 中文设备名必须让脚本输出 UTF-8，否则 Node 侧按 UTF-8 读到的是乱码（下拉框里全是方块）
const UTF8 = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8";

const LIST_SCRIPT = [
  UTF8,
  "Import-Module " + q(DLL) + " -ErrorAction Stop",
  "@(Get-AudioDevice -List | Where-Object { $_.Type -eq 'Playback' } | ForEach-Object {",
  "  [PSCustomObject]@{ id = $_.ID; name = $_.Name; default = [bool]$_.Default } }) | ConvertTo-Json -Compress"
].join('\n');

const SET_SCRIPT = [
  UTF8,
  "Import-Module " + q(DLL) + " -ErrorAction Stop",
  "Set-AudioDevice -ID $env:APGA_AUDIO_ID -ErrorAction Stop | Out-Null",
  "(Get-AudioDevice -Playback).Name"
].join('\n');

/* 串行执行，避免两次切换互相打断 */
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

async function list() {
  if (!fs.existsSync(DLL)) return { ok: false, error: '缺少 vendor/audio/AudioDeviceCmdlets.dll', devices: [] };
  return serial(async () => {
    const r = await ps(LIST_SCRIPT);
    if (!r.ok) return { ok: false, error: r.err || ('退出码 ' + r.code), devices: [] };
    try {
      const raw = JSON.parse(r.out);
      const arr = Array.isArray(raw) ? raw : [raw];
      return { ok: true, devices: arr.filter((d) => d && d.id && d.name) };
    } catch (e) {
      return { ok: false, error: '解析设备列表失败：' + String(e.message || e), devices: [] };
    }
  });
}

async function setById(id) {
  if (!id) return { ok: false, error: '未指定设备' };
  return serial(async () => {
    const old = process.env.APGA_AUDIO_ID;
    process.env.APGA_AUDIO_ID = id;
    const r = await ps(SET_SCRIPT);
    if (old === undefined) delete process.env.APGA_AUDIO_ID; else process.env.APGA_AUDIO_ID = old;
    if (!r.ok) return { ok: false, error: r.err || ('退出码 ' + r.code) };
    return { ok: true, name: r.out };
  });
}

/* ---------- 配置 ---------- */
function audioCfg() {
  const cfg = getCfg() || {};
  if (!cfg.audio) cfg.audio = defaultCfg();
  return cfg.audio;
}
function defaultCfg() {
  return { on: false, idleId: '', idleName: '', gameId: '', gameName: '', games: {}, gameDev: {}, pegasus: true, restoreDelayMs: 0 };
}
function ensureCfgShape() {
  const a = audioCfg();
  for (const k of ['games', 'gameDev']) if (!a[k] || typeof a[k] !== 'object') a[k] = {};
  if (typeof a.on !== 'boolean') a.on = false;
  if (typeof a.pegasus !== 'boolean') a.pegasus = true;
  if (typeof a.restoreDelayMs !== 'number') a.restoreDelayMs = 0;
  return a;
}
function gameWanted(key) {
  const a = ensureCfgShape();
  if (!a.on) return false;
  return !!a.games[key];
}
function deviceFor(key) {
  const a = ensureCfgShape();
  return (a.gameDev && a.gameDev[key]) || a.gameId || '';
}

/* ---------- 边界：开始 / 结束 ---------- */
async function onGameStart(key, label) {
  try {
    if (!gameWanted(key)) return;
    if (session) return;                       // 已在会话里，别重复切
    const target = deviceFor(key);
    if (!target) { log('未配置游戏设备，跳过（' + (label || key) + '）'); return; }
    const l = await list();
    if (!l.ok) { log('枚举设备失败：' + l.error); return; }
    const t = l.devices.find((d) => d.id === target);
    if (!t) { log('目标设备不存在（耳机没插？）→ 跳过：' + target); return; }
    const cur = l.devices.find((d) => d.default);
    session = { key, label: label || key, prevId: cur ? cur.id : '', prevName: cur ? cur.name : '', at: Date.now() };
    const r = await setById(target);
    if (r.ok) log('▶ 游戏启动「' + session.label + '」→ 切到 ' + (r.name || t.name) + '（原 ' + (session.prevName || '未知') + '）');
    else { log('✗ 切换失败：' + r.error); session = null; }
  } catch (e) { log('onGameStart 异常：' + String(e.message || e)); }
}

function onGameEnd(key) {
  if (!session) return;
  if (key && session.key !== key) return;      // 不是这局游戏触发的，不恢复
  const s = session;
  session = null;
  const a = ensureCfgShape();
  const back = a.idleId || s.prevId;
  const wait = Math.max(0, Number(a.restoreDelayMs) || 0);
  const run = async () => {
    if (!back) { log('■ 游戏退出，但没有可恢复的设备，跳过'); return; }
    const r = await setById(back);
    log(r.ok ? '■ 游戏退出「' + s.label + '」→ 恢复 ' + (r.name || a.idleName || back)
      : '✗ 恢复失败：' + r.error);
  };
  if (wait) setTimeout(run, wait); else run();
}

/* detached 启动（如外部模拟器）：用 pid 探活兜底 */
function watchPid(pid, key) {
  if (!pid) return;
  const t = setInterval(() => {
    let alive = true;
    try { process.kill(pid, 0); } catch (e) { alive = e.code !== 'ESRCH'; }
    if (!alive) { clearInterval(t); onGameEnd(key); }
  }, 4000);
  if (t.unref) t.unref();
}

/* 没有 pid 的启动方式（Steam 协议 / 文件夹快捷方式）：按 exe 名轮询，全部消失即恢复 */
function watchByName(names, key) {
  const list = (names || []).filter(Boolean).map((n) => String(n).toLowerCase());
  if (!list.length) { log('拿不到可监控的进程名，本次不做自动恢复'); return; }
  let miss = 0;
  const t = setInterval(() => {
    execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 8 << 20 }, (err, out) => {
      if (err) return;
      const low = String(out).toLowerCase();
      const alive = list.some((n) => low.indexOf('"' + n + '"') >= 0);
      if (alive) { miss = 0; return; }
      if (++miss >= 2) { clearInterval(t); log('进程全部退出（进程名判定）'); onGameEnd(key); }
    });
  }, 6000);
  if (t.unref) t.unref();
}

/* 全局进程监视：不管游戏是从 APGA 启动、还是从 Steam/桌面快捷方式启动，都能识别进入/退出。
   设置页勾选的每个游戏都映射到一组 exe 名，5 秒扫一次 tasklist，出现即切换、全消失即恢复。 */
let targets = [];
let monTimer = null;
const aliveMap = new Map();

function pollTargets() {
  execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 8 << 20 }, (err, out) => {
    if (err) return;
    const low = String(out).toLowerCase();
    for (const t of targets) {
      const alive = t.names.some((n) => low.indexOf('"' + String(n).toLowerCase() + '"') >= 0);
      const was = !!aliveMap.get(t.key);
      if (alive === was) continue;
      aliveMap.set(t.key, alive);
      if (alive) {
        log('检测到进程：' + t.label + '（' + t.names.join('/') + '）');
        onGameStart(t.key, t.label);
      } else {
        log('进程已退出：' + t.label);
        onGameEnd(t.key);
      }
    }
  });
}

// list: [{ key, label, names: ['cs2.exe', ...] }]
function setTargets(list) {
  targets = (list || []).filter((t) => t && t.key && Array.isArray(t.names) && t.names.length);
  if (monTimer) { clearInterval(monTimer); monTimer = null; }
  aliveMap.clear();
  if (!targets.length) { log('进程监视：没有需要监视的游戏'); return; }
  log('进程监视：' + targets.length + ' 款（' + targets.map((t) => t.label).join('、') + '），每 5 秒检查一次');
  monTimer = setInterval(pollTargets, 5000);
  if (monTimer.unref) monTimer.unref();
  setTimeout(pollTargets, 800);
}

function state() {
  const a = ensureCfgShape();
  return { cfg: a, session: session ? { key: session.key, label: session.label, prevName: session.prevName } : null, dllOk: fs.existsSync(DLL) };
}

function init(opts) {
  getCfg = opts.getCfg;
  saveCfg = opts.save || (() => {});
  try { ensureCfgShape(); } catch { /* 配置还没准备好 */ }
  log('音频切换模块已加载，DLL=' + (fs.existsSync(DLL) ? 'ok' : '缺失'));
}

module.exports = { init, list, setById, onGameStart, onGameEnd, watchPid, watchByName, setTargets, state, gameWanted, deviceFor, ensureCfgShape, defaultCfg };

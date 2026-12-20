const { contextBridge, ipcRenderer } = require('electron');

// 本应用只剩「游戏中心」（Biggame）：只暴露游戏中心用得到的接口
contextBridge.exposeInMainWorld('appcenter', {
  // 配置
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  // 背景亮度采样（游戏中心自适应配色）
  bgTone: (src) => ipcRenderer.invoke('bg:tone', src),

  // 添加游戏
  addApp: () => ipcRenderer.invoke('add-app'),
  scanGamesFolder: () => ipcRenderer.invoke('scan-games-folder'),
  scanSteamGames: () => ipcRenderer.invoke('scan-steam-games'),
  askRestoreRemoved: (names) => ipcRenderer.invoke('ask-restore-removed', names),

  // 游戏中心窗口
  gameWinControl: (action) => ipcRenderer.send('game-win', action),
  isFullScreen: () => ipcRenderer.invoke('game:is-full'),
  launchGame: (item) => ipcRenderer.invoke('launch-game', item),
  gameMenu: (item) => ipcRenderer.invoke('game-menu', item),
  pickGameArt: (id, kind) => ipcRenderer.invoke('pick-game-art', id, kind),
  updateGameTarget: (id) => ipcRenderer.invoke('update-game-target', id),
  saveGameArt: (id, fileName, u8, kind) => ipcRenderer.invoke('save-game-art', id, fileName, u8, kind),
  onGameStats: (cb) => ipcRenderer.on('game:stats', (_e, s) => cb(s)),
  onGameMenuAction: (cb) => ipcRenderer.on('game-menu-action', (_e, p) => cb(p)),
  onToast: (cb) => ipcRenderer.on('toast:show', (_e, m) => cb(m)),

  // 音频输出自动切换
  audioInfo: () => ipcRenderer.invoke('audio:info'),
  audioSet: (id) => ipcRenderer.invoke('audio:set', id)
});

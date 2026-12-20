# Biggame

一个 Windows 游戏启动器 / 游戏中心，基于 Electron。深色界面、背景自适应配色，所有游戏收在一张封面墙上，选中即启动。

<img src="assets/icon.png" width="128" alt="Biggame icon">

![Biggame 主界面](docs/screenshots/home.jpg)

## 界面

<table>
<tr>
<td><img src="docs/screenshots/arc.jpg" alt="环形主页"><br><sub>环形主页</sub></td>
<td><img src="docs/screenshots/settings.jpg" alt="设置"><br><sub>设置 · 外观与音频自动切换</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/art.jpg" alt="封面与背景"><br><sub>封面与背景自定义</sub></td>
<td><img src="docs/screenshots/drawer.jpg" alt="游戏库排序"><br><sub>游戏库排序</sub></td>
</tr>
</table>

## 功能

- **游戏库**：扫描本地文件夹、导入 Steam 库，也可手动添加 exe 或快捷方式；封面与背景图可自定义，支持 3:4 封面、16:9 静态图 / mp4 / webm 视频背景
- **主页**：经典 / 环形两种主页风格，封面大小可调，自适应窗口尺寸
- **启动**：记录游玩时长与最近游玩时间，退出后自动更新
- **音频自动切换**：游戏启动时切到耳机、退出后切回扬声器，可按游戏单独勾选
- **手柄操控**：主页按钮、设置面板、弹窗都能用手柄导航 —— `A` 确认、`B` 返回、`Start` 全屏
- **背景自适应**：读取背景画面亮度，自动切换文字与按钮配色，亮底也清晰可读
- **窗口**：无边框窗口、真全屏（盖住任务栏）、`Esc` 退出全屏、`F11` 切换全屏

## 安装

到 **[Releases](https://github.com/bigbigee/Biggame/releases)** 下载最新的安装包（`Biggame.Setup.x.y.z.exe`），双击安装即可。

当前版本：**2.0.3**

## 开发

```bash
npm install          # 国内建议加 --registry=https://registry.npmmirror.com
npm start            # 运行 (electron .)
npm run dist         # 打包 NSIS 安装程序 → dist/
```

依赖：Electron 33、`ffmpeg-static`（视频背景抽帧）、`koffi`（Win32 API / 图标提取）、`pinyin-match`（拼音搜索）、`pngjs`。音频切换使用 `vendor/audio/AudioDeviceCmdlets.dll`（MIT 许可）。

调试开关（启动前设环境变量）：

| 变量 | 作用 |
|---|---|
| `APGA_DIAG=1` | 诊断模式，跳过部分正常启动流程便于抓取 |
| `APGA_ASHOT=<路径>` | 启动后自动截图到指定 png |

## 目录结构

```
main.js               主进程：窗口、游戏管理、启动、扫描、IPC
preload.js            预加载桥接 (window.appcenter)
audio.js              音频输出自动切换
icon-extractor.js     图标提取子进程（隔离原生崩溃）
renderer/
  game.html / game.js / game.css   游戏中心主页
  arc.js                           环形主页视图
  gamepad.js                       手柄输入与焦点导航
  liquid-glass/                    液态玻璃渲染（当前停用，改用纯 CSS 玻璃）
assets/               图标与打包资源
vendor/               第三方运行时资源
```

## 许可

仅供学习与个人使用。

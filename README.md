# 猫鲸桌宠（catwhale-pet）

一只**透明无边框的 Windows 桌面宠物**：角色素材由绿幕视频抠像 → 统一画布对齐 → 编码成带 alpha 的 VP9 WebM，
再由一个 Electron 应用（透明窗、点击穿透、状态机、SAO 风格菜单、DeepSeek 聊天面板、Everything 文件搜索）驱动。

| | |
|---|---|
| **便携包** | [下载最新 Windows x64 版](https://github.com/timevisitor/catwhale-pet/releases/latest) · 下载 `catwhale-pet-v版本号-win-x64.zip`，完整解压后启动 `桌宠.exe`。轻量版选同一发布页的 `catwhale-poc` 包 |
| **内置动画** | v0.8.7 重制了 28 段动作，并为摇尾、打盹、坐椅和看书补齐 10 段进出过渡。拖动可立即打断，第三方皮肤无需修改。 |
| **贴边爬行** | 右击托盘 → 贴边爬行 → 纯探头 / 领结。左键点一下掉头，拖动可提起，右键调范围、速度和大小或返回普通桌宠。也可用参数 `--edge-head`、`--edge-crawl` 直接进入。 |
| **皮肤编辑器** | `skin-editor/启动编辑器.bat`（独立窗口程序，不装也能不用）：导入自己的动作视频、改触发逻辑与权重、自由调大小与宽高比例，保存后桌宠 2~3 秒自动换装 |
| **网页版演示** | 双击 `web/启动桌宠.bat`，或直接打开 `web/index.html`（网页版与桌面版共用同一套素材与状态机） |
| **许可证** | MIT |

运行环境：Windows 10/11 x64。**安装包不含任何 API key** —— key 由用户自己在设置面板里填，只存在本机
`%APPDATA%\桌宠\settings.json`（Windows 凭据加密）。

桌宠本体（宠物动画、菜单、拖动、托盘、硬件看板）**开箱即用**；另外两个功能各自需要一点本地准备，
桌宠会自己去找，找不到会在设置面板里给出明确提示：

| 功能 | 需要你准备 | 桌宠怎么找 |
|---|---|---|
| 文件搜索 | 装 [Everything](https://www.voidtools.com) 并**保持运行**（Everything 本身不用做任何设置） | `es.exe`（Everything 官方命令行工具）**已随包附带**，不需要你另外下载；实例名 1.4 / 1.5 / 1.5a 自动识别 |
| DeepSeek 聊天 | 一份 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 仓库，**克隆后必须先装依赖**（官方 `pnpm install`，只 clone 不装依赖会报 `Cannot find package 'tsx'`）；Node.js 22.19+（22.x）或 24+；聊天启动会跳过不兼容的系统 Node 并退回 Electron 自带运行时，安装依赖则需要外部 Node 和 pnpm | 设置面板「浏览…」直接选仓库根目录最省事；或点「重新探测」按常见布局自动找（含 `git clone` 的默认布局 `<家目录>\deepseek-harness`、`Documents\GitHub\…`、各盘根目录，并会向下探一层）；也认环境变量 `DSH_HARNESS_REPO` |

## 功能

- **桌面走动（v0.7.0）**：在设置中框选区域，再开启自由巡游。聊天发送 `向左走`、`往右走 200 像素`、`停下` 即可本地控制，无需配置模型。巡游默认关闭。详见[桌面走动](docs/桌面走动.md)。
- **26 个状态的状态机**（v0.6.0 起含 8 个表情，v0.6.1 起含 2 段媒体演出）：待机 / 抓着 / 操作中 / 松手落下 / 睁眼摇尾 / 站立抬胳膊 / 闭眼摇尾 / 吃米饭 /
  坐椅摆腿 / 站着打盹 / 坐地大盆吃饭 / 原地跳高。
  **优先级＝拖动 > 固定片段循环（开启时）> 原自动状态链**。设置顶部可选择动作与起止秒数，预览后开启循环；关闭设置继续播放，停止后恢复自动行为，重启记住开关和区间。
  原自动状态优先级＝拖动 > 菜单打开 > 长任务 > 一次性动作 > 待机空闲阶梯（12 秒没人管就进入随机空闲行为）。
  新增的 4 个待机动作分两类：`坐椅摆腿`、`站着打盹` 是 loop，进长时间空闲的随机池（各带 weight）；
  `坐地大盆吃饭`、`原地跳高` 是一次性小动作，空闲时按概率触发、播完自动回待机。
- **摸摸头**（默认开启）在猫鲸待机或做空闲动作时，把鼠标放在头上，左右来回轻扫两次，无需按键。猫鲸会冒出小爱心，随机开心、害羞或闭眼摇尾。两次反馈至少间隔 6 秒。可在控制面板关闭「摸头互动」。
- **角色鼠标穿透**（桌面版，默认关闭）在托盘右键菜单或控制面板开启后，鼠标靠近时猫鲸会变淡，点击会落到下方窗口。面板和灵动岛仍可操作。要恢复角色互动，右键托盘图标取消勾选即可。桌面版会记住两个开关。
- **交互**：拖动搬家，单击随机互动，右键打开菜单。空格随机互动，H 显隐控制面板（大小 120~620px、播放速度 0.5~2.0x）。角色位置和大小自动记住。背景切换、透明背景和模拟长任务在「演示工具」中。
- **表情差分**（v0.6.0）：开心 / 害羞 / 生气 / 难过 / 惊讶 / 思考 / 得意 / 打招呼 8 段动画。聊天回复按语气自动演一次（动作描写 > 表情符号 > 关键词，「不难过」这类否定不算），第一次打开聊天会挥手打招呼；右键菜单「动作 → 表情」可手动点播，「聊天时演表情」可关。拖动时让位给「抓着」，深夜降速不作用于表情。
- **灵动岛**（v0.7.1，默认开启）：桌宠头顶的一枚气泡。没事时是一颗小球，有微信/QQ 新消息、听音乐、看视频时展开成胶囊——
  音乐显示歌名与**实时波形 + 逐句歌词**，视频显示标题，消息显示发信人与内容。
  位置由**角色位移事件驱动、按帧跟随**：拖动、走动、换桌面、换大小都贴着头顶走（实测 500px/s 拖动时落点误差中位 1px、最大 5px），
  静止时一次都不重摆（呼吸和摆尾不会被当成移动）。**球/胶囊可直接拖动**摆到顺手的位置，松手记进 `island.json`，重启还原。
- **媒体演出**（v0.6.1，默认关闭）：系统在放媒体时跟着演——看视频 → 侧坐在地上看电视，听音乐 → 拿着麦克风唱歌。
  设置面板最上方「🎬 媒体演出」开关，另有实时状态行与「现在试试」按钮（不常驻也能读一次）。
  **探测只用 Windows 系统媒体会话 + 音频输出电平，不截屏、不联网、不上传**；演 3 遍歇 24 秒，避免长时间看片变成复读机。
  实测坑：网易云不注册系统媒体会话（只能靠音频电平发现）；Edge 播 B 站视频会自称「音乐」，故按站点判定而不信播放类型。
- **点击穿透**：角色以外的区域完全不挡鼠标，和平时一样操作电脑。
- **右键菜单**（SAO 风格）：卡片式菜单 + 子菜单，Esc 关闭，贴边自动翻面、出屏自动夹回；
  **菜单因左边放不下而翻到角色右侧时，抬手动画会自动水平镜像**，手始终指向菜单那一侧（脚不动、位置不变）。
- **DeepSeek 聊天**（`Ctrl+Shift+D`）：背后是真·agent 运行时，流式文本 + 工具调用卡片 + 计时 + 取消。
- **文件搜索**（`Ctrl+Shift+F`）：走 Everything 官方命令行 `es.exe`（随包附带），不改动你的 Everything 设置。
- **托盘**：控制面板 / 大小 / 开机自启 / 设置 / 退出。
- **皮肤系统**（v0.2.0）：动作素材外置到 `%APPDATA%\桌宠\skins\<皮肤>\`，`skin.json` 里存每个动作的名称、
  触发角色、权重、播放模式与速率、缩放（整体 + 宽/高分开）和位移。桌宠每 2.5 秒比对 `skin.json` 的修改时间，
  变了就地重载页面——**换装不用重启桌宠**；皮肤被删掉会自动退回内置素材，**内置素材一个字节都没动**。
  配套的独立编辑器见 `skin-editor/`。
- **Agent 看板**（v0.4.0）：本机正在跑的 AI Agent（Hermes / ChatGPT Codex / Claude Code / OpenClaw /
  MiMoCode / WorkBuddy / DeepSeek Harness，或任何程序 `POST /state`）的实时状态会映射成桌宠的动作——
  有 Agent 在干活就演「操作中」、等你确认就「举手」、结束「跳一下」、报错「晕菜」。
  桌宠旁出现小胶囊（`● Hermes 3`），点开是会话卡片列表：**点卡片选中、再点展开详情**
  （Agent / 会话 / 状态 / 当前工具 / 目录 / 来源 / 最后一句），头部一键静音。
  状态入口是本地 `127.0.0.1:8770/state`（只绑本机、不开放局域网）；Hermes 一条命令接上
  （`node tools/dock-install-hermes-hooks.js`，写前备份并自检），Codex / Claude Code 直接读会话日志跟随，
  v0.8.6 起，DeepSeek Harness 可直接跟随本机桌面版与 CLI 的任务状态，无需一键部署。内置聊天仍走独立通道。详见 `docs/Agent看板.md`。
- **作息导演层**（v0.3.0）：空闲行为不再是一颗骰子，而是「时钟节律 × CPU 负载」两层的倍率。
  7 个时段（清晨/上午/中午/下午/下班/晚上/深夜）各自给每个动作一个倍率（0 = 不出，1 = 原权重，>1 = 更常出），
  时段边界前后各 10 分钟交叉渐变，**不会整点硬切**；CPU 走 EMA 平滑 + 三档滞回（安静/常态/热闹）+ 90 秒最短停留，
  **只调权重和节奏、绝不直接抢状态**——所以负载抖动不会让桌宠抽搐；CPU 热闹时演「晕菜」，同时降低自己的开销。
  配置在 `%APPDATA%\桌宠\director.json`（皮肤目录里放一份可覆盖），`enabled:false` 一键回到老的固定权重。
  离线可复算：`node tools/simulate-day.js --hours 24` 把一天压成几十秒跑完并输出时间线 + 8 条断言。
- **游戏模式**（v0.4.1）：检测到腾讯 ACE（`SGuard64.exe` / `SGuardSvc64.exe` / `ACE-Tray.exe`）、
  EasyAntiCheat、BattlEye、Vanguard 在跑，桌宠自动进入游戏模式——卸掉全局鼠标钩子、释放全部热键、
  取消置顶并隐藏窗口、暂停视频解码与光标轮询；进程消失后自动恢复。托盘「🎮 游戏模式」可选自动/立即进入/关闭，
  `settings.json` 的 `gameMode.extraProcs` 可加自己的进程名。
  只保证「游戏期间桌宠没有这些系统级行为」（实测 Electron 的 `setIgnoreMouseEvents(forward:true)`
  会装 `WH_MOUSE_LL` 全局钩子，25 秒 1559 次回调），**不承诺反作弊一定不报**，也不做隐藏进程/伪装。
- **开机不卡 + Everything 自动适配**（v0.4.1）：自检不再用 `spawnSync` 跑 12 个 `where.exe`，
  改纯 JS 查 PATH + 异步并行 + 5 分钟缓存，开机主线程最长冻结从 **1184ms 降到 12~15ms**；
  便携版 Everything 由桌宠用 `Everything.exe -startup` 后台拉起并等 IPC 就绪（实测 4~8 秒），
  不用每次开机手点向导（`settings.json` → `everything.autoLaunch`，默认开）。

## 形象来源与致谢

角色的原始形象来自 B 站的二创作品，本项目做的是把它们的画面变成能跑的桌面宠物：

| 形象 | 来源 |
|---|---|
| 猫鲸 | B 站《[[deepseek] 人是猫？！](https://www.bilibili.com/video/BV1KmMy6tEJd/)》 UP：蒙德砍壬 |
| 鲸鱼娘 | B 站 UP：[ZipZipPipe](https://space.bilibili.com/4168597) 的空间 |

形象版权归原作者所有；本仓库的 **MIT 许可只覆盖代码与素材处理管线，不覆盖角色形象本身**。
若原作者对使用方式有异议，请联系仓库作者下架相关素材。

## 仓库结构

| 路径 | 说明 |
|---|---|
| `app/` | Electron 应用源码（`main.js` 主进程、`preload.js`、`harness-client.js` 运行时客户端、`sysinfo.js`、`tools/`） |
| `web/` | 网页版桌宠：`index.html` + 状态机 + **已抠像的透明 WebM**（`web/assets/video/`），不需要打包即可运行 |
| `app/renderer/` | 由 `web/` 同步生成（`npm run sync`），**不入库** |
| `key_clips.py` | 绿幕抠像：逐帧估背景绿度 → alpha → 去溢色，输出带 alpha 的 PNG 序列 |
| `build_sprites.py` | 对齐到统一画布 900×1500、鞋底基线 y=1450；边缘色扩散防绿边；跨片段尺度统一 |
| `encode_webm.py` | 编码 yuva420p / libvpx-vp9 透明 WebM，并生成状态机配置 `states.json` |
| `make_preview.py` | 出交付预览件（棋盘格背景的多状态预览 MP4 / 对比图） |
| `skin-editor/` | 独立皮肤编辑器（Electron 独立窗口）：导入动作视频 → 转 VP9 alpha WebM、命名与触发逻辑、缩放/宽高比例/位移、三条实测参考线；只通过 `%APPDATA%\桌宠\skins\` 与桌宠交换数据 |
| `pack_portable.py` / `pack_release.py` | 打便携版 / 发布版（发布版带个人信息与密钥门禁扫描） |
| `tools/` | 开发期自检脚本（渲染器通道检查、菜单几何检查等）；`tools/record/record.js` 是按分镜自动录演示素材的录制器（离屏渲染 + ffmpeg，不录屏、不暴露真实桌面，用法见文件头注释） |

> 说明：本仓库只含**独立 Electron 桌宠**这一条线。同一套素材还做过 Hermes 自带桌宠系统的图集包（8 列×9 行精灵表），
> 那部分脚本依赖开发机本地路径与中间产物，未纳入本仓库。

## 构建

```bash
# 桌面版：开发运行 / 打便携 exe
cd app && npm install
npm run start      # 先同步 renderer 再 electron .
npm run dist       # electron-builder 打单文件便携 exe

# 打包脚本版（不依赖 electron-builder，零额外下载）
python pack_portable.py     # → dist/桌宠/
python pack_release.py      # → dist/桌宠_发布版/ + zip（带个人信息门禁扫描）

# 网页版：不用构建，直接打开 web/index.html
```

素材管线（需要自备绿幕素材，仓库不含原始 MP4）：

```bash
python key_clips.py 素材 build/alpha            # 抠像
python build_sprites.py build/alpha build/sprite # 对齐
python encode_webm.py build/sprite web/assets/video  # 编码透明 WebM + states.json
```

## 版本记录

- **v0.7.1（灵动岛：桌宠头顶的消息/音乐/视频气泡）**
  - 新增独立小窗 `island.html`（640×150）：无事件时是球，有消息/音乐/视频时展开成胶囊，形变全在页面里做（逐帧改窗口尺寸会掉帧）。
  - 位置挂在**桌宠头顶**：取角色逐像素 alpha 网格里「第一个足够宽的行」当头顶（避开立绘上方那根呆毛），
    角色在窗口里移动、被拖动、换屏幕都跟着走；贴着屏幕边缘时窗口会被夹回，气泡内容与尖角会挪到角色那一侧。
  - 锚点**事件驱动**（v0.7.1 修订）：页面在 `place()`（拖动 / 自动走动 / 夹边 / 换尺寸的唯一出口）与动作切换时登记锚点，
    同一帧里合并成一次上报（latest-only），数值没变就不发；主进程收到即落位（1 DIP 门槛），**500ms 的内容轮询不再参与定位**。
    逐像素头顶识别只在「动作换了 / 距上次 1.2s」时做一次（60 帧移动只扫 1 次），呼吸与摆尾的锚点漂移按 2% 死区忽略。
    实测同一条轨迹（慢走 130px/s → 快拖 500px/s → 静止）：旧版落点误差中位 45px（快拖段 148px）、p95 253px、最大 337px，
    每 322ms 才挪一次；新版中位 0px、p95 4px、最大 5px，每 16.6ms（一帧）一次；静止期旧版仍在原地重复 setBounds 12 次/新版 0 次。
  - 拖动松手才把「角色局部锚点」写进 `island.json`：重启后第一帧（视频还没解出、量不到头顶）就落在上次的相对位置。
  - **球/胶囊可拖**（v0.7.1-r2）：按住岛、位移超过 4px 才进入拖动（单击/双击不被吃掉），主进程自己搬窗口；
    松手才把「整体偏移 `off`（逻辑像素）」写进 `island.json`，重启后按同一相对位置还原。
    球↔胶囊切换底边不动，所以拖到哪、收起/展开都不漂；贴边/跨屏**只夹取显示位置，永不回写偏移**，
    桌宠挪回屏内后精确回到 `锚点 + off`；静止时内容轮询不搬窗（实测 2.4s 内 0 次 setBounds）。
    与 Tauri 版同一套手势与落盘语义（`island.json` 的 `off: {x,y}`）。
  - 窗口**默认鼠标穿透**（`setIgnoreMouseEvents(true,{forward:true})`），页面按光标是否压在球/胶囊上上报，主进程才开交互。
  - 数据源全部复用现有链路：媒体走 `media-show` 的探测（SMTC + WASAPI），消息走 `infohub` 的 WinRT 通知源（**启动首轮只记基线**，不把历史通知当新消息弹），
    歌词走网易云公开接口（按歌名+歌手搜 id 再取 LRC，按「检测到开始播」累计秒数同步，时间显示成 `≈ m:ss`）。
  - 托盘菜单新增「🫧 灵动岛」：总开关 / 消息 / 音乐 / 视频 / 预览一条消息 / 回到桌宠头顶。
  - 视频态**不显示进度条**：实测 Edge/Chromium 的 SMTC 时间轴不更新（同一支视频连读两次 `pos` 都是 0.01），拿它画进度条必然错。
  - 修掉一个 Electron 侧专有坑：窗口重载后 `forward` 状态丢失 → 页面再也收不到 `mousemove`，命中上报断掉、窗口永久穿透；现在 `did-finish-load`/`did-navigate` 都重新挂一次。
  - 验收：位置合成图（球/胶囊挂在头顶、尖角指人）、静止 24/24 同一位置、胶囊上 `WS_EX_TRANSPARENT=no` / 空白处 `YES`、
    真实点击翻 pin、通知基线日志、歌词接口 3/3（43/46/59 行）+ 解析器单测、视频态无进度条。
- - **v0.7.0（桌面走动 / 范围巡游 / 聊天指令）**
  - 框选区域后可自由巡游；聊天里发「向左走」「往右走 200 像素」「停下」直接本地控制，不依赖模型。详见 docs/桌面走动.md。
- **v0.6.1（媒体演出：看视频 / 听音乐时跟着演）**
  - 新增 2 段演出动画：`看电视`（侧坐地上看屏幕方向，120 帧 / 5.00s）与 `唱歌`（举麦贴嘴，111 帧 / 4.63s），
    与原有动作同画布（900×1500）、同脚底基线，VP9 alpha。
  - 设置面板「🎬 媒体演出」开关，默认关闭；开启后系统在放媒体时自动演，演 3 遍歇 24 秒。
  - **探测用双层：WASAPI 判「谁在出声」，SMTC 判「歌还是片」**。实测网易云在播但系统媒体会话 0 条，只读会话会漏掉最主要的音乐场景。
  - 浏览器判据按站点（不轻信播放类型）：实测 Edge 播 B 站视频报 `PlaybackType=Music`，只看它会演成唱歌。
  - 开销：常驻探测 2 秒一次，单核 0.83%（1 秒一次为 2.4%，故默认 2 秒）；关掉开关即停进程、零开销。
  - 游戏模式自动停探测；拖拽/固定片段/聊天/表情优先级都高于媒体演出。
  - 验收：离线单测 41/41 + 14/14，状态机端到端 26/26，真机音视频 12/12，网易云真机 6/6，
    B 站视频专项 6/6，设置面板 19/19，**发布包与便携包真机冒烟各 21/21**。
- **v0.6.0（人格化表情差分）**
  - 新增 8 段表情动画：开心、害羞、生气、难过、惊讶、思考、得意、打招呼（本地 ComfyUI 出首帧与动画，BiRefNet 抠像，与原有动作同尺寸、同脚底基线）。
  - 聊天回复按语气自动演对应表情，约 3~5 秒后回到原状态；中性回复不演；首次打开聊天打招呼；右键菜单「动作 → 表情」可手动点播，「聊天时演表情」开关可关。
  - 你自己的皮肤不用改：皮肤里没写的动作沿用内置素材，新表情自动生效。
  - 离线单测：情绪识别 17/17；发布包与便携包端到端各 22/22（模拟 OpenAI 服务 + 读取真实播放中的视频），原有 API/角色卡端到端 36/36。
- **v0.5.1（角色卡编辑表单排版修复）**
  - 修复新建/编辑角色卡时多行输入框被压扁成不到一行（实测仅 13px 高）的问题：表单子项不再被压缩，多行框按用途给 2~5 行最小高度，可拖动拉高，内容超出时整个表单滚动。
  - 端到端新增布局断言（多行框 ≥2 行高、滚到底保存按钮完整可见），旧版判失败、新版通过；发布包端到端 36/36。
- **v0.5.0（直连 API + 角色卡）**
  - 设置新增「对话后端」：DeepSeek Harness（能用工具）或直连 API（OpenAI `/chat/completions` / Anthropic `/v1/messages` 两种格式，流式输出），key 用 Windows 凭据加密存本机。
  - 聊天窗口右上角「🎭 角色」：兼容 SillyTavern 角色卡（V1/V2/V3，PNG 与 JSON），支持拖拽导入、新建编辑、切换、导出 PNG/JSON；聊天记录按角色分开保存。
  - 卡里只有人设：导出与导入都走字段白名单，记忆、聊天记录、世界书和扩展数据一律不带，适合直接发给别人交换设定。
  - 人设按「身份 / 人设 / 场景 / 示例」分层拼进提示词（参考 Mieksido/surfcore），总预算 6000 字符，超出先砍示例、再砍场景。说明见 `docs/角色卡与直连API.md`。
  - 新增离线单测 12/12；真实包端到端 35/35（模拟 OpenAI/Anthropic 服务 + 真拖拽导入）；真实服务冒烟 DeepSeek 官方（OpenAI 格式）与 claude-sonnet-5（Anthropic 格式）通过。
- **v0.4.4（窗口恢复与多屏工作区校准）**
  - 修复透明窗口保留旧屏幕尺寸，导致拖动角色在屏幕内部被矩形边界裁掉的问题；显示器、缩放或任务栏工作区变化后自动重新校准，所选屏不可用时回退主屏。
  - 托盘新增「显示桌宠 / 恢复窗口」；再次启动、最小化恢复及退出游戏模式时恢复窗口并重新校准，游戏模式期间保持隐藏。
  - 保留原有角色位置、大小与皮肤，不在每次恢复时强制移到右下角；相同几何不重复调整。
  - 新增回归测试 11/11；真实包三条恢复路径 3/3、四屏切换及恢复检查 8/8、Windows 鼠标拖动检查 5/5 通过。未重启电脑验证下一次开机，也未物理拔插显示器。
- **v0.4.3（动画片段循环）**
  - 设置顶部新增动作选择、起止秒数、预览、开启/应用与停止；开启后固定循环选中的区间，关闭设置后继续播放，重启恢复。
  - 拖拽和游戏模式期间临时暂停，结束后恢复片段；循环优先于自动动作和 Agent 反馈，停止后恢复原行为。
  - 配置独立保存，不触发聊天运行时重启；实际时长和输入区间校验失败会明确提示。
- **v0.4.2（Agent 看板：修「输出中」僵尸会话）**
  - **现象**：看板会越堆越多，一度显示 33 个会话、其中 32 个停在「输出中」，最久一条挂着 839 分钟。
  - **根因**：`agent-dock.js` 的 `_expire()` 只给 `done/error/sleeping/working/waiting_user` 做过期，漏了
    `speaking` 与 `idle`。而 Hermes 会话被中断（`/stop`、Ctrl+C、关窗口、进程退出）时，收尾事件
    （`on_stream_end` / `agent_loop_stopped`）不会发出，最后一条推送停在 `on_stream_delta` —— 状态就永久卡住，直到桌宠重启。
  - **修**：新增 `staleSpeakingMs`（180 秒）与 `staleIdleMs`（300 秒）失联超时，与 `working`（150 秒）同一套判据。
    流式输出时 delta 间隔是秒级，180 秒足够松，不会误伤真在说话的会话。
  - **验收**：`dock-selftest.js` 42/42（新增 3 条断言）；拿当时真实的 33 条快照跑新规则 → 33 → 2（只剩真活跃的）；
    重打包重启后 3 分钟稳定在 1 条当前会话。
- **v0.4.1（启动性能 + Everything 自动适配 + 游戏模式）**
  - **开机不再卡主线程**：旧 `envTools()` 查 git/node/pnpm 每个工具先 `spawnSync` 4 次 `where.exe`
    再跑 `--version`，一次约 1.3s 且自检里调两遍，主进程同步阻塞 → 开机桌宠拖动/点击穿透/动画全卡。
    改成 `exeCandidates()` 纯 JS 遍历 PATH（顺序与原版一致：`.cmd → .exe → .bat`）、
    `tryRun`/`toolVer`/`envTools` 异步并行 + 结果缓存 5 分钟，快检（开机）不查工具链。
    实测主线程最长冻结 **1184~1218ms → 12~15ms**（新增 `--startuptest` 参数在固定 8 秒窗口量事件循环延迟）；
    剩下约 100ms 经对照实验确认来自 Everything 冷启动载入 250MB 数据库抢资源，不是桌宠的阻塞调用。
  - **Everything 开机自动适配**：新 `startupEnvRoutine()`：快检 → `missing` 就 `autoAdaptEverything()`
    → 仍有缺项才弹向导。只拉起 `settings.json` 里 `everything.exe` 记录的那份（用户点过/部署过的）
    `Everything.exe -startup`，异步轮询 IPC 就绪；偶发只建 `EVERYTHING_DUMMY` 窗口、
    IPC 不出来的情况（8 次 1 次）只对自己刚拉起的 pid 重拉一次。
    实例名从 exe 同目录的 `Everything-<inst>.ini` 推出（便携 1.5 alpha = `1.5a`），连上即写回 `pet-state.json`。
    向导新增「开机自动适配」勾选框（IPC `env:everythingAuto`）；部署 Everything 时配置改为合并写，不再覆盖 `autoLaunch`。
  - **游戏模式（反作弊兼容）**：每 8 秒异步 `tasklist` 只看进程名，命中
    `SGuard64.exe / SGuardSvc64.exe / ACE-Tray.exe / EasyAntiCheat*.exe / BEService.exe / vgc.exe`
    （或 `gameMode.extraProcs`）就：`setIgnoreMouseEvents(true,{forward:false})` 让 Electron 自己
    `UnhookWindowsHookEx` 卸掉全局 `WH_MOUSE_LL`、`globalShortcut.unregisterAll()` 释放热键、
    取消置顶并隐藏窗口、停 sysinfo 采样；页面侧关面板、暂停全部视频、`hostBridge.dispose()` 停 50ms 光标轮询，
    `tick()` / `applyState()` 在游戏模式直接返回。进程消失后自动恢复。
    `setMouseInteractive()` / `setEscGuard()` 开头判 `gameMode.active`，防止页面 IPC 把钩子/热键装回去。
    验收（改名的 ping.exe 冒充反作弊进程 + Frida）：正常 3 秒 1214 次钩子回调 →
    进入后存活全局钩子 0 / 回调 0 / 可见窗口 0 / 视频 2 秒增量 0 帧 → 退出后全部恢复、2 秒 48 帧。
    测试参数 `--gamemode=on|off`、环境变量 `PET_GAMEMODE_POLL_MS`。
- **v0.4.0（Agent 看板）**
  - **桌宠跟随本机 AI Agent**：新增 `app/agent-dock.js` 中枢，本地 `127.0.0.1:8770/state` 收状态推送，
    归一成 7 个状态词（working / speaking / waiting_user / done / error / idle / sleeping），
    优先级 `等你确认 > 报错 > 干活中 > 输出中 > 刚结束`；`resolveState()` 只加两行，原优先级链一行没动。
  - **8 个通道**：Hermes（`hooks.outbound`，17 个事件）、ChatGPT Codex、Claude Code（会话日志跟随）、
    OpenClaw / MiMoCode / WorkBuddy（hook 推 `/state`）、DeepSeek Harness（内置通道）、任意自建（通用通道）。
    每个通道真实探测，没装就显示「未装 + 怎么接」，不假装有数。
  - **只靠点**：桌宠旁小胶囊 → 会话卡片列表；点卡片＝选中，再点同一张＝展开/收起详情，头部喇叭＝静音。
    早期原型照搬过实体小屏的「3 键 + 五向摇杆」虚拟按键台，被判定在鼠标场景下纯冗余而整体删除。
  - **气泡生命周期**：`done/error` 留 60 秒、`working` 150 秒失联收、`waiting_user` 10 分钟收
    （防止 Agent 进程已死还挂着）；会话只存内存，重启即清空，不做持久化。
  - **自检**：`node tools/dock-selftest.js`（中枢 39 项）、`node tools/dock-cdp-test.js`（真窗口 38 项）、
    `node tools/dock-demo.js`（14 秒剧本，肉眼验收）。

- **v0.3.0（作息导演层 + 高清素材）**
  - **空闲行为接入作息导演层**：时段 × 动作的倍率表 + CPU 三档负载联动，见上文「作息导演层」。
    `resolveState()` 的优先级链一行没动，只把「长时间空闲随机」这一步的权重来源换掉；`director.json` 不存在时行为等价于旧版。
  - **新增 4 个动作**：`原地跑`、`看书`（loop，进空闲池）、`晕菜`（一次性，CPU 热闹时触发）、`伸懒腰`（一次性，时段过渡）。
  - **素材全部重出为 1024×1792 → 编码 900×1500**（原 512×896 → 576×960）。旧「原地跳高」源片只有 512×896，
    被放大进 900×1500 画布再缩回 576 编码，三重采样，是它看起来最糊的原因。
  - **换掉绿幕改用中性灰幕 + BiRefNet 出 alpha**：H3 在 1024×1792 下会把角色最暗处染绿，
    实测看书末帧鞋区从 `(53,57,93)` 漂到 `(23,140,47)`，色键 alpha 从 254 掉到 108（半透明）。
    灰幕后同一段 124 帧内鞋色 `(68,68,94) → (69,66,94)` 几乎不动，BiRefNet 的 alpha 稳定 253。
    链路脚本：`matte_birefnet.py`（ComfyUI-RMBG + RMBG-2.0）、`pipeline2.py`。
  - **循环接缝修整**：H3 不保证末帧回到首帧（原地跑首末帧 alpha 差 28.6，相邻帧只有 0.16）。
    `loop_trim.py` 在后段找最像首帧的一帧当终点，首末差降到 2.94。
  - **皮肤编辑器新增「作息」页**：24 小时时段条、时段 × 动作倍率矩阵（7 时段 + CPU 三档）、
    时段边界 time 输入、预设（标准/夜猫/一直白天）、CPU 平滑/滞回/最短停留、总开关，读写皮肤目录下的 `director.json`。
  - **修掉皮肤加载期的两个静默问题**：`director.json` 里 `phases:null` 时编辑器作息页渲染成空；
    皮肤加载期定时器早调 `place()`/`clampToScreen()` 导致 `Cannot read properties of undefined`。

- **v0.2.0（皮肤系统）**
  - **动作素材外置成皮肤包**：`%APPDATA%\桌宠\skins\<slug>\skin.json` + `videos\*.webm`，
    `active.json` 指向当前皮肤。皮肤里的动作按 id 覆盖/追加到内置 `states.json`，没写的继续用内置——
    「只改一个动作」和「整套替换」都成立，而**内置素材保持不变**。
  - **热装**：主进程每 2.5 秒比对 `skin.json` 的 mtime+size，变了就 `webContents.reload()`；
    皮肤被删掉也会重载一次，自动退回内置素材。位置与聊天记录都在 `pet-state.json` / `chat-history.json`，不受影响。
  - **皮肤视频走本地 http 的 `/skin/` 路由**（不是 `file://`）：页面要靠 canvas 采样 alpha 做逐像素点击穿透，
    `file://` 下 canvas 会被污染、穿透会退化成矩形。
  - **transform 支持分轴缩放**：每个动作可单独设 `scale`（整体）、`scaleX`/`scaleY`（宽/高比例）、
    `offX`/`offY`（按画布百分比位移）；都不写时等价于原来的 `scale(1)`，老配置行为不变。
  - **空闲小动作改为按权重抽取**（原来等概率），可用 `weight` 调出场率。
  - **新增独立皮肤编辑器 `skin-editor/`**：视频导入（绿幕自动抠像，或直接吃带 alpha 的源）、动作命名、
    触发逻辑与权重、大小/比例/位移、三条参考线（脚底基线 / **标准身高** / 当前动作头顶，后两条是解视频 alpha 实测的）、
    「应用到桌宠」一键热装。编辑器与桌宠完全解耦：删掉它不影响桌宠，桌面也照常跑。
  - 已知边界：`idle` / `stand_arms` / `grabbed` / `drop` 这四个核心状态由主程序按 id 直接引用，
    只能换视频、不能改名或删除；自定义动作可以挂到 空闲随机 / 空闲小动作 / 点击互动 / 干活中 四个池子。

- **v0.1.8**
  - **新增启动看门狗与兼容模式（`app/boot-guard.js`）**。Windows 上"全屏透明 + 置顶 + 逐像素穿透"
    的窗口走分层合成路径，第三方输入法（典型是搜狗 16.x：`IChat`/`isgpet`/`PicFace`/`systembeautify`
    四个 bundle 加 `SogouPY.ime`/`SogouTSF.ime`）注入宿主进程后会 hook 窗口与输入相关 API，
    一旦和 Chromium 的初始化顺序撞上，就在原生层 `CHECK` 失败 → `__debugbreak`（异常码 `0x80000003`），
    进程直接消失。**这类崩溃 JS 层接不住**：`uncaughtException`、`render-process-gone`、
    `crashReporter` 都不会触发，所以只能靠"下一次启动降级"兜底。
  - 机制：每次启动把阶段写进 `%APPDATA%\桌宠\boot-guard.json`
    （`process-boot` → `window-created` → `page-loaded` → `ready`）。下次启动若发现上次停在中间态
    且距今 10 分钟内（排除关机/任务管理器结束），判定为启动期崩溃，兼容等级 +1，并往
    `boot-guard.log` 追加一行（含上次停在哪个阶段、检测到的输入法路径、Electron/系统版本）。
    `ready` 是终态，所以正常退出不会被误判。
  - 等级（按代价从低到高）：**L0** 正常；**L1** 建窗延后 0.8 秒（让输入法的注入/初始化先跑完，
    改的是时序）；**L2** 再 `disableHardwareAcceleration()` + `disable-gpu-compositing`（透明窗口
    走软件合成）；**L3** 再拉长到 3 秒 + `disable-gpu` + 置顶级别从 `screen-saver` 降到 `normal`。
  - **没有采用 `disable-features=TSFImeSupport`**：实测它拦不住搜狗注入——L0 与 L1 下桌宠进程的
    模块总数（93）和搜狗模块（7 个：`SogouTSF.ime` / `SogouPY.ime` / `ichat` / `isgpet` /
    `PicFace` / `systembeautify` / `Resource.dll`）完全一致。它却有"用户打不了中文"的代价，
    收益又未证实，所以从降级档里移除，只做时序与渲染层面的降级。
  - 托盘：等级 >0 时菜单顶部多一条「🛡 兼容模式 Lx — 点这里恢复默认」，点一下清零（下次启动生效，
    同时写 `phase=quit` 防止被误判成崩溃）。
  - 命令行：`--compat=0..3` 强制本次等级（**不落盘**，state 里只记 `runLevel`，`level` 保持持久值）、
    `--compat-off` 本次按正常跑、`--compat-reset` 清零并清失败计数。
  - 顺带修掉一个隐患：`disable-features` 只认最后一次 `appendSwitch`，后来的会覆盖前面的。
    现在把 `CalculateNativeWinOcclusion` 与兼容等级需要的项拼成一份再 append，以后再加开关不会
    把"防遮挡"顶掉。
  - 实测（本机 Electron 44.4.2 / Win11 26300 / **装有大搜狗输入法 16.9.0.5535 且常驻运行**）：
    - 正常启动 3 次全部存活到 `ready`，无新 dump，启动 248–277 ms；进程里确实被注入 7 个搜狗模块。
      → **搜狗注入本身不足以单独触发那个崩溃**（issue #1 的机器上还叠加了别的条件）。
    - 分档验证：L0 建窗 +112 ms / L1 +926 ms / L2 +918 ms / L3 +3119 ms，四档都存活到 `ready`，
      `--compat` 不落盘（`level` 始终 0）；模拟"上次崩在 `window-created`"后自动升档也正常；
      便携版打包后同样生效（包内 `resources/app/boot-guard.js`）。
  - 注意：`--compat=N` 只影响本次，`level` 要清零用 `--compat-reset` 或托盘点那条。

- **v0.1.7**
  - **新增 4 个待机动画**：`坐椅摆腿`（sit_chair，loop）、`站着打盹`（doze，loop）、
    `坐地大盆吃饭`（big_bowl，一次性）、`原地跳高`（jump_high，一次性）。状态数 8 → 12。
    流程：以现有绿幕帧为参考图做 image-edit 出首帧 → MiniMax-H3 I2V 出 3.75/4.46 秒片段 →
    `key_clips.py` 抠像 → `build_sprites.py` 对齐 → `encode_webm.py` 编码（576×960 VP9 alpha）。
  - **对齐口径扩展**：新增 `scale="auto_head"`（按头宽与"待机"头宽 358px 的比例归一）与
    `ref_frame="lowest"`（用整段里鞋底最低的帧当锚点，给起跳/落地类用）。
    原来只有"鞋宽归一"，但坐椅子/盘腿/腾空时底部 50 行的横向跨度是鞋宽的 0.36~3.0 倍，完全不可用。
  - **增量处理**：`build_sprites.py` 的 `meta.json` 改成只处理部分片段时合并旧记录（原先会整体覆盖，
    把其它片段的标定数据写没）。
  - 资源：`web/assets/video` 增加 4 组 webm + poster，素材总量约 21 MB。
  - 试做过一版"荡秋千"，因 I2V 无法稳定生成大幅度摆动（缩放冒充摆动、首末帧约束版出现多角色复制），
    最终没有收进这个版本。

- **v0.1.6**
  - **优化：视频按需加载**：8 个状态各是一个 900×1500 的 VP9-alpha `<video>`，原先一律 `preload='auto'`。
    现在只给常演状态（`idle` / `stand_arms` / `grabbed` / `working`）预加载，其余首次要演到它时才 `load()`；
    空闲时段还会提前 7~14 秒预热下一个将要演的状态。实测（真桌宠 + CDP 直读）：
    启动后只有这 4 路是 `auto/readyState=4`；`eat` 在触发前 `metadata/readyState=0`，
    触发后 1.5 秒内 `readyState=4`、`currentTime=2.84`、正常在播。
  - **优化：事件监听器显式登记与清理**：`bindEvents()` 里 43 处监听全部改经 `on()` 登记，
    页面卸载时由 `unbindAll()` 统一摘除（原来完全依赖浏览器回收）。
    实测：登记表 46 条；调 `unbindAll()` 后归零，同一按钮再点击不再响应 —— 是真的解绑，不只是清了计数。
  - **优化：harness 仓库探测结果落盘**：`detectRepo()` 读缓存前会校验该路径**当下仍是**仓库根，
    目录被移走/改名就自动重扫，不会拿着过期路径去启动。实测：冷启动（真扫描）40.0 ms → 命中缓存 4.1 ms；
    `detectRepo(true)`（设置面板的「自动探测」）仍会忽略缓存重新扫描。
  - **优化：仓库状态提示更明确**：`norepo` 时直接给出「源码仓库根目录长什么样」的正例
    （`D:\code\deepseek-harness`、`C:\Users\<你>\deepseek-harness`、解压包的 `deepseek-harness-main`）
    与三个常见反例（`~/.dsh` 配置目录、桌宠自己的目录、harness 安装产物）。
  - **优化：错误/异常文案集中到 `ERR_TEXT`**（不引 i18n 框架 —— 本界面只有中文一种语言，
    全量抽离收益为零且会引入回归风险）。
  - **修：聊天记录持久化的调用位置**：`loadChatFromStorage()` 原先是 `saveChatToStorage()` 之后的
    **顶层裸语句**，脚本解析期即执行，此时 `els` 还是空对象 `{}`，其内部 `renderChat()` 抛错又被自身
    `catch` 静默吞掉 —— 刷新页面后数据恢复了但界面不渲染（`init()` 里也没有第二次调用）。
    改为在 `init()` 末尾、DOM 引用就绪后调用。验收：CDP 直读刷新后的 `#cmsg` 文本，
    修前为空串，修后为写入的标记文本。
  - **仓库整理**：`tools/record/`、`tools/video/`、`HANDOFF_*.md` 改为整目录/整模式忽略
    （此前被 `git add -A` 误提交进公开仓库，且交接单里含开发机绝对路径），并按用户要求从提交历史中彻底清除。

- **v0.1.5**
  - **修：环境自检向导弹出后，面板里的按钮全都点不动**（用户反馈：重新检测 / 关闭 / 「用检测到的这份启动」点了没反应）。
    - **根因**：交互判定 `uiHitAt()` 的"可交互白名单"里只有 `#panel/#menu/#search/#chat/#settings/#sao`，**漏了自检面板 `#envwiz`**。
      面板画得出来，但页面把光标位置的交互态一直报成 `false` → 主进程保持 `setIgnoreMouseEvents(true)` 穿透 →
      落在按钮上的鼠标事件被系统转给了窗口下方的东西，页面根本收不到点击。
    - **修法**：白名单补上 `#envwiz`；`openEnv()` / `closeEnv()` 各补一次 `hostBridge.evaluate()`，
      面板弹出当下就重算命中，不必等光标先动一下。
    - **顺带修**：`preload` 的 `envLaunchEverything(exe)` 之前没把参数转发给主进程，
      「用检测到的这份启动」实际会落回"配置里/自动探测到的那一份"；现在按检测到的那份路径启动。
    - **防回归**：`node tools/check-channels.js` 新增白名单校验（`web/index.html` 与 `app/renderer/index.html` 都查）。
      反向对照已验：把 `#envwiz` 去掉，它会精确报
      `uiHitAt 白名单缺 #envwiz → 该面板上的按钮会被点击穿透吞掉` 并以退出码 1 失败。
  - **验收证据**（真窗口 + 真光标 + 真点击，从窗口扩展样式外部读回，不靠页面自己的日志）：
    - 修前：光标停在「关闭」按钮上时窗口仍带 `WS_EX_TRANSPARENT`（照样穿透）；按真左键 → 前台变成 `Program Manager`（桌面）、
      向导依旧开着 —— 就是用户看到的"点了没反应"。
    - 修后：同一点上 `WS_EX_TRANSPARENT` 不置位（窗口可交互）；按真左键 → 向导关闭、窗口恢复穿透。
    - 离屏对照台（真 `preload.js` + 真渲染器，只把 main 侧的环境通道换成桩）：修前三个按钮的 `uiHitAt/lastInter` 全 `false`，
      修后全 `true`，远离面板的空白点仍为 `false`（负例对照）。

- **v0.1.4**
  - **新：GitHub 新版本自动检测与更新提醒**：
    - 启动 5 秒后在后台静默检查 GitHub Releases 最新版本（带网络超时保护与静默容错）；
    - 发现新版本时托盘菜单置顶提示「🎉 发现新版本 vX.Y.Z（点击下载）」，一键直达下载页面；
    - 设置面板新增当前版本显示、一键「检查新版本」按钮与更新直达链接；
    - 新增 5 项自动化更新检测单元测试套件（`tests/updater.test.cjs`）。
  - **修：DeepSeek Harness 仓库路径设置与误报排查**：
    - 统一设置面板、环境自检、保存配置与实际运行时的仓库解析逻辑，修复手动指定有效目录但因不在自动探测列表而误报红字的界面判断 Bug；
    - 路径容错增强：自动处理带引号路径、首尾空格、环境变量（`%VAR%`）、`~` 用户目录、常见 `src` 嵌套与单一解压目录，Windows 自动探测盘符扩展至 C–Z；
    - 设置交互优化：“重新探测”失败保留已有输入，“测试连接”调整为“保存并测试连接”（先保存后测试，避免以旧配置测试）；
    - 运行时容错：动态解析 `tsx/esm` 绝对路径与锁定 `TSX_TSCONFIG_PATH`，修复跨工作目录启动时别名解析失败与缺少 tsx 的问题；
    - 依赖与 Node 要求对齐官方：聊天启动支持 Node 22.19+（22.x）与 24+，遇低版本 Node 自动回退至 Electron 内置运行时；Electron 打包支持 harness-sdk 补丁文件解包；
    - 新增 18 项自动化回归测试套件（`tests/harness-regression.test.cjs`）。
- **v0.1.3**
  - **修：文件搜索 / 聊天 / 设置 / 自检这些面板翻到角色右侧时，抬手动画不会镜像**（v0.1.2 只做了 SAO 菜单那条路径）。
    现在统一成"**看面板实际落在角色中心哪一侧**"来判定：放置完成后重算，拖动、缩放、换边都自洽；面板关闭即复位。
    验收：`--panelmirrortest` 行为矩阵 **10/10**（5 个界面 × 角色在左/在右），
    像素级比对 **7/7**（面板场景：开镜像 vs 绕站姿中轴翻转残差 **1.69/255**，不翻转对照 52.72，平移负例 110.96，轴位偏移 **+0.00px**）；菜单场景无退化（1.68/255）。
  - **新增「环境自检」向导 + 一键部署**：启动时快检（不联网、不扫盘、≤2.5 秒），缺东西且没勾"不再提示"才弹一次；
    托盘菜单常驻「🩺 环境自检…」随时可重跑。
    - **Everything**：自动从**官方源**下载便携版 → 校验**官方 SHA256 清单**里对应的那一行 → 解压到你选的目录 → 顺手启动；
      也会**自动发现你机器上已有的 Everything**（`Downloads\Everything-*\`、`%LOCALAPPDATA%\Everything`、Program Files 等）优先复用；一键打开官网下载页也在。
    - **DeepSeek Harness**：检测仓库 / 依赖（`node_modules/tsx`）/ 工具链（git、node、pnpm 版本）→「一键部署」= 浅克隆到指定目录 + `pnpm install`（默认走 npmmirror 国内镜像，带实时日志、进度、可取消）；也可「浏览…」指定已有仓库，或只补装依赖。
    - 部署动作只在用户点按钮后联网；**不随包分发第三方二进制**（Everything 走官方源、harness 走官方仓库，均为使用者自己机器上的按需获取）。
  - 新增自检入口 `--envcheck`（环境 JSON）、`--envdeploy=<everything|harness>:<目录>`（非交互部署，验收用）、`--panelmirrortest`（面板镜像矩阵）。
- **v0.1.2**
  - **菜单翻到角色右侧时，抬手动画自动水平镜像**：绕「站姿中轴」（实测 x=413/900，即脚部跨距中心）翻转，
    脚不动、角色不位移，抬手指向与菜单同侧；菜单关闭即复位。镜像同时映射到逐像素命中测试（否则镜像后点击位置会与画面错位）。
  - 文件搜索：**Everything 没运行时不再谎报"没有结果"**，直接提示「未检测到 Everything（请先启动 Everything 后重试）」。
    （实测 es.exe 在 Everything 未运行时把错误写到 **stderr**、退出码 8、stdout 只剩 CSV 表头，旧代码只看 stdout 就当成空结果。）
  - 新增 `--mirrortest` 自检开关与 `tools/check-mirror-pixels.py` 像素级验收脚本
    （绕轴翻面等价性 + 命中一致性 + 两个负例对照 + 轴位扫描）。
- **v0.1.1**
  - 设置面板新增 **「浏览…」目录选择**（直接选 harness 仓库根目录；选深了/选浅了都会自动归一到仓库根）与 **Provider** 字段；
  - harness 仓库**自动探测大扩展**：补上 `git clone` 的标准布局 `<家目录>\deepseek-harness`、`Documents\GitHub\…`、`source\repos`、`code\projects\dev\Desktop`，以及各盘根目录与其下一层；探测顺序改为「环境变量 → 家目录布局 → 家目录下探 → 盘符布局 → 盘符下探」；
  - 设置面板显示版本号；《使用说明》补上「harness 克隆后必须先装依赖（`pnpm install`）」「`es.exe` 已随包附带，只需装并运行 Everything」；
  - 新增两个验收自检入口：`--detecttest`（环境探测）与 `--repotest=<目录>`（选目录归一化）。
- **v0.1.0**：首个公开版本（透明桌宠 + SAO 菜单 + DeepSeek 聊天 + Everything 搜索）。

---

以下为开发过程记录（按时间累积，部分早期描述已被后续版本推翻，最新使用方式见上方与 [SAO菜单改进记录](SAO菜单改进记录.md)）。

> **2026-09-19 菜单更新：** SAO 菜单的点击、子菜单、Esc、边缘定位与样式已完善。当前使用方式和验证边界见 [SAO菜单改进记录](SAO菜单改进记录.md)。下文保留历史记录，早期“占位菜单”等描述不再代表当前版本。

# 桌宠项目（绿幕素材 → 透明动画 → Web 桌宠）

素材：`素材/` 下 7 个绿幕 MP4（724×1274，24fps，97 帧，4.04s）。
产出：扣掉绿底、带 alpha 通道的透明动画 + 一个可拖动/可互动的 Web 桌宠，含完整状态机。

---

## 一、快速开始

双击 **`web/启动桌宠.bat`** → 自动起本地服务并打开浏览器。

直接双击 `web/index.html` 也能看（走 `file://`：此时"透明区域不响应鼠标"会退化成矩形，其余一样）。

| 操作 | 效果 |
|---|---|
| 拖动角色 | 切「抓着」状态，拖动中一直保持 |
| 松开鼠标 | 播一次「松手落下」→ 自动回「待机」 |
| 单击角色 | 互动一下（随机「睁眼摇尾 / 闭眼摇尾」）→ 回待机 |
| 右键角色 | 打开/关闭菜单（菜单打开期间保持「站立抬胳膊」） |
| 单击空白处 | 桌宠走过去，之后待机一段 |
| 空格 | 随机互动一次 |
| H | 显隐面板 |
| 面板滑块 | 大小 120~620px / 播放速度 0.5~2.0x |

放 OBS / 录屏用透明背景：`index.html?bg=none&controls=0`；
`?bg=checker` 棋盘格透明预览，`?size=420` 初始大小，`?auto=0` 关掉空闲自动行为，`?debug=1` 面板常显状态，`?menu=1` 打开页面就直接弹菜单（截图/调试用）。

---

## 二、状态机（核心逻辑）

7 个状态，`web/assets/states.json` 里的 `role` 决定它在状态机里的角色：

| 状态 id | 名称 | role | 什么时候出现 |
|---|---|---|---|
| `idle` | 待机 | idle | 默认态；刚换完位置、刚操作完的这段时间 |
| `tail_open` | 睁眼摇尾 | lounge | 长时间没被操作的空闲时段，随机切到它 |
| `tail_closed` | 闭眼摇尾 | lounge | 同上 |
| `working` | 操作中 | task | 长任务处理中（以后接真实任务）；空闲时段也可能随机切进来 |
| `stand_arms` | 站立抬胳膊 | menu | 菜单打开期间（以后换成正式菜单） |
| `grabbed` | 抓着 | drag | 按住并拖动调整位置时 |
| `drop` | 松手落下 | release | 拖到位松开鼠标后播一次（默认 **2 倍速**），播完接待机 |

**优先级（高 → 低）**：拖动 > 菜单打开 > 长任务 > 一次性动作 > 待机/空闲阶梯。
比如长任务正在跑时去拖动，显示的是「抓着」；松手后自动回到「操作中」。

**菜单位置 = 抬手指向的方向**（`index.html` 的 `HAND_TIP`）：

「站立抬胳膊」那只抬起的手，指尖在画布中的相对位置是 **x = 61/900，y = 514/1500**。
菜单竖向对着指尖居中、横向贴在指尖左侧并留 14px 间隙，三角朝向指尖；左侧放不下会自动翻到右侧，出屏会被夹回视口内。
所以菜单永远从"指尖那一侧"弹出来，且不会挡住脸和手。

> 量法（换手部素材后重新量一次即可）：在 `build/sprite/站立抬胳膊` 上做**肤色检测**
> `alpha>127 & R>195 & R>B+18 & R>G+6`，只保留画布左侧（x<300）的那块手，
> 取它的**最左点**（指尖）在 97 帧里的中位值。实测 (61, 514)，逐帧波动 ±16px。

**空闲阶梯**（`resolveState()` 的 5、6 两条）：
1. 任何操作（拖动、单击、点空白、开菜单、任务起止）都会把计时重置 → 回到「待机」，保持 `IDLE_HOLD_MS = 12s`；
2. 超过 12s 没人管 → 进入空闲随机：在 `lounge` 状态（权重 35 / 40）和 `task`（权重 25，即"闲着也会自己忙起来"）之间按权重抽一个，每 7~14s 换一次。

**给后续功能预留的接口**（以后加菜单/长任务直接调，不用改状态机）：

```js
petAPI.openMenu(x, y)      // 打开菜单 → 站立抬胳膊
petAPI.closeMenu() / toggleMenu()
petAPI.startTask()         // 长任务开始 → 操作中（支持并发计数）
petAPI.endTask()           // 长任务结束（计数归零才回待机）
petAPI.react(stateId)      // 播一次性动作
petAPI.setState(stateId)   // 强制切状态（调试）
petAPI.moveTo(x, y) / getState() / getMode()
```

---

## 三、交付物清单

本项目**两条线并行维护**（用户 2026-09 确认：独立 exe 与 Hermes 宠物都要，互不冲突）：

| 线 | 产物 | 说明 |
|---|---|---|
| **A. 独立桌宠程序** | `dist\桌宠\桌宠.exe`（+ `dist\桌宠_便携版.zip`） | Electron 透明全屏置顶窗；网页端素材原样复用 |
| **B. Hermes 宠物包** | `hermes_pet\dist\shouer-maid\`（+ 打包 zip） | 1536×1872 Codex 图集，装到 `%LOCALAPPDATA%\hermes\pets\shouer-maid\`，`hermes pets select shouer-maid` 激活；由 agent 状态驱动（工具执行=操作中、思考=睁眼摇尾…） |

```
桌宠/
├─ web/                      ← 桌宠本体（可整体拷走）
│  ├─ index.html             页面 + 状态机 + 拖动/互动/菜单占位 + 桌面宿主桥
│  ├─ 启动桌宠.bat           一键起服务+开浏览器
│  ├─ _selftest.html         透明视频自检（画布读 alpha 验证解码）
│  ├─ _interaction_test.html 状态机自动化测试
│  └─ assets/
│     ├─ states.json         状态配置（role/权重/时长/额外缩放）
│     └─ video/              7 个透明 VP9 WebM + 首帧预览 PNG（576×960，共 10.5 MB）
├─ app/                      ← Electron 外壳
│  ├─ main.js                透明窗口/托盘/点击穿透/自启/基准台
│  ├─ preload.js             宿主桥（contextBridge）
│  ├─ renderer/              构建时从 web/ 同步（node tools/sync-renderer.js）
│  └─ tools/sync-renderer.js
├─ pack_portable.py          打绿色便携版 → dist/桌宠/ + zip
├─ dist/桌宠/ + 桌宠_便携版.zip
├─ hermes_pet/               ← Hermes 宠物包（第二条线）
│  ├─ make_hermes_pet.py     素材 → 1536×1872 图集（行↔素材映射在文件开头）
│  ├─ make_pet_preview.py    图集标注图 + 九状态动画 mp4 + 实际尺寸对照
│  ├─ dist/shouer-maid/      pet.json + spritesheet.png
│  └─ preview/               三份预览
├─ 交付预览/
│  ├─ 预览_全状态.mp4        7 个状态依次播放，棋盘格底 + 基线参考线
│  └─ 预览_对比图.png        各状态同画布对齐对比
├─ key_clips.py              ① 绿幕抠像 → 带 alpha 的 PNG 序列
├─ build_sprites.py          ② 边缘色扩散 + 尺度/锚点对齐 → 统一画布
├─ encode_webm.py            ③ 编码透明 VP9 WebM（可传 scale/fps 降采样省 CPU）
├─ make_preview.py           ④ 生成预览视频/对比图
├─ build/alpha/             ①的产物（可随时重跑重建）
└─ build/sprite/            ②的产物（统一画布 900×1500）
```

**托盘菜单**（A 线）：显示/隐藏控制面板、回待机、回到底部右侧、大小（240/340/460/620）、
**开机自启（复选框，默认关）**、重新加载界面、退出桌宠。

- 命令行等价物：`桌宠.exe --autostart=on|off`。
- 自启写的是**当前 exe 的路径**；从临时目录（如自解压包）运行时**拒绝写入**并在菜单里置灰
  （否则下次开机会指向一个已消失的路径）。
- 看它开没开：`桌宠.exe --diag` → `resources/app/diag/report.json` 里的 `autostart` 字段，
  或直接看注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`。


---

## 四、抠像原理与参数（`key_clips.py`）

**绿度**：`g = G - max(R,B)`。绿幕像素 g≈190~240，角色像素（深蓝/白/肤色）g≤0，中间只有抗锯齿边缘。

1. **逐帧估背景**：取画面外圈 8px 的 g 中位数当该帧背景绿度 `gbg`。
   7 个素材的绿底色值并不一致（实测 176~240，且逐帧有波动），**必须逐帧自适应**，固定色值会漏抠。
2. **软阈值**：`t = g / gbg`，`alpha = 1 - clamp((t-0.15)/(0.55-0.15), 0, 1)`（软边）。
3. **去溢色**：`G = min(G, max(R,B))`，只改动被绿幕污染的边缘像素。

只想重抠某几个片段：`python key_clips.py 素材 build/alpha 抓着 松手落下`

## 五、缩放与对齐规格（`build_sprites.py`）

各素材机位/画幅/人物大小都不一致，不统一就会出现"切动作时人忽然变大变小、脚忽然离地"。

画布 **900×1500**，基线（鞋底）**y=1450**，水平中心 **x=450**。上方留 250px 是给「抓着」的：那只手要伸到画面上方，不留白会被画布顶边切掉。

1. **边缘色扩散**：全透明像素的 RGB 用最近的不透明像素颜色填充。不做这步，缩放和视频压缩会把透明区的颜色渗进边缘，出现黑边/绿边。
2. **鞋底取样必须避开「画在地上的接地阴影」**（踩过的坑）：
   素材在脚下画了一层接地阴影，它的核心**又深又完全不透明**（亮度 20~50、alpha 255），
   所以 alpha 和亮度都分不开——按「alpha>127 且行宽≥60」取样会取到阴影底，
   整个角色被抬高 **14~18px**，看起来浮在地面上。
   能分开的是**颜色**：鞋子是深蓝（`B-R ≥ 6`），阴影是中性灰（`B-R ≈ 0`）。
   鞋底行 = 从下往上第一个「有 ≥20 个深蓝像素」的行。
   实测修正量（源图像素）：待机 −18 / 操作中 −18 / 闭眼摇尾 −16 / 松手落下 −16 / 站立抬胳膊 −14 / 抓着 −4。
3. **尺度统一**（`ANCHORS`）：
   - 站立类片段：以「鞋底往上 50 行内的横向宽度」为尺度不变量（双脚站立最稳，不受抬胳膊/摇尾影响），全部归一到鞋宽 200px；
   - 「抓着」「松手落下」两段素材里人物偏小，按人工实测放大到原尺寸的 **1.2 倍**（放完正好和站立素材一样大）。
4. **锚点对齐**（`mode`）：当前 7 个状态**全部**用 `sole`——鞋底（深蓝判据）对齐到基线 y=1450。
   锚点默认取**第一帧**的鞋底（配置 `ref_frame=-1` 时取末帧；「松手落下」用它保证落地那一下正好踩在基线上）。
   （代码里另留了 `crown`＝按头顶对齐、`mid`＝按头脚中点对齐两种模式，需要时可用。）

对齐实测（避开阴影取样 + 1.2 倍之后，三个状态几乎重合）：

| 状态 | 头顶 y | 鞋底 y | 身高 |
|---|---|---|---|
| 待机 | 305 | 1450 | 1146 |
| 抓着（被提起） | 305 | 1450（脚尖；手从画布右缘出画） | 1145 |
| 松手落下·末帧 | 299 | 1450 | 1151 |

五个站立状态的鞋底实测都落在 1448~1452（基线 1450），"落下 → 待机"的接缝基本看不出来。

> ⚠ 缩放只在这一步做一次并烘进 sprite。`states.json` 里的 `scale` 是页面上的**额外**微调，必须保持 `1.00`，
> 否则会二次放大（烘 1.2 再乘 1.2）。

## 六、编码（`encode_webm.py`）

VP9 + `yuva420p` 写进 WebM，浏览器 `<video>` 直接播透明通道（Chrome/Edge/Firefox 均支持）。同一个脚本顺便生成 `states.json`。

- `-auto-alt-ref 0 -lag-in-frames 0`：VP9 的 alt-ref 帧与 alpha 不兼容，必须关。
- alpha 保真度实测 **0.04/255**（近乎无损），不透明区 RGB 误差 ~2。
- `rate`：状态自己的播放速率（`states.json` 里配，会与速度滑块相乘）；「松手落下」默认 **2.0**。
- 依赖 ffmpeg 的 `libvpx-vp9`。⚠ **验证 alpha 时必须加 `-c:v libvpx-vp9` 指定解码器**
  （`ffmpeg -c:v libvpx-vp9 -i idle.webm -frames:v 1 out.png`），
  ffmpeg 自带的原生 vp9 解码器**不读 alpha**，会得到全不透明的结果，会被误判成"alpha 丢了"。
- 降采样/降帧省 CPU：`python encode_webm.py build/sprite web/assets/video 24 0.64 15`（scale=0.64、fps=15）。
- 只重编某几个片段：后面追加中文片段名，例如 `... 24 0.64 24 闭眼摇尾`
  （此时 `states.json` 会**合并**进旧记录，不会把其它状态写没）。

### 末尾静止帧修剪（`TRIM_TAIL`）

AI 生成的片段常在结尾**定格几帧**；循环播放时这段定格就是肉眼可见的"卡一下"。
判据、切点都用数：**帧间差**（相邻帧平均绝对差）掉到全片中位的 10% 以下即为静止。

实测「闭眼摇尾」末尾 **90~96 共 7 帧完全静止**（|Δ|≤0.1，中位 5.19）→ 每循环白等 **0.29 秒**。
保留前 **90 帧**后（`TRIM_TAIL={"闭眼摇尾": 90}`）：末尾静止帧 **7 → 0**，循环接缝 |末帧→首帧| = **0.79**
（= 0.15× 中位，与修剪前的 0.82 同级，接得上、不跳变）。视频 97 帧/4.04s → **90 帧/3.75s**。

- **只改视频编码，不动 `build/sprite` 源帧** —— Hermes 图集按帧号取样（0/16/32/48/64/80），不受影响。
- 其余 6 段量过：没有硬静止（结尾只是略微减速，如「待机」末 3 帧 |Δ|≈0.9~1.3 = 中位的 17~25%），
  所以没动。要一起修就把片段名加进 `TRIM_TAIL`。

---

## 七、改素材 / 加动作

**换或加绿幕素材**：把 mp4 丢进 `素材/`，依次跑三条命令（`build_sprites.py` / `key_clips.py` 支持只处理指定片段）：

```bash
python key_clips.py 素材 build/alpha
python build_sprites.py build/alpha build/sprite
python encode_webm.py build/sprite web/assets/video 24    # 同时刷新 states.json
```

**加一个状态**：在 `encode_webm.py` 的 `STATE_MAP` 里加一条（中文素材名 → id/role/权重），
或者手工把 webm 放进 `web/assets/video/` 并在 `web/assets/states.json` 加一条：

```json
"new_state": { "name":"动作名", "file":"new_state.webm", "mode":"once", "role":"release",
               "duration":4.04, "scale":1.0, "rate":1.0, "weight":20, "react":30 }
```

- `mode`：`loop` 循环 / `once` 播一次；
- `role`：决定优先级角色，可取 `idle / lounge / task / menu / drag / release`（新角色要在 `index.html` 的 `resolveState()` 里加分支）；
- `weight`：空闲时段被抽中的权重；`react`：被单击互动时抽中的权重（不填就不会被抽到）；
- `rate`：该状态自己的播放速率，例如「松手落下」= 2.0（不填按 1.0）。

注意**状态 id 要和 states.json 的键名完全一致**（页面里写 `wave` 而配置叫 `stand_arms` 这类不一致会静默失效；已有兜底：认不出的 id 退回随机动作）。

---

## 八、性能（CPU 占用）与调优记录

真实桌面实测下来 CPU 偏高，逐项定位后改了 4 处，**根因是「不用的视频没 pause」**：

| 优化 | 改前 | 改后 | 证据 |
|---|---|---|---|
| **① 切换状态时 pause 上一个视频** | 每激活一个状态就永久多一路解码，跑一会儿 7 路全在解 → **188% 单核**（≈2 个核） | 始终只解 1 路 → 稳态实测 **~12~27% 单核** | 基准台 A/B 阶段：1 路 1.5% vs 6 路 5.0%（Electron 自身进程指标）；OS 级 CPU 时间 5.5 vs 13.25 CPU秒/7.1s |
| **② 视频降采样 900×1500 → 576×960** | 单段实时解码耗 **9.6% 单核** | **3.3% 单核**（2.9×），体积 21.5→10.5MB | `ffmpeg -benchmark -c:v libvpx-vp9` 逐段实测（与 Chromium 同款解码器） |
| **③ 调试用 60fps rAF 循环不再启动** | 全屏透明窗被 60 次/秒唤醒合成器 | 桌面宿主里根本不启动（浏览器 Demo 里仍保留 fps 读数） | 代码位置：`if (!window.petHost \|\| opt.debug)` |
| **④ 窗口隐藏/最小化时暂停解码** | 看不见也在解码 | `visibilitychange` → pause，恢复可见再 play | — |

补充说明：

- **VP9 透明视频只能软解**（硬件解码器不支持 alpha），所以解码开销≈与像素数成正比 → ② 是最有效的第二档。
- 再低可以降到 15fps：`python encode_webm.py build/sprite web/assets/video 24 0.64 15`（单段 3.3%→2.3%，画面会稍顿）。
- **不要**用"任务管理器里看一眼"来判断这类优化：这台机器上同一配置连续三次测出来是 26.6% / 16.4% / 2.3%（系统里其它程序的噪声比配置差异大一个量级）。
  要么用 `ffmpeg -benchmark` 这种隔离仪器，要么用 `--bench` / `--benchlite` 基准台固定状态测（`--fixed=idle`）。
- 已实测**不需要**做的：把全屏透明窗缩成桌宠大小（多次对比无稳定收益）、给 mousemove 加节流
  （`elementFromPoint` 本身就便宜，而节流会让"快速移入+点击"漏掉 50ms 抓不住角色）。这两项都试过并撤回。

基准台用法（诊断用，不影响正常使用）：

```
electron . --benchlite --fixed=idle     # 固定状态测稳态
electron . --bench                      # 五阶段：初始/7路全解/只留当前/停FPS循环/窗口隐藏
结果写 app/diag/bench.json
```

## 十、功能：文件搜索（Everything）+ DeepSeek 聊天（Harness）

两个功能都做成**贴角色左侧、不遮挡角色、竖向中心对齐**的面板（`placePanel()` 统一摆位），
打开时桌宠演「站立抬胳膊」；harness 干活时演「操作中」（优先级高于菜单）。

### 10.1 文件搜索（Everything）

- 后端在 Electron 主进程调 **voidtools 官方 es.exe**（随程序附在 `app/assets/es.exe`），走 IPC 查询，
  **不改用户 Everything 的任何配置**。
- 三个实测坑（都已在代码里处理）：
  1. **es.exe 输出是 GBK**（中文路径按 utf-8 解会炸）→ 必须 `new TextDecoder('gbk')` 解码（Node 自带 full-icu）。
  2. **Everything 1.5 便携 alpha 版**的 IPC 窗口类带后缀 `EVERYTHING_TASKBAR_NOTIFICATION_(1.5a)`，
     es.exe 默认只找不带后缀的老窗口 → 报 `Error 8: IPC window not found`。所以启动时**自动探测实例名**
     （`''`/`1.5a`/`1.5`/`1.4`，第一个能出结果的记住并写进 `pet-state.json` 的 `esInstance`）。
  3. es.exe 失败时**仍然打到 stdout 且退出码 0** → 必须按内容判错。
- 查询用 `-csv -full-path-and-name -extension -size -dm -date-format 1 -size-format 0 -n 30`，
  自己解析 CSV（含引号/逗号/中文）。
- 交互：输入防抖 140ms、竞态用序号丢弃过期响应、↑↓ 选择、Enter 打开、Ctrl+Enter 打开所在文件夹、Ctrl+C 复制路径、Esc 关闭。
- **入口**：托盘菜单「🔍 文件搜索…」/ 双击托盘图标 / 右键桌宠菜单 / 全局热键（见下）。

### 10.2 DeepSeek 聊天 = 真·harness 客户端（长驻 SDK 协议，流式）

**不是"调一次 CLI 取答案"**，而是把 harness 当成常驻后端驱动——这样桌宠的对话界面**就是 harness 界面本身**。

- 机制：harness 自带对外协议 `packages/sdk`（stdio 换行分隔的 JSON-RPC 2.0）。
  用一个**补丁层**把 `@deepseek-ai/dsh-sdk-jsonrpc-server` 挂到官方 headless 组合上，
  同时把 `headless-startup` 与 `headless-runner` 两行 disabled（否则它强制要任务参数、并把答案打到
  stdout 撕碎 JSON-RPC 帧）。补丁：`app/harness-sdk/pet-sdk.patch.yml`（随包分发）。

  ```bash
  node --import tsx/esm <repo>/apps/cli/src/bin.ts --profile headless \
       --patch app/harness-sdk/pet-sdk.patch.yml
  ```

- 客户端：`app/harness-client.js`（自写，零依赖，~300 行）。事件 → UI 的映射：

  | harness 事件 | 桌宠里的表现 |
  |---|---|
  | `assistant/chunk` `text-delta` | **打字机式流式输出**（带光标） |
  | `tool/call` / `tool/result` | 工具卡片：调了什么工具、参数、返回值（可展开） |
  | `assistant/chunk` `usage` | token 计量（输入/输出/cache） |
  | `session/title` | harness 自动起的会话标题，显示在状态条 |
  | `session.status` running/idle | 桌宠演「操作中」/ 恢复待机；状态条上的状态点 |
  | `turn/end` reason.kind=error | **明确报错**（不会再"等半天没动静也不说"） |
  | `assistant/message` | 以提交版文本为准，纠正流式内容的漂移 |

- **冷启动 ~5~7 秒**（tsx 转译 + 插件树装配），只发生一次（首次打开聊天时）；
  之后每条消息只有模型自己的耗时。空闲 15 分钟自动回收，下次发消息自动重启。
- **会话与上下文**：同进程内是**真正的 harness 会话**（多轮记忆由 harness 自己维护）。
  实测 `sessionId` 与进程绑定：换个进程复用同一 id 会报
  `already has a persisted log on disk that does not match this live session (id collision)`，
  所以每次启动用新 id；跨重启的上下文用「首条消息内联最近 6 轮」+ harness 自己的持久记忆兜住。
- **取消**：协议没有 cancel/close 方法 → 取消 = 杀掉运行时（会话日志已在盘上），下次发消息自动重启。
  实测取消后**无孤儿 node 进程**（`before-quit` 也会优雅 shutdown）。
- 对话记录另存 `%APPDATA%\桌宠\chat-history.json`（界面渲染用，跨重启保留）。
- 配置（写在 `pet-state.json`，不硬编码）：`harnessRepo`（默认空串，由用户在设置面板里填自己的
  harness 仓库路径，或用环境变量 `DSH_HARNESS_REPO`）、
  `harnessProfile`（默认 `headless`）、`harnessPatch`、`harnessCwd`、`harnessProvider`/`harnessModel`
  （默认读 `~/.dsh/settings.yaml` 的 `agent-default-model`）、`harnessMaxTokens`（默认 8192）。

- **实测案例（"看今天天气"）**：真去抓了中国天气网 / wttr.in / Open-Meteo 做交叉核对，
  给出实况 26.9℃ 晴、AQI 80 良、今日 20~29℃、明日阴转雷阵雨——**耗时 58 秒**。
  这条正是"发了消息以为没回复"的真相：任务本身要联网多源查询，而旧界面全程零反馈。
  现在流式文本 + 工具卡片 + 秒数 + 取消按钮都在，能看到它在干什么。

### 10.3 入口与热键（注册失败会自动降级到下一候选）

| 功能 | 托盘/菜单 | 全局热键（实测注册到的） |
|---|---|---|
| 文件搜索 | 托盘「🔍 文件搜索…」/ 右键桌宠「🔍 文件搜索…」 | **Ctrl+Shift+F** |
| DeepSeek 聊天 | 托盘「💬 和 DeepSeek 聊天…」/ 右键桌宠「💬 和 DeepSeek 聊天…」 | **Ctrl+Shift+D** |

热键候选表在 `main.js` 顶部（`SEARCH_HOTKEYS` / `CHAT_HOTKEYS`）；Ctrl+Alt+F 在本机被别的程序占用，所以自动退到了 Ctrl+Shift+F。

### 10.4 自检入口（改完必跑）

```bash
# 后端自检（不起界面）
桌宠.exe --searchtest="ext:pdf"                       # Everything 查询 → 打印 JSON
桌宠.exe --detecttest --exit-after-test               # 环境探测：harness 仓库 / es.exe / node 来源 / 版本
桌宠.exe --repotest="D:\\deepseek-harness\\src\\apps\\cli\\src" --exit-after-test   # 验"浏览…"选目录后的归一化
桌宠.exe --mirrortest --exit-after-test               # 菜单 + 面板两个场景各产出 4 张裁剪图（MIRRORTEST / MIRRORTEST_PANEL）
python tools/check-mirror-pixels.py <自检输出>          # 菜单场景的像素级比对（翻面等价性/命中一致性/负例）
python tools/check-mirror-pixels.py <自检输出> "--prefix=MIRRORTEST_PANEL "   # 面板场景（搜索/聊天/设置/自检）同一套判据
桌宠.exe --panelmirrortest --exit-after-test           # 面板镜像矩阵：5 个界面 × 角色在左/在右（10 项）
桌宠.exe --envcheck --exit-after-test                 # 环境自检：harness / Everything / 工具链 → JSON
桌宠.exe "--envdeploy=everything:D:\Everything" --exit-after-test   # 非交互部署 Everything（真下载+校验+解压，验收用）
桌宠.exe --chattest="只回答两个字：成功"                # harness 聊天 → 打印 JSON
# 界面自检（真渲染器里跑完整链路，结果打到 stdout，可加 --exit-after-test）
桌宠.exe --searchui="桌宠"                             # 开搜索面板 → 灌查询 → 读回渲染结果+几何
桌宠.exe --chatui="你好" --chatwait=60000              # 开聊天面板 → 发送 → 等真回复 → 读回
桌宠.exe --chatui="写篇长文" --chatcancel=3500          # 测取消：3.5 秒后点"取消当前请求"
```

⚠ 起测试服务时**别用 8899**：本机 `MiPCAudio.exe`（小米电脑管家）占着 `0.0.0.0:8899`，
自绑 `127.0.0.1:8899` 会被它顶掉/串线（表现是 curl 返回 000、预览页空白）。用 `8917` 之类没人用的端口：
`python -m http.server 8917 --bind 127.0.0.1`（在 `web/` 目录下）。

### 10.5 环境自检向导与一键部署（v0.1.3）

托盘菜单「🩺 环境自检…」或启动时的自动快检（**缺东西且没勾"不再提示"才弹一次**）。

- **启动快检只做便宜的事**：harness 查仓库路径 + `apps/cli/src/bin.ts` + `node_modules/tsx` + 工具链版本；
  Everything 只探 ≤2 次实例（每次 2.5 秒预算）——不联网、不扫盘，不拖慢启动。
- **慢动作一律等用户点了才做**：下载/解压/克隆/装依赖都在主进程跑，日志与进度经 `env:log` 推到面板，**可取消**（Windows 上杀进程树）。
- **第三方只从官方源拿**：Everything 走 `www.voidtools.com` 的便携版 + 官方 sha256 清单（清单是多文件格式，按文件名取对应行再比对）；
  harness 走 `github.com/deepseek-ai/deepseek-harness`。装不成会给出确切原因（缺 git / 缺 pnpm / 网络不通 / 目录非空）。
- **工具链探测避开 Windows 坑**：`where.exe` 会把没有扩展名的 shim 排在 `.cmd` 前面，Node 跑不起来，
  所以按 `.cmd → .exe → .bat → 无扩展名` 逐候选**真跑一次 `--version`**，取第一个能跑通的；
  解压 zip 一律用 `%SystemRoot%\System32\tar.exe`（git-bash 的 `/usr/bin/tar` 会把 `C:\` 当远程主机而失败），失败再退 PowerShell `Expand-Archive`。

状态机回归自检：浏览器打开 `web/_interaction_test.html`（真实渲染，11 组 / 56 项断言，含两个面板的
"不遮挡角色 / 在角色左侧 / 垂直居中 / 打开时演站立抬胳膊 / harness 处理中演操作中"）。

---

## 九、已知限制 / 后续可做

- **这版是网页 Demo**：浏览器窗口本身不透明，做真正贴桌面的桌宠要套 Electron 透明无边框窗口
  （`transparent:true, frame:false, alwaysOnTop`，页面直接用 `?bg=none&controls=0`），素材原样复用。
- 菜单是**占位**的（右键/面板按钮触发，只有几个演示项），以后换成正式菜单时只要调 `petAPI.openMenu/closeMenu`。
- 长任务也是手动模拟（面板"模拟长任务"10 秒），接真实任务时调 `petAPI.startTask/endTask`。
- 备选方案：用围裙上的「像素鲸鱼」图案做对齐。它的**尺寸**在 AI 生成的不同片段间会差 3~11%（图案被重画过），
  而且「站立抬胳膊」被手挡住、「操作中」被电脑挡住，所以最终没采用（鞋底判据更稳、每帧都可用）。
- 「抓着」素材本身把手臂切在画面右上边缘，所以手臂会"从画布右缘出画"（源视频里就是切在画面边缘上），
  这是素材自带的，不是抠像问题。
- 素材是 AI 生成的，同一角色在不同片段里比例略有出入；「抓着」「松手落下」当前按 **1.2** 倍放大
  （用户实测值）。想换倍率改 `build_sprites.py` 的 `ANCHORS` 重跑即可。
- 摇尾两段首末帧不完全严丝合缝（alpha 差 0.24~3.3），单次播放看不出来；要无缝循环可做首尾交叉淡化。

## 十一、交互调整（按用户反馈改的，别再改回去）

| 反馈 | 处理 |
|---|---|
| "鼠标点击自动移动到位置，误触概率非常大" | **取消**"点空白走过去"。根因：全屏透明窗在"可交互/穿透"之间有切换延迟，鼠标刚从角色上移开就点击时那一下会落进页面 → 角色被瞬移。现在点空白只关面板。 |
| "发了消息 30 秒没回复，想关又按 Esc 关不掉" | ①**Esc 修复**：原来面板打开时全局快捷键处理器会提前 return，把 Esc 吃掉；现在 Esc 在文档级处理，且**面板打开期间主进程临时注册全局 Esc**（窗口失焦也能关）。②反馈问题：现在有流式/工具卡片/秒数，且 harness 报错会显示出来。 |
| "只能右键菜单重新点一次聊天再按 Esc 才能关" | 同一根因（焦点 + Esc 被吃掉），已一并修复。 |

## 十二、发布版（可以直接发给别人用）

`python pack_release.py` → `dist\桌宠_发布版\` + `dist\桌宠_发布版.zip`。
与"自己用的便携版"（`pack_portable.py`）的区别：

| | 便携版（自己用） | 发布版（发出去） |
|---|---|---|
| 开发文档 README.md | **不带**（只有 `使用说明.txt`） | **不带** |
| 开发工具 tools/、harness 探针脚本 | 带 | **不带** |
| Electron 语言包 | 全部 55 个 | **只留 zh-CN + en-US**（省 48MB → 381MB 变 333MB，zip 164MB → 152MB） |
| 个人信息扫描 | 无 | **出包前硬门禁**：扫到 API key / 用户名 / 个人路径 / 业务敏感词就拒绝出包 |
| 首用说明 | 简版 | 完整版（含"key 填在哪、需要装什么"） |

**发布版怎么做到"零配置用上 harness/Everything，又不含我的个人信息"**：

1. **API key 从不进包**：key 由使用者自己在桌宠的**设置面板**里填，只存本机
   （`%APPDATA%\桌宠\settings.json`，Electron `safeStorage`＝Windows 凭据加密），
   运行时通过**环境变量** `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` 注入给 harness
   （harness 的凭据优先级：继承环境 > 它自己的 `$DSH_HOME/.credentials.yaml`），
   所以既不用改使用者的 harness 配置，也不会把 key 写进随包文件。
   *实测*：把网址改成 `https://selftest.invalid` → 报 `DeepSeek API request to https://selftest.invalid failed`（证明设置真的注入了）；
   清掉后恢复正常（证明清除后走使用者自有凭据）。
2. **harness 仓库位置自动探测**：配置 → `DSH_HARNESS_REPO` → 常见位置（`%USERPROFILE%\deepseek-harness\src`、`C:/D:/F:` 各盘）；
   找不到就在聊天面板给明确指引。
3. **Everything 不随包分发**（v0.1.3 起）：随包只带官方 `es.exe`（命令行客户端）。Everything 本体由**使用者自己在自己机器上按需获取**：
   启动自检发现没在运行时，「环境自检」向导给三条路——① 自动从官方源下载便携版（下载后**对照官方 sha256 清单**校验，再解压到自选目录并启动）；
   ② **复用机器上已有的那份**（自动探测 `Downloads\Everything-*`、`%LOCALAPPDATA%\Everything`、`Program Files\Everything` 等）；③ 打开官网自己安装。
   三条都走不通时只是搜索不可用，其它功能不受影响，面板里会写明状态。
4. **harness 也不随包分发**：许可上没问题（仓库 MIT），但装完依赖是 **1837MB**，且大头全是桌宠用不上的开发依赖
   （`@openai/codex` 354MB、`electron` 332MB、`claude-agent-sdk` 254MB…）——做进包里等于把 160MB 的安装包干到 2GB。
   向导改成「一键部署」：`git clone --depth 1` 到你选的目录 + `pnpm install`（默认 npmmirror 国内镜像，实时日志/进度/可取消）。
5. **扫不到个人信息才算过**：`pack_release.py` 出包后会自动复扫（也可单独跑
   `python pack_release.py --scan-only dist\桌宠_发布版`）。

**发布版实测**（在成品目录里跑）：通道检查 CHANNELS-PASS ✔ / Everything 搜索真结果 ✔ /
harness 聊天回复"都正常"(9.0s) ✔ / 页面自检 idle 无错误 ✔ / 设置面板回显与几何正确 ✔

## 十二·五、在线升级（自动更新）与**发版必须带 SHA256SUMS.txt**

设置面板 → 「检查更新」→ 有新版就显示「发现新版本 vX（大小）」「立即升级」。
点「立即升级」后：下载（百分比+速率）→ sha256 校验 → 解包 → 退出 → 外部 `apply.cmd` 换安装目录 → 自动重启 →
新实例弹「已升级到 vX」。失败会回滚到旧版并留下日志。

- 规格：`在线升级-共享规格.md`（与 Tauri 端共用，命令名/字段名/磁盘布局不许改）。
- 实现：`app/updater.js`（选包/清单解析/拒绝理由，纯逻辑）、`app/zip-extract.js`（无依赖解包 + 防 Zip Slip）、
  `app/apply-cmd.js`（脚本生成，纯函数）、`app/update-engine.js`（状态机）。
- 状态目录：`%LOCALAPPDATA%\catwhale-update\`（**只从环境变量 `LOCALAPPDATA` 解析**，验收台靠改它隔离）：
  `state.json`、`last-result.json`（纯 ASCII，由脚本写）、`v<VER>\package.zip`、`v<VER>\staging\`、`apply-<ts>.cmd/.log`。

### 发版硬要求（少这一步，客户端就不会自动升级）

GitHub Release 的 assets 里必须同时有：

1. 本端整包：`catwhale-pet-vX.Y.Z-win-x64.zip`（名字必须能被 `catwhale-(electron|pet)[-_]v?[0-9]` 匹配到；
   **同一个 release 里同时放 Tauri 的 `catwhale-poc-*.zip` 没问题**，客户端按名字选，不按顺序）。
2. `SHA256SUMS.txt`：GNU `sha256sum` 格式，每个 zip 一行 `<64位小写hex><两个空格><文件名>`。

生成清单：

```sh
node tools/make-sha256sums.js dist           # → dist/SHA256SUMS.txt
node tools/make-sha256sums.js dist -o dist/SHA256SUMS.txt --include 桌宠_便携版.zip
```

没有 `SHA256SUMS.txt` → `canAutoUpdate=false`，理由「该版本没有校验清单（SHA256SUMS.txt）」，用户只能手动下载。
清单里没有这个文件名 → 理由「校验清单里没有这个升级包」。这两种都是**故意拒绝自动升级**，不是 bug。

### 为什么是整包替换 + 外部脚本

绿色版目录（`桌宠.exe` + `resources\` + 运行时 DLL）没有安装器，`electron-updater` 用不了；
Windows 上运行中的 exe 不能覆盖，只能由外部进程在应用退出后 `move` 目录换掉。
所以 `update:apply` 会生成 `%LOCALAPPDATA%\catwhale-update\apply-<ts>.cmd` 并 detached 启动它，然后应用自己退出。
脚本里 **cwd 一定先离开安装目录**（任何进程把安装目录当 CWD，`move "<INSTALL>"` 就必然失败）。

### 调试用的环境变量（只在本地验收该用）

| 变量 | 作用 |
|---|---|
| `CATWHALE_UPDATE_API` | 覆盖 GitHub releases API 地址；只有设了它，才允许 `http://127.0.0.1:<port>` 的下载源 |
| `CATWHALE_UPDATE_ASSET` | 覆盖「按端选包」的正则源（调试本地假包用） |

## 十三、事故复盘：打开面板后同屏窗口全都点不动（2026-09-19）

**症状**：一进行 DeepSeek 对话，屏幕上其它窗口都点不动了（关掉面板也不恢复）。

**根因（两处叠加，都在"面板打开"这条路径上）**：
1. `web/index.html` 的交互判定写成 `M.dragging || M.menuOpen || M.searchOpen || M.chatOpen ? true : uiHitAt(...)`
   —— 面板一开就把**整个全屏窗口**标成"可交互" → `setIgnoreMouseEvents(false)` → 整块屏幕吞鼠标。
   正确做法：只有 `M.dragging` 才强制 true，其余一律走 `uiHitAt()`（面板/菜单区域本来就覆盖得到）。
2. `app/main.js` 的 `pet:focus` 处理器里写着 `win.setIgnoreMouseEvents(false)`（开面板时抢焦点顺手关穿透）
   且关闭时**没有对称恢复** → 状态卡死。
3. **加重项**：`ipcMain.on('pet:interactive')` 与 `ipcMain.on('pet:save')` 在一次大块代码替换中被**静默删除**了
   （它们不是 function 声明，`node --check` 和"未定义函数扫描"都抓不到）→ 于是"恢复穿透"的路径整条消失，
   首次打开面板后**永久**吞鼠标。

**修法**：交互态只由命中测试决定；`pet:focus` 只抢键盘焦点、不碰鼠标穿透；补回两个处理器；
面板开关时立刻重算交互态；不知道光标位置时按安全侧（穿透）。

**防回归**：
- `node tools/check-channels.js` —— 按 preload 的通道清单核对 main 侧处理器是否齐活，
  并检查 `setIgnoreMouseEvents` 调用点数量（>2 就是警号）。反向对照已验：删掉处理器它会精确报错。
- 同一个脚本还会核对 `uiHitAt()` 的**可交互白名单**是否盖住全部面板（`web/index.html` 与 `app/renderer/index.html` 都查）。
  漏一个面板的症状就是"面板里的按钮点不动"（v0.1.5 的 `#envwiz` 就是这么漏的）：面板画得出来、JS 点击处理器也在，
  但窗口始终穿透，点击被系统转给了下层窗口。加面板时记得把新 id 加进白名单和 `PANEL_IDS`。
- `web/_interaction_test.html` 第【13】组：面板开着 + 光标在空白 → 必须穿透；在角色/面板上 → 必须可交互。

**验证方法（不靠日志自证）**：
- `桌宠.exe --clicktest=blank|pet|panel [--clickat=x,y]` → 开面板、把合成鼠标移到指定点、打印命中结果并每秒汇报交互态。
- 外部用**真光标 + 真点击**复核：`SetCursorPos` 移动（Python 侧必须先 `SetProcessDpiAwareness(2)`，
  否则坐标被系统虚拟化、测出来的位置全是错的）、`mouse_event` 点击，然后读 `GetForegroundWindow`：
  面板开着时点空白 → 前台应是别的窗口（记事本 ✔）；点角色 → 前台回到桌宠（角色拖得动 ✔）。
- **最直接的一条**：读窗口的 `GWL_EXSTYLE`，看 `WS_EX_TRANSPARENT(0x20)` 在不在。
  光标停在面板按钮上 → **不该**有（有就是穿透，按钮必然点不动）；停在空白 → **该**有。
  再配一次真左键点击，点击后看页面状态（面板关没关）——两条证据合起来才算"按钮真的能用"。
- 注意：`WindowFromPoint` 探不到这种分层/透明窗（会被跳过），别拿它当证据。

## 十四、已知限制

**输入法注入**：搜狗、QQ 拼音、百度拼音都会往 GUI 进程注入 DLL 并 hook 窗口/输入 API，桌宠的
"透明 + 置顶 + 穿透"窗口是最容易被 hook 踩到的形态。表现是双击后卡几秒、窗口不出现、进程消失
（原生 `0x80000003`）。项目侧的应对就是 `boot-guard.js` 的自动降级，见 v0.1.8 与
`docs/兼容模式.md`。崩溃日志固定写在 `%APPDATA%\桌宠\boot-guard.log`，反馈问题时带上它。

- 冷启动 5~7 秒（tsx 转译）；要更快可先把 harness `pnpm run build`，改走构建产物启动。
- 协议无 cancel/close：取消 = 杀进程重启（可接受，代价是下次要重新启动 + 新会话）。
- `sessionId` 跨进程复用会被拒（id collision），故重启后上下文靠内联历史 + harness 持久记忆。
- 回复的 markdown 只做了极简渲染（代码块 / 行内码 / 粗体）。

### Harness 路径提示与排查

设置中的「保存并测试连接」会先保存当前输入，再启动验证。目录检查以实际生效路径为准：手动设置 → 旧版配置 → 环境变量及自动探测。自动探测失败不会清空手动输入。

- 目录正确但缺依赖：在该仓库执行 `pnpm install`，或使用环境自检中的安装依赖按钮。
- 目录无效：请选择含 `apps/cli/src/bin.ts` 的 DeepSeek Harness 源码仓库；`.dsh` 是配置目录，桌宠目录也不是 Harness 仓库。
- 支持粘贴带引号的目录、常见 `src` 嵌套和唯一的 `deepseek-harness-main` 解压目录。
- 目录及 tsx 检查通过只说明基础文件可用；API、模型与其余运行时问题请用连接测试判断。

开发回归测试（项目根目录，Node.js 22.19+ 的 22.x 或 24+）：

```sh
node --test tests/harness-regression.test.cjs
```

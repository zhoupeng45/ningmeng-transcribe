# 柠檬转译

基于开源项目 [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr)（Apache-2.0）的本地离线语音转译工具，包含 **飞牛 NAS 版** 与 **iOS 侧载版** 两个程序，共用同一套界面。

识别全程在本机 WebAssembly 运行，音频不上传；首次需联网下载引擎与模型（中文包内置），之后完全离线。

---

## 三大功能区（顶部三张卡片切换）

| 卡片 | 功能 |
|---|---|
| ① 实时转译 | 圆钮一键录音、实时波形、语种占比、播放/保存录音、识别文字可编辑。录音保存为 WAV（16kHz/单声道/16-bit），归档到 `<存储位置>/录音/YYYY-MM-DD/HHMMSS.wav`，文字框非空时同时写同名 `.md`。适合短句随说随看。 |
| ② 音频转写 | 上传音频/视频（或拖拽），自动按静音切分成可识别小段并整体转写；文字可检查编辑后保存为 `.md`，**文件名留空则自动按年月日时分秒命名**。适合会议记录。 |
| ③ 时间戳记事 | 顶部实时识别 + 可编辑文字框 + 清空按钮；识别按钮旁三个加号：<br>＋新建：新增 `.md` 文件（默认日期命名，可改）<br>＋标题：用文字框内容追加二级标题 `## …`<br>＋条目：在标题下追加 `HH:MM---文字框内容`<br>生成格式仿 Obsidian：`# 日期` → `## 标题` → `时间----内容`。 |

右上角 **太阳/月亮** 按钮切换两套皮肤：**默认深色**为 iOS 深空科技风（分段控件、蓝/红语义色）；浅色为「柠檬手账」风（暖纸底、宋体标题、柠檬黄点缀）。界面按 iPhone 15 Pro Max 做过移动端优化。

---

## 一、飞牛版（fpk 应用包）

飞牛版打包为标准的 **`.fpk` 本地应用**（与「柠檬书屋」同款，root 本地版，用开发者证书签名），无需 Docker：

1. 在能联网的 Windows 机器上进入 `fpk/` 目录执行 `bash build.sh`：
   - 自动拉取 tinyASR 引擎与中文模型包并内置进应用；
   - 调用 `fnpack.exe build` 生成签名版 `dist/柠檬转译-1.0.0-root.fpk`。
2. 在飞牛 NAS「应用中心 → 手动安装」选择该 `.fpk`。
3. **安装向导会要求填写文件存储目录**（如 `/vol1/柠檬转译`），转写的 `.md` 与新下载的模型都存这里，程序自动建好文件夹。
4. 安装后在桌面打开「柠檬转译」，手机与桌面浏览器均可使用（端口 8901）。
5. 后续改存储目录：飞牛「应用设置 → 设置文件存储位置」；改完重启应用生效。

> 若机器未导入开发者证书，先执行 `fnpack cert import -key developer.key -crt developer.crt`（证书私钥仅保存在本地，绝不入库）。
> 附：`fnos/` 下仍保留 Docker 部署方式作为备选，但推荐直接用 fpk。

### ⚠️ 实时录音必须使用 HTTPS（浏览器安全限制）

浏览器规定：**只有在 HTTPS 或 localhost 下，网页才能调用麦克风**。用 `http://飞牛IP:8901` 打开时，浏览器会直接隐藏麦克风接口，点「开始录音」会提示「当前环境不支持麦克风」——这不是程序故障，识别引擎和「音频转写」仍然正常。

解决办法（任选其一）：

| 场景 | 做法 |
|---|---|
| **电脑浏览器（推荐）** | 用内置 HTTPS 入口 `https://<飞牛IP>:8902` 打开（首次点「高级 → 继续前往」信任自签证书）；随后点「开始录音」并在浏览器设置里允许麦克风。 |
| **飞牛官方 App / 手机浏览器** | 在飞牛 NAS「系统设置 → 安全」开启 HTTPS 后用 `https://` 访问飞牛；同时在浏览器/App 允许麦克风权限。 |
| **iPhone 实时录音（最省心）** | 安装下方 iOS 侧载版「柠檬转译」，App 内为本地 `127.0.0.1` 安全上下文且原生授权麦克风，不受此限制。 |
| **无需麦克风** | 用「音频转写」上传录音文件，HTTP 下也能完全离线转写并保存 `.md`。 |

应用内「设置 → 麦克风环境」会实时显示当前是否可用，不可用时给出对应指引。HTTPS 端口 8902 由 `TRIM_HTTPS_PORT` 环境变量控制，证书在 `server/tls/`（自签，可自行替换为受信任证书）。

### 飞牛应用商店上架版（`fpk-store/`）

`fpk/` 是 **root 本地版**（安装时自选目录），无法通过飞牛官方应用商店审核。要上架，请用 `fpk-store/`：

- 非 root 运行（`run-as: package` + `micro_app = true`），符合商店审核要求；
- 安装时不要求选目录，数据存应用私有目录并通过 data-share 共享到「文件」→ `nmtranscribe/data`；
- `cd fpk-store && bash build.sh` 生成签名版 `dist/柠檬转译-1.0.0-store.fpk`。
- 提交：飞牛开发者系统（扫码申请开发者入口 → 审核通过后填应用信息、传签名 fpk/图标/截图/描述），或 FN 软仓（Gitee 仓库放 `fnrc.json` 填 fpk 直链）。

上架描述文案与开源合规注意事项见 [`legal/上架合规说明.md`](legal/上架合规说明.md)。

---

## 二、iOS 侧载版（柠檬转译）

### 为什么需要云端编译
生成可安装的 `.ipa` 必须在 macOS + Xcode 上把 Swift 代码编译成 arm64 可执行文件，Windows / Linux 无法完成。本项目提供了云端自动编译配置，你无需 Mac、无需付费开发者账号、也**无需绑定信用卡**。

### 免绑卡构建（二选一）
- **方式 A：GitHub Actions（仓库需设为 Public）**：GitHub 对**公共仓库**的标准托管 runner（含 macOS）永久免费，不受账户 $0 预算/付款方式限制。把仓库设为 Public 后，进入 **Actions → 构建柠檬转译 IPA → Run workflow**，几分钟后下载产物。
- **方式 B：Codemagic（可保持仓库私有）**：个人免费版每月 250 分钟 Mac mini M2，无需信用卡、无需付费 Apple 账号。用 GitHub 登录 Codemagic → Add application 选本仓库 → Start new build（读取根目录 `codemagic.yaml`）→ 下载 IPA 产物。

> 若你的 GitHub 账号已绑卡且有免费分钟额度，私有仓库也能直接跑 Actions。

### 步骤
1. 按上面任一方式触发构建，下载产物 `柠檬转译-未签名.ipa`。
2. 用 **全能签**（或爱思助手等）导入该 IPA，选择你的证书签名后安装到 iPhone。
5. 首次打开：`设置 → 通用 → VPN与设备管理` 信任证书；允许麦克风权限。
6. App 会自动在「文件」App 的 `我的iPhone/柠檬转译` 建立文件夹，`.md` 文件与新下载的模型都存在这里，方便管理。

### 本地有 Mac 的话
```bash
brew install xcodegen
sh fnos/fetch-assets.sh
cd ios && xcodegen generate
# 用 Xcode 打开 NingmengTranscribe.xcodeproj，选择真机，Product → Archive 导出后签名
```

---

## 三、模型更新（跟随 tinyASR 上游）

上游发布新模型时，无需重新编译程序：

- **方式 A（推荐）**：在 App 内 `设置 → 更新/下载语言模型` 选择对应语言包下载。中文包内置于 `web/models/zh.tzf.gz`，直接替换该文件即可更新中文模型。
- **方式 B**：`设置 → 导入模型文件`，选择官方 `.tzf.gz` 文件导入，程序会存入用户数据目录的 `models/`，覆盖同名内置模型（飞牛刷新页面生效，iOS 重启 App 生效）。
- 也可以在部署/构建前手动运行 `sh fnos/fetch-assets.sh` 重新拉取最新引擎与中文包。

引擎与模型文件对照（来自官方仓库）：

| 文件 | 用途 |
|---|---|
| `web/wasm/tinyasr*.wasm`（4 个） | WebAssembly 识别引擎（单线程/多线程、SIMD/Relaxed SIMD） |
| `web/models/zh.tzf.gz` | 中文识别模型（内置，约 35.5 MB） |
| `web/models/silero_vad.onnx.gz` | 静音检测 / 自动切段 |
| `web/models/tinylid.bin.gz` | 语种识别 |
| `web/models/tinypar.tpar.gz` | 长文本自动分段 |

其余语言包按官方 `models/` 目录文件名下载/导入即可，程序设置页已列出多语言选项。

---

## 目录结构

```
ningmeng/
├── web/                 # 共享前端（飞牛与 iOS 共用）
│   ├── index.html / styles.css / app.js / storage.js / sw.js
│   ├── engine/          # tinyASR WebAssembly worker 与主线程封装
│   ├── wasm/            # 4 个 wasm 引擎（构建时拉取）
│   └── models/          # 中文包 + VAD + 语种识别 + 分段（构建时拉取）
├── fpk/                 # 飞牛本地 root 版：签名 fpk（安装时自选目录）
├── fpk-store/           # 飞牛上架非 root 版：签名 fpk（应用私有目录 + data-share）
├── fnos/                # 备选：Docker 部署（Node 服务 + Dockerfile + compose）
├── ios/                 # iOS 版：Swift 原生壳 + XcodeGen 工程配置
├── codemagic.yaml       # Codemagic 免绑卡云端构建配置
├── .github/workflows/   # GitHub Actions 云端编译未签名 IPA 工作流
└── legal/               # 官方 Apache-2.0 许可全文 + 上架合规与描述说明
```

## 许可与致谢
界面与封装代码自用；核心识别引擎与模型来自 [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr)，Apache License 2.0（全文见 `legal/tinyasr-APACHE-2.0-LICENSE.txt`，App 内「设置 → 关于」可查看）。语音活动检测使用 Silero VAD（MIT），模型训练语料主要来自 YODAS v3（ESPnet, CC BY 3.0）。上架描述与合规注意事项见 [`legal/上架合规说明.md`](legal/上架合规说明.md)。

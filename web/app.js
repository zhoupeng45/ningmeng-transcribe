/* 柠檬转译 — 主业务逻辑 */
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const pad2 = n => String(n).padStart(2, "0");
  const defaultDateName = () => {
    const d = new Date();
    return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  };
  const shortDate = () => {
    const d = new Date();
    return `${pad2(d.getFullYear() % 100)}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
  };
  const nowHM = () => { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
  const cleanName = n => (n || "").trim().replace(/[\\/:*?"<>|]/g, "_");

  let toastTimer;
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  /* ---------------- 皮肤 ---------------- */
  const SUN = '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>';
  const MOON = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>';
  function applyTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    $("themeIcon").innerHTML = t === "dark" ? SUN : MOON;
    const meta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (meta) meta.setAttribute("content", t === "dark" ? "black-translucent" : "default");
    localStorage.setItem("nm_theme", t);
  }
  applyTheme(localStorage.getItem("nm_theme") || "dark");
  $("themeBtn").onclick = () => applyTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark");

  /* ---------------- 卡片切换 ---------------- */
  document.querySelectorAll("#tabCards .card").forEach(c => {
    c.onclick = () => {
      document.querySelectorAll("#tabCards .card").forEach(x => x.classList.remove("active"));
      document.querySelectorAll(".panel").forEach(x => x.classList.remove("active"));
      c.classList.add("active");
      $("panel-" + c.dataset.tab).classList.add("active");
    };
  });

  /* ---------------- 引擎 ---------------- */
  const engine = new TinyASREngine({
    onStatus: s => {
      $("liveStatus").textContent = s; $("setEngine").textContent = s;
      if (s.indexOf("转写完成") === 0 && fileBusy) {
        fileBusy = false; setFileMode(false); $("fileSaveBtn").disabled = false;
        $("fileStatus").textContent = s;
      }
    },
    onDownload: d => {
      const bar = $("dlBar");
      if (!d.done) {
        bar.hidden = false;
        $("dlText").textContent = d.builtin
          ? `正在加载内置中文模型「${d.name || d.file}」（本地离线，无需下载）…`
          : `正在下载模型「${d.name || d.file}」约 ${d.mb || "?"} MB（仅首次，之后离线使用）…`;
        $("dlProgress").style.width = "0%";
      } else {
        $("dlProgress").style.width = "100%";
        setTimeout(() => { bar.hidden = true; }, 700);
        if (d.error) toast("模型加载失败：" + d.error);
        else { toast("模型就绪"); renderModelList(); }
      }
    },
    onProgress: (done, lang) => {
      $("fileProgress").style.width = (done * 100).toFixed(0) + "%";
      if (lang) $("fileStatus").textContent = "识别中… " + (done * 100).toFixed(0) + "% · 语种 " + lang;
      else $("fileStatus").textContent = "识别中… " + (done * 100).toFixed(0) + "%";
    },
    onEvent: (ev, reset) => {
      if (activeRec === "live") handleLiveEvents(ev, reset);
      else if (activeRec === "notes") handleNotesEvents(ev, reset);
    },
    onLid: (id, probs, langs) => {
      if (!probs || !langs) return;
      const arr = [...probs].map((p, i) => [langs[i], p]).sort((a, b) => b[1] - a[1]).slice(0, 4);
      $("liveLid").hidden = false;
      $("liveLid").textContent = "语种识别：" + arr.filter(x => x[1] > 0.01).map(x => `${x[0]} ${(x[1] * 100).toFixed(0)}%`).join(" · ");
    },
    onError: e => {
      toast(e); $("liveStatus").textContent = "错误：" + e;
      if (fileBusy) {
        fileBusy = false; setFileMode(false);
        $("fileStatus").textContent = "识别失败：" + e;
        $("fileSaveBtn").disabled = true;
      }
    }
  });

  /* ---------------- 麦克风环境诊断 ---------------- */
  function micDiag() {
    if (!window.isSecureContext) return {
      code: "insecure",
      short: "HTTP 访问 · 浏览器禁用麦克风（需 HTTPS）",
      detail:
        "当前通过 http:// 访问，浏览器出于安全限制不会开放麦克风。\n" +
        "解决办法（任选其一）：\n" +
        "① 飞牛「系统设置 → 安全」开启 HTTPS，再用 https:// 打开；\n" +
        "② 电脑浏览器可用本应用的 HTTPS 入口 https://<飞牛IP>:8902（首次点「继续前往」信任证书）；\n" +
        "③ 手机端安装 iOS 侧载版「柠檬转译」，App 内录音不受此限制；\n" +
        "④ 不录音时，用「音频转写」上传录音文件即可，全程离线。"
    };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return {
      code: "noapi",
      short: "当前内嵌窗口未提供麦克风接口",
      detail:
        "当前浏览器或内嵌窗口没有开放麦克风接口。\n" +
        "请改用系统浏览器（Safari / Chrome）打开，或在飞牛 App 中允许麦克风权限；\n" +
        "也可使用「音频转写」上传录音文件，无需麦克风。"
    };
    return { code: "ok", short: "可用（HTTPS 安全上下文）", detail: "" };
  }

  /* ---------------- 原生推送的 16kHz Int16 base64 → Float32 ---------------- */
  function decode16Base64(b64) {
    const bin = atob(b64);
    const n = bin.length >> 1;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
      if (v & 0x8000) v -= 0x10000;
      out[i] = v / 32768;
    }
    return out;
  }

  /* ---------------- 录音器（飞牛 / 浏览器 WebRTC 路） ----------------
   * 识别轨：线性插值重采样到 16kHz mono Float32 送 tinyASR
   * 存档轨：16kHz/16-bit WAV（iOS 走原生 HiFiRecorder，不经此类）
   */
  class Recorder {
    constructor(onChunk) { this.onChunk = onChunk; this.chunks = []; this.hiChunks = []; this.hiRate = 16000; this.recording = false; this.startedAt = null; }
    get hasAudio() { return this.chunks.length > 0; }
    pause() {
      // 保留 stream/ctx，仅停止喂数据，恢复时无缝接着录
      this.recording = false;
    }
    resume() {
      if (this.ctx && this.ctx.state === "suspended") this.ctx.resume();
      this.recording = true;
    }
    async start() {
      const d = micDiag();
      if (d.code !== "ok") throw new Error(d.short);
      const ios = !!NingmengStorage.isIOS;
      try {
        // iOS 原生已设 measurement 模式关闭系统 DSP；前端也关掉 WebRTC 的
        // 回声消除/降噪/自动增益，避免把干净信号又处理一遍，保住极限音质。
        const constraints = ios
          ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
          : { echoCancellation: true, noiseSuppression: true };
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
      } catch (e) {
        if (e.name === "NotAllowedError" || e.name === "PermissionDeniedError")
          throw new Error("麦克风权限被拒绝，请在浏览器/系统设置中允许后重试");
        if (e.name === "NotFoundError" || e.name === "DevicesNotFoundError")
          throw new Error("未检测到麦克风设备，请连接麦克风后重试");
        throw e;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.hiRate = this.ctx.sampleRate;
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.proc = this.ctx.createScriptProcessor(4096, 1, 1);
      // 按设备真实采样率线性插值重采样到 16kHz mono
      this.ratio = this.ctx.sampleRate / 16000;
      this._inBuf = []; this._inCount = 0; this._consumed = 0; this._outPos = 0;
      this._buf = [];
      this.proc.onaudioprocess = e => {
        if (!this.recording) return;
        const input = e.inputBuffer.getChannelData(0);
        if (ios) this.hiChunks.push(input.slice()); // 原始高采样率留档（拷贝）
        for (let i = 0; i < input.length; i++) this._inBuf.push(input[i]);
        this._inCount += input.length;
        while ((this._outPos + 1) * this.ratio <= this._inCount) {
          const srcPos = this._outPos * this.ratio;
          const i0 = Math.floor(srcPos);
          const frac = srcPos - i0;
          const a = this._inBuf[i0 - this._consumed] || 0;
          const b = this._inBuf[i0 + 1 - this._consumed] || a;
          this._buf.push(a + (b - a) * frac);
          this._outPos++;
        }
        const drop = Math.floor(this._outPos * this.ratio) - this._consumed;
        if (drop > 0) { this._inBuf.splice(0, drop); this._consumed += drop; }
        while (this._buf.length >= 8000) {
          const chunk = new Float32Array(this._buf.splice(0, 8000));
          // 留档用拷贝：chunk 传给引擎时 ArrayBuffer 会被 transfer 而 detach
          this.chunks.push(chunk.slice());
          this.onChunk(chunk, this.chunks);
        }
      };
      src.connect(this.proc);
      this.proc.connect(this.ctx.destination);
      this.recording = true;
      this.startedAt = new Date();
    }
    stop() {
      this.recording = false;
      try { this.proc.disconnect(); } catch (_) {}
      try { this.stream.getTracks().forEach(t => t.stop()); } catch (_) {}
      try { this.ctx.close(); } catch (_) {}
    }
    allPcm() {
      const n = this.chunks.reduce((s, c) => s + c.length, 0);
      const out = new Float32Array(n);
      let off = 0;
      for (const c of this.chunks) { out.set(c, off); off += c.length; }
      return out;
    }
    allHi() {
      const n = this.hiChunks.reduce((s, c) => s + c.length, 0);
      const out = new Float32Array(n);
      let off = 0;
      for (const c of this.hiChunks) { out.set(c, off); off += c.length; }
      return out;
    }
  }

  /* ---------------- WAV 编码（16kHz mono 16-bit PCM） ---------------- */
  function encodeWav(pcm, sampleRate) {
    sampleRate = sampleRate || 16000;
    const n = pcm.length;
    const buf = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, "RIFF");
    dv.setUint32(4, 36 + n * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    dv.setUint32(16, 16, true);          // PCM fmt chunk size
    dv.setUint16(20, 1, true);           // PCM
    dv.setUint16(22, 1, true);           // mono
    dv.setUint32(24, sampleRate, true);
    dv.setUint32(28, sampleRate * 2, true); // byte rate
    dv.setUint16(32, 2, true);           // block align
    dv.setUint16(34, 16, true);          // bits per sample
    writeStr(36, "data");
    dv.setUint32(40, n * 2, true);
    let off = 44;
    for (let i = 0; i < n; i++, off += 2) {
      let s = Math.max(-1, Math.min(1, pcm[i]));
      dv.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
    return buf;
  }

  /* ---------------- WAV 编码（24-bit PCM，硬件原始采样率，无损） ---------------- */
  function encodeWav24(pcm, sampleRate) {
    const n = pcm.length;
    const buf = new ArrayBuffer(44 + n * 3);
    const dv = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, "RIFF");
    dv.setUint32(4, 36 + n * 3, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    dv.setUint32(16, 16, true);          // PCM fmt chunk size
    dv.setUint16(20, 1, true);           // PCM
    dv.setUint16(22, 1, true);           // mono
    dv.setUint32(24, sampleRate, true);
    dv.setUint32(28, sampleRate * 3, true); // byte rate
    dv.setUint16(32, 3, true);           // block align
    dv.setUint16(34, 24, true);          // bits per sample
    writeStr(36, "data");
    dv.setUint32(40, n * 3, true);
    let off = 44;
    for (let i = 0; i < n; i++, off += 3) {
      const s = Math.max(-1, Math.min(1, pcm[i]));
      const v = s < 0 ? Math.round(s * 0x800000) : Math.round(s * 0x7FFFFF);
      dv.setUint8(off, v & 0xFF);
      dv.setUint8(off + 1, (v >> 8) & 0xFF);
      dv.setUint8(off + 2, (v >> 16) & 0xFF);
    }
    return buf;
  }

  function pcmStats(pcm) {
    let peak = 0, sum = 0;
    for (let i = 0; i < pcm.length; i++) {
      const v = Math.abs(pcm[i]);
      if (v > peak) peak = v;
      sum += pcm[i] * pcm[i];
    }
    return { peak, rms: pcm.length ? Math.sqrt(sum / pcm.length) : 0 };
  }

  let activeRec = null; // "live" | "notes" | null
  let liveRec = null, notesRec = null;
  let liveModel = "zh.tzf", notesModel = "zh.tzf";
  let liveText = "", notesText = "";
  let liveAudioUrl = null;

  function wordsToText(words, joinSpace) {
    return words.map((w, i) => {
      if (w.text === "\n" || w.text === "\n\n") return w.text;
      return (joinSpace && i && !w.join ? " " : "") + w.text;
    }).join("");
  }

  let liveSessionBase = 0, notesSessionBase = 0; // 当前识别 session 之前的文字长度（replace 只替换本 session）
  function handleLiveEvents(ev, reset) {
    if (reset) { liveText = ""; liveSessionBase = 0; }
    let delta = "", replaced = null;
    for (const e of ev) {
      if (e.type === "commit") delta += wordsToText(e.words, false);
      else if (e.type === "replace") replaced = wordsToText(e.words, false); // tinypar 全上下文段落标点
      else if (e.type === "partial") { /* 可选：临时词 */ }
    }
    if (replaced !== null) liveText = liveText.slice(0, liveSessionBase) + replaced;
    else if (delta) liveText += delta;
    if (delta || replaced !== null) {
      const out = $("liveOut");
      if (out.querySelector(".empty")) out.innerHTML = "";
      out.textContent = liveText;
      out.scrollTop = out.scrollHeight;
    }
  }

  function handleNotesEvents(ev, reset) {
    if (reset) { notesText = ""; notesSessionBase = 0; }
    let delta = "", replaced = null;
    for (const e of ev) {
      if (e.type === "commit") delta += wordsToText(e.words, false);
      else if (e.type === "replace") replaced = wordsToText(e.words, false);
    }
    if (replaced !== null) notesText = notesText.slice(0, notesSessionBase) + replaced;
    else if (delta) notesText += delta;
    if (delta || replaced !== null) $("notesInput").value = notesText;
  }

  /* ---------------- 功能一：实时转译 ---------------- */
  const LIVE_EMPTY = "点击「开始录音」开始说话，识别结果会实时出现在这里；同时以原始高保真音质留存录音，可当录音机使用。全程本机离线完成。";
  const IOS = !!NingmengStorage.isIOS;
  let liveChunkCount = 0, liveWarned = false, lidRing = [];
  let liveLang = ""; // 实时转译当前语种（暂停后继续时沿用，保持识别一致）

  // iOS 原生推流入口：HiFiRecorder 每约 0.1 秒推来 16kHz Int16 base64
  window.NM = {
    onAudio(b64) {
      if (activeRec !== "live" && activeRec !== "notes") return;
      const pcm = decode16Base64(b64);
      if (activeRec === "notes") { engine.pushAudio(pcm); return; }
      // paused 时仍允许接收原生 flush 出的尾包，交给引擎缓冲，稍后由 flushStream 一次性冲刷
      if ((liveState !== "recording" && liveState !== "paused") || !liveRec) return;
      liveChunkCount++;
      lidRing.push(pcm);
      if (lidRing.length > 30) lidRing.shift();
      engine.pushAudio(pcm);
      if (liveState === "recording") livePcmAll.push(pcm.slice());
      if (liveChunkCount % 30 === 0 && engine._lid) {
        const n = lidRing.reduce((s, c) => s + c.length, 0);
        const buf = new Float32Array(n);
        let off = 0;
        for (const c of lidRing) { buf.set(c, off); off += c.length; }
        engine.detectLanguage("live", buf);
      }
      checkLiveWarn();
    }
  };

  function checkLiveWarn() {
    const warnMin = IOS ? 20 : 45;
    if (!liveWarned && elapsedMs() >= warnMin * 60 * 1000) {
      liveWarned = true;
      toast(`已录制约 ${warnMin} 分钟，建议停止并保存，避免占用过多空间`);
    }
  }

  /* 原生录音器（iOS）：接口与 WebRTC Recorder 对齐 */
  class NativeRecorder {
    constructor() { this.hasAudio = false; this.duration = 0; this.sampleRate = 48000; this.started = false; }
    async start() {
      const r = await NingmengStorage.recStart();
      if (!r) throw new Error("原生录音启动失败");
      this.sampleRate = r.sampleRate || 48000;
      this.started = true; this.hasAudio = false;
      return r;
    }
    async pause() { await NingmengStorage.recPause(); }
    async resume() { await NingmengStorage.recResume(); }
    async stop() {
      const r = await NingmengStorage.recStop();
      this.hasAudio = !!(r && r.hasAudio);
      this.duration = (r && r.duration) || 0;
      this.sampleRate = (r && r.sampleRate) || this.sampleRate;
      this.started = false;
      return r;
    }
    async discard() { await NingmengStorage.recDiscard(); this.hasAudio = false; this.started = false; }
  }

  let liveState = "idle"; // idle | recording | paused | stopped
  let timerAcc = 0, timerSeg = 0, timerHandle = null;
  const fmtTime = ms => {
    const s = Math.floor(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60);
    return (h ? pad2(h) + ":" : "") + pad2(m % 60) + ":" + pad2(s % 60);
  };
  const elapsedMs = () => timerAcc + (timerSeg ? Date.now() - timerSeg : 0);
  function timerRender() { $("liveTimer").textContent = fmtTime(elapsedMs()); }
  function timerStart() {
    if (timerSeg) return;
    timerSeg = Date.now();
    clearInterval(timerHandle);
    timerHandle = setInterval(timerRender, 250);
    timerRender();
  }
  function timerPause() {
    if (timerSeg) { timerAcc += Date.now() - timerSeg; timerSeg = 0; }
    clearInterval(timerHandle);
    timerRender();
  }
  function timerReset() {
    timerAcc = 0; timerSeg = 0;
    clearInterval(timerHandle);
    $("liveTimer").textContent = "00:00";
  }

  function setLiveUI(state) {
    liveState = state;
    const btn = $("liveRecBtn"), txt = $("liveRecText");
    btn.classList.toggle("recording", state === "recording");
    btn.classList.toggle("paused", state === "paused");
    btn.setAttribute("aria-pressed", state === "recording" ? "true" : "false");
    txt.textContent = state === "recording" ? "暂停" : state === "paused" ? "继续" : "开始录音";
    btn.setAttribute("aria-label", txt.textContent);
    $("liveStopBtn").hidden = !(state === "recording" || state === "paused");
    $("liveWave").hidden = state !== "recording";
    const hasAudio = state === "stopped" && liveRec && liveRec.hasAudio;
    $("livePlayBtn").hidden = !hasAudio;
    $("liveSaveAudioBtn").hidden = !hasAudio;
    $("liveClearBtn").disabled = state === "recording" || state === "paused" || (!liveText && !hasAudio);
    $("liveTimer").hidden = state === "idle";
    $("liveTimer").classList.toggle("paused", state === "paused");
  }

  function feedLiveChunk(pcm, chunks) {
    if (liveState === "recording") livePcmAll.push(pcm.slice());
    engine.pushAudio(pcm);
    if (IOS) return;
    liveChunkCount++;
    if (chunks.length === 30 && engine._lid) engine.detectLanguage("live", liveRec.allPcm());
    checkLiveWarn();
  }

  let livePcmAll = []; // 实时转译累计的 16kHz PCM（用于停止后二遍全上下文校正）
  let liveFinalizing = false;

  async function startNewSession() {
    if (activeRec) { toast("请先停止当前识别"); return; }
    if (liveRec && liveRec.started) { try { await liveRec.discard(); } catch (_) {} }
    $("liveOut").innerHTML = ""; liveText = "";
    $("liveLid").hidden = true;
    liveChunkCount = 0; liveWarned = false; lidRing = [];
    livePcmAll = []; liveFinalizing = false; liveLang = "";
    stopPlayback();
    liveSessionBase = 0;
    await engine.startStream(liveModel, "");
    liveRec = IOS ? new NativeRecorder() : new Recorder(feedLiveChunk);
    await liveRec.start();
    activeRec = "live";
    timerReset(); timerStart();
    setLiveUI("recording");
    $("liveStatus").textContent = "正在实时识别与高保真录音…";
  }

  // 暂停 = 只停止采集新音频（不留空白），并把已录音频的识别结果冲刷完整（文字补齐）
  async function pauseSession() {
    if (!liveRec) return;
    try { await liveRec.pause(); } catch (e) { toast("暂停失败：" + e.message); return; }
    timerPause();
    setLiveUI("paused");
    $("liveStatus").textContent = "已暂停 · 正在补识别…";
    // 等原生 flush 的尾包到达引擎后，冲刷 session_finish 把缓冲文字 commit 出来
    setTimeout(() => { if (liveState === "paused") engine.flushStream(); }, 250);
    setTimeout(() => {
      if (liveState === "paused") $("liveStatus").textContent = "已暂停 · 文字已补全，点击「继续」接着录";
    }, 900);
  }

  // 继续 = 用同一模型/语种/热词新建识别 session，采集新音频并追加到已有文字后
  async function resumeSession() {
    if (!liveRec) return;
    try {
      liveSessionBase = liveText.length;
      await engine.startStream(liveModel, liveLang);
      await liveRec.resume();
    } catch (e) { toast("继续失败：" + e.message); return; }
    timerStart();
    setLiveUI("recording");
    $("liveStatus").textContent = "正在实时识别与高保真录音…";
  }

  async function stopSession() {
    if (!liveRec || liveFinalizing) return;
    liveFinalizing = true;
    try { await liveRec.stop(); } catch (e) { toast("停止录音失败：" + e.message); }
    // 冲刷缓冲文字（暂停时可能已冲刷过，再冲刷一次是安全的空操作）
    engine.stopStream();
    activeRec = null;
    timerPause();
    setLiveUI("stopped");
    const dur = IOS ? (liveRec.duration || elapsedMs() / 1000) : elapsedMs() / 1000;
    $("liveStatus").textContent = `已停止 · 录制 ${fmtTime(dur * 1000)}，可播放、保存或开始新一条`;
    if (!IOS && liveRec.hasAudio && engine._lid) {
      try { engine.detectLanguage("live", liveRec.allPcm()); } catch (_) {}
    }
    // 二遍全上下文高精度校正：整段 16kHz PCM 重跑 beam 4 + 热词，替换流式结果
    if (engine.precision !== "standard" && livePcmAll.length > 16000 * 2) {
      $("liveStatus").textContent = "已停止 · 正在全上下文校正文字…";
      try {
        const total = livePcmAll.reduce((s, c) => s + c.length, 0);
        const all = new Float32Array(total);
        let off = 0; for (const c of livePcmAll) { all.set(c, off); off += c.length; }
        const refined = await engine.refine(liveModel, liveLang, all);
        const txt = (refined || "").trim();
        if (txt) {
          liveText = txt;
          const out = $("liveOut");
          if (out.querySelector(".empty")) out.innerHTML = "";
          out.textContent = liveText;
          out.scrollTop = out.scrollHeight;
        }
      } catch (_) {}
      if (liveState === "stopped") {
        $("liveStatus").textContent = `已停止 · 录制 ${fmtTime(dur * 1000)}，文字已高精度校正，可播放、保存或开始新一条`;
      }
    }
    liveFinalizing = false;
  }

  function clearLiveText() {
    liveText = "";
    $("liveOut").innerHTML = `<span class="empty">${LIVE_EMPTY}</span>`;
    $("liveLid").hidden = true;
    setLiveUI(liveState);
  }

  // 保存录音 → <存储位置>/录音/YYYY-MM-DD/HHMMSS.wav（按开始时间命名，重复即覆盖）
  // iOS：原生 48kHz/24-bit 无损 WAV；其它平台：16kHz/16-bit WAV；文字非空时存同名 .md
  async function saveLiveAudioAndNote() {
    if (!liveRec || !liveRec.hasAudio) { toast("还没有可保存的录音"); return false; }
    if (IOS) {
      const dur = liveRec.duration || elapsedMs() / 1000;
      if (dur < 0.8) { toast("录音太短（不足 1 秒），未保存"); return false; }
      const btn = $("liveSaveAudioBtn");
      btn.disabled = true;
      try {
        const r = await NingmengStorage.recSave();
        const text = ($("liveOut").innerText || "").trim();
        if (text) {
          const mdRel = r.rel.replace(/\.wav$/i, ".md");
          const d = new Date();
          const dateStr = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
          const hms = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
          await NingmengStorage.saveAudioNote(mdRel, `# ${dateStr} ${hms}\n\n${text}`);
          toast(`已保存：${r.rel}（${r.spec}）及同名 .md`);
        } else toast(`已保存：${r.rel}（${r.spec}）`);
        return true;
      } catch (e) { toast("保存录音失败：" + e.message); return false; }
      finally { btn.disabled = false; }
    } else {
      const pcm = liveRec.allPcm();
      const dur = pcm.length / 16000;
      if (!pcm.length || dur < 0.8) { toast("录音太短（不足 1 秒），未保存"); return false; }
      const st = pcmStats(pcm);
      if (st.peak < 0.001 || st.rms < 0.0002) { toast("未检测到有效声音，未保存"); return false; }
      const d = liveRec.startedAt || new Date();
      const dateStr = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      const hhmmss = `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
      const hms = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
      const wavRel = `录音/${dateStr}/${hhmmss}.wav`;
      const mdRel = `录音/${dateStr}/${hhmmss}.md`;
      const text = ($("liveOut").innerText || "").trim();
      const btn = $("liveSaveAudioBtn");
      btn.disabled = true;
      try {
        await NingmengStorage.saveAudio(wavRel, encodeWav(pcm));
        if (text) {
          await NingmengStorage.saveAudioNote(mdRel, `# ${dateStr} ${hms}\n\n${text}`);
          toast(`已保存：${wavRel}（16kHz/16-bit）及同名 .md`);
        } else toast(`已保存：${wavRel}（16kHz/16-bit）`);
        return true;
      } catch (e) { toast("保存录音失败：" + e.message); return false; }
      finally { btn.disabled = false; }
    }
  }

  let playing = false, playTimer = null, webPlayCtx = null, webPlaySrc = null;
  function stopPlayback() {
    if (!playing) return;
    playing = false;
    clearTimeout(playTimer);
    $("livePlayIcon").innerHTML = '<path d="M8 5v14l11-7z"></path>';
    if (IOS) NingmengStorage.recStopPlay().catch(() => {});
    else { try { webPlaySrc && webPlaySrc.stop(); } catch (_) {} try { webPlayCtx && webPlayCtx.close(); } catch (_) {} webPlayCtx = null; }
    $("liveStatus").textContent = "已停止 · 可播放、保存录音或开始新一条";
  }
  async function togglePlayback() {
    if (playing) { stopPlayback(); return; }
    if (!liveRec || !liveRec.hasAudio) { toast("没有可播放的录音"); return; }
    playing = true;
    $("livePlayIcon").innerHTML = '<rect x="6" y="5" width="4" height="14"></rect><rect x="14" y="5" width="4" height="14"></rect>';
    $("liveStatus").textContent = "正在播放原始录音…";
    if (IOS) {
      try {
        const r = await NingmengStorage.recPlay();
        playTimer = setTimeout(() => {
          playing = false;
          $("livePlayIcon").innerHTML = '<path d="M8 5v14l11-7z"></path>';
          $("liveStatus").textContent = "播放结束";
        }, Math.ceil((r.duration || liveRec.duration || 0) * 1000) + 200);
      } catch (e) { stopPlayback(); toast("播放失败：" + e.message); }
    } else {
      const pcm = liveRec.allPcm();
      const AC = window.AudioContext || window.webkitAudioContext;
      webPlayCtx = new AC();
      const buf = webPlayCtx.createBuffer(1, pcm.length, 16000);
      buf.getChannelData(0).set(pcm);
      webPlaySrc = webPlayCtx.createBufferSource();
      webPlaySrc.buffer = buf; webPlaySrc.connect(webPlayCtx.destination);
      webPlaySrc.onended = () => {
        playing = false;
        $("livePlayIcon").innerHTML = '<path d="M8 5v14l11-7z"></path>';
        $("liveStatus").textContent = "播放结束";
      };
      webPlaySrc.start();
    }
  }

  // 主按钮：开始 / 暂停 / 继续
  $("liveRecBtn").onclick = async () => {
    if (liveState === "recording") { await pauseSession(); return; }
    if (liveState === "paused") { await resumeSession(); return; }
    if (liveState === "stopped" && liveRec && (liveRec.hasAudio || liveText)) {
      $("restartText").textContent = "上一条录音尚未保存，开始新录音前如何处理？";
      $("restartMask").hidden = false;
      return;
    }
    try { await startNewSession(); }
    catch (e) { toast("无法开始录音：" + (e.message || e)); setLiveUI("idle"); }
  };
  $("liveStopBtn").onclick = () => stopSession();
  $("liveClearBtn").onclick = () => clearLiveText();
  $("liveSaveAudioBtn").onclick = () => saveLiveAudioAndNote();
  $("livePlayBtn").onclick = () => togglePlayback();

  // 重新录制确认弹层
  $("closeRestart").onclick = () => { $("restartMask").hidden = true; };
  $("restartCancel").onclick = () => { $("restartMask").hidden = true; };
  $("restartSave").onclick = async () => {
    $("restartMask").hidden = true;
    const ok = await saveLiveAudioAndNote();
    if (ok === false && liveRec && liveRec.hasAudio) return;
    try { await startNewSession(); } catch (e) { toast("无法开始录音：" + (e.message || e)); }
  };
  $("restartDiscard").onclick = async () => {
    $("restartMask").hidden = true;
    if (liveRec) { try { await liveRec.discard(); } catch (_) {} }
    try { await startNewSession(); } catch (e) { toast("无法开始录音：" + (e.message || e)); }
  };

  /* ---------------- 功能二：音频转写 ---------------- */
  let filePcm = null, fileBusy = false;
  async function handleAudioFile(file) {
    $("fileInfo").hidden = false;
    $("fileName").textContent = file.name;
    $("fileProgress").style.width = "0%";
    $("fileStatus").textContent = "正在解码音频…";
    $("fileSaveBtn").disabled = true;
    $("fileOut").value = "";
    fileBusy = true;
    try {
      const buf = await file.arrayBuffer();
      filePcm = await decodeTo16kMono(buf);
      $("fileStatus").textContent = "正在切段并识别（纯本地）…";
      await engine.transcribeFile(liveModel, "", filePcm);
    } catch (e) {
      fileBusy = false;
      setFileMode(false);
      $("fileStatus").textContent = "识别失败：" + e.message;
      toast("识别失败：" + e.message);
    }
  }
  // 文件转写使用独立回调，结束后还原为统一事件路由
  const origOnEvent = engine.onEvent;
  const setFileMode = on => { engine.onEvent = on ? (ev => {
    let text = "";
    for (const e of ev) if (e.type === "commit") text += wordsToText(e.words, false) + "\n";
    if (text) { $("fileOut").value += text; $("fileOut").scrollTop = $("fileOut").scrollHeight; }
  }) : origOnEvent; };

  $("fileInput").onchange = e => { if (e.target.files[0]) { e.target.value = ""; setFileMode(true); handleAudioFile(e.target.files[0]); } };
  const dz = $("fileDrop");
  dz.addEventListener("dragover", e => { e.preventDefault(); dz.classList.add("over"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("over"));
  dz.addEventListener("drop", e => {
    e.preventDefault(); dz.classList.remove("over");
    if (e.dataTransfer.files[0]) { setFileMode(true); handleAudioFile(e.dataTransfer.files[0]); }
  });
  // iOS：点上传区走原生 UIDocumentPicker → 原生读取文件落到 App 目录 → 本地服务 URL →
  // fetch 成 File 交给转写流程，完全绕开 WKWebView <input type=file> completionHandler→File
  // 转换不稳定（选完没反应）的问题；同时隐藏透明 input，避免两条路径同时触发。
  async function iosPickAudio() {
    try {
      const r = await NingmengStorage.pickAudio();
      if (!r || r.cancelled) return;
      $("fileInfo").hidden = false;
      $("fileName").textContent = r.name || "音频";
      $("fileProgress").style.width = "0%";
      $("fileStatus").textContent = "正在读取所选文件…";
      if (!r.url) { toast("选取文件失败：" + (r.error || "无法读取")); return; }
      const resp = await fetch(r.url);
      if (!resp.ok) throw new Error("读取所选文件失败 (" + resp.status + ")");
      const buf = await resp.arrayBuffer();
      const f = new File([buf], r.name || "audio");
      setFileMode(true);
      await handleAudioFile(f);
    } catch (e) { toast("选取文件失败：" + e.message); }
  }
  if (NingmengStorage.isIOS) {
    $("fileInput").hidden = true;
    dz.addEventListener("click", e => {
      // 阻止 <label> 默认把点击转发给隐藏 input 造成冒泡二次触发（会弹两次选择器）
      e.preventDefault();
      iosPickAudio();
    });
  }
  $("fileSaveBtn").onclick = async () => {
    const name = cleanName($("fileSaveName").value) || defaultDateName();
    const content = $("fileOut").value.trim();
    if (!content) { toast("没有可保存的文字"); return; }
    try {
      await NingmengStorage.saveFile(name.endsWith(".md") ? name : name + ".md", content);
      toast("已保存 " + name + ".md");
    } catch (e) { toast("保存失败：" + e.message); }
  };

  /* ---------------- 功能三：时间戳记事本 ---------------- */
  // 文档结构：{ title, lines: [ {type:'h2', text} | {type:'entry', text} ] }
  let doc = null;
  function saveNotesDoc() {
    if (!doc) { toast("请先点击 ＋新建 建立文档"); return false; }
    const name = (cleanName($("notesFileName").value) || shortDate()) + ".md";
    doc.title = name;
    const content = `# ${name.replace(/\.md$/, "")}\n\n` + doc.lines.map(l =>
      l.type === "h2" ? `## ${l.text}` : l.text
    ).join("\n");
    return NingmengStorage.saveFile(name, content).then(() => {
      toast("已保存 " + name);
      return true;
    }).catch(e => { toast("保存失败：" + e.message); return false; });
  }
  // 所见即所得渲染：不显示 # / ## 等 Markdown 符号，直接呈现排版效果
  function renderDoc() {
    const pre = $("notesPreview");
    if (!doc) { pre.innerHTML = '<span class="doc-empty">（点击上方 ＋新建 开始）</span>'; $("notesDocName").textContent = "未命名"; return; }
    $("notesDocName").textContent = doc.title;
    $("notesFileName").value = doc.title.replace(/\.md$/, "");
    let html = `<div class="doc-h1">${esc(doc.title.replace(/\.md$/, ""))}</div>`;
    for (const line of doc.lines) {
      if (line.type === "h2") html += `<div class="doc-h2">${esc(line.text)}</div>`;
      else {
        const m = String(line.text).match(/^(\d{2}:\d{2})---(.*)$/);
        html += m
          ? `<div class="doc-entry"><span class="doc-time">${m[1]}</span><span class="doc-text">${esc(m[2])}</span></div>`
          : `<div class="doc-entry"><span class="doc-text">${esc(line.text)}</span></div>`;
      }
    }
    pre.innerHTML = html;
    pre.scrollTop = pre.scrollHeight;
  }
  renderDoc();

  function newDoc() {
    const name = (cleanName($("notesFileName").value) || shortDate()) + ".md";
    doc = { title: name, lines: [] };
    $("notesFileName").value = name.replace(/\.md$/, "");
    renderDoc();
    toast("已新建 " + name);
  }
  // ＋新建：若当前预览已有内容，先询问是否保存
  $("plus1").onclick = () => {
    if (doc && doc.lines.length) {
      $("confirmText").textContent = `当前文档「${doc.title}」已有 ${doc.lines.length} 条内容，是否先保存再新建？`;
      $("confirmMask").hidden = false;
    } else newDoc();
  };
  $("closeConfirm").onclick = () => { $("confirmMask").hidden = true; };
  $("confirmCancelNew").onclick = () => { $("confirmMask").hidden = true; };
  $("confirmDiscardNew").onclick = () => { $("confirmMask").hidden = true; newDoc(); };
  $("confirmSaveNew").onclick = async () => {
    $("confirmMask").hidden = true;
    await saveNotesDoc();
    // 保存后以新的默认时间戳名建立空白文档，避免覆盖刚保存的文件
    const name = defaultDateName() + ".md";
    doc = { title: name, lines: [] };
    $("notesFileName").value = name.replace(/\.md$/, "");
    renderDoc();
    toast("已保存并新建 " + name);
  };
  $("plus2").onclick = () => {
    const text = $("notesInput").value.trim();
    if (!text) { toast("请先在文字框输入或识别内容"); return; }
    if (!doc) { doc = { title: shortDate() + ".md", lines: [] }; }
    doc.lines.push({ type: "h2", text });
    renderDoc();
    toast("已追加二级标题");
  };
  $("plus3").onclick = () => {
    const text = $("notesInput").value.trim().replace(/\n+/g, " ");
    if (!text) { toast("请先在文字框输入或识别内容"); return; }
    if (!doc) { doc = { title: shortDate() + ".md", lines: [] }; }
    // 若最后一行不是二级标题自动补一个空标题提示
    doc.lines.push({ type: "entry", text: `${nowHM()}---${text}` });
    renderDoc();
    toast("已追加时间戳条目");
  };
  $("notesSaveBtn").onclick = () => saveNotesDoc();
  let notesState = "idle"; // idle | recording | paused
  let notesLang = "";
  function setNotesUI(state) {
    notesState = state;
    $("notesRecBtn").classList.toggle("recording", state === "recording");
    $("notesRecBtn").classList.toggle("paused", state === "paused");
    $("notesRecBtn").textContent = state === "recording" ? "暂停" : state === "paused" ? "继续" : "开始识别";
    $("notesStopBtn").hidden = state === "idle";
  }
  async function stopNotes() {
    if (!notesRec) return;
    try { await notesRec.stop(); } catch (_) {}
    engine.stopStream(); activeRec = null;
    setNotesUI("idle");
    $("notesStatus").textContent = "识别已停止";
  }
  $("notesRecBtn").onclick = async () => {
    if (notesState === "recording") {
      // 暂停 = 停采集 + 冲刷已录文字
      try { await notesRec.pause(); } catch (e) { toast("暂停失败：" + e.message); return; }
      setNotesUI("paused");
      $("notesStatus").textContent = "已暂停 · 正在补识别…";
      setTimeout(() => { if (notesState === "paused") engine.flushStream(); }, 250);
      setTimeout(() => {
        if (notesState === "paused") $("notesStatus").textContent = "已暂停 · 文字已补全，点击「继续」接着识别";
      }, 900);
      return;
    }
    if (notesState === "paused") {
      // 继续 = 新建识别 session 追加文字，恢复采集
      try {
        notesSessionBase = notesText.length;
        await engine.startStream(notesModel, notesLang);
        await notesRec.resume();
      } catch (e) { toast("继续失败：" + e.message); return; }
      setNotesUI("recording");
      $("notesStatus").textContent = "正在识别，文字进入下方文字框…";
      return;
    }
    if (activeRec) { toast("请先停止当前识别"); return; }
    try {
      $("notesInput").value = ""; notesText = ""; notesLang = ""; notesSessionBase = 0;
      await engine.startStream(notesModel, "");
      notesRec = IOS ? new NativeRecorder() : new Recorder(chunk => engine.pushAudio(chunk));
      await notesRec.start();
      activeRec = "notes";
      setNotesUI("recording");
      $("notesStatus").textContent = "正在识别，文字进入下方文字框…";
    } catch (e) { toast("无法开始识别：" + (e.message || e)); }
  };
  $("notesStopBtn").onclick = stopNotes;
  $("notesClearBtn").onclick = () => { $("notesInput").value = ""; notesText = ""; $("notesStatus").textContent = ""; };

  /* ---------------- 设置抽屉 ---------------- */
  function renderModelList() {
    const el = $("modelList");
    const chips = [];
    if (engine.loaded && engine.loaded["zh.tzf"]) chips.push('<span class="model-chip">zh.tzf · 内置中文（已就绪）</span>');
    Object.keys(engine.loaded || {}).filter(f => f !== "zh.tzf").forEach(f => chips.push(`<span class="model-chip">${esc(f)}</span>`));
    el.innerHTML = chips.length ? chips.join("")
      : '<span class="model-chip">zh.tzf · 内置中文（随程序附带）</span>';
  }
  function renderModelSelect() {
    const sel = $("modelSelect");
    sel.innerHTML = engine.models.map(m =>
      `<option value="${m.file}">${esc(m.name)} (约 ${m.mb} MB)${m.builtin ? " · 内置" : ""}</option>`
    ).join("");
  }
  /* ---------------- 麦克风输入源：本机 48kHz / 蓝牙耳机 16kHz ---------------- */
  let btMicOn = false;
  let btAvailable = false; // 原生检测到蓝牙耳机已连接

  function renderMicSource() {
    $("micLocalBtn").classList.toggle("active", !btMicOn);
    $("micLocalBtn").setAttribute("aria-pressed", btMicOn ? "false" : "true");
    $("micBtBtn").classList.toggle("active", btMicOn);
    $("micBtBtn").setAttribute("aria-pressed", btMicOn ? "true" : "false");
    $("micSpec").textContent = btMicOn ? "16kHz 耳机" : "48kHz 无损";
    $("btDetectDot").hidden = !btAvailable;
    if ($("btMicBtn")) $("btMicBtn").textContent =
      "蓝牙耳机麦克风：" + (btMicOn ? "开启（16kHz 有损）" : "关闭（本机 48kHz 无损）");
    if (NingmengStorage.isIOS) {
      $("setMic").textContent = btMicOn
        ? "耳机模式 · 蓝牙 HFP 16kHz（受协议限制，有损）"
        : "本机直采 · 48kHz/24-bit 无损（measurement，无降噪/回消，扬声器播放）";
    }
  }

  async function setMicSource(wantBt, silent) {
    if (activeRec === "live" || activeRec === "notes") {
      toast("请先停止当前录音再切换麦克风"); return;
    }
    try {
      if (NingmengStorage.setBluetoothMic) await NingmengStorage.setBluetoothMic(!!wantBt);
      btMicOn = !!wantBt;
      renderMicSource();
      if (!silent) toast(btMicOn
        ? "已切换蓝牙耳机麦克风（HFP 16kHz 有损）"
        : "已切换本机麦克风（48kHz/24-bit 无损）");
    } catch (e) { toast("切换麦克风失败：" + e.message); }
  }

  $("micLocalBtn").onclick = () => setMicSource(false);
  $("micBtBtn").onclick = () => setMicSource(true);
  if ($("btMicBtn")) $("btMicBtn").onclick = () => setMicSource(!btMicOn);

  // 蓝牙耳机自动检测提示弹层
  let btPromptedThisConnect = false;
  function showBtPrompt(name) {
    if (liveState === "recording" || liveState === "paused" || activeRec === "notes") return;
    $("btMaskText").innerHTML = name
      ? `检测到蓝牙耳机「${esc(name)}」，是否切换为耳机模式进行识别与录制？<br><br>耳机模式使用耳机麦克风，受蓝牙协议限制为 16kHz 有损；本机麦克风为 48kHz / 24-bit 无损。戴着耳机但想保留无损音质时，可保持本机麦克风，声音仍从耳机播放。`
      : "检测到蓝牙耳机，是否切换为耳机模式进行识别与录制？<br><br>耳机模式使用耳机麦克风，受蓝牙协议限制为 16kHz 有损；本机麦克风为 48kHz / 24-bit 无损。";
    $("btMask").hidden = false;
  }
  $("closeBtMask").onclick = () => { $("btMask").hidden = true; };
  $("btSwitchYes").onclick = async () => { $("btMask").hidden = true; await setMicSource(true); };
  $("btSwitchNo").onclick = async () => { $("btMask").hidden = true; await setMicSource(false, true); toast("已保持本机麦克风（48kHz 无损），声音仍可从耳机播放"); };

  // 原生路由变化回调（耳机戴上 / 取下时由 SceneDelegate 主动推送）
  window.NM.onRouteChange = info => {
    const connected = !!(info && info.bluetoothConnected);
    btAvailable = connected;
    if (connected && !btPromptedThisConnect) {
      btPromptedThisConnect = true;
      showBtPrompt(info.deviceName);
    } else if (!connected) {
      btPromptedThisConnect = false;
      if (btMicOn) setMicSource(false, true); // 耳机断开自动回退本机麦
    }
    renderMicSource();
  };
  // 识别精度档与热词：持久化到 localStorage，实时作用于引擎
  function loadRecogPrefs() {
    try {
      const p = localStorage.getItem("nm.precision");
      engine.precision = (p === "standard" || p === "high") ? p : "high";
      engine.hotwords = localStorage.getItem("nm.hotwords") || "";
    } catch (_) {}
    $("precStandard").classList.toggle("active", engine.precision === "standard");
    $("precHigh").classList.toggle("active", engine.precision === "high");
    $("hotwordsInput").value = engine.hotwords;
  }
  function setPrecision(p) {
    engine.precision = p;
    try { localStorage.setItem("nm.precision", p); } catch (_) {}
    $("precStandard").classList.toggle("active", p === "standard");
    $("precHigh").classList.toggle("active", p === "high");
    toast(p === "high" ? "已切换为高精度（beam 4 + 二遍校正）" : "已切换为标准（最快）");
  }
  $("precStandard").onclick = () => setPrecision("standard");
  $("precHigh").onclick = () => setPrecision("high");
  $("saveHotwordsBtn").onclick = () => {
    engine.hotwords = $("hotwordsInput").value.trim();
    try { localStorage.setItem("nm.hotwords", engine.hotwords); } catch (_) {}
    toast(engine.hotwords ? "热词已保存，下次开始识别生效" : "热词已清空");
  };
  // 热词批量导入：从 .txt / .md / .text 文本中解析词条，追加并去重
  const HOTWORD_MAX = 1500;      // 上限词数（context 过长会稀释偏置、拖慢识别）
  const HOTWORD_MAX_CHARS = 8000; // 拼接成 context 的文本长度上限
  function parseHotwordText(text) {
    const out = [];
    for (let raw of String(text || "").split(/\r?\n/)) {
      let line = raw.trim();
      if (!line) continue;
      // 纯 Markdown 标题行（# 分组）不作为热词
      if (/^#{1,6}\s/.test(line)) continue;
      // 去掉 URL，避免 https:// 被截成词条
      line = line.replace(/https?:\/\/\S+/g, " ");
      // 去掉加粗/行内代码等强调符号
      line = line.replace(/[*_`~]{1,3}/g, "");
      // 剥离引用 >、列表 -/*/+、数字序号 1. / 1)、任务框 [ ]
      line = line.replace(/^\s*>\s*/, "")
                  .replace(/^\s*[-*+•·]\s*/, "")
                  .replace(/^\s*\d+[.)、]\s*/, "")
                  .replace(/^\s*\[[ xX]\]\s*/, "")
                  .trim();
      if (!line) continue;
      // 兼容「中文词 拼音」「中文词,拼音」「中文词(拼音)」「中文词 [拼音]」输入法词库格式，只取中文词
      const m = line.match(/^([\u4e00-\u9fff·]+)[\s,，;；:(（\[]+[A-Za-z][A-Za-z0-9\]]*$/);
      if (m) line = m[1].trim();
      // 去掉行内独立的 [拼音] / (拼音) 注音
      line = line.replace(/[\[（(][A-Za-z][A-Za-z0-9]*[\]）)]/g, "");
      // 按逗号/分号/顿号/斜杠/空白再拆分（一行多词）
      for (const w of line.split(/[,，、;；\s/|]+/)) {
        const t = w.trim().replace(/^[「『"']+|[」』"']+$/g, "");
        if (t && /[\u4e00-\u9fffA-Za-z0-9·\-]/.test(t)) out.push(t);
      }
    }
    return out;
  }
  function mergeHotwords(newWords) {
    const existing = parseHotwordText($("hotwordsInput").value);
    const seen = new Set();
    const merged = [];
    for (const w of existing.concat(newWords)) {
      if (seen.has(w)) continue;
      seen.add(w);
      merged.push(w);
      if (merged.length >= HOTWORD_MAX) break;
    }
    // 按 context 字符长度截断，避免偏置被稀释
    const final = [];
    let chars = 0;
    for (const w of merged) {
      const len = w.length + 1;
      if (chars + len > HOTWORD_MAX_CHARS && final.length) break;
      final.push(w);
      chars += len;
      if (final.length >= HOTWORD_MAX) break;
    }
    $("hotwordsInput").value = final.join("\n");
    engine.hotwords = final.join("\n");
    try { localStorage.setItem("nm.hotwords", engine.hotwords); } catch (_) {}
    return { added: final.length - existing.length, total: final.length, capped: merged.length > final.length };
  }
  async function importHotwordFiles(files) {
    const texts = [];
    for (const f of files) {
      try {
        let txt = "";
        if (typeof f.text === "function") txt = await f.text();
        else if (f.url) {
          const resp = await fetch(f.url);
          if (!resp.ok) throw new Error("HTTP " + resp.status);
          txt = await resp.text();
        }
        if (txt) texts.push(txt);
      } catch (e) { toast("读取 " + (f.name || "文件") + " 失败：" + e.message); }
    }
    if (!texts.length) { toast("没有可导入的文本内容"); return; }
    const words = parseHotwordText(texts.join("\n"));
    if (!words.length) { toast("文件中未解析到热词（支持 .txt/.md 纯文本）"); return; }
    const r = mergeHotwords(words);
    let msg = `已导入 ${words.length} 个词条，新增 ${r.added} 个，共 ${r.total} 个`;
    if (r.capped) msg += `（已达上限 ${HOTWORD_MAX} 词 / ${HOTWORD_MAX_CHARS} 字）`;
    toast(msg + "，下次开始识别生效");
  }
  $("importHotwordsBtn").onclick = () => {
    if (IOS) {
      // iOS 走原生多选桥，绕开 WKWebView <input type=file> 不稳定问题
      NingmengStorage.pickFiles().then(async r => {
        if (!r || r.cancelled) return;
        const files = r.files || [];
        if (!files.length) { toast("未选取到文件"); return; }
        await importHotwordFiles(files);
      }).catch(e => toast("选取文件失败：" + (e.message || e)));
    } else {
      $("importHotwordsInput").click();
    }
  };
  $("importHotwordsInput").onchange = async e => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length) await importHotwordFiles(files);
  };
  loadRecogPrefs();

  $("settingsBtn").onclick = () => { $("settingsMask").hidden = false; renderModelList(); };
  $("closeSettings").onclick = () => { $("settingsMask").hidden = true; };
  $("settingsMask").onclick = e => { if (e.target === $("settingsMask")) $("settingsMask").hidden = true; };
  $("licenseBtn").onclick = async () => {
    $("licenseMask").hidden = false;
    if ($("licenseText").dataset.loaded) return;
    try {
      const r = await fetch("LICENSE.txt");
      $("licenseText").textContent = await r.text();
      $("licenseText").dataset.loaded = "1";
    } catch (e) {
      $("licenseText").textContent = "Apache License 2.0 — 详见 https://www.apache.org/licenses/LICENSE-2.0";
    }
  };
  $("closeLicense").onclick = () => { $("licenseMask").hidden = true; };
  $("licenseMask").onclick = e => { if (e.target === $("licenseMask")) $("licenseMask").hidden = true; };

  $("downloadModelBtn").onclick = async () => {
    const file = $("modelSelect").value;
    try {
      await engine.ensureModel(file, p => {
        $("dlBar").hidden = false;
        $("dlText").textContent = "下载模型 " + file + " " + (p * 100).toFixed(0) + "%";
        $("dlProgress").style.width = (p * 100).toFixed(0) + "%";
      });
      $("dlBar").hidden = true;
      renderModelList();
      toast("模型已就绪：" + file);
    } catch (e) { toast("下载失败：" + e.message); }
  };
  $("importModelBtn").onclick = () => $("importModelInput").click();
  $("importModelInput").onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      if (NingmengStorage.current.importModel) {
        const buf = await f.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        await NingmengStorage.current.importModel(f.name, btoa(bin));
        toast("模型已导入：" + f.name + "（重启应用后生效）");
      } else {
        // 飞牛版：通过后端上传（raw 二进制 + 文件名参数）
        const buf = await f.arrayBuffer();
        const r = await fetch("api/models?name=" + encodeURIComponent(f.name), { method: "POST", body: buf });
        if (!r.ok) throw new Error(await r.text());
        toast("模型已导入：" + f.name + "（刷新页面后生效）");
      }
    } catch (err) { toast("导入失败：" + err.message); }
  };

  /* ---------------- 拖放文件到实时面板 ---------------- */
  const livePanel = $("panel-live");
  livePanel.addEventListener("dragover", e => e.preventDefault());
  livePanel.addEventListener("drop", async e => {
    e.preventDefault();
    const f = e.dataTransfer.files[0]; if (!f) return;
    document.querySelector('[data-tab="file"]').click();
    setFileMode(true); handleAudioFile(f);
  });

  /* ---------------- 存储目录更改（飞牛版） ---------------- */
  let dirInfo = null;
  $("changeDirBtn").onclick = async () => {
    try {
      dirInfo = await NingmengStorage.current.listDirs();
      const dirs = dirInfo.dirs || [];
      const sel = $("dirSelect");
      const list = dirs.length ? dirs : [dirInfo.baseDir];
      sel.innerHTML = list.map(d => `<option value="${esc(d)}"${d === dirInfo.baseDir ? " selected" : ""}>${esc(d)}</option>`).join("");
      sel.hidden = false;
      $("customDirBtn").hidden = false;
      $("applyDirBtn").hidden = false;
      $("changeDirBtn").hidden = true;
    } catch (e) { toast("无法读取目录列表：" + e.message); }
  };
  $("customDirBtn").onclick = () => {
    const custom = window.prompt("输入自定义绝对路径（例如 /vol1/柠檬转译）：", $("dirSelect").value);
    if (custom && custom.trim().startsWith("/")) {
      const sel = $("dirSelect");
      const opt = document.createElement("option");
      opt.value = custom.trim(); opt.textContent = custom.trim() + "（自定义）";
      sel.appendChild(opt); sel.value = opt.value;
    }
  };
  $("applyDirBtn").onclick = async () => {
    const d = $("dirSelect").value;
    try {
      const r = await NingmengStorage.current.setBaseDir(d);
      $("setDir").textContent = r.baseDir || d;
      toast("存储位置已改为 " + (r.baseDir || d));
      $("dirSelect").hidden = true; $("customDirBtn").hidden = true; $("applyDirBtn").hidden = true; $("changeDirBtn").hidden = false;
    } catch (e) { toast("更改失败：" + e.message); }
  };

  /* ---------------- 启动 ---------------- */
  async function boot() {
    try {
      const info = await NingmengStorage.detect();
      $("setDir").textContent = info.baseDir || "—";
      if (NingmengStorage.current.listDirs) $("changeDirBtn").hidden = false;
    } catch (_) {}
    renderModelSelect();
    const mic = micDiag();
    if (NingmengStorage.isIOS) {
      $("micBar").hidden = false;
      $("btMicItem").hidden = false;
      try {
        const rt = NingmengStorage.current.audioRoute && await NingmengStorage.current.audioRoute();
        if (rt) {
          btAvailable = !!rt.bluetoothConnected;
          if (typeof rt.bluetoothMic === "boolean") btMicOn = rt.bluetoothMic;
          if (rt.bluetoothConnected && !btPromptedThisConnect) {
            btPromptedThisConnect = true;
            setTimeout(() => showBtPrompt(rt.deviceName), 600);
          }
        }
      } catch (_) {}
      renderMicSource();
    } else {
      $("setMic").textContent = mic.short;
    }
    if (mic.code !== "ok") {
      const el = $("micNotice");
      el.innerHTML = "<b>实时录音不可用</b>\n";
      el.appendChild(document.createTextNode(mic.detail));
      el.hidden = false;
    }
    try {
      await engine.init();
      // 中文包已内置，启动时静默预载（不弹下载条/toast），仅在状态行轻量显示加载百分比
      await engine.ensureModel("zh.tzf", p => {
        const s = `加载内置中文模型 ${(p * 100).toFixed(0)}%`;
        $("liveStatus").textContent = s; $("setEngine").textContent = s;
      }, true);
      $("liveStatus").textContent = `引擎就绪 · ${engine.threads} 线程 · 纯本地离线`;
      $("setEngine").textContent = `引擎就绪 · ${engine.threads} 线程 · 纯本地离线`;
      renderModelList();
      $("liveRecBtn").disabled = false;
      $("notesRecBtn").disabled = false;
      setLiveUI("idle");
    } catch (e) {
      $("liveStatus").textContent = "引擎初始化失败：" + e.message;
      toast("引擎初始化失败：" + e.message);
    }
  }
  boot();
})();

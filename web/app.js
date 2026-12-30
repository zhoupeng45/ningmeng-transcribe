/* 柠萌转译 — 主业务逻辑 */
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
        "③ 手机端安装 iOS 侧载版「柠萌转译」，App 内录音不受此限制；\n" +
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

  /* ---------------- 录音器（16kHz mono Float32） ---------------- */
  class Recorder {
    constructor(onChunk) { this.onChunk = onChunk; this.chunks = []; this.recording = false; }
    async start() {
      const d = micDiag();
      if (d.code !== "ok") throw new Error(d.short);
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch (e) {
        if (e.name === "NotAllowedError" || e.name === "PermissionDeniedError")
          throw new Error("麦克风权限被拒绝，请在浏览器/系统设置中允许后重试");
        if (e.name === "NotFoundError" || e.name === "DevicesNotFoundError")
          throw new Error("未检测到麦克风设备，请连接麦克风后重试");
        throw e;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.proc = this.ctx.createScriptProcessor(4096, 1, 1);
      // 按设备真实采样率线性插值重采样到 16kHz mono
      this.ratio = this.ctx.sampleRate / 16000;
      this._inBuf = []; this._inCount = 0; this._consumed = 0; this._outPos = 0;
      this._buf = [];
      this.proc.onaudioprocess = e => {
        if (!this.recording) return;
        const input = e.inputBuffer.getChannelData(0);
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
          this.chunks.push(chunk);
          this.onChunk(chunk, this.chunks);
        }
      };
      src.connect(this.proc);
      this.proc.connect(this.ctx.destination);
      this.recording = true;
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

  function handleLiveEvents(ev, reset) {
    if (reset) { liveText = ""; }
    let delta = "";
    for (const e of ev) {
      if (e.type === "commit") delta += wordsToText(e.words, false);
      else if (e.type === "partial") { /* 可选：临时词 */ }
    }
    if (delta) {
      liveText += delta;
      const out = $("liveOut");
      if (out.querySelector(".empty")) out.innerHTML = "";
      out.textContent = liveText;
      out.scrollTop = out.scrollHeight;
    }
  }

  function handleNotesEvents(ev, reset) {
    if (reset) notesText = "";
    let delta = "";
    for (const e of ev) {
      if (e.type === "commit") delta += wordsToText(e.words, false);
    }
    if (delta) {
      notesText += delta;
      $("notesInput").value = notesText;
    }
  }

  /* ---------------- 功能一：实时转译 ---------------- */
  $("liveRecBtn").onclick = async () => {
    if (activeRec === "live") {
      liveRec.stop(); engine.stopStream(); activeRec = null;
      $("liveRecBtn").textContent = "● 开始录音"; $("liveRecBtn").classList.remove("recording");
      $("liveSaveAudioBtn").hidden = false;
      $("livePlayBtn").hidden = false;
      const pcm = liveRec.allPcm();
      if (pcm.length > 16000 && engine._lid) engine.detectLanguage("live", pcm);
      return;
    }
    try {
      if (activeRec) toast("请先停止当前识别");
      $("liveOut").innerHTML = ""; liveText = "";
      $("liveLid").hidden = true;
      await engine.startStream(liveModel, "");
      liveRec = new Recorder((chunk, chunks) => {
        engine.pushAudio(chunk);
        // 每约 3 秒做一次语种识别
        if (chunks.length === 6) engine.detectLanguage("live", liveRec.allPcm());
      });
      await liveRec.start();
      activeRec = "live";
      $("liveRecBtn").textContent = "■ 停止录音"; $("liveRecBtn").classList.add("recording");
      $("liveStatus").textContent = "正在实时识别…";
    } catch (e) { toast("无法开始录音：" + e.message); }
  };

  $("liveClearBtn").onclick = () => {
    liveText = ""; $("liveOut").innerHTML = '<span class="empty">点击「开始录音」，或把音频文件拖到此处。识别全程在本机离线完成。</span>';
    $("liveLid").hidden = true;
  };

  $("liveSaveAudioBtn").onclick = () => {
    if (!liveRec || !liveRec.chunks.length) return;
    const pcm = liveRec.allPcm();
    const blob = new Blob([pcm.buffer], { type: "audio/f32" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = defaultDateName() + ".f32";
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  $("livePlayBtn").onclick = () => {
    if (!liveRec || !liveRec.chunks.length) return;
    const pcm = liveRec.allPcm();
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    const buf = ctx.createBuffer(1, pcm.length, 16000);
    buf.getChannelData(0).set(pcm);
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.start();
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

  $("fileInput").onchange = e => { if (e.target.files[0]) { setFileMode(true); handleAudioFile(e.target.files[0]); } };
  const dz = $("fileDrop");
  dz.addEventListener("dragover", e => { e.preventDefault(); dz.classList.add("over"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("over"));
  dz.addEventListener("drop", e => {
    e.preventDefault(); dz.classList.remove("over");
    if (e.dataTransfer.files[0]) { setFileMode(true); handleAudioFile(e.dataTransfer.files[0]); }
  });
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
  $("notesRecBtn").onclick = async () => {
    if (activeRec === "notes") {
      notesRec.stop(); engine.stopStream(); activeRec = null;
      $("notesRecBtn").textContent = "● 开始识别"; $("notesRecBtn").classList.remove("recording");
      return;
    }
    try {
      $("notesInput").value = ""; notesText = "";
      await engine.startStream(notesModel, "");
      notesRec = new Recorder(chunk => engine.pushAudio(chunk));
      await notesRec.start();
      activeRec = "notes";
      $("notesRecBtn").textContent = "■ 停止识别"; $("notesRecBtn").classList.add("recording");
      $("notesStatus").textContent = "正在识别，文字进入下方文字框…";
    } catch (e) { toast("无法开始识别：" + e.message); }
  };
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
    const custom = window.prompt("输入自定义绝对路径（例如 /vol1/柠萌转译）：", $("dirSelect").value);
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
    $("setMic").textContent = mic.short;
    if (mic.code !== "ok") {
      const el = $("micNotice");
      el.innerHTML = "<b>实时录音不可用</b>\n";
      el.appendChild(document.createTextNode(mic.detail));
      el.hidden = false;
    }
    try {
      await engine.init();
      // 中文包已内置，启动时静默自动加载，避免首次录音时才弹"正在下载模型"提示
      await engine.ensureModel("zh.tzf", null, true);
      renderModelList();
      $("liveRecBtn").disabled = false;
      $("notesRecBtn").disabled = false;
    } catch (e) {
      $("liveStatus").textContent = "引擎初始化失败：" + e.message;
      toast("引擎初始化失败：" + e.message);
    }
  }
  boot();
})();

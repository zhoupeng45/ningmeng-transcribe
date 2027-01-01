/*
 * TinyASREngine — 主线程封装
 * 基于 dkaraush/tinyasr 官方 WebAssembly 引擎 (Apache-2.0)
 * 负责：worker 组装、wasm 变体选择、模型下载/解压/缓存、实时识别、文件转写、语种识别
 */
(function (global) {
  "use strict";

  // langs 为 tinyasr 引擎接受的精确语种码（与官方 web/index.html 保持一致）
  const MODELS = [
    { file: "zh.tzf", name: "中文（简体/繁体）", langs: ["zh-Hans", "zh-Hant"], mb: 35.5, builtin: true },
    { file: "yue.tzf", name: "粤语", langs: ["yue"], mb: 37.9 },
    { file: "en-ru-uk.tzf", name: "英语 / 俄语 / 乌克兰语", langs: ["en", "ru", "uk"], mb: 33.4 },
    { file: "en-es-it-pt.tzf", name: "英语 / 西班牙语 / 意大利语 / 葡萄牙语", langs: ["es", "it", "pt"], mb: 32.2 },
    { file: "ja.tzf", name: "日语", langs: ["ja", "ja-Hira", "ja-Kana"], mb: 37.0 },
    { file: "ko.tzf", name: "韩语", langs: ["ko"], mb: 36.0 },
    { file: "fr-de.tzf", name: "法语 / 德语", langs: ["fr", "de"], mb: 32.3 },
    { file: "ar.tzf", name: "阿拉伯语（含方言）", langs: ["ar", "ar-EG", "ar-Levantine", "ar-Gulf", "ar-IQ", "ar-MA", "ar-DZ", "ar-TN", "ar-LY", "ar-SD", "ar-YE", "ar-MR"], mb: 31.3 },
    { file: "hi-mr-ur.tzf", name: "印地语 / 马拉地语 / 乌尔都语", langs: ["hi", "hi-Deva", "mr", "mr-Deva", "ur"], mb: 31.8 },
    { file: "id-ms.tzf", name: "印尼语 / 马来语", langs: ["id", "ms"], mb: 31.3 },
    { file: "tr-az.tzf", name: "土耳其语 / 阿塞拜疆语", langs: ["tr", "az"], mb: 31.3 },
    { file: "vi.tzf", name: "越南语", langs: ["vi"], mb: 35.1 },
    { file: "th-lo.tzf", name: "泰语 / 老挝语", langs: ["th", "lo"], mb: 35.1 },
    { file: "pl-cs-sk.tzf", name: "波兰语 / 捷克语 / 斯洛伐克语", langs: ["pl", "cs", "sk"], mb: 31.8 },
    { file: "nl-sv-no-da-is-af.tzf", name: "荷兰 / 瑞典 / 挪威 / 丹麦 / 冰岛 / 南非语", langs: ["nl", "sv", "no-Bokmål", "no-Nynorsk", "da", "is", "af"], mb: 36.5 },
    { file: "ro-sq.tzf", name: "罗马尼亚语 / 阿尔巴尼亚语", langs: ["ro", "sq"], mb: 35.1 },
    { file: "el.tzf", name: "希腊语", langs: ["el"], mb: 34.2 },
    { file: "he.tzf", name: "希伯来语", langs: ["he"], mb: 36.1 },
    { file: "fa.tzf", name: "波斯语", langs: ["fa"], mb: 35.8 },
    { file: "uz.tzf", name: "乌兹别克语", langs: ["uz-Latn", "uz-Latin-Russian", "uz-Cyrl"], mb: 34.2 },
    { file: "kk-ky.tzf", name: "哈萨克语 / 吉尔吉斯语", langs: ["kk", "ky"], mb: 36.0 },
    { file: "bg-sr-hr-bs-sl-mk.tzf", name: "保加利亚 / 塞尔维亚 / 克罗地亚 / 波斯尼亚 / 斯洛文尼亚 / 马其顿语", langs: ["bg", "sr", "sr_latn", "hr", "bs", "sl", "mk"], mb: 35.8 },
    { file: "hu-fi-et.tzf", name: "匈牙利 / 芬兰 / 爱沙尼亚语", langs: ["hu", "fi", "et"], mb: 36.2 },
    { file: "ta-te-kn-ml.tzf", name: "泰米尔 / 泰卢固 / 卡纳达 / 马拉雅拉姆语", langs: ["ta", "te", "kn", "ml"], mb: 37.0 },
    { file: "gu-bn-pa-si-or-as.tzf", name: "古吉拉特 / 孟加拉 / 旁遮普 / 僧伽罗 / 奥里亚 / 阿萨姆语", langs: ["gu", "bn", "pa", "si", "or", "as"], mb: 36.5 },
    { file: "en-km.tzf", name: "英语 / 高棉语", langs: ["km"], mb: 30.1 },
    { file: "ka-hy.tzf", name: "格鲁吉亚语 / 亚美尼亚语", langs: ["ka", "hy"], mb: 35.1 },
    { file: "tt-ba.tzf", name: "鞑靼语 / 巴什基尔语", langs: ["tt", "ba"], mb: 36.0 },
    { file: "am.tzf", name: "阿姆哈拉语", langs: ["am"], mb: 35.0 },
    { file: "my.tzf", name: "缅甸语", langs: ["my"], mb: 34.2 },
    { file: "mn.tzf", name: "蒙古语", langs: ["mn"], mb: 35.0 },
    { file: "tg.tzf", name: "塔吉克语", langs: ["tg"], mb: 35.0 },
    { file: "tk.tzf", name: "土库曼语", langs: ["tk"], mb: 35.0 },
    { file: "be.tzf", name: "白俄罗斯语", langs: ["be"], mb: 35.1 },
    { file: "bn.tzf", name: "孟加拉语", langs: ["bn"], mb: 34.2 },
    { file: "lt-lv.tzf", name: "立陶宛语 / 拉脱维亚语", langs: ["lt", "lv"], mb: 35.1 },
    { file: "ku.tzf", name: "库尔德语", langs: ["ku-Kurmanji", "ku-Sorani"], mb: 35.1 }
  ];

  // 语言代码 -> 可用的模型（用于自动检测后选出正确模型）
  const LANG_TO_MODEL = {};
  const LANG_BASE = l => (l || "").split("-")[0].toLowerCase();
  MODELS.forEach(m => m.langs.forEach(l => {
    LANG_TO_MODEL[l] = m.file;
    if (!LANG_TO_MODEL[LANG_BASE(l)]) LANG_TO_MODEL[LANG_BASE(l)] = m.file;
  }));
  const CODES = { nn: "no-Nynorsk", kmr: "ku-Kurmanji", ckb: "ku-Sorani" };

  const BASE = "models/";
  const WASM_BASE = "wasm/";

  async function fetchModelFile(name) {
    const r = await fetch(name + ".gz");
    if (r.ok) return r;
    const plain = await fetch(name);
    if (!plain.ok) throw new Error(`${name}: ${plain.status} ${plain.statusText}`);
    return plain;
  }

  async function gunzip(buf) {
    const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
    if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
    return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }

  class TinyASREngine {
    constructor(opts) {
      opts = opts || {};
      this.onStatus = opts.onStatus || (() => {});
      this.onDownload = opts.onDownload || (() => {});
      this.onEvent = opts.onEvent || (() => {});
      this.onProgress = opts.onProgress || (() => {});
      this.onError = opts.onError || (() => {});
      this.onLid = opts.onLid || (() => {});
      this.models = MODELS;
      this.loaded = {};
      this.loading = {};
      this.ready = false;
      this.threads = 1;
      this.lidLangs = null;
      this._srcCache = null;
      this._worker = null;
      this._lid = null;
      // 识别精度与热词（由前端设置页写入，持久化在 localStorage）
      this.precision = "high"; // "standard" (beam 1) | "high" (beam 4)
      this.hotwords = "";
      this._refineWait = null;
    }

    // 全上下文 pass 的 beam：高精度 4，标准 1（流式实时文本始终贪心，不受影响）
    get beam() { return this.precision === "standard" ? 1 : 4; }

    // 把热词表组装为 tinyASR 的 context 偏置对象（title 字段优先级最高）
    get context() {
      const words = (this.hotwords || "").split(/[\n,，、;；\s]+/).map(s => s.trim()).filter(Boolean);
      const title = words.slice(0, 200).join(" ");
      return title ? { title, score: 1.5 } : null;
    }

    async _loadSources() {
      if (this._srcCache) return this._srcCache;
      const files = ["threads.js", "worker.js", "helper.js", "lid.js"];
      const parts = await Promise.all(files.map(f => fetch("engine/" + f).then(r => {
        if (!r.ok) throw new Error("无法加载引擎脚本 engine/" + f);
        return r.text();
      })));
      this._srcCache = { threads: parts[0], worker: parts[1], helper: parts[2], lid: parts[3] };
      return this._srcCache;
    }

    _engineWorker(body) {
      const src = this._srcCache.threads + "\n" + body;
      const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
      const w = new Worker(url);
      w._blobUrl = url;
      return w;
    }

    async _getWasm(name) {
      const r = await fetch(WASM_BASE + name);
      if (!r.ok) throw new Error("无法加载 wasm: " + name);
      return r.arrayBuffer();
    }

    async _pickWasm(baseName) {
      try {
        const b = await this._getWasm(baseName + "-relaxed.wasm");
        if (WebAssembly.validate(b)) return b;
      } catch (_) {}
      return this._getWasm(baseName + ".wasm");
    }

    async init() {
      if (this.ready) return;
      const threads = self.crossOriginIsolated && typeof SharedArrayBuffer === "function"
        ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
      this.threads = threads;
      this.onStatus("正在初始化离线引擎 · " + threads + " 线程…");
      const src = await this._loadSources();

      const [wasm, vad, para, lidModel, lidWasm, mt] = await Promise.all([
        this._pickWasm("tinyasr"),
        fetchModelFile(BASE + "silero_vad.onnx").then(r => r.arrayBuffer()).then(gunzip),
        fetchModelFile(BASE + "tinypar.tpar").then(r => r.arrayBuffer()).then(gunzip).catch(() => null),
        fetchModelFile(BASE + "tinylid.bin").then(r => r.arrayBuffer()).then(gunzip),
        this._pickWasm("tinyasr"),
        threads > 1 ? this._pickWasm("tinyasr-mt").catch(() => null) : null
      ]);

      // 主 Worker 与语种识别 Worker 各自需要一份 mt，postMessage 的 transfer 列表
      // 会 detach ArrayBuffer，因此必须在转移之前先复制，否则第二个 Worker 会报错。
      const lidMt = mt ? mt.slice(0) : null;

      this._worker = this._engineWorker(src.worker);
      this._worker.onmessage = ev => this._onWorkerMessage(ev.data);
      this._worker.onerror = e => this.onError("识别引擎错误: " + (e.message || e));
      this._worker.postMessage({
        type: "init", wasm, mt, threads, helper: src.helper, vad, para
      }, [wasm, vad].concat(para ? [para] : []).concat(mt ? [mt] : []));

      this._lid = this._engineWorker(src.lid);
      this._lid.onmessage = ev => this._onLidMessage(ev.data);
      this._lid.onerror = e => console.warn("语种识别错误", e);
      this._lid.postMessage({
        type: "init", wasm: lidWasm, mt: lidMt, threads, helper: src.helper, model: lidModel
      }, [lidWasm, lidModel].concat(lidMt ? [lidMt] : []));

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("引擎初始化超时")), 30000);
        const check = () => {
          if (this._workerReady && this._lidReady) { clearTimeout(timer); resolve(); }
          else setTimeout(check, 40);
        };
        check();
      });
      this.ready = true;
      this.onStatus("引擎就绪 · " + this.threads + " 线程 · 纯本地离线");
    }

    _onWorkerMessage(m) {
      if (m.type === "ready") { this._workerReady = true; }
      else if (m.type === "loaded") {
        this.loaded[m.file] = true;
        if (this._pendingLoad && this._pendingLoad[m.file]) {
          this._pendingLoad[m.file]();
          delete this._pendingLoad[m.file];
        }
      } else if (m.type === "events") { this.onEvent(m.ev, m.reset); }
      else if (m.type === "progress") { this.onProgress(m.done, m.lang); }
      else if (m.type === "error") { this.onError(m.text); }
      else if (m.type === "filedone") { this.onStatus("转写完成 · " + m.rtf.toFixed(1) + "× 实时"); }
      else if (m.type === "stopped") { this.onStatus("已停止"); }
      else if (m.type === "flushed") { /* 暂停冲刷完成，前端据此更新状态 */ }
      else if (m.type === "refined") {
        if (this._refineWait && this._refineWait.id === m.id) {
          const done = this._refineWait.resolve; this._refineWait = null;
          done(m.text);
        }
      }
    }

    _onLidMessage(m) {
      if (m.type === "ready") { this.lidLangs = m.langs; this._lidReady = true; }
      else if (m.type === "probs") { this.onLid(m.id, m.probs, this.lidLangs); }
    }

    // 下载并加载某个模型（含 gzip 解压与缓存）
    // silent=true 时静默加载（用于启动时预载内置中文包，不弹下载提示）
    ensureModel(file, onProgress, silent) {
      if (this.loaded[file]) return Promise.resolve();
      if (this.loading[file]) return this.loading[file];
      const meta = this.models.find(m => m.file === file) || { file, name: file, mb: 35 };
      if (!silent) this.onDownload({ done: false, file, name: meta.name, mb: meta.mb, builtin: !!meta.builtin });
      const p = (async () => {
        try {
          const resp = await fetchModelFile(BASE + file);
          const buf = await this._readWithProgress(resp, onProgress || (() => {}));
          const plain = await gunzip(buf);
          // 等待 worker 真正 load 完成（loaded 消息）
          const done = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("模型加载超时: " + file)), 60000);
            this._pendingLoad = this._pendingLoad || {};
            this._pendingLoad[file] = () => { clearTimeout(timer); resolve(); };
          });
          this._worker.postMessage({ type: "model", file, buf: plain }, [plain]);
          await done;
          if (!silent) this.onDownload({ done: true, file });
        } catch (e) {
          this.onDownload({ done: true, error: e.message });
          this.onError("模型加载失败: " + e.message);
          throw e;
        } finally {
          delete this.loading[file];
        }
      })();
      this.loading[file] = p;
      return p;
    }

    async _readWithProgress(resp, onProgress) {
      const total = Number(resp.headers.get("content-length")) || 0;
      if (!resp.body || !total) return resp.arrayBuffer();
      const reader = resp.body.getReader();
      const chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        onProgress(got / total);
      }
      const out = new Uint8Array(got);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.length; }
      return out.buffer;
    }

    // 语种识别（返回概率数组与语言名列表）
    detectLanguage(id, pcm) {
      if (!this._lid || !this.lidLangs) return;
      this._lid.postMessage({ type: "predict", id, x: pcm }, [pcm.buffer]);
    }

    // 把 tinylid 语种码或空值解析为该模型接受的精确语种码
    // （tinyasr 要求每次识别明确指定且仅指定一个语种，否则报错）
    resolveLang(file, lang) {
      const M = this.models.find(m => m.file === file);
      if (!M) return lang || "zh-Hans";
      lang = CODES[lang] || lang;
      if (lang && M.langs.includes(lang)) return lang;
      const variants = M.langs.filter(t => LANG_BASE(t) === LANG_BASE(lang));
      if (variants.length) {
        let picked = null;
        try { picked = localStorage.getItem("tinyasr.variant." + LANG_BASE(lang)); } catch (_) {}
        return variants.includes(picked) ? picked : variants[0];
      }
      return M.langs[0] || "zh-Hans";
    }

    // 根据语言代码找到包含它的模型
    modelForLang(lang) {
      return LANG_TO_MODEL[lang] || LANG_TO_MODEL[LANG_BASE(lang)] || "zh.tzf";
    }

    // 实时识别：开始
    async startStream(file, lang) {
      await this.ensureModel(file);
      this._worker.postMessage({ type: "start", file, lang: this.resolveLang(file, lang), beam: this.beam, context: this.context });
    }

    // 实时识别：喂入 16kHz mono Float32 音频块
    pushAudio(pcm) {
      this._worker.postMessage({ type: "audio", x: pcm }, [pcm.buffer]);
    }

    // 实时识别：语言切换后重放已录制的块
    replay(file, lang, chunks, finish) {
      const bufs = chunks.map(c => c.buffer);
      this._worker.postMessage({ type: "replay", file, lang: this.resolveLang(file, lang), chunks, finish, beam: this.beam, context: this.context }, bufs);
    }

    // 暂停冲刷：触发 session_finish 提交缓冲文字，但不发 stopped 状态
    flushStream() {
      this._worker.postMessage({ type: "flush" });
    }

    // 实时识别：结束（触发 session_finish，把缓冲里未提交的文字冲刷出来，保留 replace 段落事件）
    stopStream() {
      this._worker.postMessage({ type: "stop" });
    }

    // 文件转写：整段 16kHz mono Float32
    async transcribeFile(file, lang, pcm) {
      await this.ensureModel(file);
      this._worker.postMessage({ type: "file", file, lang: this.resolveLang(file, lang), x: pcm, beam: this.beam, context: this.context }, [pcm.buffer]);
    }

    // 二遍全上下文高精度校正：对整段 16kHz PCM 重跑，Promise 返回更准的纯文本
    refine(file, lang, pcm) {
      return new Promise((resolve, reject) => {
        if (!this._worker) { reject(new Error("引擎未就绪")); return; }
        const id = ++this._refineSeq || (this._refineSeq = 1);
        this._refineWait = { id, resolve };
        const copy = pcm.slice(); // 防止调用方 buffer 被 transfer detach
        this._worker.postMessage({ type: "refine", file, lang: this.resolveLang(file, lang),
          beam: this.precision === "standard" ? 1 : 4, context: this.context, x: copy, id }, [copy.buffer]);
      });
    }
  }

  // 将任意音频/视频文件解码为 16kHz mono Float32Array
  async function decodeTo16kMono(arrayBuffer) {
    const AC = global.AudioContext || global.webkitAudioContext;
    const ctx = new AC();
    try {
      const audio = await ctx.decodeAudioData(arrayBuffer.slice(0));
      const rate = 16000;
      const len = Math.max(1, Math.round(audio.duration * rate));
      const out = new Float32Array(len);
      const chs = [];
      for (let c = 0; c < audio.numberOfChannels; c++) chs.push(audio.getChannelData(c));
      const ratio = audio.sampleRate / rate;
      // 线性插值重采样 + 多声道取平均
      for (let i = 0; i < len; i++) {
        const src = i * ratio;
        const i0 = Math.floor(src);
        const frac = src - i0;
        let s = 0;
        for (let c = 0; c < chs.length; c++) {
          const d = chs[c];
          const a = d[Math.min(i0, d.length - 1)] || 0;
          const b = d[Math.min(i0 + 1, d.length - 1)] || 0;
          s += a + (b - a) * frac;
        }
        out[i] = s / chs.length;
      }
      return out;
    } finally {
      await ctx.close();
    }
  }

  global.TinyASREngine = TinyASREngine;
  global.TinyASRModels = MODELS;
  global.decodeTo16kMono = decodeTo16kMono;
})(window);

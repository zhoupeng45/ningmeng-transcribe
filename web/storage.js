/*
 * Storage — 统一文件存储抽象
 * 自动适配：飞牛 Docker 后端 / iOS 原生壳 / 本地浏览器（调试）
 * 统一提供 .md 文件读写与目录信息，模型文件由后端/原生按同路径规则提供
 */
(function (global) {
  "use strict";

  const isIOS = !!(global.webkit && global.webkit.messageHandlers && global.webkit.messageHandlers.iosBridge);

  // 相对子路径（如 录音/2027-01-01/143205.wav）逐段转义，保留 "/"
  const encRel = rel => String(rel).split("/").filter(Boolean).map(encodeURIComponent).join("/");

  function downloadBlob(blob, filename) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  function saveAudioRemote(rel, body, mime) {
    return fetch("api/audio/" + encRel(rel), {
      method: "POST",
      headers: { "Content-Type": mime },
      body
    }).then(async r => {
      if (!r.ok) throw new Error("保存失败: " + (await r.text()));
      return true;
    });
  }

  const LocalStore = {
    kind: "local",
    baseDir: "浏览器本地（下载目录）",
    async listFiles() { return []; },
    async readFile(name) { return localStorage.getItem("nm_" + name) || ""; },
    async saveFile(name, content) {
      localStorage.setItem("nm_" + name, content);
      const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
      downloadBlob(blob, name.endsWith(".md") ? name : name + ".md");
      return true;
    },
    async saveAudio(rel, buf) {
      const name = rel.split("/").join("-");
      downloadBlob(new Blob([buf], { type: "audio/wav" }), name);
      return true;
    },
    async saveAudioNote(rel, content) {
      const name = rel.split("/").pop();
      downloadBlob(new Blob([content], { type: "text/markdown;charset=utf-8" }), name);
      return true;
    },
    async deleteFile(name) { localStorage.removeItem("nm_" + name); },
    async getInfo() { return { baseDir: this.baseDir, kind: this.kind }; }
  };

  const FnosStore = {
    kind: "fnos",
    baseDir: "",
    async getInfo() {
      const r = await fetch("api/info").then(x => x.json());
      this.baseDir = r.baseDir || "";
      return r;
    },
    async listFiles() {
      const r = await fetch("api/files").then(x => x.json());
      return r.files || [];
    },
    async readFile(name) {
      const r = await fetch("api/files/" + encodeURIComponent(name));
      if (!r.ok) throw new Error("读取失败");
      return r.text();
    },
    async saveFile(name, content) {
      const r = await fetch("api/files/" + encodeURIComponent(name), {
        method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: content
      });
      if (!r.ok) throw new Error("保存失败: " + (await r.text()));
      return true;
    },
    async deleteFile(name) {
      await fetch("api/files/" + encodeURIComponent(name), { method: "DELETE" });
    },
    async saveAudio(rel, buf) {
      return saveAudioRemote(rel, buf, "application/octet-stream");
    },
    async saveAudioNote(rel, content) {
      return saveAudioRemote(rel, content, "text/plain;charset=utf-8");
    },
    async setBaseDir(dir) {
      const r = await fetch("api/config", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseDir: dir })
      });
      return r.json();
    },
    async listDirs() {
      const r = await fetch("api/dirs");
      return r.json();
    }
  };

  const IOSStore = {
    kind: "ios",
    baseDir: "",
    _call(action, payload) {
      return new Promise((resolve, reject) => {
        const cb = "nm_cb_" + Math.random().toString(36).slice(2);
        global[cb] = (ok, data) => {
          delete global[cb];
          if (ok) resolve(data); else reject(new Error(String(data)));
        };
        try {
          global.webkit.messageHandlers.iosBridge.postMessage(
            Object.assign({ action, callback: cb }, payload || {})
          );
        } catch (e) { reject(e); }
      });
    },
    async getInfo() {
      const r = await this._call("info");
      this.baseDir = r.baseDir || "";
      return r;
    },
    async listFiles() { return this._call("listFiles"); },
    async readFile(name) { return this._call("readFile", { name }); },
    async saveFile(name, content) { return this._call("saveFile", { name, content }); },
    async deleteFile(name) { return this._call("deleteFile", { name }); },
    // iOS：走 App 内本地服务（LocalServer）的 POST 接口，流式落盘到 Documents/柠檬转译/录音/…
    async saveAudio(rel, buf) {
      return saveAudioRemote(rel, buf, "application/octet-stream");
    },
    async saveAudioNote(rel, content) {
      return saveAudioRemote(rel, content, "text/plain;charset=utf-8");
    },
    async importModel(name, base64) { return this._call("importModel", { name, base64 }); },
    // iOS：调用原生 UIDocumentPicker 选文件，返回 {name, url, size}；取消返回 {cancelled:true}
    async pickAudio() { return this._call("pickAudio"); },
    // iOS：多选文本文件（热词 .txt/.md），返回 {files:[{name,url,size}]}；取消返回 {cancelled:true}
    async pickFiles() { return this._call("pickFiles"); },
    // iOS：查询 AVAudioSession 实际采样率与模式（用于显示录音规格）
    async audioInfo() { return this._call("audioInfo"); },
    // iOS：原生高保真录音（AVAudioEngine 直采 48kHz，绕开 WebRTC voice-processing）
    async recStart() { return this._call("recStart"); },
    async recPause() { return this._call("recPause"); },
    async recResume() { return this._call("recResume"); },
    async recStop() { return this._call("recStop"); },
    async recDiscard() { return this._call("recDiscard"); },
    async recSave() { return this._call("recSave"); },
    async recPlay() { return this._call("recPlay"); },
    async recStopPlay() { return this._call("recStopPlay"); },
    async setBluetoothMic(enabled) { return this._call("setBluetoothMic", { enabled }); },
    async audioRoute() { return this._call("audioRoute"); }
  };

  let current = isIOS ? IOSStore : LocalStore;

  async function detect() {
    if (isIOS) { current = IOSStore; return current.getInfo(); }
    try {
      const r = await fetch("api/info", { method: "GET" });
      if (r.ok) { current = FnosStore; return current.getInfo(); }
    } catch (_) {}
    current = LocalStore;
    return current.getInfo();
  }

  global.NingmengStorage = {
    isIOS,
    get current() { return current; },
    detect,
    listFiles: (...a) => current.listFiles(...a),
    readFile: (...a) => current.readFile(...a),
    saveFile: (...a) => current.saveFile(...a),
    deleteFile: (...a) => current.deleteFile(...a),
    saveAudio: (...a) => current.saveAudio(...a),
    saveAudioNote: (...a) => current.saveAudioNote(...a),
    getInfo: (...a) => current.getInfo(...a),
    pickAudio: (...a) => current.pickAudio(...a),
    pickFiles: (...a) => current.pickFiles && current.pickFiles(...a),
    audioInfo: (...a) => current.audioInfo && current.audioInfo(...a),
    recStart: (...a) => current.recStart && current.recStart(...a),
    recPause: (...a) => current.recPause && current.recPause(...a),
    recResume: (...a) => current.recResume && current.recResume(...a),
    recStop: (...a) => current.recStop && current.recStop(...a),
    recDiscard: (...a) => current.recDiscard && current.recDiscard(...a),
    recSave: (...a) => current.recSave && current.recSave(...a),
    recPlay: (...a) => current.recPlay && current.recPlay(...a),
    recStopPlay: (...a) => current.recStopPlay && current.recStopPlay(...a),
    setBluetoothMic: (...a) => current.setBluetoothMic && current.setBluetoothMic(...a),
    audioRoute: (...a) => current.audioRoute && current.audioRoute(...a)
  };
})(window);

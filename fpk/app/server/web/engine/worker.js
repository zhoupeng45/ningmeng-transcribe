// Recognition worker: tinyasr (WebAssembly), one Models per downloaded model, one Session per recording.
let x = null;
const models = {};
// 全上下文 pass 的 beam 宽度：1=贪心最快，4=官方默认（更准，wasm 约慢 20%）。
// 流式实时文本始终是贪心，beam 只作用于 finish 的全上下文重解码与 file/refine。
const BEAM = 4;
let S = 0, M = 0;
function put(b) { const p = x.tinyasr_alloc(b.length); mem().set(b, p); return [p, b.length]; }
function cstr(s) { return put(new TextEncoder().encode(s + "\0")); }
function free([p, n]) { x.tinyasr_dealloc(p, n); }
function withPcm(a, f) {
  const p = x.tinyasr_alloc(a.length * 4);
  new Float32Array(MEM.buffer, p, a.length).set(a);
  try { return f(p); } finally { x.tinyasr_dealloc(p, a.length * 4); }
}
let vad = null, para = null;

function load(file, buf) {
  if (models[file]) return;
  const a = put(new Uint8Array(buf)), v = put(vad), err = x.tinyasr_alloc(256);
  const m = x.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
  free(a); free(v);
  const e = str(err); x.tinyasr_dealloc(err, 256);
  if (!m) throw new Error(e || "could not load " + file);
  if (para) {
    const pb = put(para), pe = x.tinyasr_alloc(256);
    x.tinyasr_set_para(m, pb[0], pb[1], pe, 256);
    free(pb); x.tinyasr_dealloc(pe, 256);
  }
  if (H) x.tinyasr_set_parallel_for(m, x.tinyasr_web_parallel_for(), 0, H + 1);
  models[file] = m;
}
function create(make, lang) {
  const l = cstr(lang || ""), err = x.tinyasr_alloc(512);
  mem()[err] = 0;
  const p = make(l[0], err, 512), e = str(err);
  free(l); x.tinyasr_dealloc(err, 512);
  if (!p) throw new Error(e || "could not start recognition");
  return p;
}
// 上下文/热词偏置：把词表文本写入 title（最高优先级），score 默认 1.5
function applyContext(fnTarget, setter, context) {
  if (!context) return;
  const t = cstr(context.title || ""), d = cstr(context.description || ""), c = cstr(context.caption || "");
  setter(fnTarget, t[0], d[0], c[0], context.score > 0 ? context.score : 1.5);
  free(t); free(d); free(c);
}
const newSession = (lang, beam, context) => {
  const s = create((l, err, n) => x.tinyasr_session_new(M, l, x.tinyasr_clock(), beam || BEAM, 0, err, n), lang);
  applyContext(s, x.tinyasr_session_set_context, context);
  return s;
};
function stop() {
  if (!S) return;
  postMessage({ type: "events", ev: JSON.parse(str(x.tinyasr_session_finish(S))) });
  x.tinyasr_session_free(S); S = 0;
}

onmessage = async ev => {
  const m = ev.data;
  try {
    if (m.type === "init") {
      vad = new Uint8Array(m.vad);
      para = m.para ? new Uint8Array(m.para) : null;
      x = await instantiate(m, "tinyasr");
      postMessage({ type: "ready", threads: H + 1 });
    } else if (m.type === "model") {
      const t = performance.now();
      load(m.file, m.buf);
      postMessage({ type: "loaded", file: m.file, ms: performance.now() - t });
    } else if (m.type === "start") {
      stop();
      M = models[m.file];
      S = newSession(m.lang, m.beam, m.context);
    } else if (m.type === "replay") {
      if (S) { x.tinyasr_session_free(S); S = 0; }
      M = models[m.file];
      S = newSession(m.lang, m.beam, m.context);
      const ev = [];
      for (const c of m.chunks) ev.push(...JSON.parse(str(withPcm(c, p => x.tinyasr_session_push(S, p, c.length)))));
      postMessage({ type: "events", reset: true, ev });
      if (m.finish) stop();
    } else if (m.type === "audio") {
      if (S) postMessage({ type: "events", ev: JSON.parse(str(withPcm(m.x, p => x.tinyasr_session_push(S, p, m.x.length)))) });
    } else if (m.type === "stop") {
      stop(); postMessage({ type: "stopped" });
    } else if (m.type === "flush") {
      // 暂停冲刷：session_finish 把缓冲里未提交的文字 commit 出来（含 replace 段落），
      // 但不发 stopped 状态，避免覆盖前端的「已暂停」提示；前端随后可新建 session 继续。
      stop(); postMessage({ type: "flushed" });
    } else if (m.type === "file") {
      stop();
      const t = performance.now();
      const totalSec = m.x.length / 16000;
      const f = create((l, err, n) => x.tinyasr_file_new(models[m.file], l, m.beam || BEAM, err, n), m.lang);
      applyContext(f, x.tinyasr_file_set_context, m.context);
      const drain = () => {
        for (let r; (r = x.tinyasr_file_next(f));) {
          postMessage({ type: "events", ev: [{ type: "commit", words: JSON.parse(str(r)) }] });
          postMessage({ type: "progress", done: totalSec > 0 ? Math.min(1, x.tinyasr_file_position(f) / totalSec) : 1, lang: str(x.tinyasr_file_lang(f)) });
        }
      };
      for (let off = 0; off < m.x.length; off += 80000) {
        const ch = m.x.subarray(off, Math.min(off + 80000, m.x.length));
        withPcm(ch, p => x.tinyasr_file_push(f, p, ch.length));
        drain();
      }
      x.tinyasr_file_finish(f);
      drain();
      const lang = str(x.tinyasr_file_lang(f));
      x.tinyasr_file_free(f);
      postMessage({ type: "filedone", rtf: (performance.now() - t) / 1000 / totalSec, lang });
    } else if (m.type === "refine") {
      // 二遍全上下文高精度校正：把整段 16kHz PCM 用 file 模式重跑，直接回传纯文本
      stop();
      const f = create((l, err, n) => x.tinyasr_file_new(models[m.file], l, m.beam || BEAM, err, n), m.lang);
      applyContext(f, x.tinyasr_file_set_context, m.context);
      let text = "";
      const drain = () => {
        for (let r; (r = x.tinyasr_file_next(f));) {
          for (const seg of JSON.parse(str(r))) text += seg.text;
        }
      };
      for (let off = 0; off < m.x.length; off += 80000) {
        const ch = m.x.subarray(off, Math.min(off + 80000, m.x.length));
        withPcm(ch, p => x.tinyasr_file_push(f, p, ch.length));
        drain();
      }
      x.tinyasr_file_finish(f);
      drain();
      x.tinyasr_file_free(f);
      postMessage({ type: "refined", id: m.id, text });
    }
  } catch (err) { postMessage({ type: "error", text: String(err && err.stack || err) }); }
};

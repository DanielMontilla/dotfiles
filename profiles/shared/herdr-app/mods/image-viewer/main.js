// Shows one image file: fit to the pane, or zoomed with scrollbars. Opened by the Files panel,
// terminal Ctrl/Cmd-click, or the command palette.
//
// image() only loads paths inside the app folder (absolute paths and ".." do not load), so the
// file is copied to data/image-viewer/ first and the copy is deleted when the viewer closes.
import { View, div, svg } from "gpui-kit";
import { image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, exec, appHome, window, theme, settings, shared, closeOverlay, pickFiles, notify, writeTextFile } from "herdr";

// The mods-hub can turn this mod off (shared "herdr-mods.disabled", a list of mod names). Then the mod draws
// nothing, closes its dialog and skips its timed work. The bars hide its blocks and buttons.
const kitOff = () => { const v = shared("herdr-mods.disabled"); return Array.isArray(v) && v.includes("image-viewer"); };
const offView = () => { const o = props()?.overlay; if (o) closeOverlay(o); return div(); };
const ownDialog = () => { const o = props()?.overlay; return o && shared("kanban.panelDialog")?.id !== o ? o : null; };

const EXT = /\.(png|jpe?g|gif|webp|bmp|svg|ico|tiff?)$/i;
const MAX_BYTES = 64 * 1024 * 1024;
// Remote transfers go through exec() stdout (8 MiB cap) as base64 (+33%).
const MAX_REMOTE_BYTES = 5 * 1024 * 1024;
const STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 8];
const CACHE = "data/image-viewer";

const kb = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
// PowerShell also takes the curly quotes ‘ ’ ‚ ‛ as single quotes: they are doubled too.
const quote = s => "'" + s.replace(/['\u2018-\u201B]/g, "$&$&") + "'";
const hash = s => { let h = 5381; for (const c of s) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0; return h.toString(36); };

// Reads width/height for PNG, GIF, BMP, JPEG, WebP via Node (if installed); returns "0 0" otherwise.
const PROBE_NODE = `
const fs = require("fs");
const b = fs.readFileSync(process.argv[1]);
let w = 0, h = 0;
if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
  w = b.readUInt32BE(16); h = b.readUInt32BE(20);
} else if (b.length >= 10 && b.toString("ascii", 0, 3) === "GIF") {
  w = b.readUInt16LE(6); h = b.readUInt16LE(8);
} else if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) {
  w = b.readInt32LE(18); h = Math.abs(b.readInt32LE(22));
} else if (b.length >= 30 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
  const c = b.toString("ascii", 12, 16);
  if (c === "VP8 " && b.length >= 30) { w = b.readUInt16LE(26) & 0x3fff; h = b.readUInt16LE(28) & 0x3fff; }
  else if (c === "VP8L" && b.length >= 25) { const bits = b.readUInt32LE(21); w = (bits & 0x3fff) + 1; h = ((bits >> 14) & 0x3fff) + 1; }
  else if (c === "VP8X" && b.length >= 30) { w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16)); h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16)); }
} else if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) break;
    const m = b[i + 1];
    if (m === 0xd8 || m === 0x01) { i += 2; continue; }
    if (m === 0xd9 || m === 0xda) break;
    const len = b.readUInt16BE(i + 2);
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
      h = b.readUInt16BE(i + 5); w = b.readUInt16BE(i + 7); break;
    }
    i += 2 + len;
  }
}
process.stdout.write(w + " " + h);
`.trim();

async function probeUnix(dst) {
  try {
    const r = await exec("node", ["-e", PROBE_NODE, dst]);
    if (r.code === 0 && /^\d+ \d+$/.test(r.stdout.trim())) return r.stdout.trim();
  } catch {}
  return "0 0";
}

// Copies `src` (locally or from `on`) to `dst` and reports "size width height" (0 0 when unknown).
async function stage(src, dst, on) {
  const windows = window()?.platform === "windows";
  if (on) {
    const remoteScript = 'n=$(wc -c < "$1") || exit 1; if [ "$n" -gt ' + MAX_REMOTE_BYTES + ' ]; then echo "big $n"; exit 0; fi; printf "%s\\n" "$n"; base64 < "$1"';
    const r = await exec("sh", ["-c", remoteScript, "image", src], { on });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `Cannot read this file on ${on}`);
    const nl = r.stdout.indexOf("\n");
    const first = (nl === -1 ? r.stdout : r.stdout.slice(0, nl)).trim();
    if (first.startsWith("big ")) return first;
    const bytes = Number(first);
    const b64 = nl === -1 ? "" : r.stdout.slice(nl + 1);
    const tmp = `${dst}.b64`;
    if (windows) {
      await exec("powershell", ["-NoProfile", "-Command", "New-Item -ItemType Directory -Force (Split-Path " + quote(dst) + ") | Out-Null"]);
      await writeTextFile(tmp, b64, null);
      const dec = await exec("powershell", ["-NoProfile", "-Command",
        "$b=[Convert]::FromBase64String((Get-Content -Raw -LiteralPath " + quote(tmp) + "));"
        + " [IO.File]::WriteAllBytes(" + quote(dst) + ", $b);"
        + " Remove-Item -LiteralPath " + quote(tmp) + " -Force -ErrorAction SilentlyContinue;"
        + " $w=0; $h=0; try { Add-Type -AssemblyName System.Drawing; $m=[System.Drawing.Image]::FromFile(" + quote(dst) + "); $w=$m.Width; $h=$m.Height; $m.Dispose() } catch {};"
        + " '' + $w + ' ' + $h"]);
      if (dec.code !== 0) throw new Error(dec.stderr.trim() || "Cannot decode remote image");
      return `${bytes} ${dec.stdout.trim() || "0 0"}`;
    }
    await exec("sh", ["-c", 'mkdir -p "$(dirname "$1")"', "mkdir", dst]);
    await writeTextFile(tmp, b64, null);
    const dec = await exec("sh", ["-c", 'base64 -d < "$1" > "$2"; rc=$?; rm -f "$1"; exit $rc', "decode", tmp, dst]);
    if (dec.code !== 0) throw new Error(dec.stderr.trim() || "Cannot decode remote image");
    const dims = await probeUnix(dst);
    return `${bytes} ${dims}`;
  }

  if (windows) {
    const script = "& { param($s,$d) $i=Get-Item -LiteralPath $s -ErrorAction Stop; if ($i.Length -gt " + MAX_BYTES + ") { 'big ' + $i.Length; return };"
      + " New-Item -ItemType Directory -Force (Split-Path $d) | Out-Null; Copy-Item -LiteralPath $s -Destination $d -Force;"
      + " $w=0; $h=0; try { Add-Type -AssemblyName System.Drawing; $m=[System.Drawing.Image]::FromFile($d); $w=$m.Width; $h=$m.Height; $m.Dispose() } catch {};"
      + " '' + $i.Length + ' ' + $w + ' ' + $h } " + quote(src) + " " + quote(dst);
    const r = await exec("powershell", ["-NoProfile", "-Command", script]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot read this file");
    return r.stdout.trim();
  }
  const script = 'n=$(wc -c < "$1") || exit 1; if [ "$n" -gt ' + MAX_BYTES + ' ]; then echo "big $n"; exit 0; fi; mkdir -p "$(dirname "$2")" && cp "$1" "$2" && echo "$n"';
  const r = await exec("sh", ["-c", script, "image", src, dst]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot read this file");
  const out = r.stdout.trim();
  if (out.startsWith("big ")) return out;
  const dims = await probeUnix(dst);
  return `${out} ${dims}`;
}

export default class ImageViewer extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.files = Array.isArray(p.files) && p.files.length ? p.files.filter(Boolean) : (p.file ? [p.file] : []);
    this.index = 0;
    this.file = this.files[0] ?? null;
    this.on = p.fileOn ?? null;
    // Optional prop `zoom`: "fit" (default) or a scale such as 1 or 0.5.
    this.zoom = typeof p.zoom === "number" && p.zoom > 0 ? p.zoom : "fit";
    this.view = null;
    this.status = this.file ? "loading" : "empty";
    cx.spawn(async cx => { await this.sweep(); });
    if (this.file) this.load(cx);
  }

  name() { return this.file?.split(/[\\/]/).pop() ?? ""; }

  load(cx) {
    this.unstage();
    if (!EXT.test(this.file)) { this.status = "error"; this.error = "This file is not an image the viewer can open."; return; }
    const ext = this.file.split(".").pop().toLowerCase();
    const id = `${hash(this.file)}-${Date.now().toString(36)}`;
    const rel = `${CACHE}/${id}.${ext}`;
    const limit = this.on ? MAX_REMOTE_BYTES : MAX_BYTES;
    this.status = "loading";
    cx.spawn(async cx => {
      try {
        const out = await stage(this.file, `${appHome()}/${rel}`, this.on);
        const [a, w, h] = out.split(" ");
        if (a === "big") { this.status = "error"; this.error = `This image is larger than ${kb(limit)}.`; return; }
        this.staged = rel;
        this.bytes = Number(a);
        this.size = Number(w) > 0 && Number(h) > 0 ? { w: Number(w), h: Number(h) } : null;
        if (!this.size) this.zoom = "fit";
        this.status = "ready";
      } catch (e) { this.status = "error"; this.error = String(e?.message ?? e); }
      finally { cx.notify(); }
    });
  }

  // Deletes this copy's staged file.
  unstage() {
    if (!this.staged) return Promise.resolve();
    const path = `${appHome()}/${this.staged}`;
    this.staged = null;
    return (window()?.platform === "windows"
      ? exec("powershell", ["-NoProfile", "-Command", "Remove-Item -LiteralPath " + quote(path) + " -Force -ErrorAction SilentlyContinue"])
      : exec("rm", ["-f", path])).catch(() => null);
  }

  // Removes staged files that an earlier crash left behind (older than 1 day).
  async sweep() {
    const dir = `${appHome()}/${CACHE}`;
    try {
      if (window()?.platform === "windows") await exec("powershell", ["-NoProfile", "-Command",
        "Get-ChildItem -LiteralPath " + quote(dir) + " -File -ErrorAction SilentlyContinue | Where-Object LastWriteTime -lt (Get-Date).AddDays(-1) | Remove-Item -Force -ErrorAction SilentlyContinue"]);
      // Through sh: a bare "find" can be Windows' find.exe, which waits for input (seen in herdr-app check).
      else await exec("sh", ["-c", 'find "$1" -type f -mtime +1 -delete 2>/dev/null; exit 0', "sweep", dir]);
    } catch { /* nothing to sweep */ }
  }

  async close(_cx) { await this.unstage(); }

  openPicker(cx) {
    cx.spawn(async (cx) => {
      try {
        const picked = await pickFiles({ prompt: "Open image", multiple: true });
        if (!picked?.length) return;
        const valid = picked.filter((f) => EXT.test(f));
        if (!valid.length) {
          notify({ title: "Image Viewer", body: "Choose an image file (PNG, JPG, GIF, WebP, BMP, SVG, ICO, TIFF).", level: "warning", timeout: 5000 });
          return;
        }
        this.files = valid;
        this.index = 0;
        this.file = valid[0];
        this.on = null;
        this.zoom = "fit";
        this.load(cx);
        cx.notify();
      } catch (e) {
        notify({ title: "Image Viewer", body: String(e?.message ?? e), level: "error", timeout: 8000 });
      }
    });
  }

  go(delta, cx) {
    if (this.files.length < 2) return;
    this.index = (this.index + delta + this.files.length) % this.files.length;
    this.file = this.files[this.index];
    this.on = null;
    this.zoom = "fit";
    this.load(cx);
    cx.notify();
  }

  // The scale now on screen: the fit scale in Fit mode.
  scale() {
    if (this.zoom !== "fit") return this.zoom;
    if (!this.size || !this.view) return 1;
    return Math.min(1, this.view.width / this.size.w, this.view.height / this.size.h);
  }

  step(dir, cx) {
    if (!this.size) return;
    const now = this.scale();
    const next = dir > 0 ? STEPS.find(s => s > now + 1e-6) : [...STEPS].reverse().find(s => s < now - 1e-6);
    if (next) { this.zoom = next; cx.notify(); }
  }

  button(label, id, active, onClick, t, disabled = false) {
    return div().id(id).h(24).px(9).flex_none().rounded(6).flex().items_center().text_size(12)
      .text_color(disabled ? t.dim : active ? t.accent_foreground : t.foreground)
      .bg(active ? t.accent : t.raised).when(!disabled, el => el.cursor_pointer().hover(s => s.bg(active ? t.accent : t.hover)).on_click((_e, cx) => onClick(cx)))
      .child(label);
  }

  render(cx) {
    if (kitOff()) return offView();
    const t = theme(), zoomable = Boolean(this.size);
    const bar = h_flex().h(42).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().font_semibold().flex_none().child("Image"))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted)
        .child(this.status === "ready" ? [this.name(), this.on, this.size ? `${this.size.w}×${this.size.h}` : null, kb(this.bytes)].filter(Boolean).join(" · ") : this.name()))
      .when(this.files.length > 1, el => el
        .child(this.button("‹", "iv-prev", false, cx => this.go(-1, cx), t))
        .child(div().flex_none().text_size(12).text_color(t.muted).child(`${this.index + 1}/${this.files.length}`))
        .child(this.button("›", "iv-next", false, cx => this.go(1, cx), t)))
      .when(this.status === "ready", el => el
        .child(this.button("Fit", "iv-fit", this.zoom === "fit", cx => { this.zoom = "fit"; cx.notify(); }, t))
        .child(this.button("100%", "iv-100", this.zoom === 1, cx => { this.zoom = 1; cx.notify(); }, t, !zoomable))
        .child(this.button("−", "iv-out", false, cx => this.step(-1, cx), t, !zoomable))
        .child(div().w(44).flex_none().text_center().text_size(12).text_color(t.muted).child(zoomable ? `${Math.round(this.scale() * 100)}%` : ""))
        .child(this.button("+", "iv-in", false, cx => this.step(1, cx), t, !zoomable))
        .child(this.button("↻", "iv-reload", false, cx => { this.load(cx); cx.notify(); }, t)))
      .child(this.button("Open…", "iv-open", false, cx => this.openPicker(cx), t))
      // The × of a dialog of this mod's own. A panel dialog of the dock has its own × in its title row.
      .when(Boolean(ownDialog()), el => el.child(div().id("iv-close").size(26).flex_none().flex().items_center().justify_center().rounded(8)
        .cursor_pointer().hover(s => s.bg(t.hover)).tooltip("Close")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); closeOverlay(ownDialog()); })
        .child(svg("mods/image-viewer/close.svg").size(13).text_color(t.muted))));

    let body;
    if (this.status === "ready") {
      const v = this.view;
      let pic;
      if (this.zoom !== "fit") pic = image(this.staged).flex_none().w(this.size.w * this.zoom).h(this.size.h * this.zoom);
      else if (this.size) { const s = this.scale(); pic = image(this.staged).flex_none().w(this.size.w * s).h(this.size.h * s); }
      // Size unknown (SVG, TIFF, ICO): a box of the visible area, the image fits inside it.
      else pic = image(this.staged).flex_none().w(v?.width ?? 400).h(v?.height ?? 300);
      body = this.zoom === "fit"
        ? div().id("iv-view").flex_1().min_h(0).p(10).flex().items_center().justify_center().overflow_hidden().child(pic)
        : div().id("iv-scroll").flex_1().min_h(0).overflow_scroll().p(10).child(pic);
    } else if (this.status === "empty") {
      body = v_flex().flex_1().min_h(0).p(24).gap(12).items_center().justify_center()
        .child(div().text_color(t.dim).child("Open an image from the Files panel, or choose files from disk."))
        .child(this.button("Open image…", "iv-empty-open", true, cx => this.openPicker(cx), t));
    } else {
      const text = this.status === "loading" ? "Loading image…" : this.error;
      body = div().flex_1().min_h(0).p(16).text_color(this.status === "error" ? t.ansi1 : t.dim).child(text);
    }

    // The visible area for the image: the pane minus the 42 px bar and the 10 px padding.
    // on_size_change reports the size with the app zoom applied (measured: 1.1 zoom gave a fit
    // 10% too wide), while w() and h() are in unzoomed px. So divide by the zoom.
    return v_flex().id("image-viewer").size_full().min_h(0).overflow_hidden().bg(t.canvas).text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => {
        const zoom = Number(settings()?.zoom) > 0 ? Number(settings().zoom) : 1;
        const view = { width: Math.max(1, size.width / zoom - 20), height: Math.max(1, size.height / zoom - 62) };
        if (!this.view || this.view.width !== view.width || this.view.height !== view.height) { this.view = view; cx.notify(); }
      })
      .child(bar).child(body);
  }
}

// TUI prefix -- ctrl+space, then a key: the Herdr TUI's default keymap,
// replayed against the Herdr app's commands. keys.json opens this popup on
// ctrl+space; the next key runs one action and closes it again.
//
// The TUI config remains in ~/.config/herdr/config.toml. This is the app
// equivalent, so the two can keep different files without drifting apart.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { closeOverlay, props, run, theme } from "herdr";

// After a repeatable action another key can repeat it without the prefix.
const REPEAT_MS = 500;

// [key, label, command, args, repeatable]
// Mirrors the TUI's default prefix bindings. Actions the app has no command
// for (copy mode, resize mode, scrollback edit, detach, reload) are absent.
const BINDINGS = [
  ["c", "New tab", "tab.new"],
  ["v", "Split right", "pane.split", { direction: "right" }],
  ["-", "Split down", "pane.split", { direction: "down" }],
  ["x", "Close pane", "pane.close"],
  ["n", "Next tab", "tab.next"],
  ["p", "Previous tab", "tab.prev"],
  ["h", "Focus left", "pane.go", { direction: "left" }, true],
  ["j", "Focus down", "pane.go", { direction: "down" }, true],
  ["k", "Focus up", "pane.go", { direction: "up" }, true],
  ["l", "Focus right", "pane.go", { direction: "right" }, true],
  ["H", "Swap left", "pane.swap", { direction: "left" }],
  ["J", "Swap down", "pane.swap", { direction: "down" }],
  ["K", "Swap up", "pane.swap", { direction: "up" }],
  ["L", "Swap right", "pane.swap", { direction: "right" }],
  ["z", "Zoom pane", "pane.zoom"],
  ["b", "Toggle sidebar", "layout.toggle", { id: "sidebar" }],
  ["N", "New space", "space.new"],
  ["W", "Rename space", "space.rename"],
  ["D", "Close space", "space.close"],
  ["w", "Go to workspace", "mod.open", { name: "picker" }],
  ["g", "Session navigator", "mod.open", { name: "picker" }],
  ["T", "Rename tab", "tab.rename"],
  ["X", "Close tab", "tab.close"],
  ["P", "Rename pane", "pane.rename"],
  ["q", "Minimize (detach)", "window.minimize"],
  ["?", "All shortcuts", "app.help"],
  ["s", "Settings", "app.settings"],
];

export default class TuiPrefix extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.repeat = false;
    this.generation = 0;
  }

  dismiss() {
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    cx.stop_propagation();
    if (e.key === "escape") {
      this.generation++;
      return this.dismiss();
    }

    const m = e.modifiers;
    const plain = !m.control && !m.alt && !m.platform;
    const key = plain
      ? (e.key_char ?? (m.shift && e.key.length === 1 ? e.key.toUpperCase() : e.key))
      : e.key;

    // TUI bindings: prefix+1..9 switch tabs.
    if (plain && /^[1-9]$/.test(key)) {
      run("tab.select", { index: Number(key) });
      return this.dismiss();
    }

    const binding = plain && BINDINGS.find((b) => b[0] === key);
    if (!binding) return this.dismiss();

    const [, , command, args = {}, repeatable = false] = binding;
    run(command, args);
    if (!repeatable) return this.dismiss();

    this.repeat = true;
    const generation = ++this.generation;
    cx.timer.after(REPEAT_MS, () => {
      if (this.generation === generation) this.dismiss();
    });
    cx.notify();
  }

  render() {
    const t = theme();
    return v_flex()
      .id("tui-prefix")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .p(14)
      .gap(8)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(12)
      .child(
        h_flex()
          .justify_between()
          .child(div().font_semibold().child(this.repeat ? `Repeat · ${REPEAT_MS} ms` : "Ctrl+Space · waiting for a key"))
          .child(div().text_color(t.muted).child("Esc cancel")),
      )
      .child(
        v_flex()
          .h(280)
          .min_h(0)
          .overflow_y_scrollbar()
          .children(
            BINDINGS.map(([key, label, , , repeatable]) =>
              h_flex()
                .h(20)
                .flex_none()
                .items_center()
                .gap(12)
                .child(div().w(40).text_color(t.accent).child(key))
                .child(div().flex_1().child(label))
                .child(div().text_color(t.dim).child(repeatable ? "repeat" : "")),
            ),
          ),
      )
      .child(div().text_color(t.muted).child("1–9 tabs · h/j/k/l repeat · Ctrl+Space again cancels"));
  }
}

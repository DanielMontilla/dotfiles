// The Files panel, right for the space on screen.
//
// herdr-nvim's native tree is local-only (upstream RECIPE.md: "Remote spaces
// have no tree"): on a space on another machine it shows a notice instead,
// and its nvim is this computer's nvim anyway. The app's own `files` mod does
// list folders on that machine (through the core), so the koppai layout puts
// it beside herdr-nvim's block in the panel's stack:
//
//   panel-body (stack)
//   - files         herdr-nvim's tree and the tab bar's Files button (local)
//   - files-remote  the app's `files` mod (any machine)
//   - changes
//
// This mod lives in a floating block (always rendered, like herdr-nvim's
// controller), so it keeps the stack right even while the panel is hidden:
// pressing Files then shows the right browser straight away.
//
// The Files button reads `body.active === "files"`, which cannot be changed
// here. On a remote space it therefore looks off while the remote browser
// shows, and its press selects "files" again instead of hiding the panel. So
// a press observed while `files-remote` showed is taken as the close it was
// meant to be, and the panel hides.
//
// Ids are koppai's layout; a layout without them leaves this a no-op.

import { View, div } from "gpui-kit";
import { focused, layout, run, setShared, shared, spaces } from "herdr";

const PANEL = "panel";
const STACK = "panel-body";
const LOCAL = "files"; // herdr-nvim's tree (the Files button's id)
const REMOTE = "files-remote"; // the app's `files` mod
// How often the look runs. The app applies a command a frame later; this
// only decides, it doesn't read back fast.
const LOOK_MS = 150;

function find(root, id) {
  if (!root) return null;
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class RemoteFiles extends View {
  init(_props, cx) {
    // When the last select was sent, so a command the app hasn't applied yet
    // is not sent again every look. A later look retries it if it is still
    // needed (and stops once it is applied).
    this.sent = { child: null, at: 0 };
    this.prev = null; // { shown, active, space } at the last look
    cx.spawn(async (cx) => {
      for (;;) {
        this.look();
        await cx.sleep(LOOK_MS);
      }
    });
  }

  look() {
    // The tab bar's per-space memory treats a panel id it does not know as
    // "closed": keep the remote child listed so a remote space reopens it.
    const panels = shared("workspace.panels") ?? ["files", "changes"];
    if (!panels.includes(REMOTE)) setShared("workspace.panels", [...panels, REMOTE]);

    const root = layout(), body = find(root, STACK), panel = find(root, PANEL);
    const prev = this.prev;
    this.prev = null;
    if (!body || !panel) return;
    const ids = new Set((body.children ?? []).map((child) => child.id));
    if (!ids.has(LOCAL) || !ids.has(REMOTE)) return;

    const active = body.active;
    const shown = !panel.hidden;
    const f = focused();
    const space = spaces().find((s) => s.id === f?.space) ?? spaces().find((s) => s.active);
    const at = space?.id ?? null;
    this.prev = { shown, active, space: at };
    // The Changes panel is the person's: leave it alone.
    if (active !== LOCAL && active !== REMOTE) return;

    const remote = Boolean(space?.machine);
    // Files pressed again while the remote browser showed: it meant "close".
    // Only in the same space: a space switch can select the other child too.
    if (remote && shown && prev?.shown && prev.space === at && prev.active === REMOTE && active === LOCAL) {
      run("layout.hide", { id: PANEL });
      return;
    }
    const want = remote ? REMOTE : LOCAL;
    if (active === want) return;
    const sent = this.sent;
    if (sent.child === want && Date.now() - sent.at < 1000) return;
    this.sent = { child: want, at: Date.now() };
    run("layout.select", { stack: STACK, child: want });
  }

  render() {
    return div();
  }
}

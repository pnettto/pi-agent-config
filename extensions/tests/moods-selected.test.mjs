import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { getThemeByName, jiti, root, strip, tui } from "./visual-fixtures.mjs";
const { MOODS, THINKING_LABEL } = await jiti.import("../shared/mood-catalog.ts");
const { moodLines, installMoodRendering } = await jiti.import(
  "../shared/mood-rendering.ts",
);
const { thinkingLabel } = await jiti.import("../thinking-label.ts");
const { loadThemeFromPath } = await import(
  `${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`
);
const load = (name) =>
  loadThemeFromPath(
    new URL(`../../themes/${name}.json`, import.meta.url).pathname,
  );
test("all 15 chosen moods load with complete tokens and the shared thinking label", () => {
  assert.equal(MOODS.length, 15);
  assert.equal(new Set(MOODS.map((m) => m.name)).size, 15);
  for (const m of MOODS) {
    const t = load(m.name);
    assert.equal(t.appearance, m.appearance);
    assert.equal(strip(thinkingLabel(t)), ` ${THINKING_LABEL} `);
    const thinkingStyle = { fg: tui.parseColor(m.thinkInk), bg: tui.parseColor(m.thinkBg), bold: true };
    assert.equal(thinkingLabel(t), ` ${t.style(THINKING_LABEL, thinkingStyle)} `);
    for (const width of [8, 20, 60, 120]) {
      const inset = ["rail", "ledger"].includes(m.frame) ? 2 : 0;
      const lines = moodLines(
        t,
        ["x".repeat(width - inset)],
        width,
        "thinking",
        true,
      );
      for (const line of lines) {
        assert.ok(tui.visibleWidth(line) <= width, m.name);
      }
    }
  }
});
test("navigation and change inks stay readable on their actual mood surfaces", () => {
  const pairs = {
    selectedBg: ["text", "dim", "warning", "accent"],
    userMessageBg: ["userMessageText", "mdCode", "mdLink"],
    toolSuccessBg: ["success", "toolTitle", "toolOutput", "toolDiffAdded", "dim"],
    toolErrorBg: ["error", "toolTitle", "toolOutput", "toolDiffRemoved", "dim"],
    toolPendingBg: ["warning", "dim", "toolTitle", "toolOutput"],
  };
  for (const mood of MOODS) {
    const { name } = mood;
    const theme = load(name);
    const luminance = role => {
      const { r, g, b } = tui.colorToRgb(theme.colors[role]);
      const linear = [r, g, b].map(v => v / 255).map(v =>
        v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.05 + linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
    };
    for (const [bg, inks] of Object.entries(pairs)) for (const fg of inks) {
      if (bg === "userMessageBg" && fg !== "userMessageText" && mood.plainUserInk) continue;
      const a = luminance(bg), b = luminance(fg);
      assert.ok(Math.max(a, b) / Math.min(a, b) >= 4.5, `${name}: ${fg} on ${bg}`);
    }
  }
});
test("native call and result rows stay on the mood stock through completion, expansion and failure", async () => {
  const base = `${root}/@earendil-works/pi-coding-agent/dist/modes/interactive`;
  const { ToolExecutionComponent } = await import(`${base}/components/tool-execution.js`);
  const { setThemeInstance } = await import(`${base}/theme/theme.js`);
  const ui = { requestRender() {} };
  try {
    for (const { name } of MOODS) {
      const t = load(name);
      setThemeInstance(t);
      const { vars } = JSON.parse(readFileSync(new URL(`../../themes/${name}.json`, import.meta.url), "utf8"));
      const bg = t.style("", { bg: tui.parseColor(vars.toolSurface) }).split("\x1b[49m")[0];
      const component = new ToolExecutionComponent("example", "call", {}, {}, {
        renderCall: () => new tui.Text("CALL ROW", 0, 0),
        renderResult: (_r, { expanded }) => new tui.Text(expanded ? "FULL RESULT" : "RESULT ROW", 0, 0),
      }, ui, "/workspace");
      const check = (word) => {
        const line = component.render(60).find(line => strip(line).includes(word));
        assert.ok(line?.includes(bg), `${name}: ${word} missing the tool surface`);
      };
      check("CALL ROW");
      for (const isError of [false, true]) {
        component.setExpanded(false);
        component.updateResult({ content: [{ type: "text", text: "result" }], isError });
        check("CALL ROW"); check("RESULT ROW");
        component.setExpanded(true); check("FULL RESULT");
      }
    }
  } finally { setThemeInstance(getThemeByName("dark")); }
});
// Track background paint, not just visible width: an inner reset can leave
// the outer box’s last padding cell bare while the string still fits exactly.
function backgroundCells(line) {
  const cells = [];
  let bg = null;
  for (const token of line.match(/\x1b\[[0-9;]*m|[^\x1b]+/g) ?? []) {
    if (!token.startsWith("\x1b")) cells.push(...Array(tui.visibleWidth(token)).fill(bg));
    else if (token.startsWith("\x1b[48;")) bg = token;
    else if (/^\x1b\[(?:0|49)?m$/.test(token)) bg = null;
  }
  return cells;
}
test("chat gutters surround real bash and edit shells without changing their expansion hit areas", async () => {
  const { ToolExecutionComponent, createBashToolDefinition, createEditToolDefinition } = await import(`${root}/@earendil-works/pi-coding-agent/dist/index.js`);
  const { setThemeInstance } = await import(`${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
  const events = new Map(), ui = { requestRender() {} };
  let resolve, current = load("ticket-booth");
  installMoodRendering({ registerToolRenderer: fn => resolve = fn, registerMarkdownTransformer() {}, on: (n, fn) => events.set(n, fn) });
  const proto = ToolExecutionComponent.prototype, original = proto.render, mouse = proto.handleMouse;
  events.get("session_start")({}, { mode: "tui", ui: { get theme() { return current; } } });
  try {
    for (const def of [createBashToolDefinition(process.cwd()), createEditToolDefinition(process.cwd())]) {
      current = load("ticket-booth"); setThemeInstance(current);
      const bash = def.name === "bash";
      const args = bash ? { command: "echo 界" } : { path: "test.txt", edits: [] };
      const comp = new ToolExecutionComponent(def.name, "id", args, {}, resolve(def.name, () => def), ui, process.cwd());
      comp.updateResult({ content: [{ type: "text", text: Array.from({length: 30}, (_, i) => `row-${i}`).join("\n") }], isError: false,
        details: bash ? {} : { diff: "- old\n+ new" } });
      for (const width of [24, 80]) for (const expanded of [false, true]) {
        comp.setExpanded(expanded);
        const lines = comp.render(width);
        assert.deepEqual(lines.map(strip), original.call(comp, width - 2).map(s => s ? ` ${strip(s)} ` : s));
        assert.ok(lines.every(s => tui.visibleWidth(s) <= width));
        if (bash) {
          const paint = current.bg("toolSuccessBg", "").split("\x1b[49m")[0];
          for (const line of lines.filter(s => strip(s).trim())) {
            const cells = backgroundCells(line);
            assert.deepEqual([cells[0], cells[1], cells[width - 2], cells[width - 1]],
              [null, paint, paint, null], `uneven card edge: ${strip(line)}`);
          }
        }
      }
      comp.setExpanded(false);
      const lines = comp.render(80), y = lines.findIndex(s => strip(s).trim());
      const event = { type: "click", button: "left", x: 0, y, width: 80, height: lines.length, screenX: 0, screenY: y };
      assert.equal(comp.handleMouse(event), undefined);
      assert.equal(comp.handleMouse({ ...event, x: 79 }), undefined);
      assert.ok(comp.handleMouse({ ...event, x: 3, screenX: 3 })?.handled);
      assert.deepEqual(comp.render(9), original.call(comp, 9));
      current = getThemeByName("dark"); setThemeInstance(current);
      assert.deepEqual(comp.render(80), original.call(comp, 80));
    }
  } finally { events.get("session_shutdown")({}); setThemeInstance(getThemeByName("dark")); }
  assert.equal(proto.render, original); assert.equal(proto.handleMouse, mouse);
});
test("tool resolver decorates without registering/executing/replacing any tool", () => {
  let resolve;
  const handlers = new Map();
  installMoodRendering({
    registerToolRenderer: (r) => resolve = r,
    registerMarkdownTransformer() {},
    on: (n, f) => handlers.set(n, f),
  });
  const original = {
    renderCall: () => new tui.Text("ORIGINAL CALL", 0, 0),
    renderResult: () => new tui.Text("ORIGINAL RESULT", 0, 0),
  };
  const renderer = resolve("read", () => original);
  assert.equal(renderer.renderResult, original.renderResult);
  const ctx = { isPartial: true };
  assert.match(
    strip(
      renderer.renderCall({}, load("newsprint"), ctx).render(60).join("\n"),
    ),
    /ORIGINAL CALL/,
  );
  for (const name of ["ticket-booth", "candy-shop", "night-museum"]) {
    const t = load(name);
    for (const [context, state, role] of [
      [{ isPartial: true }, "preparing", "warning"],
      [{ isPartial: true, executionStarted: true }, "running", "warning"],
      [{ isPartial: false }, "complete", "muted"],
      [{ isPartial: false, isError: true }, "error", "error"],
    ]) {
      const heading = renderer.renderCall({}, t, context).render(60)[0];
      assert.ok(heading.includes(t.fg("toolTitle", "read")), name);
      assert.ok(heading.includes(t.fg(role, state)), `${name}/${state}`);
    }
  }
  const fallback = original.renderCall({}, getThemeByName("dark"), ctx);
  assert.deepEqual(
    renderer.renderCall({}, getThemeByName("dark"), ctx).render(60),
    fallback.render(60),
  );
  assert.equal(resolve("unknown", () => undefined), undefined);
});
test("deployment has exactly the selected themes and base themes, not retired moods", () => {
  const resources = JSON.parse(
    readFileSync(new URL("../../resources.json", import.meta.url), "utf8"),
  );
  const final = ["paper-lantern", "apricot-terracotta", "ticket-booth", "candy-shop",
    "lavender-marigold", "cut-paper", "blush-sage", "unbleached-linen", "olive-ochre",
    "shell-claret", "newsprint", "graphite-draft", "smoky-navy", "night-museum", "ember-cellar"];
  assert.deepEqual(MOODS.map((m) => m.name), final);
  const files = ["pnetto-dark", "pnetto-light", ...final].map(name => `${name}.json`);
  assert.deepEqual(resources.themes, files.map(file => `themes/${file}`));
  assert.deepEqual(readdirSync(new URL("../../themes/", import.meta.url)).sort(), files.sort());
});
test("conversation Markdown renders user/assistant rows across moods, cached repaints and base themes", async () => {
  const { getMarkdownTheme } = await import(
    `${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`
  );
  const events = new Map();
  let transform;
  let current = load("newsprint");
  const original = tui.Markdown.prototype.render;
  installMoodRendering({
    registerToolRenderer() {},
    registerMarkdownTransformer: (fn) => transform = fn,
    on: (name, fn) => events.set(name, fn),
  });
  events.get("session_start")({}, {
    mode: "tui",
    ui: { get theme() { return current; } },
  });
  try {
    for (const kind of ["user", "assistant"]) {
      const text = "Sample **message** with Unicode 界🙂 and `code`.";
      const markdown = new tui.Markdown(text, 0, 0, getMarkdownTheme(), undefined, {
        transform: (value) => transform(value, { messageType: kind }),
      });
      for (const name of [...MOODS.map((m) => m.name), "dark", "light"]) {
        current = ["dark", "light"].includes(name) ? getThemeByName(name) : load(name);
        const mood = MOODS.find((m) => m.name === name);
        for (const width of [1, 6, 8, 20, 60, 160]) {
          const actual = markdown.render(width);
          const baseline = original.call(markdown, width);
          const expected = mood ? baseline.map((line) => current.style(
            line + " ".repeat(Math.max(0, width - tui.visibleWidth(line))),
            { bg: kind === "user" ? current.colors.userMessageBg : tui.parseColor(mood.bg),
              fg: kind === "user" ? current.colors.userMessageText : current.colors.text },
          )) : baseline;
          if (kind === "user" && mood?.plainUserInk) {
            assert.deepEqual(actual.map(strip), expected.map(strip), `${kind}/${name}@${width}`);
          } else {
            assert.deepEqual(actual, expected, `${kind}/${name}@${width}`);
          }
          assert.deepEqual(markdown.render(width), actual, "cached repaint");
        }
      }
      assert.equal(markdown.text, text, "display adapter leaves transcript text intact");
    }
  } finally {
    events.get("session_shutdown")({});
  }
  assert.equal(tui.Markdown.prototype.render, original);
});

test("contrasting prompts keep their own ink for native Markdown and leave reply ink alone", async () => {
  const interactive = `${root}/@earendil-works/pi-coding-agent/dist/modes/interactive`;
  const { setThemeInstance, getMarkdownTheme } = await import(`${interactive}/theme/theme.js`);
  const { UserMessageComponent } = await import(`${interactive}/components/user-message.js`);
  const events = new Map();
  let transform;
  let current;
  installMoodRendering({
    registerToolRenderer() {},
    registerMarkdownTransformer: fn => transform = fn,
    on: (name, fn) => events.set(name, fn),
  });
  events.get("session_start")({}, { mode: "tui", ui: { get theme() { return current; } } });
  try {
    for (const { name } of MOODS.filter(m => m.plainUserInk)) {
      current = load(name);
      setThemeInstance(current);
      const text = "**Change** `code` in [the docs](https://example.com).";
      const user = new UserMessageComponent(text, { ...getMarkdownTheme(),
        bold: value => `\x1b[1m${value}\x1b[22m`,
      }, 1, [transform]);
      const ink = current.fg("userMessageText", "").split("\x1b[39m")[0];
      for (const width of [22, 60]) {
        const lines = user.render(width);
        assert.match(strip(lines.join(" ")), /Change.*code.*the\s+docs/);
        assert.ok(lines.some(line => line.includes("\x1b[1mChange")), `emphasis survives: ${JSON.stringify(lines)}`);
        for (const line of lines) {
          for (const sgr of line.match(/\x1b\[38;[\d;]+m/g) ?? []) assert.equal(sgr, ink, name);
          assert.ok(line.includes(ink), name);
        }
      }
      const reply = new tui.Markdown("Reply with `code`.", 0, 0, getMarkdownTheme(), undefined, {
        transform: value => transform(value, { messageType: "assistant" }),
      });
      assert.ok(reply.render(60).some(line => line.includes(current.fg("mdCode", "code"))), name);
    }
  } finally {
    events.get("session_shutdown")({});
    setThemeInstance(getThemeByName("dark"));
  }
});

test("real Markdown adapter: thinking streams, repaints, fits and restores on shutdown", async () => {
  const { getMarkdownTheme } = await import(
    `${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`
  );
  const events = new Map();
  let transform;
  let current = load("newsprint");
  const original = tui.Markdown.prototype.render;
  installMoodRendering({
    registerToolRenderer() {},
    registerMarkdownTransformer: (f) => transform = f,
    on: (n, f) => events.set(n, f),
  });
  events.get("session_start")({}, {
    mode: "tui",
    ui: {
      get theme() {
        return current;
      },
    },
  });
  try {
    for (const m of MOODS) {
      current = load(m.name);
      const markdown = new tui.Markdown(
        "Sample plan: inspect the component, then check the tests.",
        0,
        0,
        getMarkdownTheme(),
        undefined,
        {
          transform: (text) =>
            transform(text, { messageType: "assistant-thinking" }),
        },
      );
      for (const width of [20, 60]) {
        const lines = markdown.render(width);
        assert.ok(
          lines.some((l) => strip(l).includes(THINKING_LABEL)),
          m.name,
        );
        for (const line of lines) {
          assert.ok(tui.visibleWidth(line) <= width, m.name + " " + width);
          assert.ok(line.startsWith(" ") && line.endsWith("\x1b[49m "), m.name);
        }
      }
    }
  } finally {
    events.get("session_shutdown")({});
  }
  assert.equal(tui.Markdown.prototype.render, original);
});

test("native Text renderer caches survive repeated argument/result updates and theme switches", () => {
  let resolve;
  installMoodRendering({
    registerToolRenderer: (r) => resolve = r,
    registerMarkdownTransformer() {},
    on() {},
  });
  let made = 0;
  const native = {
    renderCall(args, theme, ctx) {
      const text = ctx.lastComponent ?? (++made, new tui.Text("", 0, 0));
      text.setText(theme.fg("toolTitle", args.path));
      return text;
    },
  };
  const renderer = resolve("read", () => native);
  let last;
  for (
    const name of ["newsprint", "newsprint", "dark", "candy-shop", "graphite-draft"]
  ) {
    const theme = name === "dark" ? getThemeByName(name) : load(name);
    last = renderer.renderCall({ path: "src/界🙂.tsx" }, theme, {
      lastComponent: last,
      isPartial: true,
      executionStarted: true,
    });
    for (const width of [1, 6, 8, 20, 60]) {
      for (const line of last.render(width)) {
        assert.ok(
          tui.visibleWidth(line) <=
            Math.max(width, name === "dark" ? 2 : width),
          `${name}@${width}: ${JSON.stringify(strip(line))}`,
        );
      }
    }
  }
  assert.equal(
    made,
    1,
    "underlying Text reused across every wrapper and non-mood transition",
  );
});

test("self-shell and interactive custom call renderers are left intact", () => {
  let resolve;
  installMoodRendering({
    registerToolRenderer: (r) => resolve = r,
    registerMarkdownTransformer() {},
    on() {},
  });
  const self = {
    renderShell: "self",
    renderCall: () => new tui.Text("own frame", 0, 0),
  };
  assert.equal(resolve("image-preview", () => self), self);
  const component = {
    render: () => ["interactive"],
    invalidate() {},
    handleMouse() {
      return { handled: true };
    },
  };
  const renderer = resolve("custom", () => ({ renderCall: () => component }));
  assert.equal(renderer.renderCall({}, load("newsprint"), {}), component);
});

test("moods and prose-width compose and fully restore Markdown in either shutdown order", async () => {
  const prose = await jiti.import("../prose-width.ts");
  const { getMarkdownTheme } = await import(
    `${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`
  );
  for (const order of [["mood", "prose"], ["prose", "mood"]]) {
    const original = tui.Markdown.prototype.render;
    const originalBlock = tui.Markdown.prototype.renderBlock;
    const events = new Map(), transforms = [];
    const host = (owner) => ({
      registerToolRenderer() {},
      getSettings: () => ({}),
      registerMarkdownTransformer: (fn, options) =>
        transforms.push({ fn, options }),
      on: (name, fn) => events.set(owner + ":" + name, fn),
    });
    installMoodRendering(host("mood"));
    prose.default(host("prose"));
    const ctx = {
      mode: "tui",
      ui: { theme: load("smoky-navy"), notify() {} },
    };
    events.get("mood:session_start")({}, ctx);
    events.get("prose:session_start")({}, ctx);
    const text = "Wide thinking with Unicode 界🙂 and careful planning. "
      .repeat(30);
    try {
      for (const kind of ["user", "assistant", "assistant-thinking"]) {
        const md = new tui.Markdown(text, 0, 0, getMarkdownTheme(), undefined, {
          transform: (text) =>
            transforms.reduce(
              (s, { fn, options }) => options.messageTypes.includes(kind)
                ? fn(s, { messageType: kind })
                : s,
              text,
            ),
        });
        for (const width of [20, 60, 160]) {
          const lines = md.render(width);
          assert.equal(md.text, text);
          assert.equal(
            lines.some((l) => strip(l).includes(THINKING_LABEL)),
            kind === "assistant-thinking",
          );
          for (const line of lines) assert.ok(tui.visibleWidth(line) <= width);
          assert.deepEqual(md.render(width), lines, `${kind} cached repaint`);
        }
      }
    } finally {
      for (const owner of order) events.get(owner + ":session_shutdown")({});
    }
    assert.equal(tui.Markdown.prototype.render, original, order.join(","));
    assert.equal(tui.Markdown.prototype.renderBlock, originalBlock);
  }
});

test("native read/edit rendering keeps cached components, diffs, and full expansion", async () => {
  const { createReadToolDefinition, createEditToolDefinition } = await import(
    `${root}/@earendil-works/pi-coding-agent/dist/index.js`
  );
  let resolve;
  installMoodRendering({
    registerToolRenderer: (r) => resolve = r,
    registerMarkdownTransformer() {},
    on() {},
  });
  const theme = load("newsprint");
  for (
    const tool of [
      createReadToolDefinition("/workspace"),
      createEditToolDefinition("/workspace"),
    ]
  ) {
    const renderer = resolve(tool.name, () => tool);
    let last;
    const context = {
      args: { path: "src/empty.ts" },
      state: {},
      cwd: "/workspace",
      isPartial: true,
      isError: false,
      expanded: false,
      showImages: false,
      outputPad: 1,
      keyText: () => "",
      keyHint: () => "",
      invalidate() {},
    };
    for (const path of ["src/empty.ts", "src/界.ts", "src/done.ts"]) {
      context.args = { path };
      last = renderer.renderCall(context.args, theme, {
        ...context,
        lastComponent: last,
      });
      assert.ok(
        strip(last.render(80).join("\n")).includes(path),
        `${tool.name} native call`,
      );
    }
    assert.equal(renderer.renderResult, tool.renderResult);
    const result = {
      content: [{ type: "text", text: "UNCHANGED RESULT" }],
      details: tool.name === "edit" ? { diff: "+ added\n- removed" } : {},
    };
    const output = renderer.renderResult(
      result,
      { expanded: true, isPartial: false },
      theme,
      { ...context, isPartial: false, expanded: true },
    );
    const text = strip([...output.render(80), ...last.render(80)].join("\n"));
    assert.ok(
      text.includes(tool.name === "edit" ? "added" : "UNCHANGED RESULT"),
    );
  }
});

test("15-entry picker reaches the last mood and exposes a narrow-terminal preview", async () => {
  const moods = await jiti.import("../moods.ts");
  const { keys } = await import("./visual-fixtures.mjs");
  let chosen;
  const panel = moods.createMoodPanel(
    { terminal: { rows: 12 }, requestRender() {} },
    getThemeByName("dark"),
    keys,
    (value) => chosen = value,
    {
      themes: new Map(MOODS.map((m) => [m.name, load(m.name)])),
    },
  );
  panel.handleInput("\x1b[F");
  assert.match(strip(panel.render(60).join("\n")), /Ember Cellar/);
  panel.handleInput("\t");
  assert.match(strip(panel.render(60).join("\n")), /Ember Cellar/);
  panel.handleInput("\r");
  assert.equal(chosen, "ember-cellar");
});

test("selected palettes keep body, output, and thinking ink at 4.5:1 contrast", () => {
  const luminance = (hex) =>
    hex.slice(1).match(/../g).map((x) => parseInt(x, 16) / 255).map((x) =>
      x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4
    ).reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i], 0);
  const pairs = [
    ["text", "bg"],
    ["muted", "bg"],
    ["accent", "bg"],
    ["panelInk", "panel"],
    ["thinkInk", "thinkBg"],
    ["text", "toolSurface"], ["muted", "toolSurface"],
  ];
  for (const mood of MOODS) {
    const { vars } = JSON.parse(
      readFileSync(
        new URL(`../../themes/${mood.name}.json`, import.meta.url),
        "utf8",
      ),
    );
    for (const [ink, bg] of [[vars.green, mood.diffAddedBg], [vars.red, mood.diffRemovedBg]]) {
      const a = luminance(ink), b = luminance(bg);
      assert.ok((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, `${mood.name} diff band`);
    }
    assert.equal(vars.thinkBg, mood.thinkBg);
    assert.equal(vars.thinkInk, mood.thinkInk);
    for (const [fg, bg] of pairs) {
      const a = luminance(vars[fg]), b = luminance(vars[bg]);
      assert.ok(
        (Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5,
        `${mood.name} ${fg}/${bg}`,
      );
    }
  }
});

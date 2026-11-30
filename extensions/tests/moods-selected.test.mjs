import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
test("all 21 chosen moods load with complete tokens and the shared thinking label", () => {
  assert.equal(MOODS.length, 21);
  assert.equal(new Set(MOODS.map((m) => m.name)).size, 21);
  for (const m of MOODS) {
    const t = load(m.name);
    assert.equal(t.appearance, m.appearance);
    assert.equal(strip(thinkingLabel(t)), THINKING_LABEL);
    // Collapsed and expanded labels use the mood theme's accent colours.
    assert.match(thinkingLabel(t), /38;5;\d+/, m.name + " label colour");
    if (m.frame !== "slab") {
      const head = moodLines(t, ["x"], 60, THINKING_LABEL, true)[0];
      assert.match(head, /38;5;\d+/, m.name + " heading colour");
    }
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
  assert.deepEqual(
    resources.themes.slice(2),
    MOODS.map((m) => `themes/${m.name}.json`),
  );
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
            { bg: tui.parseColor(mood.bg), fg: current.colors.text },
          )) : baseline;
          assert.deepEqual(actual, expected, `${kind}/${name}@${width}`);
          assert.deepEqual(markdown.render(width), expected, "cached repaint");
        }
      }
      assert.equal(markdown.text, text, "display adapter leaves transcript text intact");
    }
  } finally {
    events.get("session_shutdown")({});
  }
  assert.equal(tui.Markdown.prototype.render, original);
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
    const name of ["newsprint", "newsprint", "dark", "candy-shop", "redline"]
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
      ui: { theme: load("ocean-depths"), notify() {} },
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

test("21-entry picker reaches the last mood and exposes a narrow-terminal preview", async () => {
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
      now: () => new Date(2026, 1, 1, 12),
      auto: false,
    },
  );
  panel.handleInput("\x1b[F");
  assert.match(strip(panel.render(60).join("\n")), /Obsidian/);
  panel.handleInput("\t");
  assert.match(strip(panel.render(60).join("\n")), /Obsidian/);
  panel.handleInput("\r");
  assert.equal(chosen, "obsidian-gold");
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
    ...["pending", "success", "error"].flatMap(
      (bg) => [["text", bg], ["muted", bg]],
    ),
  ];
  for (const mood of MOODS) {
    const { vars } = JSON.parse(
      readFileSync(
        new URL(`../../themes/${mood.name}.json`, import.meta.url),
        "utf8",
      ),
    );
    for (const [fg, bg] of pairs) {
      const a = luminance(vars[fg]), b = luminance(vars[bg]);
      assert.ok(
        (Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5,
        `${mood.name} ${fg}/${bg}`,
      );
    }
  }
});

/** Display-only mood treatments. Never replaces tool execution or transcript text. */
import { ToolExecutionComponent, type ExtensionAPI, type Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  Markdown,
  parseColor,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { aroundMarkdownRender } from "./markdown-render";
import { moodByName, THINKING_LABEL } from "./mood-catalog";

const padLine = (text: string, width: number) =>
  text + " ".repeat(Math.max(0, width - visibleWidth(text)));

// Keep tiny layouts usable; otherwise wrap at the inner width, never crop a row.
const gutter = (width: number) => width >= 10 ? 1 : 0;
const insetRows = (lines: readonly string[]) => lines.map(line => line ? ` ${line}\x1b[49m ` : line);

// Inverse prompts need one readable ink, not the Markdown colors intended for
// light reply stock. Preserve typography and OSC links alongside prompt colors.
const promptInkOnly = (line: string) => line
  .replace(/\x1b\[(?:(?:38|48);(?:2;\d+;\d+;\d+|5;\d+)|[349][0-9]|10[0-7])m/g, "")
  .replace(/\x1b\[(?:0)?m/g, "\x1b[22;23;24;25;27;28;29m");

// A native Box wraps each padded row in BG ... BG-reset. Nested SGR resets
// (including Pi’s truncation marker) mean “back to the card”, not the chat.
// Preserve intentional colored spans and the final reset before the gutter.
function keepBoxSurface(line: string): string {
  const surface = /^\x1b\[48;(?:5;\d+|2;\d+;\d+;\d+)m/.exec(line)?.[0];
  if (!surface || !line.endsWith("\x1b[49m")) return line;
  return line.replace(/\x1b\[(?:0|49)?m(?!$)/g, reset => reset + surface);
}

// The renderer callback only owns the call header. Pi paints the outer shell,
// including result rows and padding, after that callback. Inset the component
// boundary so custom self-shell tools are measured and hit-tested the same way.
function insetToolShell(active: () => boolean) {
  const proto = ToolExecutionComponent.prototype;
  const render = proto.render, mouse = proto.handleMouse;
  const cache = new WeakMap<readonly string[], string[]>();
  const draw: typeof render = function (this: ToolExecutionComponent, width) {
    if (!active() || !gutter(width)) return render.call(this, width);
    const inner = render.call(this, width - 2);
    const previous = cache.get(inner);
    if (previous) return previous;
    const lines = insetRows(inner.map(keepBoxSurface));
    cache.set(inner, lines);
    return lines;
  };
  const hit: typeof mouse = function (this: ToolExecutionComponent, event) {
    if (!active() || !gutter(event.width)) return mouse.call(this, event);
    if (event.x < 1 || event.x >= event.width - 1) return undefined;
    return mouse.call(this, { ...event, x: event.x - 1, width: event.width - 2 });
  };
  proto.render = draw;
  proto.handleMouse = hit;
  return () => {
    if (proto.render === draw) proto.render = render;
    if (proto.handleMouse === hit) proto.handleMouse = mouse;
  };
}

export function moodLines(
  theme: Theme,
  lines: string[],
  width: number,
  title: string,
  thinking = false,
  stateInk: "warning" | "error" | "muted" = "muted",
): string[] {
  const mood = moodByName(theme.name);
  if (!mood) return lines;
  const bg = thinking ? parseColor(mood.thinkBg) : theme.colors.toolSuccessBg;
  const ink = thinking ? parseColor(mood.thinkInk) : theme.colors.toolOutput;
  // The native tool Box paints its own horizontal padding after rendering us.
  // Sending a background reset from a child exposes that last cell. Thinking
  // has no outer Box, so it still owns its surface here.
  const paint = (s: string) => thinking ? theme.style(s, { bg, fg: ink }) : theme.fg("toolOutput", s);
  if (width < 8) return lines.map(line => paint(truncateToWidth(line, width, "")));
  const fill = (s: string) => paint(padLine(s, width));
  const fit = (s: string) => truncateToWidth(s, width);
  const rule = mood.frame === "double" ? "═" : mood.frame === "log" ? "┄" : "─";
  // Work in plain glyphs before applying separate name and state inks.
  const label = fit(`${mood.frame === "ledger" ? "§ " : ""}${title}`).replace(/\x1b\[[0-9;]*m/g, "");
  // The tool keeps the mood’s signature ink; only its state word signals urgency.
  const split = label.lastIndexOf(" / ");
  const heading = thinking ? theme.style(label, { fg: ink, bold: true })
    : split < 0 ? theme.bold(theme.fg("toolTitle", label))
    : theme.bold(theme.fg("toolTitle", label.slice(0, split))) + theme.fg("dim", " / ") +
      theme.bold(theme.fg(stateInk, label.slice(split + 3)));
  const edge = (text: string) =>
    thinking ? theme.style(text, { fg: ink }) : theme.fg("dim", text);
  if (mood.frame === "open") return [fill(heading), ...lines.map(fill)];
  if (mood.frame === "rail" || mood.frame === "ledger") {
    return [
      fill(heading),
      ...lines.map((line) => fill(edge("│ ") + line)),
    ];
  }
  if (mood.frame === "slab") {
    return [
      thinking
        ? theme.style(padLine(fit(` ${title} `), width), {
          fg: bg,
          bg: ink,
          bold: true,
        })
        : fill(heading),
      ...lines.map(fill),
    ];
  }
  return [
    fill(heading),
    fill(edge(rule.repeat(width))),
    ...lines.map(fill),
    fill(edge(rule.repeat(width))),
  ];
}

export function installMoodRendering(pi: ExtensionAPI) {
  // Resolver wrapping preserves built-in diffs, images, streaming and every custom
  // renderer (including Gondolin), and leaves execution/permissions untouched.
  const calls = new WeakMap<Component, Component>();
  pi.registerToolRenderer((name, next) => {
    const base = next();
    // Interactive/custom self-shell components own their geometry and focus. Let
    // them keep it; palette tokens still apply without us wrapping their shell.
    if (!base?.renderCall || base.renderShell === "self") return base;
    return {
      ...base,
      renderCall(args, theme, context) {
        const lastComponent = context.lastComponent &&
          (calls.get(context.lastComponent) ?? context.lastComponent);
        const inner = base.renderCall!(args, theme, {
          ...context,
          lastComponent,
        });
        if (!moodByName(theme.name)) return inner;
        // A call header may contain a custom interactive component. Do not intercept
        // its event coordinates or focus; decorate only passive call components.
        if (
          inner.handleInput || inner.handleMouse || "focused" in inner
        ) return inner;
        const wrapped: Component = {
          invalidate() {
            inner.invalidate();
          },
          render(width: number) {
            const mood = moodByName(theme.name);
            if (!mood) return inner.render(width);
            const status = context.isPartial
              ? context.executionStarted ? "running" : "preparing"
              : context.isError
              ? "error"
              : "complete";
            const inset =
              width >= 8 && (mood.frame === "rail" || mood.frame === "ledger")
                ? 2
                : 0;
            return moodLines(
              theme,
              inner.render(Math.max(1, width - inset)),
              width,
              `${name} / ${status}`,
              false,
              context.isPartial ? "warning" : context.isError ? "error" : "muted",
            );
          },
        };
        calls.set(wrapped, inner);
        return wrapped;
      },
    };
  });
  // Pi has no public thinking-component shell hook. Small reversible adapter,
  // composed with prose-width: identify Markdown through its public transformer.
  let currentTheme: (() => Theme) | undefined;
  let rendering: object | undefined;
  const kinds = new WeakMap<object, string>();
  let restoreTools: (() => void) | undefined;
  let restore: (() => void) | undefined;
  pi.registerMarkdownTransformer((text, context) => {
    if (rendering) kinds.set(rendering, context.messageType);
    return text;
  }, { messageTypes: ["user", "assistant", "assistant-thinking"] });
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    currentTheme = () => ctx.ui.theme;
    if (restore) return;
    restoreTools = insetToolShell(() => !!moodByName(currentTheme?.()?.name));
    restore = aroundMarkdownRender((original) =>
      function (this: Markdown, width: number): string[] {
        const theme = currentTheme?.();
        const previous = rendering;
        rendering = this;
        try {
          const mood = moodByName(theme?.name);
          const known = kinds.get(this);
          const side = gutter(width);
          const cardWidth = width - 2 * side;
          const rail = cardWidth >= 8 && (mood?.frame === "rail" || mood?.frame === "ledger") ? 2 : 0;
          const thinkingWidth = Math.max(1, cardWidth - rail);
          const initialWidth = mood && known === "assistant-thinking" ? thinkingWidth : width;
          let lines = original.call(this, initialWidth);
          const kind = kinds.get(this);
          if (!mood || !theme || !kind) return lines;
          if (kind === "assistant-thinking") {
            if (initialWidth !== thinkingWidth) lines = original.call(this, thinkingWidth);
            const card = moodLines(theme, lines, cardWidth, THINKING_LABEL, true);
            return side ? insetRows(card) : card;
          }
          // Explicit conversation background makes light palettes readable even in a
          // dark terminal; this paints message rows, not terminal settings or OSC state.
          const background = kind === "user" ? theme.colors.userMessageBg : parseColor(mood.bg);
          const singleInk = kind === "user" && "plainUserInk" in mood && mood.plainUserInk;
          return lines.map((line) =>
            theme.style(
              (singleInk ? promptInkOnly(line) : line) + " ".repeat(Math.max(0, width - visibleWidth(line))),
              { bg: background, fg: kind === "user" ? theme.colors.userMessageText : theme.colors.text },
            )
          );
        } finally {
          rendering = previous;
        }
      }
    );
  });
  pi.on("turn_start", (_event, ctx) => {
    if (ctx.mode === "tui") currentTheme = () => ctx.ui.theme;
  });
  pi.on("session_shutdown", () => {
    restoreTools?.();
    restoreTools = undefined;
    restore?.();
    restore = undefined;
    currentTheme = undefined;
  });
}

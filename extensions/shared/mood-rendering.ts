/** Display-only mood treatments. Never replaces tool execution or transcript text. */
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  Markdown,
  parseColor,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { aroundMarkdownRender } from "./markdown-render";
import { moodByName, THINKING_LABEL } from "./mood-catalog";
import { borderBands, gradient } from "./ornament";

const padLine = (text: string, width: number) =>
  text + " ".repeat(Math.max(0, width - visibleWidth(text)));

export function moodLines(
  theme: Theme,
  lines: string[],
  width: number,
  title: string,
  thinking = false,
): string[] {
  const mood = moodByName(theme.name);
  if (!mood) return lines;
  // Inverse photographic thinking uses dark ink, including native Markdown
  // tokens that otherwise carry the dark palette’s light foregrounds.
  if (thinking && mood.name === "darkroom") {
    lines = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
  }
  if (width < 8) return lines.map((line) => truncateToWidth(line, width, ""));
  const bg = parseColor(thinking ? mood.thinkBg : mood.bg);
  const ink = parseColor(
    thinking
      ? mood.thinkInk
      : theme.appearance === "light"
      ? "#262626"
      : "#eeeeee",
  );
  const fill = (s: string) =>
    theme.style(s + " ".repeat(Math.max(0, width - visibleWidth(s))), {
      bg,
      ...(thinking ? { fg: ink } : {}),
    });
  const fit = (s: string) => truncateToWidth(s, width);
  const rule = mood.frame === "double" ? "═" : mood.frame === "log" ? "┄" : "─";
  const label = fit(`${mood.frame === "ledger" ? "§ " : ""}${title}`);
  // Thinking headings use the mood theme's own accent gradient (as the collapsed
  // label does), falling back to plain thinking ink without concrete colours.
  const bands = thinking ? borderBands(theme) : [];
  const heading = thinking
    ? bands.length
      ? theme.style(gradient(label, bands), { bold: true })
      : theme.style(label, { fg: ink, bold: true })
    : theme.fg("accent", label);
  const edge = (text: string) =>
    thinking ? theme.style(text, { fg: ink }) : theme.fg("accent", text);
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
        : theme.bg(
          "userMessageBg",
          theme.fg("userMessageText", padLine(fit(` ${title} `), width)),
        ),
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
  let restore: (() => void) | undefined;
  pi.registerMarkdownTransformer((text, context) => {
    if (rendering) kinds.set(rendering, context.messageType);
    return text;
  }, { messageTypes: ["user", "assistant", "assistant-thinking"] });
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    currentTheme = () => ctx.ui.theme;
    if (restore) return;
    restore = aroundMarkdownRender((original) =>
      function (this: Markdown, width: number): string[] {
        const theme = currentTheme?.();
        const previous = rendering;
        rendering = this;
        try {
          const mood = moodByName(theme?.name);
          const known = kinds.get(this);
          const inset = mood && known === "assistant-thinking" &&
              (mood.frame === "rail" || mood.frame === "ledger") && width >= 8
            ? 2
            : 0;
          let lines = original.call(this, Math.max(1, width - inset));
          const kind = kinds.get(this);
          if (!mood || !theme || !kind) return lines;
          if (kind === "assistant-thinking") {
            if (
              !known && (mood.frame === "rail" || mood.frame === "ledger") &&
              width >= 8
            ) lines = original.call(this, width - 2);
            if (mood.name === "darkroom") {
              lines = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
            }
            return moodLines(theme, lines, width, THINKING_LABEL, true);
          }
          // Explicit conversation background makes light palettes readable even in a
          // dark terminal; this paints message rows, not terminal settings or OSC state.
          const background = parseColor(mood.bg);
          return lines.map((line) =>
            theme.style(
              line + " ".repeat(Math.max(0, width - visibleWidth(line))),
              { bg: background, fg: theme.colors.text },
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
    restore?.();
    restore = undefined;
    currentTheme = undefined;
  });
}

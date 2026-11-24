/** Session-scoped OSC 10/11 foreground/background sync. No terminal config edits.
 * OSC 110/111 restore configured colors (not an earlier app's temporary overrides).
 * Poll the public theme getter: Pi 1.5.2 has no composable theme-change event.
 */
type Output = { isTTY?: boolean; write(data: string): unknown };
type Palette = { background: string; foreground: string };

export function createMoodTerminalColors(
  output: Output = process.stdout,
  term = process.env.TERM,
) {
  let getColors: (() => Palette | undefined) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let applied: Palette | undefined;
  const restore = () => {
    if (!applied) return;
    output.write("\x1b]110\x1b\\\x1b]111\x1b\\");
    applied = undefined;
  };
  const sync = () => {
    if (!getColors) return;
    const colors = getColors();
    // Only concrete hex colors may enter OSC payloads. Validate both before writing.
    if (!colors || !/^#[\da-f]{6}$/i.test(colors.background) ||
        !/^#[\da-f]{6}$/i.test(colors.foreground)) {
      restore();
      return;
    }
    let controls = "";
    if (colors.foreground !== applied?.foreground) {
      controls += `\x1b]10;${colors.foreground}\x1b\\`;
    }
    if (colors.background !== applied?.background) {
      controls += `\x1b]11;${colors.background}\x1b\\`;
    }
    if (!controls) return;
    output.write(controls);
    applied = { ...colors };
  };
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
    getColors = undefined;
    process.removeListener("exit", restore);
    restore();
  };
  return {
    sync,
    start(readColors: () => Palette | undefined) {
      stop();
      if (!output.isTTY || term === "dumb") return;
      getColors = readColors;
      process.once("exit", restore);
      sync();
      // Covers native /settings previews, cancellation and extension theme changes.
      timer = setInterval(sync, 100);
      timer.unref();
    },
    stop,
  };
}

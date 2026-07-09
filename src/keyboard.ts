/**
 * Minimal raw-mode keyboard listener so scenarios can react to single key
 * presses while a call is running (no Enter needed).
 *
 * Raw mode swallows Ctrl+C, so it is re-emitted as SIGINT to keep the
 * graceful-shutdown handler in index.ts working.
 */
const CTRL_C = String.fromCharCode(3); // ETX, what Ctrl+C produces in raw mode

export function enableKeyboard(
  bindings: Record<string, () => void>,
): () => void {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    console.log("⌨️  stdin is not a TTY — keyboard bindings disabled");
    return () => {};
  }

  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");

  const onData = (key: string) => {
    if (key === CTRL_C) {
      process.emit("SIGINT", "SIGINT");
      return;
    }
    bindings[key.toLowerCase()]?.();
  };
  stdin.on("data", onData);

  const cleanup = () => {
    stdin.off("data", onData);
    if (stdin.isTTY) stdin.setRawMode(false);
    stdin.pause();
  };
  process.on("exit", cleanup);
  return cleanup;
}

/** Cooperative, reversible Markdown.render adapter for our display extensions.
 * One dispatcher lets mood rendering and prose-width unload in either order.
 * No messages or installed Pi files are modified.
 */
import { Markdown } from "@earendil-works/pi-tui";

type Render = (this: Markdown, width: number) => string[];
type Around = (next: Render) => Render;
const KEY = Symbol.for("pi-agent-config.markdown-render.v1");
type State = {
  original: Render;
  dispatch: Render;
  chain: Render;
  hooks: Map<symbol, Around>;
};

export function aroundMarkdownRender(around: Around): () => void {
  const proto = Markdown.prototype as typeof Markdown.prototype & {
    [KEY]?: State;
  };
  let state = proto[KEY];
  if (!state || proto.render !== state.dispatch) {
    const original = proto.render;
    state = {
      original,
      chain: original,
      hooks: new Map(),
      dispatch: undefined!,
    };
    const owner = state;
    state.dispatch = function (width) {
      return owner.chain.call(this, width);
    };
    Object.defineProperty(proto, KEY, { value: state, configurable: true });
    proto.render = state.dispatch;
  }
  const owner = state;
  const id = Symbol("render-hook");
  const rebuild = () => {
    owner.chain = [...owner.hooks.values()].reduce(
      (next, hook) => hook(next),
      owner.original,
    );
  };
  owner.hooks.set(id, around);
  rebuild();
  return () => {
    if (!owner.hooks.delete(id)) return;
    rebuild();
    if (owner.hooks.size === 0) {
      if (proto.render === owner.dispatch) proto.render = owner.original;
      if (proto[KEY] === owner) delete proto[KEY];
    }
  };
}

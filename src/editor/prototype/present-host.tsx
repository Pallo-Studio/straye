import { Component, type LazyExoticComponent, lazy, type ReactNode, Suspense } from "react";
import { useEditor, useView } from "../store";
import type { Player as PlayerComponent } from "./player/player";
import { prototypeState, usePrototype } from "./state";

const loadPlayer = () => import("./player/player").then((module) => ({ default: module.Player }));

/** A chunk download failure must leave the editor and its unsaved work intact. */
class PreviewBoundary extends Component<
  {
    children: (Player: LazyExoticComponent<typeof PlayerComponent>) => ReactNode;
    onClose: () => void;
  },
  { failed: boolean }
> {
  state = { failed: false };
  private Player = lazy(loadPlayer);

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children(this.Player);
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center gap-4 bg-canvas text-sm text-text">
        <span role="alert">The preview couldn't load.</span>
        <button
          type="button"
          className="text-accent-text hover:underline"
          onClick={() => {
            this.Player = lazy(loadPlayer);
            this.setState({ failed: false });
          }}
        >
          Retry
        </button>
        <button type="button" className="text-accent-text hover:underline" onClick={this.props.onClose}>
          Back to editor
        </button>
      </div>
    );
  }
}

/** Present mode inside the editor: the player over everything, on the file's live doc, until it is closed. */
export function PresentHost() {
  const store = useEditor();
  const presenting = usePrototype((view) => view.presenting);
  const pageId = useView((view) => view.pageId);
  const preview = useView((view) => view.preview);
  if (!presenting) return null;
  return (
    <PreviewBoundary onClose={() => prototypeState(store).set({ presenting: null })}>
      {(Player) => (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center gap-4 bg-canvas text-sm text-text">
              <span role="status">Loading preview…</span>
              <button
                type="button"
                className="text-accent-text hover:underline"
                onClick={() => prototypeState(store).set({ presenting: null })}
              >
                Cancel
              </button>
            </div>
          }
        >
          <Player
            ydoc={store.ydoc}
            shell={store.shell?.ydoc ?? null}
            {...(store.source
              ? {
                  loadPage: (id: string) =>
                    store.source?.load(id) ?? Promise.reject(new Error("This page can't be loaded here.")),
                }
              : {})}
            pageId={pageId}
            startFrameId={presenting.frameId}
            preview={preview}
            onClose={() => prototypeState(store).set({ presenting: null })}
          />
        </Suspense>
      )}
    </PreviewBoundary>
  );
}

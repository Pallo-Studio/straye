import { memo, type ReactNode, useCallback, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { type Camera, type EditorStore, type Rect, useEditor, useViewField } from "../store";

// The artboards' names over the canvas. They sit in one layer that pans by moving as a whole, so a pan neither renders,
// lays out nor paints them again, and only the ones near the viewport are there at all: a page of hundreds of artboards
// moved every label on every frame. Zooming places them again, since labels keep their size on screen.

export type BoardLabel = { id: string; rect: Rect };

/** Labels further out than this many viewports on each side aren't drawn. */
const REACH = 1;

/** The part of the canvas labels are drawn for, moving in steps of half a viewport so a pan rarely changes it. */
function reachKey(store: EditorStore): string {
  const { camera } = store.view;
  const { width, height } = store.viewportSize;
  return `${Math.round((-camera.x * 2) / (width || 1))} ${Math.round((-camera.y * 2) / (height || 1))} ${width} ${height}`;
}

function near(rect: Rect, camera: Camera, viewport: { width: number; height: number }): boolean {
  const x = rect.x * camera.zoom + camera.x;
  const y = rect.y * camera.zoom + camera.y;
  const dx = viewport.width * REACH;
  const dy = viewport.height * REACH;
  return x < viewport.width + dx && x + rect.width * camera.zoom > -dx && y < viewport.height + dy && y > -dy;
}

export const BoardLabels = memo(function BoardLabels<T extends BoardLabel>({
  boards,
  children,
}: {
  boards: readonly T[];
  /** One label, given where it goes. */
  children: (board: T, place: { left: number; top: number; maxWidth: number }) => ReactNode;
}) {
  const store = useEditor();
  const ref = useRef<HTMLDivElement | null>(null);
  const zoom = useViewField("camera", (camera) => camera.zoom);
  const subscribe = useCallback(
    (listener: () => void) => {
      const offCamera = store.subscribeField("camera", listener);
      const offMounts = store.subscribeMounts(listener);
      return () => {
        offCamera();
        offMounts();
      };
    },
    [store],
  );
  useSyncExternalStore(
    subscribe,
    () => reachKey(store),
    () => "",
  );
  useLayoutEffect(() => {
    const place = () => {
      const { x, y } = store.view.camera;
      // Whole pixels, here and for each label: text in a layer between two pixels is drawn blurred.
      if (ref.current) ref.current.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    };
    place();
    return store.subscribeField("camera", place);
  }, [store]);
  const { camera } = store.view;
  return (
    <div ref={ref} className="absolute top-0 left-0 will-change-transform">
      {boards.map((board) =>
        near(board.rect, camera, store.viewportSize)
          ? children(board, {
              left: Math.round(board.rect.x * zoom),
              top: Math.round(board.rect.y * zoom) - 20,
              maxWidth: board.rect.width * zoom,
            })
          : null,
      )}
    </div>
  );
}) as <T extends BoardLabel>(props: {
  boards: readonly T[];
  children: (board: T, place: { left: number; top: number; maxWidth: number }) => ReactNode;
}) => ReactNode;

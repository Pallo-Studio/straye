// A two-finger sideways swipe on a Mac trackpad goes back a page (Chrome's and Safari's history swipe) when the wheel
// events it sends run past the edge of the page and nothing consumed them. The canvas consumes its own (interactions.ts
// wheel), but the panels and anything floating over the canvas don't, and the page itself never scrolls sideways, so a
// swipe there left the file. While an editor is open, the page's own overscroll does nothing; panels that scroll keep
// scrolling, and the back button and keyboard back still work.

let holds = 0;
let saved: { root: string; body: string } | null = null;

/** Stops overscroll on the page from navigating while the editor is open; the returned function lets it go. */
export function holdHistorySwipe(doc: Document = document): () => void {
  if (holds === 0) {
    saved = { root: doc.documentElement.style.overscrollBehavior, body: doc.body.style.overscrollBehavior };
    doc.documentElement.style.overscrollBehavior = "none";
    doc.body.style.overscrollBehavior = "none";
  }
  holds++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds--;
    if (holds > 0 || !saved) return;
    doc.documentElement.style.overscrollBehavior = saved.root;
    doc.body.style.overscrollBehavior = saved.body;
    saved = null;
  };
}

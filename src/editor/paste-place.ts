// Where pasted layers settle on the page, and whether the view has to move to show them. A pasted page's height is
// only known once it is laid out (it is usually fit-content), so it lands first and is then centred on the view by
// the size it really has, and the camera frames it when it doesn't fit, so the whole paste is in view. Pure, so tests cover it.

export type Box = { x: number; y: number; width: number; height: number };

/** How far to move a group laid out at `rect` so its centre sits on `center`, rounded to whole pixels. */
export function recentre(rect: Box, center: { x: number; y: number }): { dx: number; dy: number } {
  return {
    dx: Math.round(center.x - (rect.x + rect.width / 2)),
    dy: Math.round(center.y - (rect.y + rect.height / 2)),
  };
}

/** True when `rect` (in world units) doesn't fit whole inside `view`, less a margin, so the camera should frame it. */
export function outOfView(rect: Box, view: Box, margin = 24): boolean {
  return (
    rect.x < view.x + margin ||
    rect.y < view.y + margin ||
    rect.x + rect.width > view.x + view.width - margin ||
    rect.y + rect.height > view.y + view.height - margin
  );
}

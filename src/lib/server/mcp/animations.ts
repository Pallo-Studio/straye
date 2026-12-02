import { freezeAnimations } from "@straye/doc";
import { nameShim, type RenderPage } from "../render/page";

// CSS animations on the render page the renderer screenshots (src/lib/server/render). Keyframes are CSS, so they play
// under RENDER_CSP's script-src 'none' with no help; what the server adds is the seek. The page carries no script of
// its own, so freezeAnimations (@straye/doc motion-freeze.ts, self-contained for this) goes in as a page script
// through the DevTools protocol, like the shader renderer does (shaders.ts).

/** The expression that pauses every animation on the page and seeks it to `time` (ms), or to its poster time. */
export function animationPageScript(time?: number | null): string {
  const source = freezeAnimations.toString();
  const at = typeof time === "number" && Number.isFinite(time) ? JSON.stringify(Math.max(0, time)) : "null";
  return `(() => { ${nameShim(source)} return (${source})(document, ${at}); })()`;
}

/**
 * Seeks every animation on the page: to each one's poster time (its end state unless the layer set one), or all
 * of them to `time` in ms. A REST renderer replays it with the page on every later call, so stills keep the frame.
 */
export async function freezePageAnimations(page: RenderPage, time?: number | null): Promise<void> {
  await page.run(animationPageScript(time));
}

// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { splinePageScript } from "./spline-embeds";

// The draw step a live render tab runs (spline-embeds.ts drawSplines), against a stand-in runtime: a tab that stays
// open must not hold a WebGL context for every scene it has drawn.

describe("a live render tab's Spline layers", () => {
  it("become pictures once drawn, and give their WebGL context back", async () => {
    document.body.innerHTML = `<canvas data-embed-layer data-spline='{"scene":"https://a.test/s.splinecode"}' style="width: 40px"></canvas>`;
    const dispose = vi.fn();
    const stop = vi.fn();
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,AA==";
    HTMLImageElement.prototype.decode = async () => {};
    (window as unknown as { __strayeSpline: unknown }).__strayeSpline = {
      Application: class {
        load = async () => {};
        setZoom() {}
        stop = stop;
        dispose = dispose;
      },
    };
    // As the renderer runs it: one expression, evaluated in the page.
    const result = await new Function(`return ${splinePageScript("https://app.test")}`)();
    expect(result).toEqual({ layers: 1, drawn: 1, errors: [] });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(document.querySelector("canvas")).toBeNull();
    const picture = document.querySelector("img[data-embed-layer]") as HTMLImageElement;
    expect(picture.src).toBe("data:image/png;base64,AA==");
    expect(picture.style.width).toBe("40px");
  });
});

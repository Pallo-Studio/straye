import { describe, expect, it } from "vitest";
import { absoluteAssetUrls } from "./code-urls";

describe("image URLs in copied code", () => {
  it("makes uploaded images absolute, however the code quotes them", () => {
    const tailwind = `<div className="bg-[url('/api/assets/assets/f1/a.png')] bg-cover" />`;
    expect(absoluteAssetUrls(tailwind, "https://app.straye.dev")).toBe(
      `<div className="bg-[url('https://app.straye.dev/api/assets/assets/f1/a.png')] bg-cover" />`,
    );
    const jsx = `backgroundImage: 'url("/api/assets/assets/f1/a.png")'`;
    expect(absoluteAssetUrls(jsx, "http://localhost:5174/")).toBe(
      `backgroundImage: 'url("http://localhost:5174/api/assets/assets/f1/a.png")'`,
    );
    expect(absoluteAssetUrls("url(/api/assets/x.png)", "https://a.test")).toBe("url(https://a.test/api/assets/x.png)");
    expect(absoluteAssetUrls(`style="background-image: url(&quot;/api/assets/x.png&quot;)"`, "https://a.test")).toBe(
      `style="background-image: url(&quot;https://a.test/api/assets/x.png&quot;)"`,
    );
  });

  it("leaves other URLs and text alone", () => {
    const code = `<img src="https://cdn.test/api/assets/x.png" /> see /api/assets/ in the docs`;
    expect(absoluteAssetUrls(code, "https://a.test")).toBe(code);
  });
});

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { SPLINE_RUNTIME_VERSION, SPLINE_SCRIPT_INTEGRITY } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { classicSplineRuntime, splineScript } from "./spline-runtime";

// The Spline runtime the app serves (spline-runtime.ts): the installed package's WebGL build as a classic script,
// and the SRI hash the editor and the render page load it with.

describe("the served Spline runtime", () => {
  it("is the installed pinned build, whose hash is the one the app checks", () => {
    const { integrity, version, source } = splineScript();
    expect(version).toBe(SPLINE_RUNTIME_VERSION);
    expect(integrity).toBe(SPLINE_SCRIPT_INTEGRITY);
    expect(source.startsWith("(function () {")).toBe(true);
    expect(source).toContain("globalThis.__strayeSpline = {");
    expect(source).toContain('"Application": ');
  });

  it("loads the modules the runtime imports on demand from its own folder, never Spline's CDN", () => {
    const { source } = splineScript();
    expect(source).not.toMatch(/import\.meta/);
    expect(source).not.toMatch(/import\("\.\//);
    for (const name of ["physics", "bevel", "opentype", "navmesh"])
      expect(source).toContain(`import(new URL("./${name}.js", __strayeSplineBase).href)`);
    // The CDN defaults stay in the code, but only for when wasmPath is unset, which the app never leaves it.
    const require = createRequire(import.meta.url);
    const build = dirname(require.resolve("@splinetool/runtime"));
    for (const file of ["physics.wasm", "hana-ui.wasm", "smaa-area.png"])
      expect(readFileSync(join(build, file)).byteLength).toBeGreaterThan(0);
  });

  it("turns an ES module's exports into a classic script's global, and refuses a build of another shape", () => {
    const classic = classicSplineRuntime(
      'var a=1,b=function(){return import("./x.js")};const u=import.meta.url;export{a as Application,b};',
    );
    expect(classic).toContain('import(new URL("./x.js", __strayeSplineBase).href)');
    expect(classic).toContain("const u=__strayeSplineBase;");
    expect(classic).toContain('globalThis.__strayeSpline = { "Application": a, "b": b };');
    const run = new Function("document", "location", `${classic}; return globalThis.__strayeSpline;`);
    const made = run({ currentScript: { src: "https://app.test/vendor/spline/1/spline.js" } }, { href: "" });
    expect(made.Application).toBe(1);
    expect(() => classicSplineRuntime("var a=1;")).toThrow(/export list/);
    expect(() => classicSplineRuntime("export const b=2;var a=1;export{a};")).toThrow(/export besides its last line/);
  });
});

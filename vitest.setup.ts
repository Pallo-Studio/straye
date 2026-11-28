import { provideBooleanEngine, provideShaderLibrary } from "@straye/doc";
import { SHADER_FIT_OPTIONS, SHADER_SOURCES, shaderNoiseTexture } from "@straye/doc/shader-library";

// The editor loads paper.js and the shader library when a file needs them; tests have them from the start, as the
// server does (@straye/doc engines.ts). paper.js only where there is no DOM: given one (happy-dom), it looks for a
// real canvas as it loads, and those tests never draw booleans.
provideShaderLibrary({ sources: SHADER_SOURCES, fit: SHADER_FIT_OPTIONS, noise: shaderNoiseTexture });
if (typeof document === "undefined") {
  const paper = await import("paper/dist/paper-core");
  provideBooleanEngine(paper.default);
}

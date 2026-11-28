import paper from "paper/dist/paper-core";
import { provideBooleanEngine } from "./boolean";
import { provideShaderLibrary } from "./shader";
import { SHADER_FIT_OPTIONS, SHADER_SOURCES, shaderNoiseTexture } from "./shader-library";

// The doc model's two heavy parts, loaded up front: paper.js for boolean groups (boolean.ts) and the Paper Shaders
// library for shader fills (shader.ts). The editor loads each when a file needs it, so a page without booleans or
// shaders never downloads them; the server and tests have no reason to wait, and call this once at startup.

let installed = false;

export function installDocEngines(): void {
  if (installed) return;
  installed = true;
  provideBooleanEngine(paper);
  provideShaderLibrary({ sources: SHADER_SOURCES, fit: SHADER_FIT_OPTIONS, noise: shaderNoiseTexture });
}

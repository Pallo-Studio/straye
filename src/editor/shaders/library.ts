import { loadShaderLibrary, onShaderLibraryReady, shaderLibraryReady } from "@straye/doc";
import { useEffect, useSyncExternalStore } from "react";

// The shader library (Paper Shaders' fragment shaders and presets) loads when it is needed: a file with a shader
// fill, the shader picker, a shader fill being added (@straye/doc shader.ts). These are the editor's handles on it.

/** Whether the shader library has loaded; re-renders when it does. `load` asks for it as the component mounts. */
export function useShaderLibrary(load = false): boolean {
  const ready = useSyncExternalStore(onShaderLibraryReady, shaderLibraryReady, shaderLibraryReady);
  useEffect(() => {
    if (load && !ready) void loadShaderLibrary();
  }, [load, ready]);
  return ready;
}

/**
 * Runs `fn` now if the library is here (or `needed` is false), else once it has loaded (the first shader added in a
 * session).
 */
export function withShaderLibrary(fn: () => void, needed = true): void {
  if (!needed || shaderLibraryReady()) fn();
  else void loadShaderLibrary().then(fn);
}

import { type NodeData, type ShaderFill, shaderDef } from "@straye/doc";
import { useEffect } from "react";
import { type EditorStore, useEditor, useView } from "../store";

// Pictures for shader fills. Image filters draw the picture as it is; the logo shaders (liquid metal, gem smoke,
// heatmap) draw it only after the library's own pre-processing, which runs in the browser. Both the original and
// the processed picture go to R2 through the room's upload route, like image fills, so the fill can be drawn
// anywhere (the render page, exports) without processing again, and copied code still names the original.

/** The library's pre-processing for a logo shader. */
export async function processShaderImage(shader: string, source: Blob | string): Promise<Blob> {
  const library = await import("@paper-design/shaders");
  const input = typeof source === "string" ? source : new File([source], "image", { type: source.type });
  if (shader === "liquid-metal") return (await library.toProcessedLiquidMetal(input)).pngBlob;
  if (shader === "gem-smoke") return (await library.toProcessedGemSmoke(input)).pngBlob;
  if (shader === "heatmap") return (await library.toProcessedHeatmap(input)).blob;
  throw new Error(`${shader} takes its picture as it is.`);
}

/** A fill with a new picture: uploaded, and processed first for logo shaders. */
export async function withShaderImage(store: EditorStore, fill: ShaderFill, file: Blob): Promise<ShaderFill> {
  if (!store.upload) throw new Error("Uploads aren't available in this file.");
  const def = shaderDef(fill.shader);
  const image = await store.upload(file);
  const next: ShaderFill = { ...fill, params: { ...fill.params, image } };
  delete next.processed;
  if (def?.processed) next.processed = await store.upload(await processShaderImage(fill.shader, file));
  return next;
}

const pending = new Set<string>();

/**
 * A logo shader whose picture came without its processed copy (an agent set params.image, or a paste) gets one made
 * here, once, by an editor who can write the file.
 */
export function useProcessedImage(node: NodeData) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const fill = node.shader;
  const def = fill ? shaderDef(fill.shader) : null;
  const image = typeof fill?.params.image === "string" ? fill.params.image : "";
  const needed = !!def?.processed && !!image && !fill?.processed && !readOnly;
  useEffect(() => {
    if (!needed || !fill || !store.upload) return;
    const key = `${node.id}|${fill.shader}|${image}`;
    if (pending.has(key)) return;
    pending.add(key);
    void (async () => {
      try {
        const processed = await store.upload?.(await processShaderImage(fill.shader, image));
        const current = store.node(node.id)?.shader;
        // Only if the fill still wants this picture: someone may have changed it meanwhile.
        if (!processed || !current || current.shader !== fill.shader || current.params.image !== image) return;
        store.edit((doc) => doc.setShader([node.id], { ...current, processed }));
      } catch (error) {
        store.onError?.(error);
      } finally {
        pending.delete(key);
      }
    })();
  }, [needed, fill, image, node.id, store]);
}

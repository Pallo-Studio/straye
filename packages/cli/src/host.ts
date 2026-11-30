import { type DocIO, hostDocOp } from "../../../src/lib/server/mcp/doc-host";
import type { RenderFont } from "../../../src/lib/server/mcp/room-rpc";
import type { ToolHost } from "../../../src/lib/server/mcp/tools";
import { fromBase64, type Service, toBase64 } from "./service";

// The tools' host on the person's own machine (src/lib/server/mcp/tools.ts ToolHost). The doc ops agents call most
// run here (src/lib/server/mcp/doc-host.ts), on docs read from and pushed to the service. The rest go to the service:
// moving and copying across pages and render pages (docOp), stored images, and the ops on file and team data
// (convex/mcp.ts). The renderer is the cloud's, so tools that draw are sent there whole (index.ts).

/** The service's /mcp/local requests, as doc-host reads and writes docs. */
export function serviceIO(svc: Service): DocIO {
  return {
    async read(fileId, doc) {
      const { state } = await svc.request<{ state: string }>({ type: "read", fileId, doc });
      return fromBase64(state);
    },
    async push(fileId, doc, update) {
      await svc.request({ type: "push", fileId, doc, update: toBase64(update) });
    },
    async publish(fileId, pageId) {
      await svc.request({ type: "publish", fileId, pageId });
    },
    fonts: (fileId) => svc.request<RenderFont[]>({ type: "fonts", fileId }),
    remote: (fileId, op, args) => svc.request({ type: "docOp", fileId, op, args }),
  };
}

export function localHost(svc: Service, appOrigin: string): ToolHost {
  return {
    op: (op, args) => svc.request({ type: "op", op, args }),
    docOp: hostDocOp(serviceIO(svc)),
    storeImage: (fileId, _keyId, dataUrl) => svc.request({ type: "storeImage", fileId, dataUrl }),
    async storeAsset() {
      throw new Error("Storing files runs in the cloud.");
    },
    async storeExport() {
      throw new Error("Exports run in the cloud.");
    },
    async readAsset(url) {
      const found = await svc.request<{ bytes: string; contentType: string } | "missing" | null>({
        type: "readAsset",
        url,
      });
      if (!found || found === "missing") return found;
      return { bytes: fromBase64(found.bytes), contentType: found.contentType };
    },
    renderer: null,
    appOrigin,
    siteOrigin: svc.url,
  };
}

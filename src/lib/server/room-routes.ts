// Paths and names for the rooms of a file (rooms.ts routes, file-shell.ts, page-room.ts). Pure, so routing is tested
// without Cloudflare.
//
//   /api/rooms/:fileId/shell              the file's FileShell: shell doc and the file's presence
//   /api/rooms/:fileId/pages/:pageId      the file's PageRoom for one page

/** The Durable Object name of a file's shell. */
export const shellRoomName = (fileId: string) => `shell:${fileId}`;
/** The Durable Object name of one page's room. */
export const pageRoomName = (fileId: string, pageId: string) => `page:${fileId}:${pageId}`;

const ID = /^[\w-]{1,64}$/;

export const isRoomId = (id: string) => ID.test(id);

/** A room route's parts: the file, the action after it, and for page sockets the page. Null for no file. */
export function parseRoomPath(pathname: string): { fileId: string; action: string; pageId?: string } | null {
  const [, api, rooms, fileId, action = "", pageId] = pathname.split("/");
  if (api !== "api" || rooms !== "rooms" || !fileId || !/^[\w-]+$/.test(fileId)) return null;
  if (action === "pages") {
    if (!pageId || !ID.test(pageId)) return null;
    return { fileId, action, pageId };
  }
  return { fileId, action };
}

/** The sockets of a file: its shell and its pages. */
export const isRoomSocket = (action: string) => action === "shell" || action === "pages";

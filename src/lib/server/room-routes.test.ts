import { describe, expect, it } from "vitest";
import { moveAssetUrls } from "./clone-assets";
import { isRoomSocket, pageRoomName, parseRoomPath, shellRoomName } from "./room-routes";

describe("room paths", () => {
  it("read the file, the action and a page", () => {
    expect(parseRoomPath("/api/rooms/file1")).toEqual({ fileId: "file1", action: "" });
    expect(parseRoomPath("/api/rooms/file1/shell")).toEqual({ fileId: "file1", action: "shell" });
    expect(parseRoomPath("/api/rooms/file1/pages/p_1-a")).toEqual({
      fileId: "file1",
      action: "pages",
      pageId: "p_1-a",
    });
    expect(parseRoomPath("/api/rooms/file1/versions")).toEqual({ fileId: "file1", action: "versions" });
  });

  it("refuse what isn't a file or a page", () => {
    expect(parseRoomPath("/api/rooms/")).toBeNull();
    expect(parseRoomPath("/api/rooms/../x")).toBeNull();
    expect(parseRoomPath("/api/rooms/file1/pages")).toBeNull();
    expect(parseRoomPath("/api/rooms/file1/pages/a%2Fb")).toBeNull();
    expect(parseRoomPath(`/api/rooms/file1/pages/${"p".repeat(65)}`)).toBeNull();
    expect(parseRoomPath("/api/other/file1")).toBeNull();
  });

  it("name the shell and each page room of a file", () => {
    expect(shellRoomName("file1")).toBe("shell:file1");
    expect(pageRoomName("file1", "p1")).toBe("page:file1:p1");
    expect(isRoomSocket("shell")).toBe(true);
    expect(isRoomSocket("pages")).toBe(true);
    expect(isRoomSocket("versions")).toBe(false);
  });
});

describe("cloning a file's uploads", () => {
  it("moves the source's asset URLs to the copy and lists them once", () => {
    const a = "0123456789abcdef01234567.png";
    const json = JSON.stringify({
      fill: `url(/api/assets/assets/src1/${a})`,
      again: `/api/assets/assets/src1/${a}`,
      other: "/api/assets/assets/elsewhere/fedcba9876543210fedcba98.png",
    });
    const moved = moveAssetUrls(json, "src1", "copy1");
    expect(moved.assets).toEqual([a]);
    expect(moved.json).toContain(`/api/assets/assets/copy1/${a}`);
    expect(moved.json).not.toContain("/api/assets/assets/src1/");
    expect(moved.json).toContain("/api/assets/assets/elsewhere/");
  });
});

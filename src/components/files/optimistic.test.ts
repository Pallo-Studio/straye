import type { OptimisticLocalStore } from "convex/browser";
import { type FunctionReference, getFunctionName } from "convex/server";
import { describe, expect, it } from "vitest";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { FileView } from "../../../convex/files";
import { archiveFiles, moveFiles, renameFile, toggleFavorite } from "./optimistic";

/** The loaded queries of a tab, as Convex's local store hands them to an optimistic update. */
function fakeStore() {
  const rows = new Map<string, { name: string; args: Record<string, unknown>; value: unknown }>();
  const key = (query: FunctionReference<"query">, args: Record<string, unknown>) =>
    `${getFunctionName(query)}|${JSON.stringify(args)}`;
  const store = {
    getQuery: (query: FunctionReference<"query">, args: Record<string, unknown> = {}) =>
      rows.get(key(query, args))?.value,
    getAllQueries: (query: FunctionReference<"query">) =>
      [...rows.values()].filter((row) => row.name === getFunctionName(query)),
    setQuery: (query: FunctionReference<"query">, args: Record<string, unknown>, value: unknown) =>
      rows.set(key(query, args), { name: getFunctionName(query), args, value }),
  };
  return {
    store: store as unknown as OptimisticLocalStore,
    load: (query: FunctionReference<"query">, args: Record<string, unknown>, value: unknown) =>
      store.setQuery(query, args, value),
    read: <T>(query: FunctionReference<"query">, args: Record<string, unknown> = {}) =>
      store.getQuery(query, args) as T,
  };
}

const fileId = (n: number) => `file${n}` as Id<"files">;
const folderId = (n: number) => `folder${n}` as Id<"folders">;

function file(n: number, extra: Partial<FileView> = {}): FileView {
  return {
    _id: fileId(n),
    name: `File ${n}`,
    folderId: null,
    createdAt: n,
    lastEditedAt: n,
    lastOpenedAt: null,
    createdByName: "Tamsin",
    archivedAt: null,
    archivedByName: null,
    isScratchpad: false,
    isFavorite: false,
    thumbnailUrl: null,
    thumbnailAt: null,
    thumbnailFormat: 1,
    lastEditor: null,
    ...extra,
  };
}

describe("optimistic file actions", () => {
  it("rename the file everywhere it is shown, favorites included", () => {
    const { store, load, read } = fakeStore();
    load(api.files.recents, {}, [file(1), file(2)]);
    load(api.files.get, { fileId: fileId(1) }, file(1));
    load(api.favorites.list, {}, [{ fileId: fileId(1), name: "File 1" }]);
    renameFile(store, { fileId: fileId(1), name: "  Brief " });
    expect(read<FileView[]>(api.files.recents).map((row) => row.name)).toEqual(["Brief", "File 2"]);
    expect(read<FileView>(api.files.get, { fileId: fileId(1) }).name).toBe("Brief");
    expect(read<{ name: string }[]>(api.favorites.list)).toEqual([{ fileId: fileId(1), name: "Brief" }]);
  });

  it("flip a favorite and add it at the end of the sidebar's list, or take it off", () => {
    const { store, load, read } = fakeStore();
    load(api.files.inFolder, {}, [file(1), file(2, { isFavorite: true })]);
    load(api.favorites.list, {}, [{ fileId: fileId(2), name: "File 2" }]);
    toggleFavorite(store, { fileId: fileId(1) });
    expect(read<FileView[]>(api.files.inFolder).map((row) => row.isFavorite)).toEqual([true, true]);
    expect(read<{ fileId: string }[]>(api.favorites.list).map((row) => row.fileId)).toEqual([fileId(2), fileId(1)]);
    toggleFavorite(store, { fileId: fileId(2) });
    expect(read<{ fileId: string }[]>(api.favorites.list).map((row) => row.fileId)).toEqual([fileId(1)]);
  });

  it("take archived files out of Recents and Files but keep them in search, marked", () => {
    const { store, load, read } = fakeStore();
    load(api.files.recents, {}, [file(1), file(2)]);
    load(api.files.search, { q: "file" }, [file(1), file(2)]);
    archiveFiles(store, { fileIds: [fileId(1)] });
    expect(read<FileView[]>(api.files.recents).map((row) => row._id)).toEqual([fileId(2)]);
    const search = read<FileView[]>(api.files.search, { q: "file" });
    expect(search.map((row) => row.archivedAt !== null)).toEqual([true, false]);
  });

  it("move files between loaded folders, in creation order, and follow the counts", () => {
    const { store, load, read } = fakeStore();
    load(api.files.inFolder, {}, [file(3)]);
    load(api.files.inFolder, { folderId: folderId(1) }, [
      file(1, { folderId: folderId(1) }),
      file(5, { folderId: folderId(1) }),
    ]);
    load(api.folders.all, {}, [
      { _id: folderId(1), name: "Clients", fileCount: 2 },
      { _id: folderId(2), name: "Empty", fileCount: 0 },
    ]);
    moveFiles(store, { fileIds: [fileId(3)], folderId: folderId(1) });
    expect(read<FileView[]>(api.files.inFolder).map((row) => row._id)).toEqual([]);
    const clients = read<FileView[]>(api.files.inFolder, { folderId: folderId(1) });
    expect(clients.map((row) => row._id)).toEqual([fileId(1), fileId(3), fileId(5)]);
    expect(clients[1]?.folderId).toBe(folderId(1));
    expect(read<{ fileCount: number }[]>(api.folders.all).map((row) => row.fileCount)).toEqual([3, 0]);

    moveFiles(store, { fileIds: [fileId(1)], folderId: folderId(2) });
    expect(read<{ fileCount: number }[]>(api.folders.all).map((row) => row.fileCount)).toEqual([2, 1]);
  });
});

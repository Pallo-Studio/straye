import type { OptimisticLocalStore } from "convex/browser";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { FileView } from "../../../convex/files";

// What the dashboard shows the moment a file action is taken, before the server answers. Convex applies these to the
// queries already loaded in the tab and drops them when the mutation's own result arrives (or it fails, which puts
// everything back as it was), so they only need to be a good guess of what the server will send.

/** Every loaded query that lists files the way the dashboard shows them. */
const LISTS = [api.files.recents, api.files.inFolder, api.files.search, api.files.archived] as const;

/** Rewrites every loaded file list (and the editor's file lookup) with `change`; null drops the file from lists. */
function eachFile(store: OptimisticLocalStore, change: (file: FileView) => FileView | null) {
  for (const query of LISTS) {
    for (const { args, value } of store.getAllQueries(query)) {
      if (!value) continue;
      store.setQuery(
        query,
        args,
        value.flatMap((file) => {
          const next = change(file);
          return next ? [next] : [];
        }),
      );
    }
  }
  for (const { args, value } of store.getAllQueries(api.files.get)) {
    if (!value) continue;
    const next = change(value);
    // A file gone from the lists still opens in the editor (archived ones say so), so the lookup keeps it.
    if (next) store.setQuery(api.files.get, args, next);
  }
}

/** The file as some loaded query already shows it. */
function findFile(store: OptimisticLocalStore, fileId: Id<"files">): FileView | undefined {
  for (const query of LISTS) {
    for (const { value } of store.getAllQueries(query)) {
      const file = value?.find((row) => row._id === fileId);
      if (file) return file;
    }
  }
  for (const { value } of store.getAllQueries(api.files.get)) if (value?._id === fileId) return value;
  return undefined;
}

export function renameFile(store: OptimisticLocalStore, { fileId, name }: { fileId: Id<"files">; name: string }) {
  const trimmed = name.trim();
  if (!trimmed) return;
  eachFile(store, (file) => (file._id === fileId ? { ...file, name: trimmed } : file));
  for (const { args, value } of store.getAllQueries(api.favorites.list)) {
    if (!value) continue;
    store.setQuery(
      api.favorites.list,
      args,
      value.map((row) => (row.fileId === fileId ? { ...row, name: trimmed } : row)),
    );
  }
}

export function toggleFavorite(store: OptimisticLocalStore, { fileId }: { fileId: Id<"files"> }) {
  const file = findFile(store, fileId);
  // Nothing loaded says whether it is a favorite now, so there is nothing safe to flip.
  if (!file) return;
  const on = !file.isFavorite;
  eachFile(store, (row) => (row._id === fileId ? { ...row, isFavorite: on } : row));
  for (const { args, value } of store.getAllQueries(api.favorites.list)) {
    if (!value) continue;
    const rest = value.filter((row) => row.fileId !== fileId);
    // The sidebar lists favorites oldest first, so a new one goes at the end.
    store.setQuery(api.favorites.list, args, on ? [...rest, { fileId, name: file.name }] : rest);
  }
}

/** Archived and deleted files leave Recents, Files and the sidebar's favorites at once. */
function leaveLists(store: OptimisticLocalStore, fileIds: Id<"files">[], archivedAt: number | null) {
  const gone = new Set<string>(fileIds);
  for (const query of [api.files.recents, api.files.inFolder] as const) {
    for (const { args, value } of store.getAllQueries(query)) {
      if (!value) continue;
      store.setQuery(
        query,
        args,
        value.filter((file) => !gone.has(file._id)),
      );
    }
  }
  for (const { args, value } of store.getAllQueries(api.favorites.list)) {
    if (!value) continue;
    store.setQuery(
      api.favorites.list,
      args,
      value.filter((row) => !gone.has(row.fileId)),
    );
  }
  // Search shows archived files too (it says so), so an archived one stays there marked; a deleted one goes.
  for (const { args, value } of store.getAllQueries(api.files.search)) {
    if (!value) continue;
    store.setQuery(
      api.files.search,
      args,
      value.flatMap((file) => {
        if (!gone.has(file._id)) return [file];
        return archivedAt === null ? [] : [{ ...file, archivedAt }];
      }),
    );
  }
}

export function archiveFiles(store: OptimisticLocalStore, { fileIds }: { fileIds: Id<"files">[] }) {
  leaveLists(store, fileIds, Date.now());
}

export function removeFiles(store: OptimisticLocalStore, { fileIds }: { fileIds: Id<"files">[] }) {
  leaveLists(store, fileIds, null);
  const gone = new Set<string>(fileIds);
  for (const { args, value } of store.getAllQueries(api.files.archived)) {
    if (!value) continue;
    store.setQuery(
      api.files.archived,
      args,
      value.filter((file) => !gone.has(file._id)),
    );
  }
}

/**
 * Moved files leave the folder they were in and join the one they went to, if it is loaded; everywhere else they
 * show their new place, and the folder tiles' counts follow.
 */
export function moveFiles(
  store: OptimisticLocalStore,
  { fileIds, folderId }: { fileIds: Id<"files">[]; folderId?: Id<"folders"> },
) {
  const target = folderId ?? null;
  const moving = new Set<string>(fileIds);
  const moved: FileView[] = [];
  const from = new Map<Id<"folders">, number>();
  for (const fileId of moving) {
    const file = findFile(store, fileId as Id<"files">);
    if (!file || file.isScratchpad || file.folderId === target) continue;
    moved.push({ ...file, folderId: target });
    if (file.folderId) from.set(file.folderId, (from.get(file.folderId) ?? 0) + 1);
  }
  if (moved.length === 0) return;

  for (const { args, value } of store.getAllQueries(api.files.inFolder)) {
    if (!value) continue;
    const here = args.folderId ?? null;
    const stay = value.filter((file) => !moving.has(file._id));
    if (here !== target) {
      store.setQuery(api.files.inFolder, args, stay);
      continue;
    }
    // The server lists a folder in the order its files were made.
    const arrivals = moved.filter((file) => !stay.some((row) => row._id === file._id));
    store.setQuery(
      api.files.inFolder,
      args,
      [...stay, ...arrivals].sort((a, b) => a.createdAt - b.createdAt),
    );
  }
  const place = (file: FileView) => (moving.has(file._id) && !file.isScratchpad ? { ...file, folderId: target } : file);
  for (const query of [api.files.recents, api.files.search] as const) {
    for (const { args, value } of store.getAllQueries(query)) {
      if (value) store.setQuery(query, args, value.map(place));
    }
  }
  for (const { args, value } of store.getAllQueries(api.files.get)) {
    if (value) store.setQuery(api.files.get, args, place(value));
  }
  for (const { args, value } of store.getAllQueries(api.folders.all)) {
    if (!value) continue;
    store.setQuery(
      api.folders.all,
      args,
      value.map((folder) => {
        const out = from.get(folder._id) ?? 0;
        const into = folder._id === target ? moved.length : 0;
        return out || into ? { ...folder, fileCount: Math.max(0, folder.fileCount - out + into) } : folder;
      }),
    );
  }
}

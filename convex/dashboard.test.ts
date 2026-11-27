import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = {
  "tamsin@straye.dev": "admin",
  "soren@straye.dev": "editor",
} as const;

// The narrower reads behind the dashboard must answer exactly what the wider ones did.
describe("Dashboard reads", () => {
  it("find the caller's own Scratchpad, the same one Recents leads with", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const tamsin = users["tamsin@straye.dev"].as;
    const soren = users["soren@straye.dev"].as;
    await tamsin.mutation(api.members.touch, {});
    await soren.mutation(api.members.touch, {});

    const mine = await soren.query(api.files.scratchpad, {});
    const lead = (await soren.query(api.files.recents, {}))[0];
    expect(lead?.isScratchpad).toBe(true);
    expect(mine).toEqual({ _id: lead?._id, name: lead?.name });
    // Someone else's Scratchpad never answers.
    expect((await tamsin.query(api.files.scratchpad, {}))?._id).not.toBe(mine?._id);
  });

  it("look up one file just as the lists show it", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const tamsin = users["tamsin@straye.dev"].as;
    const soren = users["soren@straye.dev"].as;
    const fileId = await soren.mutation(api.files.create, { name: "Brief" });
    await t.run((ctx) => ctx.db.patch(fileId, { lastEditedBy: users["tamsin@straye.dev"].userId }));
    await tamsin.mutation(api.favorites.toggle, { fileId });

    const listed = (await tamsin.query(api.files.inFolder, {})).find((file) => file._id === fileId);
    const one = await tamsin.query(api.files.get, { fileId });
    expect(one).toEqual(listed);
    expect(one?.isFavorite).toBe(true);
    expect(one?.createdByName).toBe(listed?.createdByName);
    expect(one?.lastEditor?.name).toBeTruthy();
    // Favorites are per person.
    expect((await soren.query(api.files.get, { fileId }))?.isFavorite).toBe(false);

    await soren.mutation(api.files.archive, { fileIds: [fileId] });
    const archived = (await tamsin.query(api.files.archived, {})).find((file) => file._id === fileId);
    expect(await tamsin.query(api.files.get, { fileId })).toEqual(archived);
  });

  it("count each folder's live files", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const soren = users["soren@straye.dev"].as;
    const clients = await soren.mutation(api.folders.create, { name: "Clients" });
    const empty = await soren.mutation(api.folders.create, { name: "Empty" });
    const a = await soren.mutation(api.files.create, { folderId: clients, name: "A" });
    await soren.mutation(api.files.create, { folderId: clients, name: "B" });
    await soren.mutation(api.files.create, { name: "Loose" });
    await soren.mutation(api.files.archive, { fileIds: [a] });

    const counts = Object.fromEntries(
      (await soren.query(api.folders.all, {})).map((folder) => [folder._id, folder.fileCount]),
    );
    expect(counts).toEqual({ [clients]: 1, [empty]: 0 });
  });
});

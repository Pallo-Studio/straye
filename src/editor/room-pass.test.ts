import { describe, expect, it } from "vitest";
import { forgetPrimedPasses, type Pass, primeRoomPass, seedRoomPass, takePrimedPass } from "./room-pass";

const pass = (token: string, life = 600_000): Pass => ({ token, expiresAt: Date.now() + life, role: "editor" });

describe("primed room passes", () => {
  it("hands a primed pass to the room once", async () => {
    primeRoomPass("a", async () => pass("one"));
    expect((await takePrimedPass("a"))?.token).toBe("one");
    expect(await takePrimedPass("a")).toBeNull();
  });

  it("mints at most once while a recent one is held", async () => {
    let minted = 0;
    const mint = async () => pass(`p${++minted}`);
    primeRoomPass("b", mint);
    primeRoomPass("b", mint);
    expect(minted).toBe(1);
    await takePrimedPass("b");
  });

  it("drops passes that are about to run out", async () => {
    seedRoomPass("c", pass("short", 30_000));
    expect(await takePrimedPass("c")).toBeNull();
  });

  it("drops a mint still on its way when the person changes", async () => {
    let resolve: (value: Pass) => void = () => {};
    primeRoomPass("d", () => new Promise<Pass>((done) => (resolve = done)));
    const taken = takePrimedPass("d");
    forgetPrimedPasses();
    resolve(pass("old user"));
    expect(await taken).toBeNull();
  });
});

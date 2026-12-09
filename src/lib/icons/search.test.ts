import { CanvasDoc, iconSpec, unmodifiedIcon } from "@straye/doc";
import { beforeAll, describe, expect, it } from "vitest";
import { buildIndex, type IconIndex, iconByName, loadIconSet, nearNames, scoreIcon, searchIcons } from "./search";

let lucide: IconIndex;
let huge: IconIndex;

beforeAll(async () => {
  lucide = buildIndex(await loadIconSet("lucide"));
  huge = buildIndex(await loadIconSet("hugeicons"));
});

describe("icon data", () => {
  it("carries its licence and package", () => {
    expect(lucide.data).toMatchObject({ set: "lucide", license: "ISC", package: "lucide-react", strokeWidth: 2 });
    expect(huge.data).toMatchObject({
      set: "hugeicons",
      license: "MIT",
      package: "@hugeicons/react",
      strokeWidth: 1.5,
    });
    expect(lucide.data.icons.length).toBeGreaterThan(1500);
    expect(huge.data.icons.length).toBeGreaterThan(4000);
  });

  it("names components as their packages export them", () => {
    expect(iconByName(lucide, "arrow-up-right")?.component).toBe("ArrowUpRight");
    expect(iconByName(huge, "home-01")?.component).toBe("Home01Icon");
  });
});

describe("icon search", () => {
  it("puts the exact name first", () => {
    expect(searchIcons(lucide, "search").hits[0]?.name).toBe("search");
    expect(searchIcons(lucide, "arrow right").hits[0]?.name).toBe("arrow-right");
  });

  it("finds icons by their tags", () => {
    // "magnifying glass" is a tag on Lucide's search icon, not its name.
    const names = searchIcons(lucide, "magnifying glass", { limit: 10 }).hits.map((hit) => hit.name);
    expect(names).toContain("search");
  });

  it("prefers icons whose search words lead with the term", () => {
    // Lucide renamed home to house; dock is also tagged home, further down its words.
    expect(searchIcons(lucide, "home").hits[0]?.name).toBe("house");
  });

  it("needs every term to match", () => {
    const { hits } = searchIcons(lucide, "user plus");
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(`${hit.name} ${hit.tags.join(" ")}`).toMatch(/user/);
    expect(searchIcons(lucide, "zzqx").total).toBe(0);
  });

  it("ranks name parts over search words, and earlier parts over later ones", () => {
    const terms = (name: string, words = "") => ({ name: name.split("-"), words: words.split(" ").filter(Boolean) });
    expect(scoreIcon("user-plus", terms("user-plus"), ["user"])).toBeGreaterThan(
      scoreIcon("circle-user", terms("circle-user"), ["user"]),
    );
    expect(scoreIcon("circle-user", terms("circle-user"), ["user"])).toBeGreaterThan(
      scoreIcon("contact", terms("contact", "user person"), ["user"]),
    );
  });

  it("pages through every icon for an empty query", () => {
    const first = searchIcons(lucide, "", { limit: 50 });
    expect(first.total).toBe(lucide.data.icons.length);
    expect(searchIcons(lucide, "", { limit: 50, offset: 50 }).hits[0]?.name).toBe(lucide.data.icons[50]?.[0]);
  });

  it("is quick over the biggest set", () => {
    const started = performance.now();
    for (const query of ["home", "arrow", "user circle", "calendar check", "s"]) searchIcons(huge, query);
    expect((performance.now() - started) / 5).toBeLessThan(50);
  });

  it("suggests near names", () => {
    expect(nearNames(lucide, "searc")).toContain("search");
    expect(nearNames(lucide, "rockett")).toContain("rocket");
    expect(nearNames(lucide, "arrow")).toHaveLength(5);
  });
});

describe("inserting icons", () => {
  it("inserts a searched icon as an unmodified, recolourable SVG", () => {
    const hit = searchIcons(lucide, "heart").hits[0];
    if (!hit) throw new Error("no heart");
    const doc = new CanvasDoc();
    const pageId = doc.createPage("Page 1");
    const board = doc.createArtboard(pageId, { styles: { width: 400, height: 200 } });
    const id = doc.createNode(iconSpec({ ...hit, size: 32, color: "var(--color-accent)" }), { parentId: board });
    const node = doc.requireNode(id);
    expect(node.svg).toContain(hit.body);
    expect(node.styles.color).toBe("var(--color-accent)");
    expect(unmodifiedIcon(node)?.component).toBe("Heart");
  });
});

describe("Tabler and Reicon data", () => {
  it("loads both, searchable, with their packages' component names", async () => {
    const tabler = buildIndex(await loadIconSet("tabler"));
    const reicon = buildIndex(await loadIconSet("reicon"));
    expect(tabler.data).toMatchObject({ set: "tabler", license: "MIT", package: "@tabler/icons-react" });
    expect(reicon.data).toMatchObject({ set: "reicon", license: "MIT", package: "reicon-react" });
    expect(tabler.data.icons.length).toBeGreaterThan(5000);
    expect(reicon.data.icons.length).toBeGreaterThan(2500);
    expect(iconByName(tabler, "arrow-up-right")?.component).toBe("IconArrowUpRight");
    expect(iconByName(reicon, "home")?.component).toBe("Home");
    expect(searchIcons(tabler, "search").hits[0]?.name).toBe("search");
    expect(searchIcons(reicon, "home").hits[0]?.name).toBe("home");
    // Two sets of several MB each: parsing them takes seconds on a busy machine.
  }, 30_000);
});

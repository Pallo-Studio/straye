import {
  type ComponentProperty,
  type ComponentPropertyType,
  type Constraint,
  grid,
  liftTransformStyles,
  type NodeSpec,
  normalizeTransform,
  normalizeValue,
  type Override,
  RUN_PROPS,
  type RunStyles,
  richRuns,
  SCENE_DEFAULTS,
  type Scene3d,
  type StyleInput,
  type TextRun,
  TRANSFORM_DEFAULTS,
} from "@straye/doc";
import type {
  Color,
  Effect,
  FigmaMessage,
  GridTrackSize,
  GridTrackSizing,
  Guid,
  Matrix,
  Matrix4,
  NodeChange,
  NumberValue,
  Paint,
  Path,
} from "./types";

// Figma's copied nodes (a decoded clipboard Message, see decode.ts) as Straye node specs, ready for insertSpecs.
// Figma keeps nodes flat, each naming its parent and a fractional position among its siblings; every transform is
// relative to the parent (groups are frames flagged resizeToFit). Mapping:
//   frames, groups, sections  frames; auto layout becomes flex (direction, gap, padding, alignment, wrap, hug and
//                             fill sizing); clip content becomes overflow hidden
//   rectangles, ellipses      rectangles (ellipses with a 50% radius); arcs and donuts go the vector way
//   vectors, booleans, stars, polygons, lines   svg nodes drawn from Figma's own fill and stroke geometry
//   text                      text with its font, size, weight, line height, letter spacing, case, decoration
//   fills                     colours, linear, radial and angular gradients, images (as cover, contain or tile)
//   strokes                   outlines offset to sit inside, centred or outside; per-side weights become borders
//   effects                   box shadows (text shadows on text), layer and background blur
//   components                a main copied along becomes a main (sets become component sets, with variants);
//                             instances of it become instances with their overrides and property values. An
//                             instance whose main didn't come along lands as the layers it shows, detached.
// Images are fills by hash; Figma includes their bytes only sometimes, so each comes back as a token in a url()
// for paste.ts to swap for an upload, or for a placeholder colour when the bytes aren't there.

export type FigmaImage = {
  /** What stands in the spec's backgroundImage until uploaded. */
  token: string;
  bytes: Uint8Array | null;
  /** A colour for when there are no bytes: the image's average, from its thumbhash, else grey. */
  fallback: string;
};

export type FigmaConversion = {
  specs: NodeSpec[];
  images: FigmaImage[];
  /** Font families the copy uses. */
  fonts: string[];
  /** Kinds of layer that came in approximately or not at all, for the paste's note. */
  skipped: string[];
};

const ID_PREFIX = "figma-";

export function guidKey(guid: Guid | undefined): string {
  return guid ? `${guid.sessionID}:${guid.localID}` : "";
}

/** A Figma node's id as a spec's sourceId (and component ref) in this paste. Never a valid ref anywhere else. */
function figId(guid: Guid | undefined): string {
  return `${ID_PREFIX}${guid?.sessionID ?? 0}-${guid?.localID ?? 0}`;
}

/** An override or derived value from an instance, addressed by the path of node keys from that instance. */
type Entry = { path: string[]; change: NodeChange };

const round = (value: number) => Math.round(value * 100) / 100;

export function figmaToSpecs(message: FigmaMessage, blobs: Uint8Array[]): FigmaConversion {
  return new Converter(message, blobs).run();
}

class Converter {
  private nodes = new Map<string, NodeChange>();
  private children = new Map<string, NodeChange[]>();
  /** Symbols copied along with the selection, which become mains. */
  private mains = new Set<string>();
  private images: FigmaImage[] = [];
  private imageTokens = new Map<string, string>();
  private fonts = new Set<string>();
  private skipped = new Set<string>();

  constructor(
    message: FigmaMessage,
    private blobs: Uint8Array[],
  ) {
    for (const node of message.nodeChanges ?? []) {
      const key = guidKey(node.guid);
      if (key) this.nodes.set(key, node);
    }
    for (const node of this.nodes.values()) {
      const parent = guidKey(node.parentIndex?.guid);
      if (!parent || !this.nodes.has(parent)) continue;
      const list = this.children.get(parent) ?? [];
      list.push(node);
      this.children.set(parent, list);
    }
    for (const list of this.children.values())
      list.sort((a, b) => {
        const pa = a.parentIndex?.position ?? "";
        const pb = b.parentIndex?.position ?? "";
        return pa < pb ? -1 : pa > pb ? 1 : 0;
      });
  }

  run(): FigmaConversion {
    const roots = this.roots();
    for (const root of roots) this.collectMains(root);
    const specs = roots.map((root) => this.convert(root, null, [])).filter((spec): spec is NodeSpec => !!spec);
    for (const spec of specs) {
      // Top-level layers keep their place on the canvas relative to each other; paste moves the group.
      if (spec.styles) spec.styles.position = null;
    }
    return { specs, images: this.images, fonts: [...this.fonts], skipped: [...this.skipped] };
  }

  /** The copied layers: children of the visible canvas (Figma puts what instances need on an internal one). */
  private roots(): NodeChange[] {
    const canvases = [...this.nodes.values()].filter((node) => node.type === "CANVAS" && !node.internalOnly);
    const roots = canvases.flatMap((canvas) => this.kids(canvas));
    if (roots.length) return roots;
    return [...this.nodes.values()].filter(
      (node) =>
        !this.nodes.has(guidKey(node.parentIndex?.guid)) &&
        node.type !== "DOCUMENT" &&
        node.type !== "CANVAS" &&
        !node.internalOnly,
    );
  }

  private kids(node: NodeChange): NodeChange[] {
    return this.children.get(guidKey(node.guid)) ?? [];
  }

  private collectMains(node: NodeChange) {
    if (node.type === "SYMBOL") this.mains.add(guidKey(node.guid));
    for (const child of this.kids(node)) this.collectMains(child);
  }

  // ---- Nodes ----

  /**
   * One node as a spec. `entries` are the overrides of the instance being expanded (paths from it); outside any
   * instance there are none.
   */
  private convert(node: NodeChange, parent: NodeChange | null, entries: Entry[]): NodeSpec | null {
    if (node.mask) {
      this.skipped.add("masks");
      return null;
    }
    switch (node.type) {
      case "FRAME":
      case "SECTION":
      case "SYMBOL":
        return this.frame(node, parent, entries);
      case "INSTANCE":
        return this.instance(node, parent, entries);
      case "RECTANGLE":
      case "ROUNDED_RECTANGLE":
        return this.base(node, parent, "rectangle");
      case "ELLIPSE":
        return isFullEllipse(node) ? this.base(node, parent, "rectangle") : this.vector(node, parent);
      case "TEXT":
        return this.text(node, parent);
      case "VECTOR":
      case "BOOLEAN_OPERATION":
      case "STAR":
      case "REGULAR_POLYGON":
      case "LINE":
        return this.vector(node, parent);
      default:
        if (node.fillGeometry?.length || node.strokeGeometry?.length) return this.vector(node, parent);
        this.skipped.add(`${(node.type ?? "unknown").toLowerCase().replace(/_/g, " ")} layers`);
        return null;
    }
  }

  private base(node: NodeChange, parent: NodeChange | null, type: NodeSpec["type"]): NodeSpec {
    const spec: NodeSpec = {
      type,
      name: node.name || defaultName(node),
      styles: this.styles(node, parent),
      sourceId: figId(node.guid),
    };
    if (node.visible === false) spec.hidden = true;
    if (node.locked) spec.locked = true;
    const constraints = constraintsOf(node, parent);
    if (constraints) spec.constraints = constraints;
    apply3d(spec, node);
    return spec;
  }

  private frame(node: NodeChange, parent: NodeChange | null, entries: Entry[]): NodeSpec {
    const spec = this.base(node, parent, "frame");
    spec.children = this.childSpecs(node, entries);
    if (node.type === "SYMBOL" && this.mains.has(guidKey(node.guid))) {
      const set = parent && isComponentSet(parent) ? parent : null;
      spec.component = {
        ...(node.description ? { description: node.description } : {}),
        ...(set ? { variant: variantOf(node.name ?? "") } : {}),
      };
      const properties = this.properties(node, set);
      if (properties.length) spec.component.properties = properties;
    }
    if (isComponentSet(node)) spec.componentSet = node.description ? { description: node.description } : {};
    const slot = this.slotName(node);
    if (slot) spec.slot = { name: slot };
    return spec;
  }

  private childSpecs(node: NodeChange, entries: Entry[]): NodeSpec[] {
    return this.kids(node)
      .map((child) => this.convert(this.applied(child, entries), node, this.passed(child, entries)))
      .filter((spec): spec is NodeSpec => !!spec);
  }

  /** A node with the overrides aimed at it (paths of one step) applied. */
  private applied(node: NodeChange, entries: Entry[]): NodeChange {
    const keys = nodeKeys(node);
    let out = node;
    for (const entry of entries) {
      if (entry.path.length !== 1 || !keys.has(entry.path[0] as string)) continue;
      out = merge(out, entry.change);
    }
    return out;
  }

  /** The entries a child passes on: all of them to a plain layer; to an instance, those through it, one step on. */
  private passed(child: NodeChange, entries: Entry[]): Entry[] {
    if (child.type !== "INSTANCE") return entries;
    const keys = nodeKeys(child);
    return entries
      .filter((entry) => entry.path.length > 1 && keys.has(entry.path[0] as string))
      .map((entry) => ({ path: entry.path.slice(1), change: entry.change }));
  }

  private instance(node: NodeChange, parent: NodeChange | null, outer: Entry[]): NodeSpec | null {
    const symbolKey = guidKey(node.overriddenSymbolID ?? node.symbolData?.symbolID);
    const symbol = this.nodes.get(symbolKey);
    if (!symbol) {
      // Its main isn't in the copy at all: what Figma drew for it is gone too.
      this.skipped.add("instances of components Figma didn't include");
      const spec = this.base(node, parent, "frame");
      spec.children = [];
      return spec;
    }
    const own = this.ownEntries(node, symbol);
    // What an outer instance sets beats what this one sets.
    const entries = [...own, ...outer];
    const detached = this.base(node, parent, "frame");
    // The layers it shows are the main's, not layers of their own: no source ids, which belong to the main's copy.
    detached.children = unsourced(this.childSpecs(symbol, entries));
    if (!this.mains.has(symbolKey)) return detached;
    // Linked: the main is in the paste, so this draws it, keeping what it changes as overrides.
    const placement = this.styles(node, parent);
    const mainStyles = this.styles(symbol, parent);
    return {
      ...detached,
      styles: diffStyles(mainStyles, placement, true),
      instance: {
        componentId: figId(symbol.guid),
        overrides: this.overrides(symbol, entries),
        resolvedStyles: placement,
      },
    };
  }

  /** An instance's own overrides, derived layout and property values, as entries with paths from it. */
  private ownEntries(node: NodeChange, symbol: NodeChange): Entry[] {
    const entries: Entry[] = [];
    for (const change of node.symbolData?.symbolOverrides ?? []) {
      const path = (change.guidPath?.guids ?? []).map(guidKey);
      if (path.length) entries.push({ path, change: strip(change) });
    }
    for (const change of node.derivedSymbolData ?? []) {
      const path = (change.guidPath?.guids ?? []).map(guidKey);
      if (path.length) entries.push({ path, change: derived(change) });
    }
    const assignments = node.componentPropAssignments ?? [];
    if (assignments.length) {
      const values = new Map(assignments.map((assignment) => [guidKey(assignment.defID), assignment.value]));
      this.walk(symbol, (layer) => {
        for (const ref of layer.componentPropRefs ?? []) {
          if (ref.isDeleted) continue;
          const value = values.get(guidKey(ref.defID));
          if (!value) continue;
          const change: NodeChange = {};
          if (ref.componentPropNodeField === "TEXT_DATA" && value.textValue) change.textData = value.textValue;
          else if (ref.componentPropNodeField === "VISIBLE" && value.boolValue !== undefined)
            change.visible = value.boolValue;
          else if (ref.componentPropNodeField === "OVERRIDDEN_SYMBOL_ID" && value.guidValue)
            change.overriddenSymbolID = value.guidValue;
          else continue;
          entries.push({ path: [guidKey(layer.guid)], change });
        }
      });
    }
    return entries;
  }

  /** Visits a symbol's layers, not going into nested instances. */
  private walk(node: NodeChange, visit: (layer: NodeChange) => void) {
    for (const child of this.kids(node)) {
      visit(child);
      if (child.type !== "INSTANCE") this.walk(child, visit);
    }
  }

  /**
   * An instance's overrides in Straye's terms: for every layer an entry changes, what about it differs from the
   * main's (styles, text, visibility, name, svg, or which component a nested instance shows), keyed by the main's
   * layer ids, through nested instances joined with ";".
   */
  private overrides(symbol: NodeChange, entries: Entry[]): Record<string, Override> {
    const out: Record<string, Override> = {};
    const targets = new Map<string, { layer: NodeChange; parent: NodeChange; changes: NodeChange[] }>();
    for (const entry of entries) {
      const found = this.resolve(symbol, entry.path);
      if (!found) continue;
      const known = targets.get(found.key) ?? { layer: found.layer, parent: found.parent, changes: [] };
      known.changes.push(entry.change);
      targets.set(found.key, known);
    }
    for (const [key, { layer, parent, changes }] of targets) {
      const changed = changes.reduce(merge, layer);
      const override = this.diff(layer, changed, parent);
      if (Object.keys(override).length) out[key] = override;
    }
    return out;
  }

  /** The layer a path names inside a symbol, through nested instances, with its key in Straye's overrides. */
  private resolve(symbol: NodeChange, path: string[]): { key: string; layer: NodeChange; parent: NodeChange } | null {
    let scope = symbol;
    const parts: string[] = [];
    for (let i = 0; i < path.length; i++) {
      const found = this.find(scope, path[i] as string);
      if (!found) return null;
      parts.push(figId(found.layer.guid));
      if (i === path.length - 1) return { key: parts.join(";"), layer: found.layer, parent: found.parent };
      if (found.layer.type !== "INSTANCE") return null;
      const next = this.nodes.get(guidKey(found.layer.symbolData?.symbolID));
      if (!next) return null;
      scope = next;
    }
    return null;
  }

  private find(scope: NodeChange, key: string): { layer: NodeChange; parent: NodeChange } | null {
    let result: { layer: NodeChange; parent: NodeChange } | null = null;
    const visit = (node: NodeChange) => {
      for (const child of this.kids(node)) {
        if (result) return;
        if (nodeKeys(child).has(key)) {
          result = { layer: child, parent: node };
          return;
        }
        if (child.type !== "INSTANCE") visit(child);
      }
    };
    visit(scope);
    return result;
  }

  private diff(layer: NodeChange, changed: NodeChange, parent: NodeChange): Override {
    const override: Override = {};
    const before = this.convertQuiet(layer, parent);
    const after = this.convertQuiet(changed, parent);
    if (!before || !after) return override;
    const styles = diffStyles(before.styles ?? {}, after.styles ?? {}, false);
    if (Object.keys(styles).length) override.styles = styles as Record<string, string>;
    if (after.text !== before.text && after.text !== undefined) override.text = after.text;
    if (!!after.hidden !== !!before.hidden) override.hidden = !!after.hidden;
    if (after.svg !== before.svg && after.svg !== undefined) override.svg = after.svg;
    if (changed.name && changed.name !== layer.name) override.name = changed.name;
    const transform = fieldDiff(before.transform, after.transform, TRANSFORM_DEFAULTS);
    if (transform) override.transform = transform;
    const scene3d = fieldDiff(before.scene3d, after.scene3d, SCENE_DEFAULTS);
    if (scene3d) override.scene3d = scene3d;
    const swapped = guidKey(changed.overriddenSymbolID);
    if (layer.type === "INSTANCE" && swapped && swapped !== guidKey(layer.symbolData?.symbolID)) {
      if (this.mains.has(swapped)) override.swap = figId(changed.overriddenSymbolID);
    }
    return override;
  }

  /** A layer's own spec, without children and without noting fonts or images twice. */
  private convertQuiet(node: NodeChange, parent: NodeChange): NodeSpec | null {
    if (node.type === "INSTANCE" || node.type === "FRAME" || node.type === "SYMBOL" || node.type === "SECTION")
      return this.base(node, parent, "frame");
    return this.convert(node, parent, []);
  }

  /** Component properties a main's instances can set, from its own definitions and its set's. */
  private properties(symbol: NodeChange, set: NodeChange | null): ComponentProperty[] {
    const defs = [...(set?.componentPropDefs ?? []), ...(symbol.componentPropDefs ?? [])];
    const out: ComponentProperty[] = [];
    for (const def of defs) {
      if (def.isDeleted) continue;
      const type = PROPERTY_TYPES[def.type ?? ""];
      if (!type) continue;
      const targets: string[] = [];
      this.walk(symbol, (layer) => {
        if (layer.componentPropRefs?.some((ref) => !ref.isDeleted && guidKey(ref.defID) === guidKey(def.id)))
          targets.push(figId(layer.guid));
      });
      if (!targets.length) continue;
      out.push({ id: figId(def.id), name: propertyName(def.name ?? "Property"), type, targets });
    }
    return out;
  }

  /** A frame in a main that a slot property fills: the slot's name. */
  private slotName(node: NodeChange): string | null {
    const ref = node.componentPropRefs?.find((entry) => entry.componentPropNodeField === "SLOT_CONTENT_ID");
    if (!ref) return null;
    for (const candidate of this.nodes.values()) {
      const def = candidate.componentPropDefs?.find((entry) => guidKey(entry.id) === guidKey(ref.defID));
      if (def) return propertyName(def.name ?? "Children");
    }
    return "Children";
  }

  private text(node: NodeChange, parent: NodeChange | null): NodeSpec {
    const spec = this.base(node, parent, "text");
    spec.text = node.textData?.characters ?? "";
    const family = node.fontName?.family;
    if (family) this.fonts.add(family);
    const runs = this.textRuns(node);
    if (runs) spec.runs = runs;
    return spec;
  }

  /**
   * Figma's character style overrides as runs (@straye/doc rich-text.ts): characterStyleIDs gives each character a
   * style id (0, or past its end, is the layer's own type), styleOverrideTable what each id changes. A run keeps what
   * differs from the layer: family, weight and italic, size, colour, letter spacing, case, decoration, and a link.
   */
  private textRuns(node: NodeChange): TextRun[] | undefined {
    const data = node.textData;
    const characters = data?.characters ?? "";
    const ids = data?.characterStyleIDs ?? [];
    if (!ids.some((id) => id !== 0)) return undefined;
    const table = new Map((data?.styleOverrideTable ?? []).map((change) => [change.styleID ?? 0, change]));
    const base = this.textStyles(node);
    const formats = new Map<number, Pick<TextRun, "styles" | "link">>();
    const formatOf = (id: number) => {
      const cached = formats.get(id);
      if (cached) return cached;
      const change = table.get(id);
      const out: Pick<TextRun, "styles" | "link"> = {};
      if (change) {
        if (change.fontName?.family) this.fonts.add(change.fontName.family);
        const own = this.textStyles({ ...node, ...change });
        const styles: RunStyles = {};
        for (const prop of RUN_PROPS) {
          const from = prop === "textDecorationLine" ? "textDecoration" : prop;
          const value = own[from];
          if (value === base[from]) continue;
          if (value === undefined || value === null) {
            if (prop === "fontStyle" || prop === "textDecorationLine" || prop === "textTransform")
              styles[prop] = prop === "fontStyle" ? "normal" : "none";
            continue;
          }
          styles[prop] = normalizeValue(prop, value);
        }
        if (Object.keys(styles).length) out.styles = styles;
        const newTab = change.hyperlink?.openInNewTab ? { target: "_blank" as const } : {};
        if (change.hyperlink?.url) out.link = { href: change.hyperlink.url, ...newTab };
        else if (change.hyperlink?.guid) {
          // A link to a layer that came along in this paste points at its copy (insertSpecs maps the source id
          // to the new node's, like prototype links); one to a layer left behind has nowhere to go.
          if (this.nodes.has(guidKey(change.hyperlink.guid)))
            out.link = { nodeId: figId(change.hyperlink.guid), ...newTab };
          else this.skipped.add("links to Figma layers that weren't copied");
        }
      }
      formats.set(id, out);
      return out;
    };
    const runs: TextRun[] = [];
    for (let i = 0; i < characters.length; i++) {
      const format = formatOf(ids[i] ?? 0);
      const last = runs[runs.length - 1];
      if (last && last.styles === format.styles && last.link === format.link) last.text += characters[i];
      else runs.push({ text: characters[i] as string, ...format });
    }
    return richRuns(runs);
  }

  private vector(node: NodeChange, parent: NodeChange | null): NodeSpec | null {
    const svg = this.svg(node);
    if (!svg) {
      this.skipped.add("vectors without geometry");
      return null;
    }
    const spec = this.base(node, parent, "svg");
    spec.svg = svg.markup;
    // The drawing can spill past the layer's box (strokes, lines): the svg node covers all of it.
    const styles = spec.styles as StyleInput;
    if (svg.box.x !== 0 || svg.box.y !== 0) {
      if (typeof styles.left === "number") styles.left = round(styles.left + svg.box.x);
      if (typeof styles.top === "number") styles.top = round(styles.top + svg.box.y);
    }
    styles.width = round(svg.box.width);
    styles.height = round(svg.box.height);
    for (const prop of ["backgroundColor", "backgroundImage", "outline", "outlineOffset", "borderRadius", "boxShadow"])
      delete styles[prop];
    return spec;
  }

  private svg(
    node: NodeChange,
  ): { markup: string; box: { x: number; y: number; width: number; height: number } } | null {
    const fills = (node.fillGeometry ?? []).map((path) => ({ path, paint: this.pathPaint(node, path) }));
    const strokes = (node.strokeGeometry ?? []).map((path) => ({ path, paint: svgPaint(node.strokePaints) }));
    const shapes = [...fills, ...strokes]
      .map(({ path, paint }) => ({
        d: this.pathData(path),
        rule: path.windingRule === "ODD" ? "evenodd" : null,
        paint,
      }))
      .filter((shape) => shape.d.d);
    if (!shapes.length) return null;
    const width = node.size?.x ?? 0;
    const height = node.size?.y ?? 0;
    let minX = 0;
    let minY = 0;
    let maxX = width;
    let maxY = height;
    for (const shape of shapes) {
      minX = Math.min(minX, shape.d.minX);
      minY = Math.min(minY, shape.d.minY);
      maxX = Math.max(maxX, shape.d.maxX);
      maxY = Math.max(maxY, shape.d.maxY);
    }
    const box = {
      x: round(minX),
      y: round(minY),
      width: Math.max(1, round(maxX - minX)),
      height: Math.max(1, round(maxY - minY)),
    };
    const paths = shapes
      .filter((shape) => shape.paint)
      .map((shape) => {
        const rule = shape.rule ? ` fill-rule="${shape.rule}"` : "";
        const opacity = shape.paint?.opacity !== undefined ? ` fill-opacity="${shape.paint.opacity}"` : "";
        return `<path d="${shape.d.d}" fill="${shape.paint?.color}"${opacity}${rule}/>`;
      })
      .join("");
    const markup = `<svg xmlns="http://www.w3.org/2000/svg" width="${box.width}" height="${box.height}" viewBox="${box.x} ${box.y} ${box.width} ${box.height}" fill="none">${paths}</svg>`;
    return { markup, box };
  }

  /** A fill path's paint: its own style's fills when the vector gives the path one, else the layer's. */
  private pathPaint(node: NodeChange, path: Path) {
    const style = path.styleID
      ? node.vectorData?.styleOverrideTable?.find((entry) => entry.styleID === path.styleID)
      : undefined;
    return svgPaint(style?.fillPaints ?? node.fillPaints);
  }

  /** Figma's path commands (a blob: a byte per command, then float32 coordinates) as SVG path data. */
  private pathData(path: Path): { d: string; minX: number; minY: number; maxX: number; maxY: number } {
    const bytes = path.commandsBlob !== undefined ? this.blobs[path.commandsBlob] : undefined;
    const out = { d: "", minX: Number.POSITIVE_INFINITY, minY: Number.POSITIVE_INFINITY, maxX: -1e9, maxY: -1e9 };
    if (!bytes) return { ...out, minX: 0, minY: 0, maxX: 0, maxY: 0 };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const parts: string[] = [];
    let at = 0;
    const read = (count: number) => {
      const values: number[] = [];
      for (let i = 0; i < count; i++) {
        values.push(round(view.getFloat32(at, true)));
        at += 4;
      }
      for (let i = 0; i + 1 < values.length; i += 2) {
        const x = values[i] as number;
        const y = values[i + 1] as number;
        out.minX = Math.min(out.minX, x);
        out.minY = Math.min(out.minY, y);
        out.maxX = Math.max(out.maxX, x);
        out.maxY = Math.max(out.maxY, y);
      }
      return values.join(" ");
    };
    while (at < bytes.length) {
      const command = bytes[at++];
      if (command === 0) parts.push("Z");
      else if (command === 1) parts.push(`M${read(2)}`);
      else if (command === 2) parts.push(`L${read(2)}`);
      else if (command === 3) parts.push(`Q${read(4)}`);
      else if (command === 4) parts.push(`C${read(6)}`);
      else break;
    }
    out.d = parts.join("");
    if (!Number.isFinite(out.minX)) return { ...out, minX: 0, minY: 0, maxX: 0, maxY: 0 };
    return out;
  }

  // ---- Styles ----

  private styles(node: NodeChange, parent: NodeChange | null): StyleInput {
    const styles: StyleInput = {};
    const width = round(node.size?.x ?? 0);
    const height = round(node.size?.y ?? 0);
    const inFlow = !!parent && (isAutoLayout(parent) || isGrid(parent)) && node.stackPositioning !== "ABSOLUTE";
    const isText = node.type === "TEXT";

    // Place and size.
    if (!inFlow) {
      const place = placement(node.transform, width, height);
      styles.position = "absolute";
      styles.left = place.left;
      styles.top = place.top;
      if (place.transform) styles.transform = place.transform;
    } else {
      const place = placement(node.transform, width, height);
      if (place.transform) styles.transform = place.transform;
    }
    let widthValue: string | number | null = width;
    let heightValue: string | number | null = height;
    if (isAutoLayout(node) || isGrid(node)) {
      const row = node.stackMode === "HORIZONTAL";
      const primaryHug = node.stackPrimarySizing === undefined || node.stackPrimarySizing.startsWith("RESIZE_TO_FIT");
      const counterHug = !!node.stackCounterSizing?.startsWith("RESIZE_TO_FIT");
      if (row ? primaryHug : counterHug) widthValue = "fit-content";
      if (row ? counterHug : primaryHug) heightValue = "fit-content";
    }
    if (isText) {
      if (node.textAutoResize === "WIDTH_AND_HEIGHT") {
        widthValue = "fit-content";
        heightValue = null;
        // Figma never wraps auto width text, and a hugging frame on the canvas has no width to wrap it in.
        styles.whiteSpace = "pre";
      } else if (node.textAutoResize === "HEIGHT") heightValue = null;
    }
    if (inFlow && parent && isGrid(parent)) Object.assign(styles, gridItemStyles(node, parent));
    if (inFlow && parent && isAutoLayout(parent)) {
      const parentRow = parent.stackMode === "HORIZONTAL";
      if ((node.stackChildPrimaryGrow ?? 0) > 0) {
        styles.flexGrow = 1;
        styles.flexBasis = 0;
        if (parentRow) widthValue = null;
        else heightValue = null;
      }
      if (node.stackChildAlignSelf === "STRETCH") {
        styles.alignSelf = "stretch";
        if (parentRow) heightValue = null;
        else widthValue = null;
      }
    }
    if (widthValue !== null) styles.width = widthValue;
    if (heightValue !== null) styles.height = heightValue;

    // Auto layout.
    if (isGrid(node)) Object.assign(styles, gridStyles(node));
    if (isAutoLayout(node)) {
      styles.display = "flex";
      styles.flexDirection = node.stackMode === "HORIZONTAL" ? "row" : "column";
      if (node.stackSpacing) styles.gap = round(node.stackSpacing);
      const horizontal = node.stackHorizontalPadding ?? node.stackPadding ?? 0;
      const vertical = node.stackVerticalPadding ?? node.stackPadding ?? 0;
      const sides = [vertical, node.stackPaddingRight ?? horizontal, node.stackPaddingBottom ?? vertical, horizontal];
      if (sides.some((side) => side)) {
        styles.paddingTop = round(sides[0] ?? 0);
        styles.paddingRight = round(sides[1] ?? 0);
        styles.paddingBottom = round(sides[2] ?? 0);
        styles.paddingLeft = round(sides[3] ?? 0);
      }
      const justify = JUSTIFY[node.stackPrimaryAlignItems ?? node.stackJustify ?? "MIN"];
      if (justify && justify !== "flex-start") styles.justifyContent = justify;
      styles.alignItems = ALIGN[node.stackCounterAlignItems ?? node.stackCounterAlign ?? "MIN"] ?? "flex-start";
      if (node.stackWrap === "WRAP") {
        styles.flexWrap = "wrap";
        if (node.stackCounterSpacing) styles.rowGap = round(node.stackCounterSpacing);
      }
    }
    const container =
      node.type === "FRAME" || node.type === "SYMBOL" || node.type === "INSTANCE" || node.type === "SECTION";
    const group = node.type === "FRAME" && node.resizeToFit && !isAutoLayout(node);
    const content = node.type === "INSTANCE" ? this.nodes.get(guidKey(node.symbolData?.symbolID)) : node;
    if (container && !group && !node.frameMaskDisabled && content && this.kids(content).length)
      styles.overflow = "hidden";

    // Paint.
    if (isText) Object.assign(styles, this.textStyles(node));
    else Object.assign(styles, this.fills(node));
    if (!isText && node.type !== "LINE") Object.assign(styles, strokeStyles(node));
    Object.assign(styles, radiusStyles(node));
    const effects = effectStyles(node.effects ?? [], isText);
    Object.assign(styles, effects);
    if (node.opacity !== undefined && node.opacity < 1) styles.opacity = round(node.opacity);
    const blend = BLEND[node.blendMode ?? ""];
    if (blend) styles.mixBlendMode = blend;
    return styles;
  }

  private textStyles(node: NodeChange): StyleInput {
    const styles: StyleInput = {};
    const font = node.fontName;
    if (font?.family) styles.fontFamily = font.family;
    styles.fontSize = round(node.fontSize ?? 12);
    const style = font?.style ?? "Regular";
    styles.fontWeight = fontWeight(style);
    if (/italic|oblique/i.test(style)) styles.fontStyle = "italic";
    const lineHeight = node.lineHeight;
    if (lineHeight?.value !== undefined) {
      if (lineHeight.units === "PIXELS") styles.lineHeight = `${round(lineHeight.value)}px`;
      else if (lineHeight.units === "PERCENT")
        styles.lineHeight = lineHeight.value === 100 ? "normal" : String(round(lineHeight.value / 100));
      else styles.lineHeight = String(round(lineHeight.value));
    }
    const spacing = node.letterSpacing;
    if (spacing?.value) {
      styles.letterSpacing =
        spacing.units === "PIXELS" ? `${round(spacing.value)}px` : `${round(spacing.value / 100)}em`;
    }
    const align = { CENTER: "center", RIGHT: "right", JUSTIFIED: "justify" }[node.textAlignHorizontal ?? ""];
    if (align) styles.textAlign = align;
    const transform = { UPPER: "uppercase", LOWER: "lowercase", TITLE: "capitalize" }[node.textCase ?? ""];
    if (transform) styles.textTransform = transform;
    const decoration = { UNDERLINE: "underline", STRIKETHROUGH: "line-through" }[node.textDecoration ?? ""];
    if (decoration) styles.textDecoration = decoration;
    const paint = visible(node.fillPaints).at(-1);
    if (paint) styles.color = paintColor(paint) ?? "#000000";
    return styles;
  }

  /** A layer's fills, top first as CSS lists backgrounds; Figma lists them bottom first. */
  private fills(node: NodeChange): StyleInput {
    const paints = visible(node.fillPaints);
    if (!paints.length) return {};
    const width = node.size?.x ?? 0;
    const height = node.size?.y ?? 0;
    const bottom = paints[0];
    if (paints.length === 1 && bottom?.type === "SOLID") return { backgroundColor: paintColor(bottom) };
    const layers: { image: string; size?: string; repeat?: string }[] = [];
    let color: string | undefined;
    paints.forEach((paint, i) => {
      if (paint.type === "SOLID") {
        const value = paintColor(paint) ?? "#000000";
        if (i === 0) color = value;
        else layers.push({ image: `linear-gradient(${value}, ${value})` });
      } else if (paint.type === "IMAGE") layers.push(this.imageLayer(paint));
      else {
        const gradient = gradientCss(paint, width, height);
        if (gradient) layers.push({ image: gradient });
      }
    });
    layers.reverse();
    const styles: StyleInput = {};
    if (color) styles.backgroundColor = color;
    if (layers.length) {
      styles.backgroundImage = layers.map((layer) => layer.image).join(", ");
      if (layers.some((layer) => layer.size))
        styles.backgroundSize = layers.map((layer) => layer.size ?? "auto").join(", ");
      styles.backgroundPosition = layers.map(() => "center").join(", ");
      styles.backgroundRepeat = layers.map((layer) => layer.repeat ?? "no-repeat").join(", ");
    }
    return styles;
  }

  private imageLayer(paint: Paint): { image: string; size?: string; repeat?: string } {
    const hash = hex(paint.image?.hash ?? paint.imageThumbnail?.hash);
    let token = this.imageTokens.get(hash);
    if (!token) {
      token = `figma-image:${hash || this.images.length}`;
      this.imageTokens.set(hash, token);
      const blob = paint.image?.dataBlob ?? paint.imageThumbnail?.dataBlob;
      const bytes = blob !== undefined ? (this.blobs[blob] ?? null) : null;
      this.images.push({ token, bytes: bytes?.length ? bytes : null, fallback: thumbColor(paint.thumbHash) });
    }
    const mode = paint.imageScaleMode ?? "FILL";
    if (mode === "FIT") return { image: `url("${token}")`, size: "contain" };
    if (mode === "TILE") {
      const scale = paint.scale ?? 1;
      const size = paint.originalImageWidth ? `${round(paint.originalImageWidth * scale)}px auto` : "auto";
      return { image: `url("${token}")`, size, repeat: "repeat" };
    }
    if (mode === "STRETCH") return { image: `url("${token}")`, size: "100% 100%" };
    return { image: `url("${token}")`, size: "cover" };
  }
}

// ---- Helpers ----

const PROPERTY_TYPES: Record<string, ComponentPropertyType> = {
  BOOL: "boolean",
  TEXT: "text",
  INSTANCE_SWAP: "instance",
};

const JUSTIFY: Record<string, string> = {
  MIN: "flex-start",
  CENTER: "center",
  MAX: "flex-end",
  SPACE_BETWEEN: "space-between",
  SPACE_EVENLY: "space-evenly",
};

const ALIGN: Record<string, string> = {
  MIN: "flex-start",
  CENTER: "center",
  MAX: "flex-end",
  BASELINE: "baseline",
  STRETCH: "stretch",
};

const BLEND: Record<string, string> = {
  DARKEN: "darken",
  MULTIPLY: "multiply",
  COLOR_BURN: "color-burn",
  LIGHTEN: "lighten",
  SCREEN: "screen",
  COLOR_DODGE: "color-dodge",
  OVERLAY: "overlay",
  SOFT_LIGHT: "soft-light",
  HARD_LIGHT: "hard-light",
  DIFFERENCE: "difference",
  EXCLUSION: "exclusion",
  HUE: "hue",
  SATURATION: "saturation",
  COLOR: "color",
  LUMINOSITY: "luminosity",
};

const CONSTRAINTS: Record<string, Constraint> = {
  MIN: "start",
  MAX: "end",
  STRETCH: "both",
  CENTER: "center",
  SCALE: "scale",
};

function isAutoLayout(node: NodeChange): boolean {
  return node.stackMode === "HORIZONTAL" || node.stackMode === "VERTICAL";
}

/** Figma's grid auto layout, which maps to CSS grid. */
function isGrid(node: NodeChange): boolean {
  return node.stackMode === "GRID";
}

/** A grid's track GUIDs in order (by their fractional position, as Figma orders them). */
function trackIds(map: NodeChange["gridRows"]): string[] {
  return [...(map?.entries ?? [])]
    .filter((entry) => entry.id)
    .sort((a, b) => ((a.position ?? "") < (b.position ?? "") ? -1 : (a.position ?? "") > (b.position ?? "") ? 1 : 0))
    .map((entry) => guidKey(entry.id));
}

function trackSizing(sizing: GridTrackSizing | undefined): string {
  if (sizing?.type === "FIXED") return `${round(sizing.value ?? 0)}px`;
  if (sizing?.type === "HUG") return "auto";
  return `${round(sizing?.value || 1)}fr`;
}

/** One track as CSS: Nfr, px or auto, or minmax() when its minimum and maximum differ. */
function trackCss(size: GridTrackSize | undefined): string {
  const max = trackSizing(size?.maxSizing ?? size?.minSizing);
  if (!size?.minSizing || !size.maxSizing) return max === "1fr" ? "minmax(0, 1fr)" : max;
  const min = trackSizing(size.minSizing);
  if (min === max) return max;
  return `minmax(${min.endsWith("fr") ? "0" : min}, ${max})`;
}

function trackList(order: string[], sizing: NodeChange["gridRowsSizing"]): string | null {
  if (!order.length) return null;
  const sizes = new Map((sizing?.entries ?? []).map((entry) => [guidKey(entry.id), entry.trackSize] as const));
  const tracks = order.map((id) => trackCss(sizes.get(id)));
  const first = tracks[0] as string;
  return tracks.every((track) => track === first) && tracks.length > 1
    ? `repeat(${tracks.length}, ${first})`
    : tracks.join(" ");
}

/** A grid container: its tracks and gaps (padding and sizing come from the shared auto layout fields). */
function gridStyles(node: NodeChange): StyleInput {
  const styles: StyleInput = { display: "grid" };
  const columns = trackList(trackIds(node.gridColumns), node.gridColumnsSizing);
  const rows = trackList(trackIds(node.gridRows), node.gridRowsSizing);
  if (columns) styles.gridTemplateColumns = columns;
  if (rows) styles.gridTemplateRows = rows;
  if (node.gridColumnGap) styles.columnGap = round(node.gridColumnGap);
  if (node.gridRowGap) styles.rowGap = round(node.gridRowGap);
  const horizontal = node.stackHorizontalPadding ?? node.stackPadding ?? 0;
  const vertical = node.stackVerticalPadding ?? node.stackPadding ?? 0;
  const sides = [vertical, node.stackPaddingRight ?? horizontal, node.stackPaddingBottom ?? vertical, horizontal];
  if (sides.some((side) => side)) {
    styles.paddingTop = round(sides[0] ?? 0);
    styles.paddingRight = round(sides[1] ?? 0);
    styles.paddingBottom = round(sides[2] ?? 0);
    styles.paddingLeft = round(sides[3] ?? 0);
  }
  return styles;
}

const GRID_ALIGN: Record<string, string> = { MIN: "start", CENTER: "center", MAX: "end" };

/** A grid child: the column and row it anchors to (by track GUID), its spans, and its own alignment. */
function gridItemStyles(node: NodeChange, parent: NodeChange): StyleInput {
  const styles: StyleInput = {};
  const place = (order: string[], anchor: Guid | undefined, span: number | undefined) => {
    const at = anchor ? order.indexOf(guidKey(anchor)) : -1;
    return grid.formatPlacement({ start: at === -1 ? null : at + 1, span: Math.max(1, span ?? 1) });
  };
  const column = place(trackIds(parent.gridColumns), node.gridColumnAnchor, node.gridColumnSpan);
  const row = place(trackIds(parent.gridRows), node.gridRowAnchor, node.gridRowSpan);
  if (column) styles.gridColumn = column;
  if (row) styles.gridRow = row;
  const justify = GRID_ALIGN[node.gridChildHorizontalAlign ?? ""];
  const align = GRID_ALIGN[node.gridChildVerticalAlign ?? ""];
  if (justify) styles.justifySelf = justify;
  if (align) styles.alignSelf = align;
  return styles;
}

function isComponentSet(node: NodeChange): boolean {
  return node.type === "FRAME" && !!node.isStateGroup;
}

function isFullEllipse(node: NodeChange): boolean {
  const arc = node.arcData;
  if (!arc) return true;
  const sweep = Math.abs((arc.endingAngle ?? Math.PI * 2) - (arc.startingAngle ?? 0));
  return (arc.innerRadius ?? 0) === 0 && sweep >= Math.PI * 2 - 1e-3;
}

function nodeKeys(node: NodeChange): Set<string> {
  const keys = new Set([guidKey(node.guid)]);
  if (node.overrideKey) keys.add(guidKey(node.overrideKey));
  return keys;
}

function unsourced(specs: NodeSpec[]): NodeSpec[] {
  return specs.map(({ sourceId: _source, ...spec }) => ({
    ...spec,
    ...(spec.children ? { children: unsourced(spec.children) } : {}),
  }));
}

/** An override's fields, without the ones that address it. */
function strip(change: NodeChange): NodeChange {
  const { guidPath: _path, guid: _guid, parentIndex: _parent, ...rest } = change;
  return rest;
}

/** Derived data keeps only the layout it settled (sizes and places after overrides), not paint. */
function derived(change: NodeChange): NodeChange {
  const out: NodeChange = {};
  if (change.size) out.size = change.size;
  if (change.transform) out.transform = change.transform;
  if (change.fillGeometry) out.fillGeometry = change.fillGeometry;
  if (change.strokeGeometry) out.strokeGeometry = change.strokeGeometry;
  return out;
}

function merge(base: NodeChange, change: NodeChange): NodeChange {
  const out: NodeChange = { ...base };
  for (const [field, value] of Object.entries(change)) {
    if (value === undefined || field === "guid" || field === "guidPath" || field === "parentIndex") continue;
    (out as Record<string, unknown>)[field] = value;
  }
  return out;
}

function defaultName(node: NodeChange): string {
  const type = (node.type ?? "Layer").toLowerCase().replace(/_/g, " ");
  return type.charAt(0).toUpperCase() + type.slice(1);
}

/** "Size=Large, State=Hover" as variant values. */
export function variantOf(name: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of name.split(",")) {
    const [key, value] = part.split("=").map((piece) => piece.trim());
    if (key && value !== undefined) out[key] = value;
  }
  return out;
}

/** Figma suffixes property names with "#" and an id ("Label#12:3"). */
function propertyName(name: string): string {
  return name.replace(/#[\d:]+$/, "").trim() || name;
}

function constraintsOf(node: NodeChange, parent: NodeChange | null) {
  if (!parent || (isAutoLayout(parent) && node.stackPositioning !== "ABSOLUTE")) return null;
  const horizontal = CONSTRAINTS[node.horizontalConstraint ?? "MIN"] ?? "start";
  const vertical = CONSTRAINTS[node.verticalConstraint ?? "MIN"] ?? "start";
  return horizontal === "start" && vertical === "start" ? null : { horizontal, vertical };
}

// ---- 3D ----

/**
 * A layer's 3D transform and a frame's camera. Figma's 3D applies in the layer's own space, inside its 2D place: in
 * CSS, after the turn and flip placement() writes, with any perspective of the layer's own first (it commutes with
 * a turn about z and a flip). The doc's transform parser (through liftTransformStyles) reads the whole list into
 * fields when they can say it (a flip moves to the end, mirroring the turns it passes); otherwise the list stays raw
 * CSS, which draws the same.
 */
function apply3d(spec: NodeSpec, node: NodeChange) {
  const three = node.transform3d;
  const functions = three ? transform3dCss(three) : null;
  if (functions) {
    const styles = spec.styles ?? {};
    const flat = typeof styles.transform === "string" ? styles.transform : "";
    const css = [functions.perspective, flat, functions.list].filter(Boolean).join(" ");
    const lifted = liftTransformStyles({ transform: css }, false);
    const transform = normalizeTransform(lifted.transform);
    if (transform) spec.transform = transform;
    const raw = lifted.styles.transform;
    if (typeof raw === "string" && raw) styles.transform = raw;
    else delete styles.transform;
    spec.styles = styles;
  }
  if (three?.backfaceHidden) spec.transform = { ...spec.transform, backface: "hidden" };
  if (spec.type === "frame" && node.scene3d) {
    const scene = sceneOf(node.scene3d, node.size?.x ?? 0, node.size?.y ?? 0);
    if (scene) spec.scene3d = scene;
  }
}

const deg = (value: number | undefined) => round(value ?? 0);

/** A Transform3d as CSS: a leading perspective() of its own, and the rest of its functions in order. */
function transform3dCss(three: NonNullable<NodeChange["transform3d"]>): { perspective: string; list: string } | null {
  const parts: string[] = [];
  let perspective = "";
  if (three.type === "FIXED_ORDER" || (!three.type && three.value?.fixedOrderTransform3d)) {
    const fixed = three.value?.fixedOrderTransform3d;
    if (!fixed) return null;
    if (fixed.perspective && fixed.perspective > 0) perspective = `perspective(${round(fixed.perspective)}px)`;
    if (fixed.translateZ) parts.push(`translateZ(${round(fixed.translateZ)}px)`);
    if (fixed.rotateX) parts.push(`rotateX(${deg(fixed.rotateX)}deg)`);
    if (fixed.rotateY) parts.push(`rotateY(${deg(fixed.rotateY)}deg)`);
    if (fixed.rotateZ) parts.push(`rotateZ(${deg(fixed.rotateZ)}deg)`);
  } else if (three.type === "FREEFORM" || three.value?.transformFunctions) {
    for (const fn of three.value?.transformFunctions ?? []) {
      const value = fn.value ?? {};
      switch (fn.type) {
        case "PERSPECTIVE":
          // Only a leading perspective is a camera of the layer's own; one later in the list is raw CSS.
          if ((value.perspective ?? 0) > 0) {
            const css = `perspective(${round(value.perspective ?? 0)}px)`;
            if (!parts.length && !perspective) perspective = css;
            else parts.push(css);
          }
          break;
        case "TRANSLATE_Z":
          if (value.translateValue) parts.push(`translateZ(${round(value.translateValue)}px)`);
          break;
        case "ROTATE_X":
          if (value.rotateAngle) parts.push(`rotateX(${deg(value.rotateAngle)}deg)`);
          break;
        case "ROTATE_Y":
          if (value.rotateAngle) parts.push(`rotateY(${deg(value.rotateAngle)}deg)`);
          break;
        case "ROTATE_Z":
          if (value.rotateAngle) parts.push(`rotateZ(${deg(value.rotateAngle)}deg)`);
          break;
        case "MATRIX_3D":
          if (value.matrix3d) parts.push(matrix3dCss(value.matrix3d));
          break;
      }
    }
  } else return null;
  return perspective || parts.length ? { perspective, list: parts.join(" ") } : null;
}

/** A 4x4 matrix (m<row><column>) as CSS matrix3d(), which lists it column by column. */
function matrix3dCss(m: Matrix4): string {
  const values: number[] = [];
  for (const column of [0, 1, 2, 3] as const)
    for (const row of [0, 1, 2, 3] as const) values.push(Math.round((m[`m${row}${column}`] ?? 0) * 1e6) / 1e6);
  return `matrix3d(${values.join(", ")})`;
}

/** A frame's Scene3d as its camera: perspective in px, the origin as fractions of the frame, keep nested 3D. */
function sceneOf(scene: NonNullable<NodeChange["scene3d"]>, width: number, height: number): Scene3d | null {
  const out: Scene3d = {};
  if (scene.perspective && scene.perspective > 0) out.perspective = round(scene.perspective);
  const x = fractionOf(scene.perspectiveOrigin?.x, width);
  const y = fractionOf(scene.perspectiveOrigin?.y, height);
  if (x !== null && y !== null && (x !== 0.5 || y !== 0.5)) out.perspectiveOrigin = [x, y];
  if (scene.preserve3d) out.mode = "preserve";
  return Object.keys(out).length ? out : null;
}

/** A Number as a fraction of `size`: percent, pixels, or raw (already a fraction). Null when absent. */
function fractionOf(value: NumberValue | undefined, size: number): number | null {
  if (!value || value.value === undefined) return null;
  const n = value.value;
  if (value.units === "PERCENT") return round(n / 100);
  if (value.units === "PIXELS") return size > 0 ? round(n / size) : null;
  return round(n);
}

/** The fields that differ between two field sets, a field the second dropped going back to its default. */
function fieldDiff<T extends object>(before: T | undefined, after: T | undefined, reset: Required<T>): T | undefined {
  const out: Record<string, unknown> = {};
  const was = (before ?? {}) as Record<string, unknown>;
  const now = (after ?? {}) as Record<string, unknown>;
  for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (JSON.stringify(was[key]) === JSON.stringify(now[key])) continue;
    out[key] = key in now ? now[key] : (reset as Record<string, unknown>)[key];
  }
  return Object.keys(out).length ? (out as T) : undefined;
}

/**
 * Where a layer sits, from its transform: CSS turns a layer about its centre, Figma about its top left, so the
 * left and top are of the unturned box around the same centre. A mirrored transform flips it vertically.
 */
function placement(matrix: Matrix | undefined, width: number, height: number) {
  const m = matrix ?? { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
  const cx = m.m00 * (width / 2) + m.m01 * (height / 2) + m.m02;
  const cy = m.m10 * (width / 2) + m.m11 * (height / 2) + m.m12;
  const angle = round((Math.atan2(m.m10, m.m00) * 180) / Math.PI);
  const mirrored = m.m00 * m.m11 - m.m01 * m.m10 < 0;
  const parts: string[] = [];
  if (angle) parts.push(`rotate(${angle}deg)`);
  if (mirrored) parts.push("scaleY(-1)");
  return { left: round(cx - width / 2), top: round(cy - height / 2), transform: parts.join(" ") || null };
}

function visible(paints: Paint[] | undefined): Paint[] {
  return (paints ?? []).filter((paint) => paint.visible !== false && (paint.opacity ?? 1) > 0);
}

function colorCss(color: Color | undefined, opacity = 1): string {
  const c = color ?? { r: 0, g: 0, b: 0, a: 1 };
  const alpha = round((c.a ?? 1) * opacity);
  const channel = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255);
  if (alpha >= 1) {
    return `#${[c.r, c.g, c.b]
      .map((value) => channel(value).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()}`;
  }
  return `rgba(${channel(c.r)}, ${channel(c.g)}, ${channel(c.b)}, ${alpha})`;
}

/** A paint as one colour: a solid's own, a gradient's first stop. */
function paintColor(paint: Paint): string | undefined {
  if (paint.type === "SOLID") return colorCss(paint.color, paint.opacity ?? 1);
  const stop = paint.stops?.[0];
  return stop ? colorCss(stop.color, paint.opacity ?? 1) : undefined;
}

function svgPaint(paints: Paint[] | undefined): { color: string; opacity?: number } | null {
  const paint = visible(paints).at(-1);
  if (!paint) return null;
  const solid = paint.type === "SOLID" ? paint.color : paint.stops?.[0]?.color;
  if (!solid) return { color: "#D9D9D9" };
  const alpha = round((solid.a ?? 1) * (paint.opacity ?? 1));
  return { color: colorCss({ ...solid, a: 1 }), ...(alpha < 1 ? { opacity: alpha } : {}) };
}

function invert(m: Matrix): Matrix | null {
  const det = m.m00 * m.m11 - m.m01 * m.m10;
  if (Math.abs(det) < 1e-9) return null;
  return {
    m00: m.m11 / det,
    m01: -m.m01 / det,
    m02: (m.m01 * m.m12 - m.m11 * m.m02) / det,
    m10: -m.m10 / det,
    m11: m.m00 / det,
    m12: (m.m10 * m.m02 - m.m00 * m.m12) / det,
  };
}

function apply(m: Matrix, x: number, y: number) {
  return { x: m.m00 * x + m.m01 * y + m.m02, y: m.m10 * x + m.m11 * y + m.m12 };
}

/**
 * A gradient paint as CSS. Figma's paint transform maps the layer's unit square onto the gradient's, where a linear
 * gradient runs from (0, 0.5) to (1, 0.5) and a radial one is centred on (0.5, 0.5); its inverse gives the handles in
 * the layer, then in pixels.
 */
function gradientCss(paint: Paint, width: number, height: number): string | null {
  const stops = paint.stops ?? [];
  if (!stops.length) return null;
  const inverse = invert(paint.transform ?? { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 }) ?? {
    m00: 1,
    m01: 0,
    m02: 0,
    m10: 0,
    m11: 1,
    m12: 0,
  };
  const px = (point: { x: number; y: number }) => ({ x: point.x * width, y: point.y * height });
  const opacity = paint.opacity ?? 1;
  const stopList = (positions: number[]) =>
    stops
      .map((stop, i) => `${colorCss(stop.color, opacity)} ${round((positions[i] ?? stop.position) * 100)}%`)
      .join(", ");
  if (paint.type === "GRADIENT_LINEAR") {
    const start = px(apply(inverse, 0, 0.5));
    const end = px(apply(inverse, 1, 0.5));
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.hypot(dx, dy) || 1;
    const angle = (Math.atan2(dx, -dy) * 180) / Math.PI;
    const ux = dx / length;
    const uy = dy / length;
    // CSS's gradient line runs through the centre, long enough to reach the corners.
    const line = Math.abs(width * ux) + Math.abs(height * uy) || 1;
    const along = (point: { x: number; y: number }) =>
      ((point.x - width / 2) * ux + (point.y - height / 2) * uy) / line + 0.5;
    const t0 = along(start);
    const t1 = along(end);
    return `linear-gradient(${round((angle + 360) % 360)}deg, ${stopList(stops.map((stop) => t0 + stop.position * (t1 - t0)))})`;
  }
  const center = px(apply(inverse, 0.5, 0.5));
  const at = `${round((center.x / (width || 1)) * 100)}% ${round((center.y / (height || 1)) * 100)}%`;
  if (paint.type === "GRADIENT_ANGULAR") {
    const handle = px(apply(inverse, 1, 0.5));
    const angle = (Math.atan2(handle.x - center.x, -(handle.y - center.y)) * 180) / Math.PI;
    return `conic-gradient(from ${round((angle + 360) % 360)}deg at ${at}, ${stopList(stops.map((stop) => stop.position))})`;
  }
  const rx = px(apply(inverse, 1, 0.5));
  const ry = px(apply(inverse, 0.5, 1));
  const radiusX = round(Math.hypot(rx.x - center.x, rx.y - center.y));
  const radiusY = round(Math.hypot(ry.x - center.x, ry.y - center.y));
  return `radial-gradient(${radiusX}px ${radiusY}px at ${at}, ${stopList(stops.map((stop) => stop.position))})`;
}

/**
 * Strokes as an outline offset to where Figma draws them (outlines don't take room, like Figma's strokes), or as
 * borders when each side has its own weight.
 */
function strokeStyles(node: NodeChange): StyleInput {
  const paint = visible(node.strokePaints).at(-1);
  const weight = node.strokeWeight ?? 1;
  if (!paint || weight <= 0) return {};
  const color = paintColor(paint) ?? "#000000";
  const style = node.dashPattern?.length ? "dashed" : "solid";
  if (node.borderStrokeWeightsIndependent) {
    return {
      borderStyle: style,
      borderColor: color,
      borderTopWidth: round(node.borderTopWeight ?? 0),
      borderRightWidth: round(node.borderRightWeight ?? 0),
      borderBottomWidth: round(node.borderBottomWeight ?? 0),
      borderLeftWidth: round(node.borderLeftWeight ?? 0),
    };
  }
  const offset = node.strokeAlign === "OUTSIDE" ? 0 : node.strokeAlign === "CENTER" ? -weight / 2 : -weight;
  return { outline: `${round(weight)}px ${style} ${color}`, outlineOffset: round(offset) };
}

function radiusStyles(node: NodeChange): StyleInput {
  if (node.type === "ELLIPSE") return { borderRadius: "50%" };
  if (node.rectangleCornerRadiiIndependent) {
    const corners = [
      node.rectangleTopLeftCornerRadius ?? 0,
      node.rectangleTopRightCornerRadius ?? 0,
      node.rectangleBottomRightCornerRadius ?? 0,
      node.rectangleBottomLeftCornerRadius ?? 0,
    ];
    if (corners.every((corner) => corner === corners[0])) return corners[0] ? { borderRadius: round(corners[0]) } : {};
    return {
      borderTopLeftRadius: round(corners[0] ?? 0),
      borderTopRightRadius: round(corners[1] ?? 0),
      borderBottomRightRadius: round(corners[2] ?? 0),
      borderBottomLeftRadius: round(corners[3] ?? 0),
    };
  }
  return node.cornerRadius ? { borderRadius: round(node.cornerRadius) } : {};
}

/** Figma's blur radius is twice CSS's, as Figma's own CSS export writes it. */
function effectStyles(effects: Effect[], text: boolean): StyleInput {
  const shadows: string[] = [];
  const styles: StyleInput = {};
  for (const effect of effects) {
    if (effect.visible === false) continue;
    const x = round(effect.offset?.x ?? 0);
    const y = round(effect.offset?.y ?? 0);
    const blur = round(effect.radius ?? 0);
    const color = colorCss(effect.color);
    if (effect.type === "DROP_SHADOW")
      shadows.push(
        text ? `${x}px ${y}px ${blur}px ${color}` : `${x}px ${y}px ${blur}px ${round(effect.spread ?? 0)}px ${color}`,
      );
    else if (effect.type === "INNER_SHADOW" && !text)
      shadows.push(`inset ${x}px ${y}px ${blur}px ${round(effect.spread ?? 0)}px ${color}`);
    else if (effect.type === "FOREGROUND_BLUR") styles.filter = `blur(${round(blur / 2)}px)`;
    else if (effect.type === "BACKGROUND_BLUR") styles.backdropFilter = `blur(${round(blur / 2)}px)`;
  }
  if (shadows.length) styles[text ? "textShadow" : "boxShadow"] = shadows.reverse().join(", ");
  return styles;
}

const WEIGHTS: [RegExp, number][] = [
  [/thin|hairline/i, 100],
  [/extra\s*light|ultra\s*light/i, 200],
  [/semi\s*bold|demi\s*bold/i, 600],
  [/extra\s*bold|ultra\s*bold/i, 800],
  [/black|heavy/i, 900],
  [/light/i, 300],
  [/medium/i, 500],
  [/bold/i, 700],
];

/** "Semi Bold Italic" as 600. */
export function fontWeight(style: string): number {
  for (const [pattern, weight] of WEIGHTS) if (pattern.test(style)) return weight;
  return 400;
}

/**
 * Styles that differ between two style maps: changed values, and "" for ones the second drops. With `placement`,
 * where it sits always counts, so an instance keeps its own place.
 */
function diffStyles(base: StyleInput, next: StyleInput, placement: boolean): StyleInput {
  const out: StyleInput = {};
  for (const [prop, value] of Object.entries(next)) {
    if (value === null || value === undefined) continue;
    const always = placement && (prop === "position" || prop === "left" || prop === "top");
    if (always || String(base[prop]) !== String(value)) out[prop] = value;
  }
  for (const prop of Object.keys(base)) {
    if (base[prop] !== null && base[prop] !== undefined && (next[prop] === undefined || next[prop] === null))
      out[prop] = "";
  }
  return out;
}

function hex(bytes: Uint8Array | undefined): string {
  if (!bytes) return "";
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The average colour in a thumbhash (Evan Wallace's ThumbHash, MIT): its first bytes hold the DC terms of L, P and Q,
 * and the alpha when present.
 */
export function thumbColor(hash: Uint8Array | undefined): string {
  if (!hash || hash.length < 5) return "#D9D9D9";
  const header = (hash[0] as number) | ((hash[1] as number) << 8) | ((hash[2] as number) << 16);
  const l = (header & 63) / 63;
  const p = ((header >> 6) & 63) / 31.5 - 1;
  const q = ((header >> 12) & 63) / 31.5 - 1;
  const hasAlpha = (header >> 23) & 1;
  const a = hasAlpha ? ((hash[5] as number) & 15) / 15 : 1;
  const b = l - (2 / 3) * p;
  const r = (3 * l - b + q) / 2;
  const g = r - q;
  return colorCss({ r, g, b, a: Math.max(0, Math.min(1, a)) });
}

import { type Animation, animationLonghands, isAnimationStyle } from "./animation";
import type { AnimationOutput } from "./animation-code";
import { applyStyles, findMain, PATH_SEP, PLACEMENT_PROPS, parseRef, qualifyRef, stripPlacement } from "./components";
import { CanvasDoc } from "./doc";
import { type Embed, type EmbedKind, embedHelpers, embedImports, embedJsx } from "./embed";
import { effectiveStyles, iconElementJsx, shaderElementJsx, styleObject, svgNodeJsx } from "./export";
import { type IconRef, iconImports, unmodifiedIcon } from "./icon";
import { PrototypeCode, textLinkWriter, withPrototypeHeader } from "./prototype-code";
import { runsJsx } from "./rich-text-code";
import type { Semantics } from "./semantics";
import { SemanticCode } from "./semantics";
import { type ShaderFill, shaderImports, shaderJsx } from "./shader";
import { docFromSnapshot } from "./snapshot";
import { stylesToTailwind, svgNodeTailwindJsx } from "./tailwind";
import { fieldStyles, mergeScene, mergeTransform, nodeStyles, TRANSFORM_CSS } from "./transform";
import type { LibraryCopy, NodeData, Override, Styles } from "./types";
import { type VideoFill, videoJsx } from "./video";

// Copy as JSX and Tailwind for designs that use components: each main becomes a React function component, and its
// instances become <Button label="Buy" /> usages. A component gets a prop for every property its instances change
// here (and every component property it defines): text as a string, visibility as show<Layer>, styles of inner
// layers as <layer><Prop>, a swapped nested instance as a node. The instance root's own changes and its place go in
// through `style`. Overrides through a nested instance become props forwarded to that nested component, so the
// code reads like hand-written React rather than a flattened copy. Each component has a props type (text a string,
// visibility a boolean, a variant one of its set's values, slots and swapped instances nodes, a link's href and as),
// so the code compiles in a strict TypeScript project as pasted.

export type CodeFormat = "inline" | "tailwind";

type Prop = {
  name: string;
  /** The main's layer the prop drives ("" never: the root's changes go in through style). */
  key: string;
  field: string;
  kind: "text" | "show" | "style" | "node" | "forward" | "slot" | "attr" | "as" | "handler";
  /** For "as" props: the component variable the tag binds to (<TitleAs>), since JSX tags can't be expressions. */
  binding?: string;
  /** A JSX expression for the default, or null for none (forwarded props fall back to the nested default). */
  fallback: string | null;
  /** For forwarded props: the nested instance and the nested component's prop they feed. */
  via?: { instance: string; prop: string };
  /** Its TypeScript type, naming React's types (ReactNode, CSSProperties, ElementType) as REACT_TYPES imports them. */
  type: string;
};

/** React's types the props types use, imported by name when the code uses them. */
const REACT_TYPES = ["CSSProperties", "ElementType", "ReactNode"] as const;

type Component = {
  ref: string;
  name: string;
  doc: CanvasDoc;
  mainId: string;
  props: Map<string, Prop>;
  /** For a variant: its set, and its value for each of the set's variant properties. */
  variant?: { set: VariantSet; values: Record<string, string> };
};

/** A component set in the code: a component per variant used, and one named after the set picking among them. */
type VariantSet = {
  name: string;
  /** Variant property names as props ("Size" as size), in the set's order, with every value the set has. */
  props: { name: string; prop: string; values: string[] }[];
  /** The set's first variant's values: what the set component renders when a prop is left out. */
  defaults: Record<string, string>;
  members: Component[];
};

const libraryDocs = new WeakMap<LibraryCopy, CanvasDoc>();

/** A library copy as a doc of its own, to read and draw its components outside the file (made once per version). */
export function libraryDoc(copy: LibraryCopy): CanvasDoc {
  const cached = libraryDocs.get(copy);
  if (cached) return cached;
  const doc = new CanvasDoc(
    docFromSnapshot({
      format: 1,
      pages: [{ id: "library", name: copy.name, background: "" }],
      nodes: copy.nodes.map((node) => ({ ...node, pageId: "library" })),
      tokens: copy.tokens,
    }),
  );
  libraryDocs.set(copy, doc);
  return doc;
}

const words = (name: string) =>
  name
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
const pascal = (name: string) =>
  words(name)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("") || "Layer";
const camel = (name: string) => {
  const out = pascal(name);
  return /^\d/.test(out) ? `layer${out}` : out.charAt(0).toLowerCase() + out.slice(1);
};
const literal = (value: string) => JSON.stringify(value);
const indent = (depth: number) => "  ".repeat(depth);

class Generator {
  private components = new Map<string, Component>();
  private sets = new Map<string, VariantSet>();
  private names = new Set<string>();
  /** Every shader fill the code draws, for its imports. */
  readonly shaders: ShaderFill[] = [];
  /** The kinds of embed the layers drew, so the code has their imports (and Rive's RiveEmbed, embed.ts). */
  readonly embeds = new Set<EmbedKind>();
  /** Every unmodified library icon the code draws with its package's component, for its imports. */
  readonly icons: IconRef[] = [];
  /** Nested instances whose component is a link, given their href as a prop (rootSemantics). */
  private linkedUsages = new Set<string>();
  /** Each doc's layers as HTML elements (semantics.ts): this file's, and each library's. */
  private semantics = new Map<CanvasDoc, SemanticCode>();

  private semantic(doc: CanvasDoc): SemanticCode {
    let code = this.semantics.get(doc);
    if (!code) {
      code = new SemanticCode(doc, "jsx");
      this.semantics.set(doc, code);
    }
    return code;
  }

  constructor(
    private doc: CanvasDoc,
    private format: CodeFormat,
    /** The prototype's links and hover variants, where they map onto code (prototype-code.ts). */
    readonly proto: PrototypeCode,
  ) {}

  /** The component for a ref, made the first time it is used. Refs are qualified ("<library>:<id>" outside it). */
  component(ref: string): Component | null {
    const existing = this.components.get(ref);
    if (existing) return existing;
    const main = findMain(this.doc.componentSource, ref);
    if (!main) return null;
    const { library } = parseRef(ref);
    const copy = library ? this.doc.librariesMap.get(library) : null;
    const doc = copy ? libraryDoc(copy) : this.doc;
    const parent = main.node.parentId ? doc.rawNode(main.node.parentId) : null;
    const set = parent?.componentSet ? this.setFor(doc, parent, library) : null;
    const values = main.node.component?.variant ?? {};
    const name = this.uniqueName(pascal(set ? `${set.name} ${Object.values(values).join(" ")}` : main.node.name));
    const component: Component = { ref, name, doc, mainId: main.node.id, props: new Map() };
    if (set) {
      component.variant = { set, values };
      set.members.push(component);
    }
    this.components.set(ref, component);
    for (const property of main.node.component?.properties ?? []) {
      for (const target of property.targets) {
        const field = property.type === "text" ? "text" : property.type === "boolean" ? "hidden" : "swap";
        this.need(component, target, field, camel(property.name));
      }
    }
    // Every slot is a prop, filled or not: it is how the component takes content.
    const walk = (id: string) => {
      for (const child of doc.rawChildIds(id)) {
        const node = doc.rawNode(child);
        if (!node || node.instance) continue;
        if (node.slot) this.need(component, child, "slot");
        walk(child);
      }
    };
    walk(main.node.id);
    // A root that is a link takes where it goes, and one that is a button what it does, whether or not this file's
    // instances set them, so the component can be used as one in code.
    const tag = this.semantic(doc).element(main.node.id).tag;
    if (tag === "a") this.need(component, main.node.id, "semantics.href");
    else if (tag === "button") this.need(component, main.node.id, "onClick");
    return component;
  }

  private uniqueName(base: string): string {
    const clean = /^\d/.test(base) ? `Component${base}` : base;
    let name = clean;
    for (let n = 2; this.names.has(name); n++) name = `${clean}${n}`;
    this.names.add(name);
    return name;
  }

  private setFor(doc: CanvasDoc, set: NodeData, library: string | null): VariantSet {
    const key = `${library ?? ""}:${set.id}`;
    const existing = this.sets.get(key);
    if (existing) return existing;
    const first = doc
      .rawChildIds(set.id)
      .map((id) => doc.rawNode(id))
      .find((node) => node?.component?.variant);
    const defaults = first?.component?.variant ?? {};
    const variants = doc
      .rawChildIds(set.id)
      .map((id) => doc.rawNode(id)?.component?.variant)
      .filter((variant): variant is Record<string, string> => !!variant);
    const out: VariantSet = {
      name: this.uniqueName(pascal(set.name)),
      props: Object.keys(defaults).map((name) => ({
        name,
        prop: camel(name),
        values: [
          ...new Set(variants.map((variant) => variant[name]).filter((value) => value !== undefined)),
        ] as string[],
      })),
      defaults,
      members: [],
    };
    this.sets.set(key, out);
    return out;
  }

  /** How a component is written where it is used: a variant through its set, with the values that differ. */
  private tag(component: Component): string {
    const variant = component.variant;
    if (!variant) return component.name;
    const attrs = variant.set.props
      .filter(({ name }) => variant.values[name] !== undefined && variant.values[name] !== variant.set.defaults[name])
      .map(({ name, prop }) => `${prop}=${literal(variant.values[name] as string)}`);
    return [variant.set.name, ...attrs].join(" ");
  }

  /** Makes sure a component takes a prop for one override, and returns that prop. */
  need(component: Component, key: string, field: string, preferred?: string): Prop | null {
    const id = `${key}|${field}`;
    const existing = component.props.get(id);
    if (existing) return existing;
    const at = key.indexOf(PATH_SEP);
    const layerId = at === -1 ? key : key.slice(0, at);
    const layer = component.doc.rawNode(layerId);
    if (!layer || !component.doc.rawSubtreeIds(component.mainId).includes(layerId)) return null;
    // A boolean group's operands are drawn into its result, not written out, so no prop can reach them.
    for (let at = layer.parentId; at && at !== component.mainId; at = component.doc.rawNode(at)?.parentId ?? null)
      if (component.doc.rawNode(at)?.boolean) return null;
    let prop: Prop;
    if (at !== -1) {
      // Through a nested instance: the nested component takes the prop, and this one forwards it.
      const nestedRef = layer.instance ? qualifyRef(layer.instance.componentId, parseRef(component.ref).library) : null;
      const nested = nestedRef ? this.component(nestedRef) : null;
      const inner = nested ? this.need(nested, key.slice(at + 1), field) : null;
      if (!nested || !inner) return null;
      prop = {
        name: this.propName(component, `${camel(layer.name)} ${inner.name}`),
        key,
        field,
        kind: "forward",
        fallback: null,
        via: { instance: layerId, prop: inner.name },
        type: inner.type,
      };
    } else if (field === "text") {
      prop = {
        name: this.propName(component, preferred ?? camel(layer.name)),
        key,
        field,
        kind: "text",
        fallback: literal(layer.text ?? ""),
        type: "string",
      };
    } else if (field === "hidden") {
      prop = {
        name: this.propName(component, preferred ?? `show ${layer.name}`),
        key,
        field,
        kind: "show",
        fallback: layer.hidden ? "false" : "true",
        type: "boolean",
      };
    } else if (field === "swap") {
      const ref = layer.instance ? qualifyRef(layer.instance.componentId, parseRef(component.ref).library) : null;
      const nested = ref ? this.component(ref) : null;
      prop = {
        name: this.propName(component, preferred ?? camel(layer.name)),
        key,
        field,
        kind: "node",
        fallback: nested ? `<${this.tag(nested)} />` : "null",
        type: "ReactNode",
      };
    } else if (field === "shader") {
      // A shader fill an instance sets or removes: the element itself, defaulting to the main's.
      if (layer.type === "text") return null;
      prop = {
        name: this.propName(component, preferred ?? `${layer.name} shader`),
        key,
        field,
        kind: "node",
        fallback: layer.shader ? this.shaderValue(layer.shader, 2) : "null",
        type: "ReactNode",
      };
    } else if (field === "video") {
      // A video fill an instance sets or removes: the <video> itself, defaulting to the main's.
      if (layer.type === "text") return null;
      prop = {
        name: this.propName(component, preferred ?? `${layer.name} video`),
        key,
        field,
        kind: "node",
        fallback: layer.video ? videoJsx(layer.video, indent(2)).trimStart() : "null",
        type: "ReactNode",
      };
    } else if (field === "embed") {
      // An embed an instance sets or removes: the RiveEmbed itself, defaulting to the main's.
      if (layer.type === "text") return null;
      prop = {
        name: this.propName(component, preferred ?? `${layer.name} embed`),
        key,
        field,
        kind: "node",
        fallback: layer.embed ? this.embedValue(layer.embed, 2) : "null",
        type: "ReactNode",
      };
    } else if (field === "slot") {
      // A slot named "Children" (or the only one, unnamed) is React's children; others are named node props.
      const wanted = camel(layer.slot?.name ?? layer.name);
      const taken = [...component.props.values()].some((prop) => prop.name === "children");
      prop = {
        name: wanted === "children" && !taken ? "children" : this.propName(component, wanted),
        key,
        field,
        kind: "slot",
        fallback: null,
        type: "ReactNode",
      };
    } else if (field.startsWith("styles.")) {
      const css = field.slice(7);
      // The transform's properties as the main's layer draws them: its fields compiled in. The same for its
      // animations, which an instance's own list sets through these props.
      const value = (
        (TRANSFORM_CSS as readonly string[]).includes(css)
          ? nodeStyles(layer)
          : isAnimationStyle(css)
            ? animationLonghands(layer.animation)
            : layer.styles
      )[css];
      prop = {
        name: this.propName(component, `${layer.name} ${css}`),
        key,
        field,
        kind: "style",
        fallback: value === undefined ? null : literal(value),
        // The property's own type, so a value like "absolute" is checked against what position takes.
        type: `CSSProperties[${literal(css)}]`,
      };
    } else if (field === "onClick") {
      // A click an instance gives a root that has to stay a button (prototype-code.ts): its navigation.
      prop = {
        name: this.propName(component, "on click"),
        key,
        field,
        kind: "handler",
        fallback: null,
        type: "() => void",
      };
    } else if (field.startsWith("semantics.")) {
      // An instance's own HTML for a layer (semantics.ts): its tag through an `as` prop, or one attribute. The root's
      // are plain `as` and `href`, the way components take them.
      const name = field.slice(10);
      const owner = layerId === component.mainId ? "" : layer.name;
      if (name === "tag") {
        const propName = this.propName(component, `${owner} as`);
        prop = {
          name: propName,
          key,
          field,
          kind: "as",
          fallback: literal(this.semantic(component.doc).element(layerId).tag),
          binding: pascal(propName),
          type: "ElementType",
        };
      } else if (SEMANTIC_ATTRS[name]) {
        const value = (layer.semantics as Record<string, unknown> | undefined)?.[name];
        prop = {
          name: this.propName(component, `${owner} ${name}`),
          key,
          field,
          kind: "attr",
          fallback: value === undefined ? null : literal(String(value)),
          type: "string",
        };
      } else return null;
    } else return null;
    component.props.set(id, prop);
    return prop;
  }

  private propName(component: Component, wanted: string): string {
    const base = camel(wanted);
    const taken = new Set([...component.props.values()].map((prop) => prop.name).concat(["style", "children"]));
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
    return name;
  }

  /** Registers the props an instance's overrides need, and returns its usage's prop list. */
  usage(component: Component, overrides: Record<string, Override>): string[] {
    const attrs: string[] = [];
    for (const [key, override] of Object.entries(overrides)) {
      const entries: [string, unknown][] = [];
      if (override.text !== undefined) entries.push(["text", override.text]);
      if (override.hidden !== undefined) entries.push(["hidden", override.hidden]);
      if (override.swap !== undefined) entries.push(["swap", override.swap]);
      if (override.shader !== undefined) entries.push(["shader", override.shader]);
      if (override.video !== undefined) entries.push(["video", override.video]);
      if (override.embed !== undefined) entries.push(["embed", override.embed]);
      // Transform and camera fields go in as the CSS the layer then draws, its main's fields with these over them.
      const fields = override.transform || override.scene3d ? this.fieldStyles(component, key, override) : {};
      for (const [css, value] of Object.entries(override.styles ?? {}))
        if (value && !(css in fields)) entries.push([`styles.${css}`, value]);
      for (const [css, value] of Object.entries(fields)) entries.push([`styles.${css}`, value]);
      // An instance's own animations for the layer: the animation longhands its list draws (animation.ts).
      if (override.animation) {
        this.proto.animation.use(override.animation);
        for (const [css, value] of Object.entries(animationStyles(override.animation)))
          entries.push([`styles.${css}`, value]);
      }
      for (const [field, value] of Object.entries(override.semantics ?? {}))
        if (value !== undefined && (field === "tag" || SEMANTIC_ATTRS[field]))
          entries.push([`semantics.${field}`, value]);
      for (const [field, value] of entries) {
        const prop = this.need(component, key, field);
        if (!prop) continue;
        attrs.push(`${prop.name}=${this.valueOf(field, value)}`);
      }
    }
    return attrs;
  }

  /** The CSS an override's transform and camera fields draw on a main's layer (key as in the overrides). */
  private fieldStyles(component: Component, key: string, override: Override): Styles {
    const layer = component.doc.node(key);
    if (!layer) return {};
    const drawn: NodeData = {
      ...layer,
      styles: applyStyles(layer.styles, override.styles),
      transform: mergeTransform(layer.transform, override.transform),
      scene3d: mergeScene(layer.scene3d, override.scene3d),
    };
    return fieldStyles(override, nodeStyles(drawn));
  }

  /**
   * What an instance sets on its root's HTML as usage props: its own tag and attributes (semantics.ts), and, when its
   * component is a link, where its click goes as the href, so the usage isn't wrapped in a second link. `linked` says
   * the usage carries its link.
   */
  private rootSemantics(component: Component, node: NodeData, own: Semantics | undefined) {
    const attrs: string[] = [];
    const fields: [string, unknown][] = Object.entries(own ?? {}).filter(
      ([field, value]) => value !== undefined && (field === "tag" || SEMANTIC_ATTRS[field]),
    );
    const tag = (own?.tag as string | undefined) ?? this.semantic(component.doc).element(component.mainId).tag;
    const chosen = (own?.tag as string | undefined) ?? component.doc.rawNode(component.mainId)?.semantics?.tag;
    const href = !own?.href ? this.proto.clickHref(node) : null;
    let linked = tag === "a" && !!own?.href;
    // The same rule as layers that aren't components (prototype-code.ts): a link component takes the href, a root
    // that is only inferred to be a button becomes the link, and a chosen button stays one and navigates on click.
    // Never a link around a button.
    if (href && tag === "a") {
      fields.push(["href", href]);
      linked = true;
    } else if (href && tag === "button" && chosen !== "button") {
      fields.push(["tag", "a"], ["href", href]);
      linked = true;
    } else if ((href && tag === "button") || (!href && !own?.href)) {
      // Back, and links that open a new tab, have no plain href either: they go in as the click.
      const navigation = this.proto.clickNavigation(node);
      const onClick = navigation ? this.need(component, component.mainId, "onClick") : null;
      if (onClick && navigation) {
        attrs.push(`${onClick.name}={() => ${navigation}}`);
        linked = true;
      }
    }
    for (const [field, value] of fields) {
      const prop = this.need(component, component.mainId, `semantics.${field}`);
      if (prop) attrs.push(`${prop.name}=${this.valueOf(`semantics.${field}`, value)}`);
    }
    return { attrs, linked };
  }

  private valueOf(field: string, value: unknown): string {
    if (field === "hidden") return `{${value ? "false" : "true"}}`;
    if (field === "swap") {
      const swapped = this.component(String(value));
      return swapped ? `{<${this.tag(swapped)} />}` : "{null}";
    }
    if (field === "shader") return value ? `{${this.shaderValue(value as ShaderFill, 1)}}` : "{null}";
    if (field === "video") return value ? `{${videoJsx(value as VideoFill, indent(1)).trimStart()}}` : "{null}";
    if (field === "embed") return value ? `{${this.embedValue(value as Embed, 1)}}` : "{null}";
    return literal(String(value));
  }

  /** An embed as an element value, noted for its runtime's import. */
  private embedValue(embed: Embed, depth: number): string {
    this.embeds.add(embed.kind);
    return embedJsx(embed, indent(depth)).trimStart();
  }

  /** A shader fill as an element value, noted for the import line. */
  private shaderValue(shader: ShaderFill, depth: number): string {
    this.shaders.push(shader);
    return shaderJsx(shader, indent(depth)).trimStart();
  }

  // ---- Elements ----

  /** A text layer's words: formatted runs as spans and inline links (rich-text-code.ts), plain text as it is. */
  private textBody(doc: CanvasDoc, node: NodeData, semantic: SemanticCode): string {
    if (!node.runs) return textJsx(node.text ?? "");
    return runsJsx(node.runs, textLinkWriter(doc, semantic, node.id), (styles) => this.attrs(styles, []));
  }

  private attrs(styles: Styles, expressions: [string, string][], spread?: string): string {
    const parts: string[] = [];
    let rest = styles;
    if (this.format === "tailwind") {
      const tailwind = stylesToTailwind(styles);
      if (tailwind.classes.length) parts.push(`className=${literal(tailwind.classes.join(" "))}`);
      rest = tailwind.rest;
    }
    const entries = [
      ...Object.entries(rest).map(
        ([prop, value]) => `${/^[a-zA-Z_$][\w$]*$/.test(prop) ? prop : literal(prop)}: ${literal(value)}`,
      ),
      ...expressions.map(([prop, expression]) => `${prop}: ${expression}`),
    ];
    if (spread) entries.push(`...${spread}`);
    if (entries.length) parts.push(`style={{ ${entries.join(", ")} }}`);
    return parts.length ? ` ${parts.join(" ")}` : "";
  }

  /** A main's layer inside its component's body. */
  private body(component: Component, id: string, depth: number, root: boolean): string {
    const doc = component.doc;
    const node = doc.rawNode(id);
    if (!node) return "";
    const show = component.props.get(`${id}|hidden`);
    if (node.hidden && !show) return "";
    let styles = this.proto.styles(node, effectiveStyles(doc, node, { topLevel: "export", code: true }), {
      semantic: false,
    });
    if (root) {
      // Where the main sits is the instance's business, but a root that contains its shader or absolutely placed
      // layers (effectiveStyles made it relative) must stay their containing block, or they escape to the page.
      const contains = styles.position === "relative";
      styles = stripPlacement(styles);
      if (contains) styles.position = "relative";
      if (node.hidden) delete styles.display;
    }
    if (show) delete styles.display;
    styles = this.semantic(doc).styles(node, styles);
    const expressions: [string, string][] = [];
    for (const prop of component.props.values()) {
      if (prop.key !== id || prop.kind !== "style") continue;
      const css = prop.field.slice(7);
      delete styles[css];
      expressions.push([css, prop.name]);
    }
    let element: string;
    if (node.instance && !root) {
      element = this.nested(component, node, styles, depth);
    } else if (node.type === "svg" && node.svg) {
      element = this.svg(node, depth, styles);
    } else if (node.type === "text") {
      const text = component.props.get(`${id}|text`);
      const content = text ? `{${text.name}}` : this.textBody(doc, node, this.semantic(doc));
      element = `${indent(depth)}<div${this.attrs(styles, expressions, root ? "style" : undefined)}>${content}</div>`;
    } else {
      const slot = node.slot ? component.props.get(`${id}|slot`) : undefined;
      const children = doc
        .rawChildIds(id)
        .map((child) => this.body(component, child, depth + (slot ? 2 : 1), false))
        .filter(Boolean);
      // An instance can set its own shader, video or embed on this layer: then that one is a prop, the main's by
      // default, drawn in its place in the stack.
      const shaderProp = component.props.get(`${id}|shader`);
      const videoProp = component.props.get(`${id}|video`);
      const embedProp = component.props.get(`${id}|embed`);
      const shader =
        shaderProp || videoProp || embedProp
          ? this.shader(doc, node, depth + 1, {
              shader: shaderProp?.name,
              video: videoProp?.name,
              embed: embedProp?.name,
            })
          : this.shader(doc, node, depth + 1);
      if ((shaderProp && !node.shader) || (videoProp && !node.video) || (embedProp && !node.embed)) {
        styles.position ??= "relative";
        styles.isolation = "isolate";
      }
      const open = `${indent(depth)}<div${this.attrs(styles, expressions, root ? "style" : undefined)}`;
      if (slot) {
        // A slot renders what it is given, and its own children when given nothing.
        const fallback = children.length
          ? ` ?? (\n${indent(depth + 1)}<>\n${children.join("\n")}\n${indent(depth + 1)}</>\n${indent(depth + 1)})`
          : "";
        element = `${open}>\n${shader ? `${shader}\n` : ""}${indent(depth + 1)}{${slot.name}${fallback}}\n${indent(depth)}</div>`;
      } else {
        const inner = [shader, ...children].filter(Boolean);
        element = inner.length ? `${open}>\n${inner.join("\n")}\n${indent(depth)}</div>` : `${open} />`;
      }
    }
    // Its HTML element first (this doc's or the library's semantics, then props instances set), then its prototype.
    if (!node.instance || root) element = this.semantic(doc).decorate(element, node);
    for (const prop of component.props.values())
      if (prop.key === id && (prop.kind === "attr" || prop.kind === "as" || prop.kind === "handler"))
        element = semanticProp(element, prop);
    element = this.proto.decorate(element, node, {
      usage: !!node.instance && !root,
      semantic: false,
      doc,
      linked: this.linkedUsages.has(node.id),
    });
    if (show && !root)
      return `${indent(depth)}{${show.name} && (\n${indent(1)}${element.replace(/\n/g, `\n${indent(1)}`)}\n${indent(depth)})}`;
    return element;
  }

  /** A nested instance inside a main: its component, its own overrides, and the props this component forwards. */
  private nested(component: Component, node: NodeData, styles: Styles, depth: number): string {
    const swap = component.props.get(`${node.id}|swap`);
    if (swap) return `${indent(depth)}{${swap.name}}`;
    const ref = qualifyRef(node.instance?.componentId ?? "", parseRef(component.ref).library);
    const nested = this.component(ref);
    if (!nested) return "";
    const attrs = this.usage(nested, node.instance?.overrides ?? {});
    const html = this.rootSemantics(nested, node, node.semantics);
    attrs.push(...html.attrs);
    if (html.linked) this.linkedUsages.add(node.id);
    for (const prop of component.props.values())
      if (prop.via?.instance === node.id) attrs.push(`${prop.via.prop}={${prop.name}}`);
    const place = placementOf(node.styles, styles);
    if (Object.keys(place).length) attrs.push(`style={${styleObject(place)}}`);
    // What this main puts in the nested instance's slots is part of this main.
    const content = this.slotContent(nested, component.doc, node.id, (child, at) =>
      this.body(component, child, at, false),
    );
    return this.element(this.tag(nested), [...attrs, ...content.attrs], content.children, depth);
  }

  /** An instance's slot content as props, and as children for the `children` slot. */
  private slotContent(
    component: Component,
    doc: CanvasDoc,
    instanceId: string,
    render: (id: string, depth: number) => string,
  ): { attrs: string[]; children: ((depth: number) => string) | null } {
    const groups = new Map<string, string[]>();
    for (const child of doc.rawChildIds(instanceId)) {
      const slotOf = doc.rawNode(child)?.slotOf;
      if (slotOf !== undefined) groups.set(slotOf, [...(groups.get(slotOf) ?? []), child]);
    }
    const attrs: string[] = [];
    let children: ((depth: number) => string) | null = null;
    for (const [key, ids] of groups) {
      const prop = this.need(component, key, "slot");
      if (!prop) continue;
      const write = (depth: number) =>
        ids
          .map((id) => render(id, depth))
          .filter(Boolean)
          .join("\n");
      if (prop.name === "children") children = write;
      else attrs.push(`${prop.name}={<>\n${write(2)}\n${indent(1)}</>}`);
    }
    return { attrs, children };
  }

  /** A component usage: self-closing, or wrapping its children. */
  private element(tag: string, attrs: string[], children: ((depth: number) => string) | null, depth: number) {
    const open = `${indent(depth)}<${tag}${attrs.length ? ` ${attrs.join(" ")}` : ""}`;
    if (!children) return `${open} />`;
    const name = tag.split(" ")[0];
    return `${open}>\n${children(depth + 1)}\n${indent(depth)}</${name}>`;
  }

  /** The selection itself: plain layers as elements, instances as component usages. */
  selection(id: string, depth: number, root: boolean): string {
    const node = this.doc.requireNode(id);
    if (node.hidden) return "";
    const styles = this.proto.styles(node, effectiveStyles(this.doc, node, { topLevel: "export", code: true }));
    if (root && node.parentId !== null && styles.position === "absolute") {
      delete styles.left;
      delete styles.top;
      delete styles.position;
    }
    if (node.instance && !node.instance.missing) {
      const component = this.component(node.instance.componentId);
      if (component) {
        const raw = node.source ? null : this.doc.rawNode(id);
        const attrs = this.usage(component, raw?.instance?.overrides ?? node.instance.overrides);
        const own = raw ? raw.styles : (this.doc.expansion(id.split(PATH_SEP)[0] as string)?.diffs.get(id) ?? {});
        const style: Styles = {};
        for (const [prop, value] of Object.entries(own))
          if (value && prop in styles) style[prop] = styles[prop] as string;
        // Its own transform and camera fields, which live beside its styles: the CSS they draw over the main's.
        if (raw) Object.assign(style, fieldStyles(raw, styles));
        // And its own animations, which replace its main's (an empty list stops them).
        if (raw?.animation) {
          this.proto.animation.use(raw.animation);
          Object.assign(style, animationStyles(raw.animation));
        }
        if (Object.keys(style).length) attrs.push(`style={${styleObject(style)}}`);
        // A shader the instance set on its root, or took off it.
        if (raw && (raw.shader || raw.instance?.noShader)) {
          const prop = this.need(component, component.mainId, "shader");
          if (prop) attrs.push(`${prop.name}=${this.valueOf("shader", raw.shader ?? false)}`);
        }
        // And a video it set on its root, or took off it.
        if (raw && (raw.video || raw.instance?.noVideo)) {
          const prop = this.need(component, component.mainId, "video");
          if (prop) attrs.push(`${prop.name}=${this.valueOf("video", raw.video ?? false)}`);
        }
        // And an embed.
        if (raw && (raw.embed || raw.instance?.noEmbed)) {
          const prop = this.need(component, component.mainId, "embed");
          if (prop) attrs.push(`${prop.name}=${this.valueOf("embed", raw.embed ?? false)}`);
        }
        const html = this.rootSemantics(component, node, raw?.semantics);
        attrs.push(...html.attrs);
        const content = raw
          ? this.slotContent(component, this.doc, id, (child, at) => this.selection(child, at, false))
          : { attrs: [], children: null };
        return this.proto.decorate(
          this.element(this.tag(component), [...attrs, ...content.attrs], content.children, depth),
          node,
          { usage: true, linked: html.linked },
        );
      }
    }
    if (node.component) {
      // A main in the selection: its component, used once with nothing changed.
      const component = this.component(id);
      if (component) return `${indent(depth)}<${this.tag(component)} />`;
    }
    if (node.type === "svg" && node.svg) return this.proto.decorate(this.svg(node, depth, styles), node);
    if (node.type === "text")
      return this.proto.decorate(
        `${indent(depth)}<div${this.attrs(styles, [])}>${this.textBody(this.doc, node, this.proto.semantic)}</div>`,
        node,
      );
    const children = this.doc
      .childIds(id)
      .map((child) => this.selection(child, depth + 1, false))
      .filter(Boolean);
    const inner = [this.shader(this.doc, node, depth + 1), ...children].filter(Boolean);
    const open = `${indent(depth)}<div${this.attrs(styles, [])}`;
    return this.proto.decorate(
      inner.length ? `${open}>\n${inner.join("\n")}\n${indent(depth)}</div>` : `${open} />`,
      node,
    );
  }

  /**
   * An SVG layer (a boolean group draws its result) with the styles worked out here, so one placed absolutely in its
   * frame keeps its place.
   */
  private svg(node: NodeData, depth: number, styles: Styles): string {
    const icon = unmodifiedIcon(node);
    if (icon) {
      this.icons.push(icon);
      return iconElementJsx(icon, styles, depth, this.format === "tailwind" ? stylesToTailwind : undefined);
    }
    return (
      (this.format === "tailwind" ? svgNodeTailwindJsx(node, depth, styles) : svgNodeJsx(node, depth, styles)) ?? ""
    );
  }

  /** A layer's shader fill as its first child, noted for the import line. */
  private shader(
    doc: CanvasDoc,
    node: NodeData,
    depth: number,
    props?: { shader?: string; video?: string; embed?: string },
  ): string {
    if (node.type === "text") return "";
    // The shader and the video in their place in the fill stack, with the fills over each (export.ts).
    if (node.shader && !props?.shader) this.shaders.push(node.shader);
    if (node.embed) this.embeds.add(node.embed.kind);
    return shaderElementJsx(doc, node, depth, node.styles, {
      ...(this.format === "tailwind" ? { tailwind: stylesToTailwind } : {}),
      ...(props ? { props } : {}),
    });
  }

  /** Every component used, as function components. Bodies are written last, once every prop is known. */
  definitions(): string {
    // Writing a body registers the props its nested instances use, and can add components, so bodies are
    // written until nothing new turns up; then once more for the output.
    const signature = () =>
      [...this.components.values()].map((component) => `${component.ref}:${component.props.size}`).join(",");
    for (let round = 0; round < 16; round++) {
      const before = signature();
      for (const component of [...this.components.values()]) this.body(component, component.mainId, 2, true);
      if (signature() === before) break;
    }
    const out: string[] = [];
    for (const component of this.components.values()) {
      const body = this.body(component, component.mainId, 2, true);
      const props = [...component.props.values()].map((prop) =>
        prop.fallback === null
          ? prop.name
          : `${prop.name}${prop.binding ? `: ${prop.binding}` : ""} = ${prop.fallback}`,
      );
      props.push("style");
      const fields = [...component.props.values()].map((prop) => `  ${prop.name}?: ${prop.type};`);
      fields.push("  style?: CSSProperties;");
      out.push(
        `type ${component.name}Props = {\n${fields.join("\n")}\n};\n\nfunction ${component.name}({ ${props.join(", ")} }: ${component.name}Props) {\n  return (\n${body}\n  );\n}`,
      );
    }
    // Each set used: a component named after it that renders the variant its props pick.
    const dispatchers: string[] = [];
    for (const set of this.sets.values()) {
      const fallback = set.members[0];
      if (!fallback) continue;
      const params = set.props.map(({ name, prop }) => `${prop} = ${literal(set.defaults[name] ?? "")}`);
      // A variant's value is one of the set's; the rest go to the variant, so the set takes every variant's props.
      const variants = set.props.map(
        ({ prop, values }) => `  ${prop}?: ${values.map(literal).join(" | ") || "string"};`,
      );
      const type = [`{\n${variants.join("\n")}\n}`, ...set.members.map((member) => `${member.name}Props`)].join(" & ");
      const branches = set.members.map((member) => {
        const test = set.props
          .map(({ name, prop }) => `${prop} === ${literal(member.variant?.values[name] ?? "")}`)
          .join(" && ");
        return `  if (${test || "true"}) return <${member.name} {...props} />;`;
      });
      dispatchers.push(
        `type ${set.name}Props = ${type};\n\nfunction ${set.name}({ ${[...params, "...props"].join(", ")} }: ${set.name}Props) {\n${branches.join("\n")}\n  return <${fallback.name} {...props} />;\n}`,
      );
    }
    return [...out.reverse(), ...dispatchers].join("\n\n");
  }

  /** The import of React's types the props types name. */
  typeImports(definitions: string): string {
    const used = REACT_TYPES.filter((name) => new RegExp(`\\b${name}\\b`).test(definitions));
    return used.length ? `import type { ${used.join(", ")} } from "react";` : "";
  }

  hasComponents(): boolean {
    return this.components.size > 0;
  }
}

/** What places a nested instance in its main: its own placement styles, as they render. */
function placementOf(raw: Styles, rendered: Styles): Styles {
  const out: Styles = {};
  for (const prop of Object.keys(raw))
    if (PLACEMENT_PROPS.has(prop) && rendered[prop] !== undefined) out[prop] = rendered[prop] as string;
  return out;
}

/** Semantics fields an instance can set through a prop, with the attribute each writes. */
const SEMANTIC_ATTRS: Record<string, string> = {
  href: "href",
  target: "target",
  rel: "rel",
  alt: "alt",
  ariaLabel: "aria-label",
};

/** A layer's element with one semantics prop applied: its tag bound to an `as` prop, or an attribute from a prop. */
/** Where an element's opening tag ends (its "/>" or ">"), past attribute values in quotes and braces. */
function openEnd(element: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < element.length; i++) {
    const char = element[i];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === "{") depth++;
    else if (char === "}") depth--;
    else if (depth === 0 && char === ">") return element[i - 1] === "/" ? i - 1 : i;
  }
  return element.length;
}

function semanticProp(element: string, prop: Prop): string {
  const open = /^(\s*)<([A-Za-z][\w.]*)/.exec(element);
  if (!open) return element;
  const [, indent, tag] = open as unknown as [string, string, string];
  if (prop.kind === "as" && prop.binding) {
    let out = element.replace(/^(\s*)<[A-Za-z][\w.]*/, `${indent}<${prop.binding}`);
    if (!/\/>\s*$/.test(out)) out = out.replace(new RegExp(`</${tag}>(\\s*)$`), `</${prop.binding}>$1`);
    // A button's type only belongs on a button: rendered as a link, it has none.
    const end = openEnd(out);
    return `${out.slice(0, end).replace(/\stype="button"/, ` type={${prop.binding} === "button" ? "button" : undefined}`)}${out.slice(end)}`;
  }
  const attr = prop.kind === "handler" ? prop.field : SEMANTIC_ATTRS[prop.field.slice(10)];
  if (!attr) return element;
  // The static attribute decorate wrote, if any, gives way to the prop.
  const end = openEnd(element);
  const head = element
    .slice(0, end)
    .replace(new RegExp(`\\s${attr}=("[^"]*"|\\{[^}]*\\})`), "")
    .trimEnd();
  const rest = element.slice(end);
  return `${head} ${attr}={${prop.name}}${rest.startsWith("/>") ? " " : ""}${rest}`;
}

function textJsx(text: string): string {
  return text
    .split("\n")
    .map((line) => (/[{}<>"'`\\]/.test(line) || line.trim() !== line || line === "" ? `{${literal(line)}}` : line))
    .join("<br />");
}

/** Whether the selection draws any component (an instance, a nested one, or a main). */
export function usesComponents(doc: CanvasDoc, ids: string[]): boolean {
  return doc.roots(ids).some((id) =>
    doc.subtreeIds(id).some((nodeId) => {
      const node = doc.node(nodeId);
      return !!(node?.instance || node?.component);
    }),
  );
}

/**
 * The selection as React code with its components as function components, or null when it uses none (callers then
 * keep their plain output).
 */
export function componentCode(
  doc: CanvasDoc,
  ids: string[],
  format: CodeFormat,
  options: { animation?: AnimationOutput } = {},
): string | null {
  if (!usesComponents(doc, ids)) return null;
  const generator = new Generator(doc, format, new PrototypeCode(doc, format, ids, { animation: options.animation }));
  const roots = doc.roots(ids);
  const usage = roots.map((id) => generator.selection(id, 0, true)).filter(Boolean);
  if (!generator.hasComponents()) return null;
  const definitions = generator.definitions();
  const body =
    usage.length === 1 ? (usage[0] as string) : `<>\n${usage.map((line) => line.replace(/^/gm, "  ")).join("\n")}\n</>`;
  const imports = [
    shaderImports(generator.shaders),
    iconImports(generator.icons),
    embedImports(generator.embeds),
    generator.typeImports(definitions),
  ]
    .filter(Boolean)
    .join("\n");
  const helper = embedHelpers(generator.embeds);
  const helpers = helper ? `${helper}\n\n` : "";
  return `${imports ? `${imports}\n\n` : ""}${withPrototypeHeader(generator.proto, `${helpers}${definitions}\n\n${body}`)}\n`;
}

/** An animation list as the longhands it draws; an empty list as animation-name none, which stops the main's. */
function animationStyles(list: Animation[]): Styles {
  return list.length ? animationLonghands(list) : { animationName: "none" };
}

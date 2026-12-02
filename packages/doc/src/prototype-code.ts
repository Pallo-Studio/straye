import { AnimationCode, type AnimationOutput } from "./animation-code";
import { findMain, isVirtualId, parseRef } from "./components";
import { camelToKebab } from "./css";
import type { CanvasDoc } from "./doc";
import { escapeAttr } from "./html";
import { type Action, EASINGS, type Interaction } from "./prototype-model";
import type { TextLink } from "./rich-text";
import type { LinkWriter } from "./rich-text-code";
import { type LinkPaths, SemanticCode } from "./semantics";
import { pagePathOf } from "./seo";
import { stylesToTailwind } from "./tailwind";
import type { NodeData, Styles } from "./types";

// What copied code keeps of a prototype, where it maps cleanly onto the web:
//   - a click that navigates to a frame becomes a link to that page (<a href="/about">, its SEO slug when it has
//     one), one that opens a URL a link to it, one that scrolls to a layer a link to its anchor, and Back an onClick
//     that goes back. Links agree with the layer's HTML (semantics.ts): a layer whose tag is only inferred becomes
//     the <a>, a chosen button stays a button that navigates on click, a chosen heading or a list item holds the
//     link, and nothing becomes a link inside a link or a button;
//   - a hover that changes an instance to another variant becomes CSS hover styles for what the variant changes,
//     with its animation as a CSS transition;
//   - a layer fixed while its page scrolls becomes position: sticky.
// Everything else (overlays, while pressing, after a delay, keys, a click that changes variant, smart animate
// between pages) needs app state, so the code says, in a comment at its top, what was left out.
// Generators build their elements as before; decorate() rewrites each element's opening tag. "html" writes the same
// for a whole HTML page: attributes as HTML, a pressed variant as an :active rule, hover rules for its stylesheet. A
// copied page (seo-code.ts) runs what needs a script as onclick handlers; a published site (site-code.ts), whose
// policy allows no inline script, writes it as data-straye-* attributes its small runtime reads.

export type CodeStyle = "inline" | "tailwind" | "html";

export type PrototypeCodeOptions = {
  /** Where a frame lives on the site; null when the site leaves it out, so nothing links to it. */
  pathOf?: (frame: NodeData) => string | null;
  /** The page loads the site runtime (site-code.ts): clicks that need a script are data-straye-* attributes. */
  runtime?: boolean;
  /** How layers' animations come out (animation-code.ts): CSS, the default, or Motion for JSX. */
  animation?: AnimationOutput;
};

/**
 * Elements that can't become a link themselves, so a link goes around them: HTML's void elements, and media whose
 * box is all they are.
 */
const VOID_TAGS = new Set(["img", "input", "br", "hr", "source", "meta", "link", "video", "canvas", "iframe"]);

/** A page path for a frame: "/" for Home (or Index), else its name in kebab case. */
export function pagePath(name: string): string {
  const slug = slugify(name);
  return slug === "home" || slug === "index" || slug === "" ? "/" : `/${slug}`;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-");
}

const PLACEMENT = new Set(["left", "top", "right", "bottom", "position", "width", "height", "flexGrow", "alignSelf"]);

export class PrototypeCode {
  private rules: string[] = [];
  private notes: string[] = [];
  private hoverCount = 0;
  private hovers = new Map<string, string | null>();
  /** Layers a click scrolls to, by id, with the anchor they get. */
  private anchors = new Map<string, string>();

  /** Each layer's HTML element (semantics.ts): links and their tags have to agree. */
  readonly semantic: SemanticCode;
  /** The layers' animations in this code (animation-code.ts). */
  readonly animation: AnimationCode;

  constructor(
    private readonly doc: CanvasDoc,
    private readonly format: CodeStyle,
    ids: string[],
    private readonly options: PrototypeCodeOptions = {},
  ) {
    this.semantic = new SemanticCode(doc, format === "html" ? "html" : "jsx");
    this.animation = new AnimationCode(doc, format, options.animation ?? "css");
    for (const root of doc.roots(ids))
      for (const id of doc.subtreeIds(root))
        for (const interaction of doc.node(id)?.interactions ?? [])
          for (const action of interaction.actions)
            if (action.type === "scrollTo" && !this.anchors.has(action.destinationId)) {
              const target = doc.node(action.destinationId);
              if (target) this.anchors.set(action.destinationId, slugify(target.name) || action.destinationId);
            }
  }

  /**
   * A layer's styles as its element needs them (an image's fill becomes the picture's fit, semantics.ts), with what
   * its scroll behaviour means in code (fixed and sticky layers stick). `semantic: false` leaves the element's part to
   * a caller that works it out itself (component-code.ts, per library).
   */
  styles(node: NodeData, input: Styles, options: { semantic?: boolean } = {}): Styles {
    const styles = this.animation.styles(node, options.semantic === false ? input : this.semantic.styles(node, input));
    const position = node.scroll?.position;
    if (position !== "fixed" && position !== "sticky") return styles;
    return { ...styles, position: "sticky", top: styles.top ?? "0px", zIndex: styles.zIndex ?? "10" };
  }

  /** Whether a text layer's inline links can be <a> elements here (semantics.ts). */
  allowsInlineLinks(id: string): boolean {
    return this.semantic.allowsInlineLinks(id);
  }

  /**
   * Rewrites a generated element for the layer: first as its HTML element (its tag and attributes, semantics.ts),
   * then for its interactions: a link makes the element a link, hover variants add a class, scroll targets get an
   * id. Interactions that don't map are noted. `semantic: false` skips the first step for a caller that did it, and
   * `doc` is the doc the layer comes from when it isn't this file's (a team library's main, component-code.ts).
   */
  decorate(
    element: string,
    node: NodeData,
    options: { usage?: boolean; semantic?: boolean; doc?: CanvasDoc; linked?: boolean } = {},
  ): string {
    // Its animations last, on the element as it finally reads (a link, a button): a class, or a motion element.
    return this.animation.decorate(this.interactions(element, node, options), node, options);
  }

  private interactions(
    element: string,
    node: NodeData,
    options: { usage?: boolean; semantic?: boolean; doc?: CanvasDoc; linked?: boolean },
  ): string {
    let out = options.semantic === false || options.usage ? element : this.semantic.decorate(element, node);
    const anchor = this.anchors.get(node.id);
    if (anchor) out = addAttrs(out, [this.attr("id", anchor)]);
    const interactions = node.interactions ?? [];
    if (!interactions.length) return out;
    const html = this.format === "html";
    // An instance's usage can't take a class: its hover lives on its main's root, written in the component.
    const hover = options.usage ? null : this.hoverClass(node, interactions, options.doc ?? this.doc);
    if (hover) out = addClass(out, hover, html);
    for (const interaction of interactions) {
      const state = interaction.trigger.type === "hover" || (html && interaction.trigger.type === "press");
      const handled =
        (interaction.trigger.type === "click" && this.isClickMapped(interaction)) ||
        (state && (hover !== null || !!options.usage) && interaction.actions.every((a) => a.type === "changeTo"));
      if (!handled) this.note(node, interaction);
    }
    const click = interactions.find((interaction) => interaction.trigger.type === "click");
    const action = click?.actions[0];
    if (!click || !action || !this.isClickMapped(click)) return out;
    // A usage whose component took this click as a prop (its href, or its onClick for Back) already goes there.
    if (options.linked) return out;
    if (action.type === "back")
      return addAttrs(out, [this.runtime ? 'data-straye-back=""' : this.handler("history.back()")]);
    const link = this.href(action);
    if (!link) return out;
    const onClick = () => addAttrs(out, [this.runtime ? this.goAttr(action) : this.handler(this.navigation(action))]);
    // A link can't hold another link or sit inside one (or a button): there it navigates on click instead.
    if (this.insideInteractive(node)) return options.usage ? out : onClick();
    const tag = OPEN.exec(out)?.[2] ?? "";
    const selfClosing =
      (/\/>\s*$/.test(out) && !out.slice(out.indexOf(">") + 1).trim()) || (html && VOID_TAGS.has(tag));
    // An instance's usage, an SVG, an icon component or an image can't become an <a> itself: it goes inside one
    // that takes no room of its own.
    if (options.usage || tag === "svg" || /^[A-Z]/.test(tag) || (selfClosing && tag !== "div")) {
      const indent = /^\s*/.exec(out)?.[0] ?? "";
      const inner = out.replace(/^/gm, "  ");
      return `${indent}<a ${link} ${this.contents()}>\n${inner}\n${indent}</a>`;
    }
    const children = out.slice(out.indexOf(">") + 1);
    if (/<a[\s>]/.test(children)) return onClick();
    // A link the designer made in the HTML section keeps its own href; one without takes the prototype's. An instance
    // whose href comes from its main (a nav link component's default) goes where its own click goes.
    if (tag === "a") {
      const href = /^(\s*<a\b[^>]*?\s)href=(?:"[^"]*"|\{[^}]*\})/;
      if (!href.test(out)) return addAttrs(out, [link]);
      return this.ownClickOverMainHref(node, click) ? out.replace(href, `$1${link}`) : out;
    }
    // A button chosen in the HTML section stays a button: it navigates on click.
    if (tag === "button" && node.semantics?.tag === "button") return onClick();
    // A layer whose tag was chosen (or a list item) keeps it, holding the link; one whose tag is only inferred (a
    // "Buy button" included) becomes the link.
    if ((node.semantics?.tag || tag === "li") && tag !== "div" && !selfClosing)
      return linkInside(out, `${link} ${this.contents()}`);
    return asTag(out.replace(/^(\s*<button\b[^>]*?) type="button"/, "$1"), "a", link);
  }

  /**
   * Where a layer's click goes, as an href value, when it maps onto a plain link (no new tab): for a component usage
   * whose root is a link already, which takes it as a prop rather than sitting in another link (component-code.ts).
   */
  clickHref(node: NodeData): string | null {
    const click = (node.interactions ?? []).find((interaction) => interaction.trigger.type === "click");
    const action = click?.actions[0];
    if (!click || !action || !this.isClickMapped(click) || action.type === "back") return null;
    if (action.type === "openUrl" && action.newTab) return null;
    return this.hrefValue(action);
  }

  /** What a layer's click does, as a handler's body, for a usage whose root has to stay a button. */
  clickNavigation(node: NodeData): string | null {
    const click = (node.interactions ?? []).find((interaction) => interaction.trigger.type === "click");
    const action = click?.actions[0];
    if (!click || !action || !this.isClickMapped(click)) return null;
    return action.type === "back" ? "history.back()" : this.navigation(action);
  }

  /** Whether a stored instance's own click sits over an href it only has from its main. */
  private ownClickOverMainHref(node: NodeData, click: Interaction): boolean {
    if (!node.instance || isVirtualId(node.id)) return false;
    const raw = this.doc.rawNode(node.id);
    return !raw?.semantics?.href && !!raw?.interactions?.some((own) => own.id === click.id);
  }

  /** Whether an element around the layer is a link or a button in the HTML (semantics.ts), which can't hold a link. */
  private insideInteractive(node: NodeData): boolean {
    for (let at = node.parentId; at; at = this.doc.node(at)?.parentId ?? null) {
      const tag = this.semantic.element(at).tag;
      if (tag === "a" || tag === "button") return true;
    }
    return false;
  }

  /** A click handler running `body`: an onClick arrow function in JSX, an onclick attribute in HTML. */
  private handler(body: string): string {
    return this.format === "html" ? `onclick="${escapeAttr(body)}"` : `onClick={() => ${body}}`;
  }

  /** The style of an <a> that takes no room of its own. */
  private contents(): string {
    return this.format === "html" ? 'style="display: contents"' : 'style={{ display: "contents" }}';
  }

  /** The same move as a click handler's body, for layers that can't be links. */
  private navigation(action: Action): string {
    if (action.type === "scrollTo") {
      const anchor = this.anchors.get(action.destinationId) ?? "";
      return `document.getElementById(${JSON.stringify(anchor)})?.scrollIntoView({ behavior: "smooth" })`;
    }
    if (action.type === "openUrl")
      return action.newTab
        ? `window.open(${JSON.stringify(action.url)}, "_blank", "noreferrer")`
        : `window.location.assign(${JSON.stringify(action.url)})`;
    const target = action.type === "navigate" ? this.doc.node(action.destinationId) : null;
    return `window.location.assign(${JSON.stringify((target && this.pathOf(target)) ?? "/")})`;
  }

  /**
   * A page's path: its SEO slug when it has one (seo.ts), else its name. A breakpoint is its base design's page, whose
   * SEO it shares.
   */
  pathOf(frame: NodeData): string | null {
    if (!this.options.pathOf) return framePath(this.doc, frame);
    const baseId = this.doc.rawNode(frame.id)?.breakpoint?.baseId;
    return this.options.pathOf((baseId && this.doc.node(baseId)) || frame);
  }

  /** Whether clicks that need a script go to the site runtime as data-straye-* attributes. */
  private get runtime(): boolean {
    return this.format === "html" && !!this.options.runtime;
  }

  /** An attribute as the code writes it: HTML's quoting, or a JSX string prop. */
  private attr(name: string, value: string): string {
    return this.format === "html" ? `${name}="${escapeAttr(value)}"` : `${name}=${JSON.stringify(value)}`;
  }

  /** In HTML, the move a layer that can't be a link makes on click, for the site's runtime to follow. */
  private goAttr(action: Action): string {
    if (action.type === "scrollTo")
      return this.attr("data-straye-go", `#${this.anchors.get(action.destinationId) ?? ""}`);
    if (action.type === "openUrl")
      return `${this.attr("data-straye-go", action.url)}${action.newTab ? ' data-straye-tab=""' : ""}`;
    const target = action.type === "navigate" ? this.doc.node(action.destinationId) : null;
    return this.attr("data-straye-go", (target && this.pathOf(target)) ?? "/");
  }

  private isClickMapped(interaction: Interaction): boolean {
    const action = interaction.actions[0];
    if (!action || interaction.actions.length > 1) return false;
    if (action.type === "back") return true;
    return this.href(action) !== null;
  }

  /** Where a click goes as a plain link, or null when it doesn't map onto one. */
  private hrefValue(action: Action): string | null {
    if (action.type === "navigate") {
      const target = this.doc.node(action.destinationId);
      return target ? this.pathOf(target) : null;
    }
    if (action.type === "openUrl") return action.url;
    if (action.type === "scrollTo") {
      const anchor = this.anchors.get(action.destinationId);
      return anchor ? `#${anchor}` : null;
    }
    return null;
  }

  /** The link's attributes, as the code writes them. */
  private href(action: Action): string | null {
    const value = this.hrefValue(action);
    if (value === null) return null;
    const newTab = action.type === "openUrl" && action.newTab ? ' target="_blank" rel="noreferrer"' : "";
    return `${this.attr("href", value)}${newTab}`;
  }

  /** The class carrying a hover variant's changes: Tailwind hover: classes, or a generated rule for inline code. */
  private hoverClass(node: NodeData, interactions: Interaction[], doc: CanvasDoc): string | null {
    // Component bodies are written more than once; each layer's rule is made once.
    const cached = this.hovers.get(node.id);
    if (cached !== undefined) return cached;
    const name = this.makeHoverClass(node, interactions, doc);
    this.hovers.set(node.id, name);
    return name;
  }

  private makeHoverClass(node: NodeData, interactions: Interaction[], doc: CanvasDoc): string | null {
    const hover = this.stateClass(node, interactions, doc, "hover");
    // HTML for a site also turns a pressed variant into :active styles; copied React leaves it out (noted).
    const press = this.format === "html" ? this.stateClass(node, interactions, doc, "press") : null;
    return [hover, press].filter(Boolean).join(" ") || null;
  }

  private stateClass(
    node: NodeData,
    interactions: Interaction[],
    doc: CanvasDoc,
    trigger: "hover" | "press",
  ): string | null {
    const hover = interactions.find((interaction) => interaction.trigger.type === trigger);
    const action = hover?.actions[0];
    if (hover?.actions.length !== 1 || action?.type !== "changeTo") return null;
    // A variant in this file, in the doc the layer comes from (a library's own id), or a qualified library ref.
    const variant = parseRef(action.variantId).library
      ? findMain(this.doc.componentSource, action.variantId)?.node
      : doc.node(action.variantId);
    if (!variant) return null;
    const diff: Styles = {};
    for (const [prop, value] of Object.entries(variant.styles))
      if (!PLACEMENT.has(prop) && node.styles[prop] !== value) diff[prop] = value;
    if (!Object.keys(diff).length) return null;
    const { duration } = action.transition;
    const animated = action.transition.type !== "instant" && duration > 0;
    if (this.format === "tailwind") {
      const { classes, rest } = stylesToTailwind(diff);
      const out = classes.map((name) => `hover:${name}`);
      if (animated) out.push("transition-all", `duration-${duration}`);
      if (Object.keys(rest).length) out.push(this.rule(rest, animated ? action.transition : null));
      return out.join(" ");
    }
    return this.rule(diff, animated ? action.transition : null, trigger);
  }

  private rule(
    diff: Styles,
    transition: { duration: number; easing: keyof typeof EASINGS } | null,
    trigger: "hover" | "press" = "hover",
  ): string {
    const name = `${trigger === "press" ? "press" : "hover"}-${++this.hoverCount}`;
    const body = Object.entries(diff)
      .map(([prop, value]) => `${camelToKebab(prop)}: ${value} !important;`)
      .join(" ");
    if (transition)
      this.rules.push(`.${name} { transition: all ${transition.duration}ms ${EASINGS[transition.easing]}; }`);
    // On a site, a keyboard focus shows what hovering shows, so the state reads the same without a mouse.
    const selector =
      trigger === "press"
        ? `.${name}:active`
        : this.format === "html"
          ? `.${name}:hover, .${name}:focus-visible`
          : `.${name}:hover`;
    this.rules.push(`${selector} { ${body} }`);
    return name;
  }

  /** The anchor (element id) a layer that a click scrolls to gets, if any. */
  anchorOf(id: string): string | null {
    return this.anchors.get(id) ?? null;
  }

  private note(node: NodeData, interaction: Interaction) {
    const trigger = {
      click: "On click",
      hover: "While hovering",
      press: "While pressing",
      afterDelay: "After delay",
      key: "Key",
      embedEvent: "On embed event",
    }[interaction.trigger.type];
    const what = interaction.actions
      .map((action) => {
        const target =
          "destinationId" in action
            ? this.doc.node(action.destinationId)?.name
            : action.type === "setEmbedInput"
              ? `${action.input} on ${this.doc.node(action.targetId)?.name ?? "a missing layer"}`
              : undefined;
        const label = {
          navigate: "navigate to",
          back: "back",
          openOverlay: "open overlay",
          swapOverlay: "swap overlay",
          closeOverlay: "close overlay",
          scrollTo: "scroll to",
          openUrl: "open link",
          changeTo: "change variant",
          setEmbedInput: "set embed input",
        }[action.type];
        return target ? `${label} ${target}` : label;
      })
      .join(", then ");
    this.notes.push(`${node.name}: ${trigger.toLowerCase()}, ${what}`);
  }

  /** The hover and pressed rules the classes decorate() added need, for a page's stylesheet ("html"). */
  css(): string {
    return this.rules.join("\n");
  }

  /** The keyframes and trigger rules the layers' animations need, for a page's stylesheet ("html"). */
  animationCss(): string {
    return this.animation.css();
  }

  /** The in-view snippet the layers' animations need, for a page's script ("html"). */
  animationScript(): string {
    return this.animation.script();
  }

  /** What was left out, one line per layer and trigger, for a page's comment ("html"). */
  leftOut(): string[] {
    return [...new Set(this.notes)];
  }

  /** The comment and stylesheet that go above the code, or "" when nothing needs saying. */
  header(): string {
    const parts: string[] = [];
    const animation = this.animation.header();
    if (animation) parts.push(animation);
    if (this.rules.length) {
      parts.push(
        `// Hover states from the prototype. Render <style>{prototypeStyles}</style> once on the page.\nconst prototypeStyles = \`\n${this.rules.map((rule) => `  ${rule}`).join("\n")}\n\`;`,
      );
    }
    if (this.notes.length) {
      const unique = [...new Set(this.notes)];
      parts.push(
        `// Prototype interactions left out (they need app state: overlays, timers, keys, variant changes):\n${unique.map((line) => `//   ${line}`).join("\n")}`,
      );
    }
    return parts.join("\n\n");
  }
}

/** Code with the prototype's header above it, when there is one. */
export function withPrototypeHeader(code: PrototypeCode, body: string): string {
  const header = code.header();
  return header ? `${header}\n\n${body}` : body;
}

/**
 * A page's path in code: its SEO slug when it has one (seo.ts), else its name. A breakpoint is its base design's
 * page, whose SEO it shares.
 */
export function framePath(doc: CanvasDoc, frame: NodeData): string {
  const baseId = doc.rawNode(frame.id)?.breakpoint?.baseId;
  const page = (baseId && doc.node(baseId)) || frame;
  return pagePathOf(page);
}

/**
 * How a text layer's inline links (rich-text.ts) are written in code: a URL as it is, a frame as its page's path. A
 * text that is itself a link or a button, or sits in one, can't hold a link: its links come out as plain spans.
 */
export function textLinkWriter(
  doc: CanvasDoc,
  code: Pick<SemanticCode, "allowsInlineLinks"> & LinkPaths,
  id: string,
): LinkWriter | null {
  if (!code.allowsInlineLinks(id)) return null;
  return (link: TextLink) => {
    const frame = link.nodeId && doc.has(link.nodeId) ? doc.node(doc.topLevelOf(link.nodeId)) : null;
    // A frame that is still here wins over a URL, which a link pasted from another file keeps as its way out. On a
    // site the frame's path is the site's, and a frame the site leaves out links nowhere.
    const path = frame ? (code.pathOf ? code.pathOf(frame) : framePath(doc, frame)) : null;
    const href = path ?? link.href ?? null;
    if (!href) return null;
    const out: { href: string; target?: string; rel?: string } = { href };
    if (link.target) out.target = link.target;
    const rel = link.rel ?? (link.target === "_blank" ? "noopener noreferrer" : undefined);
    if (rel) out.rel = rel;
    return out;
  };
}

/** The first tag of an element string: its indent, name and where its attributes end. */
const OPEN = /^(\s*)<([A-Za-z][\w.]*)/;

function addAttrs(element: string, attrs: string[]): string {
  return element.replace(OPEN, (_, indent: string, tag: string) => `${indent}<${tag} ${attrs.join(" ")}`);
}

/** Adds a class to the first tag, merging with a className="..." (class="..." in HTML) it already has. */
function addClass(element: string, name: string, html: boolean): string {
  const attr = html ? "class" : "className";
  const close = element.search(/\/?>/);
  const head = close === -1 ? element : element.slice(0, close);
  const existing = new RegExp(`\\s${attr}="([^"]*)"`).exec(head);
  if (existing) return element.replace(existing[0], ` ${attr}="${existing[1]} ${name}"`);
  return addAttrs(element, [`${attr}=${JSON.stringify(name)}`]);
}

/** Renames an element's outer tag (a <div> that links becomes an <a>), keeping its attributes and children. */
function asTag(element: string, tag: string, attrs: string): string {
  const match = OPEN.exec(element);
  if (!match) return element;
  const [, indent, from] = match;
  let out = element.replace(OPEN, `${indent}<${tag} ${attrs}`);
  if (!/\/>\s*$/.test(out)) out = out.replace(new RegExp(`</${from}>\\s*$`), `</${tag}>`);
  return out;
}

/**
 * Puts a link inside an element that keeps its own tag (a heading or a list item with a link): its children go in an
 * <a> that takes no room of its own, the way sites write <h2><a href="/about">About</a></h2>.
 */
function linkInside(element: string, attrs: string): string {
  const open = element.indexOf(">") + 1;
  const close = element.lastIndexOf("</");
  if (open <= 0 || close < open) return element;
  return `${element.slice(0, open)}<a ${attrs}>${element.slice(open, close)}</a>${element.slice(close)}`;
}

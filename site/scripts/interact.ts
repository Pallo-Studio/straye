// What makes the rendered design work as a site (build.ts runs it on every page, before links): FAQ items that open
// and close, the billing toggle, a contact form that sends, the docs (one page per topic, search, table of contents,
// previous and next), copy buttons on code, and mail links. The design is drawn, not built: its fields are boxes with
// sample text in them and its FAQ answers exist only for the open item, so this turns those into the real thing,
// keeping the design's own styles. CLIENT is the little script each page runs.

// biome-ignore lint/suspicious/noExplicitAny: happy-dom's element types, used loosely.
type El = any;
// biome-ignore lint/suspicious/noExplicitAny: happy-dom's document.
type Doc = any;

/** Answers for the FAQ items the design draws closed (it only writes out the open one). */
export const FAQ_ANSWERS: Record<string, string> = {
  "How is it different from Paper?":
    "Straye is open source under the AGPL-3.0, so you can run it on your own server for free, with every feature. On our cloud you pay per editor and viewers are free, paid plans have no weekly cap on agent calls, and Pro keeps every version of every file.",
  "Can I bring my Figma files?":
    "Yes. Copy frames in Figma and paste them onto the canvas: layers, auto layout, text and images come across as real HTML and CSS you can keep editing.",
  "Which agents work with Straye?":
    "Any agent that speaks MCP: Claude Code, Cursor, Windsurf, Gemini, Zed and others. Connect over HTTP and sign in with your Straye account, or use an access key. The docs show the one-line setup for each.",
  "What happens to my files if I stop paying?":
    "Nothing is deleted. The workspace goes back to Free: two editors, 250 agent calls a week and 7 days of version history. Older versions come back as soon as you upgrade again.",
};

export type DocPage = {
  slug: string;
  path: string;
  section: string;
  title: string;
  lede: string;
  body: string;
};

const textOf = (element: El) => (element.textContent ?? "").trim();
const styleOf = (element: El) => element.getAttribute("style") ?? "";

/** Leaf elements (no element children) whose text is exactly `text`. */
function leaves(root: El, text: string): El[] {
  return [...root.querySelectorAll("*")].filter((el: El) => !el.children.length && textOf(el) === text);
}

/** The nearest ancestor (or itself) whose inline style matches. */
function closestStyled(element: El, test: RegExp): El | null {
  for (let at = element; at && at.tagName !== "BODY"; at = at.parentElement) if (test.test(styleOf(at))) return at;
  return null;
}

/** A new element of `tag` taking over `element`'s attributes and children, in its place. */
function retag(doc: Doc, element: El, tag: string): El {
  const next = doc.createElement(tag);
  for (const attribute of [...element.attributes]) next.setAttribute(attribute.name, attribute.value);
  while (element.firstChild) next.appendChild(element.firstChild);
  element.replaceWith(next);
  return next;
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/^\d+\.\s*/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// ---- FAQ ---------------------------------------------------------------------------------------------------------

function faq(doc: Doc) {
  // Each layout on its own: an answer added on desktop takes the desktop's open answer as its template.
  for (const root of doc.querySelectorAll(".layout-desktop, .layout-phone")) faqIn(doc, root);
}

function faqIn(doc: Doc, root: El) {
  const questions = [...root.querySelectorAll("span")].filter(
    (el: El) => !el.children.length && /\?$/.test(textOf(el)) && el.parentElement?.querySelector(":scope > svg"),
  );
  if (!questions.length) return;
  // The open item's answer is the template for the others' answers.
  let template: El = null;
  for (const question of questions) {
    const row = question.parentElement;
    const sibling = row.nextElementSibling;
    if (sibling && !sibling.children.length && textOf(sibling).length > 40) template = sibling;
  }
  for (const question of questions) {
    const text = textOf(question);
    let row = question.parentElement;
    let card = row;
    const answerAfterRow = row.nextElementSibling;
    if (answerAfterRow && !answerAfterRow.children.length && textOf(answerAfterRow).length > 40) {
      // The open item: a card holding the question row and its answer.
      card = row.parentElement;
      answerAfterRow.setAttribute("data-faq-answer", "");
      card.setAttribute("data-open", "");
    } else {
      // A closed item: the card is the row itself. Give it a row inside, and the answer under it.
      const answer = FAQ_ANSWERS[text];
      if (!answer || !template) continue;
      const inner = doc.createElement("div");
      inner.setAttribute("style", "display:flex;align-items:center;justify-content:space-between;gap:16px");
      while (card.firstChild) inner.appendChild(card.firstChild);
      card.appendChild(inner);
      card.setAttribute(
        "style",
        `${styleOf(card).replace(/align-items:[^;]*;?|justify-content:[^;]*;?/g, "")};flex-direction:column;gap:10px`,
      );
      row = inner;
      const answerElement = template.cloneNode(false);
      answerElement.textContent = answer;
      answerElement.setAttribute("data-faq-answer", "");
      card.appendChild(answerElement);
    }
    card.setAttribute("data-faq", "");
    row.setAttribute("data-faq-head", "");
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.setAttribute("aria-expanded", card.hasAttribute("data-open") ? "true" : "false");
    // One chevron, pointing down; CSS turns it up when the item is open.
    const path = row.querySelector("svg path");
    if (path) path.setAttribute("d", "M6 9l6 6 6-6");
  }
  // Answers have the design's fixed width: let them fill the card instead.
  for (const answer of root.querySelectorAll("[data-faq-answer]"))
    answer.setAttribute("style", styleOf(answer).replace(/(^|;)width:[^;]*/g, "$1max-width:100%"));
}

// ---- Billing toggle ----------------------------------------------------------------------------------------------

/** Monthly prices for the yearly ones the plan cards show. */
const MONTHLY: Record<string, string> = {
  $12: "$15",
  $20: "$25",
  "Billed yearly. $15 month to month.": "Billed monthly. $12 a month if you pay yearly.",
};

function billing(doc: Doc) {
  for (const monthly of leaves(doc.body, "Monthly")) {
    const pill = closestStyled(monthly, /border-radius:999px/);
    const toggle = pill?.parentElement;
    if (!pill || !toggle) continue;
    const yearlyLabel = [...toggle.querySelectorAll("*")].find(
      (el: El) => textOf(el) === "Yearly" && !el.children.length,
    );
    const yearly = yearlyLabel ? closestStyled(yearlyLabel, /border-radius:999px/) : null;
    if (!yearly) continue;
    toggle.setAttribute("data-billing", "");
    toggle.setAttribute("role", "radiogroup");
    for (const [element, interval] of [
      [retag(doc, pill, "button"), "month"],
      [retag(doc, yearly, "button"), "year"],
    ] as const) {
      element.setAttribute("type", "button");
      element.setAttribute("data-interval", interval);
      element.setAttribute("role", "radio");
      element.setAttribute("aria-checked", interval === "year" ? "true" : "false");
      if (interval === "year") element.classList.add("is-active");
    }
  }
  if (!doc.querySelector("[data-billing]")) return;
  for (const card of doc.querySelectorAll("[data-component=PlanCard], [data-component=PlanCard] ~ *, body")) {
    for (const [year, month] of Object.entries(MONTHLY))
      for (const leaf of leaves(card, year)) {
        leaf.setAttribute("data-year", year);
        leaf.setAttribute("data-month", month);
      }
  }
}

// ---- Contact form ------------------------------------------------------------------------------------------------

const FIELDS: { sample: RegExp; name: string; tag: "input" | "textarea"; type?: string; autocomplete?: string }[] = [
  { sample: /^Maya Chen$/, name: "name", tag: "input", type: "text", autocomplete: "name" },
  { sample: /^maya@northwind\.co$/, name: "email", tag: "input", type: "email", autocomplete: "email" },
  { sample: /^We run design for twelve clients/, name: "message", tag: "textarea" },
];
const TOPICS = ["Agency plan", "Self-hosting", "Billing", "Something else"];

function contact(doc: Doc) {
  for (const send of leaves(doc.body, "Send message")) {
    const button = closestStyled(send, /border-radius:999px/);
    if (!button) continue;
    // The form: the nearest ancestor that also holds the first field's sample text.
    let form = button.parentElement;
    while (form && !/Maya Chen/.test(textOf(form))) form = form.parentElement;
    if (!form) continue;
    for (const field of FIELDS) {
      const sample = [...form.querySelectorAll("span")].find(
        (el: El) => !el.children.length && field.sample.test(textOf(el)),
      );
      if (!sample) continue;
      const box = sample.parentElement;
      const control = doc.createElement(field.tag);
      control.setAttribute("name", field.name);
      control.setAttribute("placeholder", textOf(sample));
      control.setAttribute("required", "");
      control.setAttribute("maxlength", field.name === "message" ? "5000" : "200");
      if (field.type) control.setAttribute("type", field.type);
      if (field.autocomplete) control.setAttribute("autocomplete", field.autocomplete);
      if (field.tag === "textarea") control.setAttribute("rows", "5");
      control.setAttribute("style", `${styleOf(sample).replace(/white-space:[^;]*;?/g, "")};color:var(--color-ink)`);
      control.className = "field-control";
      sample.replaceWith(control);
      box.classList.add("field");
      // The design draws the email field focused: every field shows that ring only when it has focus.
      box.setAttribute(
        "style",
        styleOf(box).replace(
          /box-shadow:[^;]*/,
          "box-shadow:0 0 0 1px rgba(20,20,20,0.08), 0 1px 1px -0.5px rgba(20,20,20,0.04), 0 3px 3px -1.5px rgba(20,20,20,0.04)",
        ),
      );
    }
    for (const topic of TOPICS)
      for (const label of leaves(form, topic)) {
        const chip = closestStyled(label, /border-radius:999px/);
        if (!chip) continue;
        const element = retag(doc, chip, "button");
        element.setAttribute("type", "button");
        element.setAttribute("data-topic", topic);
        element.setAttribute("aria-pressed", topic === TOPICS[0] ? "true" : "false");
        element.classList.add("chip");
        if (topic === TOPICS[0]) element.classList.add("is-active");
      }
    const submit = retag(doc, button, "button");
    submit.setAttribute("type", "submit");
    const note = leaves(form, "We only use your details to reply.")[0];
    if (note) note.setAttribute("data-form-status", "");
    const element = retag(doc, form, "form");
    element.setAttribute("data-contact", "");
    element.setAttribute("action", "/api/contact");
    element.setAttribute("method", "post");
    element.setAttribute("novalidate", "");
    // A field people don't see: bots fill it in, and the server drops what they send.
    const trap = doc.createElement("input");
    trap.setAttribute("name", "company");
    trap.setAttribute("tabindex", "-1");
    trap.setAttribute("autocomplete", "off");
    trap.setAttribute("aria-hidden", "true");
    trap.setAttribute("style", "position:absolute;left:-9999px;width:1px;height:1px;opacity:0");
    element.appendChild(trap);
  }
}

// ---- Mail links and code ---------------------------------------------------------------------------------------

function mailLinks(doc: Doc) {
  for (const address of ["hello@straye.dev", "security@straye.dev"])
    for (const leaf of leaves(doc.body, address)) {
      if (leaf.closest("a")) continue;
      const link = retag(doc, leaf, "a");
      link.setAttribute("href", `mailto:${address}`);
      link.setAttribute("data-link", address);
    }
}

/** Dark code blocks get a copy button. */
function codeBlocks(doc: Doc) {
  for (const block of doc.querySelectorAll("div")) {
    if (!/background-image:linear-gradient\(180deg,\s*#141414/i.test(styleOf(block))) continue;
    const code = block.querySelector(":scope > span");
    if (!code || !/white-space:pre/.test(styleOf(code))) continue;
    block.setAttribute("data-code", "");
    block.setAttribute("style", `${styleOf(block)};position:relative`);
    const copy = doc.createElement("button");
    copy.setAttribute("type", "button");
    copy.setAttribute("data-copy", "");
    copy.setAttribute("aria-label", "Copy");
    copy.textContent = "Copy";
    block.appendChild(copy);
  }
}

// ---- Docs ----------------------------------------------------------------------------------------------------------

/** Markdown-ish to the docs article's own elements: ## headings, paragraphs, - lists, ``` code, > callouts. */
function articleBlocks(doc: Doc, page: DocPage, templates: Record<string, El>, prefix: string): El[] {
  const inline = (text: string) =>
    escapeHtml(text)
      .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<span style="font-weight:500">$1</span>');
  const blocks: El[] = [];
  let section: El = null;
  const sectionBlock = () => {
    if (!section) {
      section = templates.section.cloneNode(false);
      blocks.push(section);
    }
    return section;
  };
  const lines = page.body.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (!line.trim()) continue;
    if (line.startsWith("## ")) {
      section = templates.section.cloneNode(false);
      const h2 = templates.h2.cloneNode(false);
      h2.textContent = line.slice(3);
      h2.setAttribute("id", `${prefix}${slugify(line.slice(3))}`);
      section.appendChild(h2);
      blocks.push(section);
    } else if (line.startsWith("```")) {
      const code: string[] = [];
      for (i++; i < lines.length && !(lines[i] as string).startsWith("```"); i++) code.push(lines[i] as string);
      const block = templates.code.cloneNode(false);
      const span = templates.codeText.cloneNode(false);
      span.textContent = code.join("\n");
      block.appendChild(span);
      blocks.push(block);
      section = null;
    } else if (line.startsWith("> ")) {
      const callout = templates.callout.cloneNode(false);
      const p = templates.calloutText.cloneNode(false);
      p.innerHTML = inline(line.slice(2));
      callout.appendChild(p);
      blocks.push(callout);
      section = null;
    } else if (line.startsWith("- ")) {
      const list = doc.createElement("ul");
      list.setAttribute("style", "display:flex;flex-direction:column;gap:8px;padding-left:22px;list-style:disc");
      for (; i < lines.length && (lines[i] as string).startsWith("- "); i++) {
        const item = templates.p.cloneNode(false);
        const li = doc.createElement("li");
        li.setAttribute("style", `${styleOf(item)};display:list-item`);
        li.innerHTML = inline((lines[i] as string).slice(2));
        list.appendChild(li);
      }
      i--;
      sectionBlock().appendChild(list);
    } else {
      const p = templates.p.cloneNode(false);
      p.innerHTML = inline(line);
      sectionBlock().appendChild(p);
    }
  }
  return blocks;
}

function docs(doc: Doc, page: DocPage, pages: DocPage[]) {
  const titles = new Map(pages.map((p) => [p.title, p]));
  const at = pages.indexOf(page);
  // Both layouts are on the page: the desktop's ids stay plain, the phone's get a prefix.
  for (const [layout, prefix] of [
    [".layout-desktop", ""],
    [".layout-phone", "m-"],
  ] as const) {
    const root = doc.querySelector(layout);
    const h1 = root?.querySelector("h1");
    if (!h1) continue;
    const header = h1.parentElement;
    const article = header.parentElement;
    const templates: Record<string, El> = {};
    for (const child of [...article.children]) {
      if (child.querySelector("h2") && !templates.section) {
        templates.section = child;
        templates.h2 = child.querySelector("h2");
        templates.p = child.querySelector("p");
      } else if (/#E6EEFD/i.test(styleOf(child)) && !templates.callout) {
        templates.callout = child;
        templates.calloutText = child.querySelector("p");
      } else if (/#141414/.test(styleOf(child)) && !templates.code) {
        templates.code = child;
        templates.codeText = child.querySelector("span");
      } else if (/>Previous</.test(child.innerHTML)) templates.pager = child;
    }
    // The header: section, title, lede.
    const [eyebrow] = [...header.children];
    if (eyebrow) eyebrow.textContent = page.section;
    h1.textContent = page.title;
    const lede = header.querySelector("p");
    if (lede) lede.textContent = page.lede;
    // The body, rebuilt from the page's text in the design's own blocks; then previous and next.
    const pager = templates.pager;
    for (const child of [...article.children]) if (child !== header) child.remove();
    for (const block of articleBlocks(doc, page, templates, prefix)) article.appendChild(block);
    if (pager) {
      const [previous, next] = [...pager.children];
      const fill = (card: El, target: DocPage | undefined, label: string) => {
        if (!card) return;
        if (!target) {
          card.setAttribute("style", `${styleOf(card)};visibility:hidden`);
          return;
        }
        const title = [...card.querySelectorAll("span")].find((el: El) => textOf(el) !== label);
        if (title) title.textContent = target.title;
        const link = retag(doc, card, "a");
        link.setAttribute("href", target.path);
        link.setAttribute("data-link", `${label}: ${target.title}`);
      };
      fill(previous, pages[at - 1], "Previous");
      fill(next, pages[at + 1], "Next");
      article.appendChild(pager);
    }
    // On this page: one link per heading.
    const onThisPage = leaves(root, "On this page")[0];
    if (onThisPage) {
      const list = onThisPage.parentElement;
      const sample = [...list.children].find((el: El) => el !== onThisPage && !/#1C55C2/i.test(styleOf(el)));
      const style = styleOf(sample ?? onThisPage);
      for (const child of [...list.children]) if (child !== onThisPage) child.remove();
      for (const h2 of article.querySelectorAll("h2")) {
        const link = doc.createElement("a");
        link.setAttribute("href", `#${h2.getAttribute("id")}`);
        link.setAttribute("data-toc", h2.getAttribute("id"));
        link.setAttribute("data-nolink", "");
        link.setAttribute("style", style);
        link.textContent = textOf(h2).replace(/^\d+\.\s*/, "");
        list.appendChild(link);
      }
      list.setAttribute("style", `${styleOf(list)};position:sticky;top:24px;align-self:flex-start`);
    }
    // The sidebar: every topic a link, the current one marked; section names stay plain text.
    const sidebar = article.parentElement?.querySelector("aside");
    if (sidebar) {
      const active = [...sidebar.querySelectorAll("span")].find((el: El) => /#E6EEFD/i.test(styleOf(el)));
      const inactive = [...sidebar.querySelectorAll("span")].find(
        (el: El) => titles.has(textOf(el)) && !/#E6EEFD/i.test(styleOf(el)),
      );
      // The phone's aside holds only the search box: no topics to link.
      if (active && inactive) {
        const activeStyle = styleOf(active);
        const inactiveStyle = styleOf(inactive);
        for (const span of [...sidebar.querySelectorAll("span")]) {
          const target = titles.get(textOf(span));
          if (!target) {
            span.setAttribute("data-nolink", "");
            continue;
          }
          const link = retag(doc, span, "a");
          link.setAttribute("href", target.path);
          link.setAttribute("data-nolink", "");
          link.setAttribute("data-doc", target.title);
          link.setAttribute("style", target === page ? activeStyle : inactiveStyle);
          if (target === page) link.setAttribute("aria-current", "page");
        }
      }
    }
    // Search: the drawn box becomes a real field, with a list of topics under it.
    const search = leaves(root, "Search docs")[0];
    if (search) {
      const box = search.parentElement;
      const input = doc.createElement("input");
      input.setAttribute("type", "search");
      input.setAttribute("placeholder", "Search docs");
      input.setAttribute("data-docs-search", "");
      input.setAttribute("aria-label", "Search docs");
      input.setAttribute("autocomplete", "off");
      input.setAttribute("style", styleOf(search));
      input.className = "field-control";
      search.replaceWith(input);
      box.setAttribute("style", `${styleOf(box)};position:relative`);
      box.classList.add("field");
      const results = doc.createElement("div");
      results.setAttribute("data-docs-results", "");
      results.setAttribute("hidden", "");
      for (const target of pages) {
        const link = doc.createElement("a");
        link.setAttribute("href", target.path);
        link.setAttribute("data-nolink", "");
        link.setAttribute("data-result", `${target.title} ${target.section} ${target.lede}`.toLowerCase());
        link.innerHTML = `<span>${escapeHtml(target.title)}</span><span>${escapeHtml(target.section)}</span>`;
        results.appendChild(link);
      }
      box.appendChild(results);
    }
  }
}

// ---- Brand ---------------------------------------------------------------------------------------------------------

/** Straye's mark (src/components/icons.tsx Mark): the canvas design still has a placeholder drawn as two squares. */
const MARK_POINTS =
  "209.76 175.27 110.86 175.27 62.06 55.94 179.25 0 472.83 .05 389.96 91.7 258.48 91.74 210.66 174.34 211.38 174.86 216.71 176.07 430.65 259.53 123.58 360.56 0 224.09 168.26 264.55 209.68 175.71 209.76 175.27";

function brand(doc: Doc) {
  for (const svg of doc.querySelectorAll("svg")) {
    // The placeholder: a dark rounded square with an accent one over its corner.
    const rects = svg.querySelectorAll("rect");
    if (rects.length !== 2 || !/var\(--color-accent\)/.test(rects[1].getAttribute("fill") ?? "")) continue;
    const size = svg.getAttribute("width") ?? "22";
    const mark = doc.createElement("svg");
    mark.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    mark.setAttribute("width", size);
    mark.setAttribute("height", size);
    mark.setAttribute("viewBox", "-8 -64 488.83 488.83");
    mark.setAttribute("fill", "var(--color-text)");
    mark.setAttribute("aria-hidden", "true");
    mark.setAttribute("style", `width:${size}px;height:${size}px;flex-shrink:0`);
    mark.innerHTML = `<polygon points="${MARK_POINTS}"></polygon>`;
    svg.replaceWith(mark);
  }
}

export function interact(doc: Doc, route: { path: string; doc?: DocPage; docs?: DocPage[] }) {
  brand(doc);
  if (route.doc && route.docs) docs(doc, route.doc, route.docs);
  faq(doc);
  billing(doc);
  contact(doc);
  mailLinks(doc);
  codeBlocks(doc);
}

export const CSS = `
button,a{-webkit-tap-highlight-color:transparent}
button{border:0;background:none;padding:0;margin:0;text-align:inherit}
a[data-link],button[type=submit],[data-interval],[data-topic],[data-faq-head],[data-copy],[data-doc],[data-toc]{cursor:pointer;transition:filter .15s ease,transform .15s ease,opacity .15s ease,background-color .15s ease,color .15s ease}
a[data-link]:hover,button[type=submit]:hover{filter:brightness(.94)}
a[data-link]:active,button[type=submit]:active,[data-topic]:active,[data-interval]:active{transform:scale(.98)}
a[data-link]:hover{opacity:1}
:is(a,button,input,textarea,[tabindex]):focus-visible{outline:2px solid var(--color-accent);outline-offset:2px}
.field:focus-within{box-shadow:0 0 0 1px #296FF0,0 0 0 4px #EAF1FE!important}
.field-control{border:0;outline:none!important;background:transparent;width:100%;padding:0;margin:0;resize:vertical;font:inherit}
.field-control::placeholder{color:var(--color-text-3)}
textarea.field-control{height:100%;min-height:110px;line-height:23px}
[data-faq-head]{user-select:none}
[data-faq-head] svg{transition:transform .2s ease}
[data-faq][data-open] [data-faq-head] svg{transform:rotate(180deg)}
[data-faq]:not([data-open]) [data-faq-answer]{display:none}
[data-faq]:hover{box-shadow:0 0 0 1px rgba(20,20,20,0.1),0 2px 6px rgba(20,20,20,0.06)!important}
[data-interval]:not(.is-active){background:transparent!important;box-shadow:none!important;font-weight:400!important;color:var(--color-ink-2)!important}
[data-interval].is-active{background:#FFFFFF!important;box-shadow:0 0 0 1px rgba(20,20,20,0.06),0 2px 4px rgba(20,20,20,0.06)!important;font-weight:500!important;color:var(--color-ink)!important}
[data-interval]:not(.is-active):hover{color:var(--color-ink)!important}
.chip:not(.is-active){background:transparent!important;color:var(--color-ink)!important;font-weight:400!important;box-shadow:0 0 0 1px rgba(20,20,20,0.1)!important}
.chip.is-active{background:#141414!important;color:#FFFFFF!important;font-weight:500!important;box-shadow:none!important}
.chip:not(.is-active):hover{box-shadow:0 0 0 1px rgba(20,20,20,0.25)!important}
button[type=submit][disabled]{opacity:.6;cursor:progress}
[data-form-status][data-state=error]{color:var(--color-danger)!important}
[data-form-status][data-state=sent]{color:var(--color-success)!important}
[data-copy]{position:absolute;top:12px;right:12px;height:28px;padding:0 10px;border-radius:8px;background:rgba(255,255,255,0.08);color:#E8E8EA;font:500 12px/28px Geist,system-ui,sans-serif;opacity:0}
[data-code]:hover [data-copy],[data-copy]:focus-visible{opacity:1}
[data-copy]:hover{background:rgba(255,255,255,0.16)}
@media (hover:none){[data-copy]{opacity:1}}
.inline-code{font-family:"Geist Mono",monospace;font-size:.88em;padding:1px 6px;border-radius:6px;background:rgba(20,20,20,0.06);color:var(--color-ink)}
[data-doc]:not([aria-current]):hover{color:var(--color-ink)!important;background:rgba(20,20,20,0.04)!important;border-radius:10px}
[data-toc]:hover,[data-toc].is-current{color:#1C55C2!important}
[data-docs-results]{position:absolute;left:0;right:0;top:calc(100% + 6px);z-index:20;display:flex;flex-direction:column;padding:6px;border-radius:14px;background:#FFFFFF;box-shadow:0 0 0 1px rgba(20,20,20,0.08),0 12px 32px -8px rgba(20,20,20,0.18);max-height:320px;overflow:auto}
[data-docs-results][hidden]{display:none}
[data-docs-results] a{display:flex;justify-content:space-between;gap:12px;padding:9px 10px;border-radius:9px;font:14px/20px Geist,system-ui,sans-serif;color:var(--color-ink)}
[data-docs-results] a span:last-child{color:var(--color-ink-2);font-size:12.5px}
[data-docs-results] a:hover,[data-docs-results] a.is-current{background:#E6EEFD}
[data-docs-results] a[hidden]{display:none}
`;

/** The script every page runs: the FAQ, billing toggle, contact form, copy buttons and docs search. */
export const CLIENT = `(() => {
  const all = (s, r = document) => [...r.querySelectorAll(s)];
  const toggleFaq = (head) => {
    const card = head.closest("[data-faq]");
    const open = !card.hasAttribute("data-open");
    card.toggleAttribute("data-open", open);
    head.setAttribute("aria-expanded", String(open));
  };
  const setInterval_ = (interval) => {
    for (const pill of all("[data-interval]")) {
      const on = pill.dataset.interval === interval;
      pill.classList.toggle("is-active", on);
      pill.setAttribute("aria-checked", String(on));
    }
    for (const el of all("[data-month]")) el.textContent = interval === "month" ? el.dataset.month : el.dataset.year;
  };
  document.addEventListener("click", async (event) => {
    const t = event.target;
    const head = t.closest("[data-faq-head]");
    if (head) return toggleFaq(head);
    const pill = t.closest("[data-interval]");
    if (pill) return setInterval_(pill.dataset.interval);
    const chip = t.closest("[data-topic]");
    if (chip) {
      for (const other of all("[data-topic]", chip.closest("form"))) {
        const on = other === chip;
        other.classList.toggle("is-active", on);
        other.setAttribute("aria-pressed", String(on));
      }
      return;
    }
    const copy = t.closest("[data-copy]");
    if (copy) {
      const code = copy.parentElement.querySelector("span").innerText;
      try { await navigator.clipboard.writeText(code); copy.textContent = "Copied"; } catch { copy.textContent = "Select and copy"; }
      setTimeout(() => (copy.textContent = "Copy"), 1600);
    }
  });
  document.addEventListener("keydown", (event) => {
    const head = event.target.closest && event.target.closest("[data-faq-head]");
    if (head && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); toggleFaq(head); }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      const search = all("[data-docs-search]").find((el) => el.offsetParent !== null);
      if (search) { event.preventDefault(); search.focus(); search.select(); }
    }
  });
  // Contact form: sent to the site's own endpoint, which emails it on.
  for (const form of all("form[data-contact]")) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const status = form.querySelector("[data-form-status]");
      const button = form.querySelector("button[type=submit]");
      const say = (text, state) => { if (status) { status.textContent = text; status.dataset.state = state || ""; } };
      const data = Object.fromEntries(new FormData(form));
      data.topic = (form.querySelector("[data-topic].is-active") || {}).dataset?.topic || "Something else";
      if (!data.name || !data.email || !data.message) return say("Add your name, email and a message.", "error");
      if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(data.email)) return say("That email doesn't look right.", "error");
      button.disabled = true;
      say("Sending...");
      try {
        const response = await fetch("/api/contact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
        const answer = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(answer.error || "Couldn't send that. Try again, or email hello@straye.dev.");
        form.reset();
        say("Sent. We'll reply to " + data.email + " soon.", "sent");
      } catch (error) {
        say(error.message, "error");
      } finally {
        button.disabled = false;
      }
    });
  }
  // Docs search: a list of topics under the field, filtered as you type.
  for (const input of all("[data-docs-search]")) {
    const results = input.parentElement.querySelector("[data-docs-results]");
    const links = all("a", results);
    const show = () => {
      const q = input.value.trim().toLowerCase();
      let first = null;
      for (const link of links) {
        const hit = !q || q.split(/\\s+/).every((word) => link.dataset.result.includes(word));
        link.hidden = !hit;
        link.classList.remove("is-current");
        if (hit && !first) first = link;
      }
      if (first && q) first.classList.add("is-current");
      results.hidden = false;
      const sidebar = document.querySelector(".layout-desktop aside");
      if (sidebar) for (const item of all("[data-doc]", sidebar)) item.style.opacity = !q || links.find((l) => l.getAttribute("href") === item.getAttribute("href") && !l.hidden) ? "" : ".35";
    };
    input.addEventListener("focus", show);
    input.addEventListener("input", show);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { const hit = links.find((l) => !l.hidden); if (hit) location.href = hit.href; }
      if (event.key === "Escape") { input.blur(); results.hidden = true; }
    });
    input.addEventListener("blur", () => setTimeout(() => (results.hidden = true), 150));
  }
  // On this page: the heading you're reading is marked.
  const toc = all(".layout-desktop [data-toc]");
  if (toc.length && "IntersectionObserver" in window) {
    const headings = toc.map((link) => document.getElementById(link.dataset.toc)).filter(Boolean);
    const mark = () => {
      let current = headings[0];
      for (const h of headings) if (h.getBoundingClientRect().top < 140) current = h;
      for (const link of toc) link.classList.toggle("is-current", link.dataset.toc === current.id);
    };
    addEventListener("scroll", mark, { passive: true });
    mark();
  }
})();`;

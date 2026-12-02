import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { bracketMatching, defaultHighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, placeholder } from "@codemirror/view";

// The Edit CSS drawer's code field (keyframes-drawer.tsx): CodeMirror with CSS highlighting, loaded only when the
// drawer opens (a dynamic import), so the editor's own bundle and the route preload never carry it. What is typed is
// only ever text handed to the sanitizer (@straye/doc keyframes.ts); the field itself runs nothing.

export type KeyframesCode = {
  /** Replaces the text, without calling onChange. */
  setValue(text: string): void;
  focus(): void;
  destroy(): void;
};

const theme = EditorView.theme({
  "&": {
    fontSize: "12px",
    backgroundColor: "var(--color-tray)",
    borderRadius: "8px",
    color: "var(--color-text)",
  },
  "&.cm-focused": { outline: "none", boxShadow: "0 0 0 1px var(--color-accent), 0 0 0 3px var(--color-accent-tint)" },
  ".cm-scroller": { fontFamily: "var(--font-mono, ui-monospace, monospace)", lineHeight: "18px" },
  ".cm-content": { padding: "8px 0", caretColor: "var(--color-text)" },
  ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "var(--color-text-fade)" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "transparent" },
  ".cm-placeholder": { color: "var(--color-text-fade)" },
});

export function mountKeyframesCode(
  parent: HTMLElement,
  text: string,
  onChange: (text: string) => void,
  options: { readOnly?: boolean; label?: string } = {},
): KeyframesCode {
  let quiet = false;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        lineNumbers(),
        history(),
        indentOnInput(),
        bracketMatching(),
        css(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        placeholder("from { opacity: 0; }\nto { opacity: 1; }"),
        EditorState.readOnly.of(!!options.readOnly),
        EditorView.contentAttributes.of({ "aria-label": options.label ?? "Keyframes CSS" }),
        EditorView.lineWrapping,
        theme,
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !quiet) onChange(update.state.doc.toString());
        }),
      ],
    }),
  });
  return {
    setValue(next) {
      if (next === view.state.doc.toString()) return;
      quiet = true;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
      quiet = false;
    },
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}

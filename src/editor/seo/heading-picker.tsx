import { SelectField } from "../panels/controls";
import { useEditor, useView } from "../store";
import { chooseMainHeading, headingCandidates } from "./heading-candidates";

export function HeadingPicker({ frameId, onDone }: { frameId: string; onDone: () => void }) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  useView((view) => view.docTick);
  const choices = headingCandidates(store.doc, frameId);
  return (
    <div className="flex flex-col gap-2 p-3">
      <p className="text-xs leading-4 text-text-2">
        Choose the text that introduces this page. It will become Heading 1.
      </p>
      {choices.length ? (
        <SelectField
          label="Main title"
          value={null}
          options={choices}
          disabled={readOnly}
          onChange={(id) => {
            if (chooseMainHeading(store, frameId, id)) onDone();
          }}
        />
      ) : (
        <p className="text-xs leading-4 text-text-2">Add the page's main title as a text layer first.</p>
      )}
    </div>
  );
}

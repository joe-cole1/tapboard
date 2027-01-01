import { useRef, useState } from "preact/hooks";
import type { JudgeEditor } from "../../src/shared/web/party.ts";
import { readProfile, writeProfile, type Fields } from "./drafts.ts";
import type { SheetControl } from "./JudgingForm.tsx";

const isProfile = (name: string) =>
  ["displayName", "realName", "bjcpId", "email", "judgeStatus", "otherCredentials"].includes(
    name,
  ) || name.startsWith("qualification.");

/** What is filled in on an open scoresheet, by the host or by a guest. `keep` gets every change. */
export function useSheet(
  editor: JudgeEditor,
  kept: Fields | undefined,
  keep: (values: Fields) => void,
) {
  const [start] = useState(() => {
    const profile = readProfile();
    const hasProfile = Object.keys(profile).length > 0;
    const fields: Fields = {
      ...editor.fields,
      ...profile,
      ...(hasProfile ? { remember: "1" } : {}),
      ...kept,
    };
    return { hasProfile, editor: { ...editor, fields } };
  });
  const [scores, setScores] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      editor.scoring.categories.map(({ key }) => [
        key,
        start.editor.fields["score." + key] ?? String(editor.sheet?.scores[key] ?? ""),
      ]),
    ),
  );
  /** The scores as of now. The form shows them only after its next render. */
  const scored = useRef(scores);
  const [hasProfile, setHasProfile] = useState(start.hasProfile);
  /** The profile on screen when it was cleared. It stays out of the draft until it is changed. */
  const cleared = useRef<Fields>({});
  const form = useRef<HTMLFormElement>(null);

  function typed(): Fields {
    const values: Fields = {};
    for (const [name, value] of new FormData(form.current!))
      if (typeof value === "string") values[name] = value;
    // An empty box says so, or the saved profile would tick it again.
    for (const box of form.current!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      if (!box.checked) values[box.name] = "";
    for (const [category, value] of Object.entries(scored.current))
      values["score." + category] = value;
    return values;
  }

  /** What a draft may hold of the sheet. */
  function keepable(values: Fields): Fields {
    return Object.fromEntries(
      Object.entries(values).filter(([name, value]) => cleared.current[name] !== value),
    );
  }

  function edited() {
    const values = typed();
    keep(keepable(values));
    if (!("remember" in values)) return;
    const isRemembered = values.remember === "1";
    writeProfile(
      isRemembered
        ? Object.fromEntries(Object.entries(values).filter(([name]) => isProfile(name)))
        : null,
    );
    setHasProfile(isRemembered);
  }

  const control: Omit<SheetControl, "submit" | "pending" | "status"> = {
    form,
    scores,
    score(category, value) {
      scored.current = { ...scored.current, [category]: value };
      setScores(scored.current);
      edited();
    },
    edited,
    profile: {
      isSaved: hasProfile,
      clear() {
        writeProfile(null);
        setHasProfile(false);
        const remember = form.current?.querySelector<HTMLInputElement>('[name="remember"]');
        if (remember) remember.checked = false;
        const values = typed();
        cleared.current = Object.fromEntries(
          Object.entries(values).filter(([name]) => isProfile(name)),
        );
        keep(keepable(values));
      },
    },
  };
  return { editor: start.editor, form, typed, keepable, control };
}

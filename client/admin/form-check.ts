import { useEffect, useRef, useState } from "preact/hooks";
import { interrupted, requestMessage, type AdminClient } from "./session.ts";

/** What a form holds now, as its save would send it. */
export const formFields = (form: HTMLFormElement): Record<string, string> =>
  Object.fromEntries(
    Array.from(new FormData(form)).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

/** Asks the server what a form would do, shortly after each edit. Only the newest answer counts. */
export function useFormCheck<Answer>(api: AdminClient, action: string) {
  const [answer, setAnswer] = useState<Answer>();
  const [error, setError] = useState("");
  const timer = useRef(0);
  const newest = useRef(0);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      newest.current = -1;
    },
    [],
  );
  function ask(fields: Record<string, string>) {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const question = ++newest.current;
      void api
        .mutate<Answer>(action, fields)
        .then((result) => {
          if (question !== newest.current) return;
          setAnswer(result);
          setError("");
        })
        .catch((failure: unknown) => {
          if (question === newest.current && !interrupted(failure))
            setError(requestMessage(failure));
        });
    }, 250);
  }
  return { answer, error, ask };
}

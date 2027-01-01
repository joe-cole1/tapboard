import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AdminTag, TagAction } from "../../src/shared/web/admin.ts";
import { actionKey } from "../shared/action-key.ts";
import { AdminRequestError, interrupted, requestMessage, type AdminClient } from "./session.ts";
import { AdminLink, primary, secondary } from "./forms.tsx";
import { Messages } from "./view.tsx";

export function PhoneTag({
  api,
  kind,
  number,
  siteName,
  change,
}: {
  api: AdminClient;
  kind: "tap" | "keg";
  number: string;
  siteName: string;
  change: number;
}) {
  const [tag, setTag] = useState<AdminTag>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  /** The page's own data could not be read. An action's error keeps the page. */
  const [unread, setUnread] = useState("");
  const [pending, setPending] = useState(false);
  const [reload, setReload] = useState(0);
  const retry = useRef<
    { post: string; input: Readonly<Record<string, string>>; key: string } | undefined
  >(undefined);
  const path = `/api/admin/tags/${kind}/${encodeURIComponent(number)}`;
  useLayoutEffect(() => {
    if (tag !== undefined) document.title = `${tag.documentTitle} · ${siteName}`;
  }, [tag?.documentTitle, siteName]);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(
      () => {
        void api
          .get<AdminTag>(path)
          .then((view) => {
            if (!active) return;
            setTag(view);
            setUnread("");
          })
          .catch((failure: unknown) => {
            if (active && !interrupted(failure)) setUnread(requestMessage(failure));
          });
      },
      tag === undefined ? 0 : 250,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [api, path, change, reload]);

  async function submit(action: NonNullable<typeof retry.current>) {
    if (pending) return;
    setPending(true);
    retry.current = undefined;
    setError("");
    setNotice("");
    try {
      const result = await api.mutate<{ notice: string }>(action.post, action.input, {
        key: action.key,
      });
      setNotice(result.notice);
      setReload((value) => value + 1);
    } catch (failure) {
      if (interrupted(failure)) return;
      if (
        !(failure instanceof AdminRequestError) ||
        failure.status >= 500 ||
        failure.error.code === "idempotency.in_progress"
      ) {
        retry.current = action;
      }
      setError(requestMessage(failure));
    } finally {
      setPending(false);
    }
  }

  function controls(actions: readonly TagAction[], isMain: boolean) {
    return actions.map((action, index) => {
      const className = isMain && index === 0 ? primary : secondary;
      return action.post !== undefined ? (
        <button
          type="button"
          class={className}
          disabled={pending || retry.current !== undefined}
          key={action.label}
          onClick={() =>
            void submit({ post: action.post!, input: action.fields ?? {}, key: actionKey() })
          }
        >
          {action.label}
        </button>
      ) : (
        <AdminLink class={className} href={action.href!} key={action.label}>
          <span>
            {action.label}
            {action.detail && <small>{action.detail}</small>}
          </span>
        </AdminLink>
      );
    });
  }

  return (
    <>
      <h1>{tag?.header.title ?? (kind === "tap" ? "Tap tag" : "Keg tag")}</h1>
      {tag?.header.intro && <p>{tag.header.intro}</p>}
      <Messages />
      {unread && (
        <>
          <p class="error" role="alert">
            {unread}
          </p>
          <button class={secondary} type="button" onClick={() => setReload((value) => value + 1)}>
            Try again
          </button>
        </>
      )}
      {notice && (
        <p class="notice" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      {retry.current && (
        <button class={secondary} type="button" onClick={() => void submit(retry.current!)}>
          Retry action
        </button>
      )}
      {tag === undefined && !unread && <p role="status">Loading tag…</p>}
      {tag?.facts.length ? (
        <dl class="key-value-list">
          {tag.facts.map(({ label, value, href }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{href ? <AdminLink href={href}>{value}</AdminLink> : value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {tag?.actions.length ? (
        <section class="tag-actions" aria-label="Actions">
          {controls(tag.actions, true)}
        </section>
      ) : null}
      {tag?.more.length ? <div class="cluster">{controls(tag.more, false)}</div> : null}
    </>
  );
}

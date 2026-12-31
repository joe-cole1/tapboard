import { tapLinkTarget } from "./tap-navigation.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AdminTag, TagAction } from "../../src/shared/web/admin.ts";
import {
  actionKey,
  AdminRequestError,
  interrupted,
  requestMessage,
  type AdminClient,
} from "./session.ts";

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
  const query = new URLSearchParams(location.search);
  const [notice, setNotice] = useState(query.get("notice")?.slice(0, 240) ?? "");
  const [error, setError] = useState(query.get("error")?.slice(0, 240) ?? "");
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
            if (active) setTag(view);
          })
          .catch((failure: unknown) => {
            if (active && !interrupted(failure)) setError(requestMessage(failure));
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

  function controls(actions: readonly TagAction[], primary: boolean) {
    return actions.map((action, index) => {
      const className =
        primary && index === 0
          ? "button button--primary button--touch"
          : "button button--secondary button--touch";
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
        <a
          class={className}
          href={action.href!}
          target={tapLinkTarget(action.href!)}
          key={action.label}
        >
          <span>
            {action.label}
            {action.detail && <small>{action.detail}</small>}
          </span>
        </a>
      );
    });
  }

  return (
    <>
      <h1>{tag?.header.title ?? (kind === "tap" ? "Tap tag" : "Keg tag")}</h1>
      {tag?.header.intro && <p>{tag.header.intro}</p>}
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
        <button
          class="button button--secondary button--touch"
          type="button"
          onClick={() => void submit(retry.current!)}
        >
          Retry action
        </button>
      )}
      {tag === undefined && !error && <p role="status">Loading tag…</p>}
      {tag?.facts.length ? (
        <dl class="key-value-list">
          {tag.facts.map(({ label, value, href }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                {href ? (
                  <a href={href} target={tapLinkTarget(href)}>
                    {value}
                  </a>
                ) : (
                  value
                )}
              </dd>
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

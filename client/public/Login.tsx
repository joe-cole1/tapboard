import { useLayoutEffect, useRef } from "preact/hooks";
import type { LoginPageData } from "../../src/shared/web/bootstrap.ts";
import { PinEntry } from "../shared/components/PinEntry.tsx";

export function Login({ siteName, next, error, notice }: LoginPageData) {
  const submitting = useRef(false);
  useLayoutEffect(() => {
    document.body.classList.add("admin-shell--js");
    return () => document.body.classList.remove("admin-shell--js");
  }, []);
  return (
    <>
      <header class="admin-header admin-login-header">
        <a class="admin-brand" href="/">
          {siteName}
        </a>
        <span class="admin-header__context">Admin sign in</span>
        <a class="admin-exit" href="/">
          Return to site
        </a>
      </header>
      <main id="main-content" class="admin-page card login" tabIndex={-1}>
        <h1>Admin sign in</h1>
        <p>Enter the four-digit Admin PIN.</p>
        {error && (
          <p class="error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p class="notice" role="status">
            {notice}
          </p>
        )}
        <form
          class="form"
          action="/admin/login"
          method="post"
          data-pin-form
          onSubmit={(event) => {
            if (submitting.current) event.preventDefault();
            submitting.current = true;
          }}
        >
          {next && <input type="hidden" name="next" value={next} />}
          <PinEntry />
          <button class="button button--primary button--touch" type="submit">
            Sign in
          </button>
        </form>
      </main>
    </>
  );
}

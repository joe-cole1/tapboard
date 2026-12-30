import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { LoginPageData } from "../../src/shared/web/bootstrap.ts";

export function Login({ siteName, next, error, notice }: LoginPageData) {
  const input = useRef<HTMLInputElement>(null);
  const [pin, setPin] = useState("");
  const [focused, setFocused] = useState(false);
  const submitting = useRef(false);
  useLayoutEffect(() => {
    document.body.classList.add("admin-shell--js");
    return () => document.body.classList.remove("admin-shell--js");
  }, []);
  useLayoutEffect(() => {
    if (pin.length === 4 && !submitting.current) input.current?.form?.requestSubmit();
  }, [pin]);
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
          <label for="pin">Admin PIN</label>
          <div
            class="pin-indicators"
            data-pin-indicators
            tabIndex={0}
            role="group"
            aria-label="Admin PIN entry"
            data-input-focused={focused}
            onFocus={() => input.current?.focus()}
            onClick={() => input.current?.focus()}
          >
            {[0, 1, 2, 3].map((digit) => (
              <span data-pin-indicator data-filled={digit < pin.length} key={digit} />
            ))}
          </div>
          <span class="sr-only" data-pin-live aria-live="polite">
            {pin.length} of 4 digits entered
          </span>
          <input
            ref={input}
            id="pin"
            name="pin"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            pattern="[0-9]{4}"
            minLength={4}
            maxLength={4}
            required
            data-pin-input
            value={pin}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onInput={(event) =>
              setPin(event.currentTarget.value.replace(/[^0-9]/gu, "").slice(0, 4))
            }
          />
          <fieldset class="pin-keypad" data-pin-keypad>
            <legend class="sr-only">PIN keypad</legend>
            {"123456789".split("").map((key) => (
              <button
                key={key}
                class="button button--touch"
                type="button"
                data-pin-key={key}
                onClick={() => setPin((pin + key).slice(0, 4))}
              >
                {key}
              </button>
            ))}
            <button
              class="button button--touch"
              type="button"
              data-pin-action="clear"
              onClick={() => setPin("")}
            >
              Clear
            </button>
            <button
              class="button button--touch"
              type="button"
              data-pin-key="0"
              onClick={() => setPin((pin + "0").slice(0, 4))}
            >
              0
            </button>
            <button
              class="button button--touch"
              type="button"
              data-pin-action="backspace"
              aria-label="Backspace"
              onClick={() => setPin(pin.slice(0, -1))}
            >
              ⌫
            </button>
          </fieldset>
          <button class="button button--primary button--touch" type="submit">
            Sign in
          </button>
        </form>
      </main>
    </>
  );
}

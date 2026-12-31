import { useLayoutEffect, useRef, useState } from "preact/hooks";

/**
 * The PIN field of the sign-in and unlock forms: four dots, a keypad, and an input that a
 * keyboard fills. The fourth digit submits the form around it.
 */
export function PinEntry() {
  const input = useRef<HTMLInputElement>(null);
  const [pin, setPin] = useState("");
  const [focused, setFocused] = useState(false);
  useLayoutEffect(() => {
    const field = input.current!;
    const clear = () => {
      setPin("");
      field.focus();
    };
    field.form?.addEventListener("reset", clear);
    return () => field.form?.removeEventListener("reset", clear);
  }, []);
  useLayoutEffect(() => {
    if (pin.length === 4) input.current?.form?.requestSubmit();
  }, [pin]);
  return (
    <>
      <label for="pin">Admin PIN</label>
      <div
        class="pin-indicators"
        data-pin-indicators
        tabIndex={0}
        role="group"
        aria-label="PIN digits"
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
        class="sr-only"
        name="pin"
        type="password"
        inputMode="numeric"
        autoComplete="current-password"
        pattern="[0-9]{4}"
        minLength={4}
        maxLength={4}
        required
        value={pin}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onInput={(event) => setPin(event.currentTarget.value.replace(/[^0-9]/gu, "").slice(0, 4))}
      />
      <fieldset class="pin-keypad" data-pin-keypad>
        <legend class="sr-only">PIN keypad</legend>
        {["1", "2", "3", "4", "5", "6", "7", "8", "9", "Clear", "0", "⌫"].map((key) => (
          <button
            key={key}
            class="button button--touch"
            type="button"
            data-pin-key={key}
            aria-label={key === "⌫" ? "Backspace" : undefined}
            onClick={() =>
              setPin(
                key === "Clear" ? "" : key === "⌫" ? pin.slice(0, -1) : (pin + key).slice(0, 4),
              )
            }
          >
            {key}
          </button>
        ))}
      </fieldset>
    </>
  );
}

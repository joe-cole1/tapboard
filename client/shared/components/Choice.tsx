import type { ComponentChildren } from "preact";

/**
 * An option whose `selected` attribute stays the server's choice while the operator picks
 * another. A plain `selected` prop would move the operator's own pick instead, and Preact ignores
 * a select's `defaultValue`.
 */
export function Choice({
  value,
  selected,
  children,
}: {
  value: string;
  selected: boolean;
  children: ComponentChildren;
}) {
  return (
    <option value={value} {...({ defaultSelected: selected } as object)}>
      {children}
    </option>
  );
}

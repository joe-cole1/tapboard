import { render } from "preact";

export function mount(area: "public" | "admin", title: string): void {
  const root = document.getElementById("tapboard-root");
  if (root?.dataset.area === area) render(<h1>{title}</h1>, root);
}

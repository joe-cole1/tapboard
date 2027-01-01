import type { RefObject } from "preact";
import { useEffect } from "preact/hooks";

/** Hides a page with somebody's scores when it is left, so a browser can't show it again. */
export function usePrivatePage(main: RefObject<HTMLElement | null>, isPrivate = true): void {
  useEffect(() => {
    if (!isPrivate) return;
    const conceal = () => {
      main.current!.hidden = true;
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pagehide", conceal);
    window.addEventListener("pageshow", restored);
    return () => {
      window.removeEventListener("pagehide", conceal);
      window.removeEventListener("pageshow", restored);
    };
  }, [isPrivate]);
}

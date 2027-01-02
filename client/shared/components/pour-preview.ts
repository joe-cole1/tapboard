import { useEffect, useRef, useState } from "preact/hooks";
import type { TargetedPointerEvent, TargetedKeyboardEvent, TargetedMouseEvent } from "preact";
import { previewVesselPour, stopVesselPour } from "./vessel-motion.ts";

export function usePourPreview(enabled: boolean) {
  const [preview, setPreview] = useState(false);
  const pointer = useRef<{
    readonly id: number;
    readonly x: number;
    readonly y: number;
    readonly timer: number;
  } | null>(null);
  const release = useRef(0);
  const suppress = useRef(false);
  const cancel = () => {
    window.clearTimeout(pointer.current?.timer);
    pointer.current = null;
  };
  useEffect(
    () => () => {
      cancel();
      window.clearTimeout(release.current);
    },
    [],
  );

  function activate(card: HTMLElement) {
    const svg = card.querySelector<SVGSVGElement>("svg.tap-graphic");
    if (!svg) return;
    window.clearTimeout(release.current);
    suppress.current = true;
    setPreview(true);
    previewVesselPour(svg);
    release.current = window.setTimeout(() => {
      setPreview(false);
      suppress.current = false;
      stopVesselPour(svg);
    }, 3500);
  }

  const graphicAt = (event: TargetedMouseEvent<HTMLElement>) => {
    const box = event.currentTarget.querySelector(".tap-graphic")?.getBoundingClientRect();
    return (
      box &&
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom
    );
  };
  if (!enabled) return { preview: false, handlers: {} };
  return {
    preview,
    handlers: {
      onPointerDown(event: TargetedPointerEvent<HTMLElement>) {
        if (!graphicAt(event)) return;
        const card = event.currentTarget;
        cancel();
        pointer.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          timer: window.setTimeout(() => activate(card), 650),
        };
      },
      onPointerMove(event: TargetedPointerEvent<HTMLElement>) {
        const p = pointer.current;
        if (
          p &&
          event.pointerId === p.id &&
          Math.hypot(event.clientX - p.x, event.clientY - p.y) > 10
        )
          cancel();
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
      onContextMenu(event: TargetedMouseEvent<HTMLElement>) {
        if (graphicAt(event)) event.preventDefault();
      },
      onClickCapture(event: TargetedMouseEvent<HTMLElement>) {
        if (suppress.current) event.preventDefault();
      },
      onKeyDown(event: TargetedKeyboardEvent<HTMLElement>) {
        if (event.shiftKey && event.code === "Space") {
          event.preventDefault();
          activate(event.currentTarget);
        }
      },
    },
  };
}

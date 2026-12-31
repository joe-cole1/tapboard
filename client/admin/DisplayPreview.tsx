import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { PublicDisplayDefaultsView } from "../../src/shared/web/dashboard.ts";
import {
  PREVIEW_DRAW,
  PREVIEW_READY,
  type DisplayStudioView,
  type PreviewMessage,
} from "../../src/shared/web/admin-display.ts";
import { secondary } from "./forms.tsx";
import { Section } from "./parts.tsx";

const SCREENS = [
  { name: "Phone", width: 390, height: 844 },
  { name: "Tablet", width: 1280, height: 800 },
  { name: "TV", width: 1920, height: 1080 },
] as const;

/**
 * The guest dashboard at a screen's real size, scaled to fit. Its layout depends on the size of the
 * window, so it is drawn in a frame. This page sends the frame everything it shows.
 */
export function DisplayPreview({
  view: { dashboard, isSample },
  display,
}: {
  view: DisplayStudioView;
  display: PublicDisplayDefaultsView;
}) {
  const [screen, setScreen] = useState<(typeof SCREENS)[number]>(SCREENS[2]);
  const [scale, setScale] = useState(0);
  const space = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const isReady = useRef(false);
  const draw = useRef(() => undefined as void);
  draw.current = () => {
    const message: PreviewMessage = { type: PREVIEW_DRAW, dashboard, display };
    frame.current?.contentWindow?.postMessage(message, location.origin);
  };

  useLayoutEffect(() => {
    const receive = (event: MessageEvent<{ type?: unknown }>) => {
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data.type !== PREVIEW_READY) return;
      isReady.current = true;
      draw.current();
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  useEffect(() => {
    if (isReady.current) draw.current();
  }, [dashboard, JSON.stringify(display)]);
  useLayoutEffect(() => {
    const fit = () =>
      setScale(
        Math.min(
          1,
          space.current!.clientWidth / screen.width,
          (window.innerHeight * 0.7) / screen.height,
        ),
      );
    const observer = new ResizeObserver(fit);
    observer.observe(space.current!);
    window.addEventListener("resize", fit);
    fit();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [screen]);

  return (
    <Section
      id="display-preview-heading"
      title="Preview"
      intro={
        isSample
          ? "No Tap is on display yet, so this is a sample."
          : "Your Taps, as guests see them now."
      }
      class="card display-editor__preview"
    >
      <div class="cluster" role="group" aria-label="Screen size">
        {SCREENS.map((option) => (
          <button
            key={option.name}
            type="button"
            class={secondary}
            aria-pressed={option === screen}
            onClick={() => setScreen(option)}
          >
            {option.name}
          </button>
        ))}
      </div>
      <div ref={space} class="display-screen-space">
        <div
          class="display-screen"
          style={{ width: `${screen.width * scale}px`, height: `${screen.height * scale}px` }}
        >
          <iframe
            ref={frame}
            data-display-frame
            title={`Preview: ${screen.name}`}
            src="/admin/display/preview"
            style={{
              width: `${screen.width}px`,
              height: `${screen.height}px`,
              transform: `scale(${scale})`,
            }}
          />
        </div>
      </div>
    </Section>
  );
}

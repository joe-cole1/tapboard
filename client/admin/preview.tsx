import { render } from "preact";
import {
  PREVIEW_DRAW,
  PREVIEW_READY,
  type PreviewMessage,
} from "../../src/shared/web/admin-display.ts";
import { Dashboard, PublicHeader, SimulationBanner } from "../public/Dashboard.tsx";
import { applyDisplay } from "../public/display.ts";

// The frame in which Display Studio shows the dashboard. It draws what the page around it sends,
// and asks the server for nothing.
const root = document.getElementById("tapboard-root")!;
const isSimulation = document.documentElement.dataset.workspaceEnabled === "true";

if (window.parent === window) location.replace("/admin/display/shared");
else {
  // A picture of the display: nothing in it can be pressed.
  root.inert = true;
  root.replaceChildren();
  window.addEventListener("message", (event: MessageEvent<PreviewMessage>) => {
    if (event.origin !== location.origin || event.source !== window.parent) return;
    if (event.data.type !== PREVIEW_DRAW) return;
    const { dashboard, display } = event.data;
    applyDisplay(display, dashboard.sharedDisplay);
    render(
      <>
        {isSimulation && <SimulationBanner />}
        <PublicHeader
          header={{ ...dashboard.header, tapboardName: display.tapboardName }}
          offline={false}
          dashboard
        />
        <Dashboard
          data={dashboard}
          display={display}
          onVote={() => Promise.resolve("")}
          position=""
          previewEnabled={false}
          pourStateKnown
        />
      </>,
      root,
    );
  });
  window.parent.postMessage({ type: PREVIEW_READY }, location.origin);
}

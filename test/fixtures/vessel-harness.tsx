import { render } from "preact";
import { previewVesselPour, stopVesselPour } from "../../client/shared/components/vessel-motion.ts";
import { VesselSvg } from "../../client/shared/components/VesselSvg.tsx";
import type { VesselGeometryDescriptor } from "../../src/shared/story/types.ts";

/** Every kind of glass on one page, for vessel-artwork.spec.ts. */
function drawVessels(vessels: readonly VesselGeometryDescriptor[], fillPercent: number) {
  const draw = (percent: number) =>
    render(
      vessels.map((graphic) => (
        <article key={graphic.id} class="sample tap-card">
          <VesselSvg graphic={graphic} fillPercent={percent} color="#C77C18" label={graphic.id} />
        </article>
      )),
      document.body,
    );
  draw(fillPercent);
  const graphics = [...document.body.querySelectorAll("svg")];
  return {
    graphics,
    draw,
    preview: () => graphics.forEach(previewVesselPour),
    stop: () => graphics.forEach(stopVesselPour),
  };
}

Object.assign(window, { drawVessels });

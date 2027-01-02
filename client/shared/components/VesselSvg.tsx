import { cancelVesselAnimation, updateVesselFill } from "./vessel-motion.ts";
import { useId, useLayoutEffect, useRef } from "preact/hooks";
import type {
  VesselDetailPath,
  VesselGeometryDescriptor,
} from "../../../src/shared/story/types.ts";

const paints = {
  glass: [
    [0, "#F0FCFF", 0.23],
    [0.14, "#BCDCE6", 0.08],
    [0.49, "#DEEEF2", 0.025],
    [0.83, "#D5EAF0", 0.12],
    [1, "#7B9CA8", 0.26],
  ],
  handle: [
    [0, "#577482", 0.6],
    [0.3, "#D0E4EA", 0.3],
    [0.68, "#F2FCFF", 0.62],
    [1, "#879EAD", 0.5],
  ],
  base: [
    [0, "#BCD4DF", 0.07],
    [0.5, "#E7F6FA", 0.42],
    [0.72, "#F1FCFF", 0.59],
    [1, "#7C98A6", 0.32],
  ],
  rim: [
    [0, "#EEF9FC", 0.8],
    [0.36, "#A7C2CD", 0.22],
    [0.72, "#DAEAF0", 0.48],
    [1, "#5D7D8A", 0.32],
  ],
  facet: [
    [0, "#233A42", 0.12],
    [0.25, "#FFFFFF", 0.01],
    [0.76, "#FFFFFF", 0.02],
    [1, "#F1FBFF", 0.27],
  ],
  shine: [
    [0, "#FFFFFF", 0.56],
    [1, "#FFFFFF", 0],
  ],
  metal: [
    [0, "#526775", 1],
    [0.2, "#CFDEE5", 1],
    [0.38, "#8097A5", 1],
    [0.7, "#DFE9ED", 1],
    [1, "#617784", 1],
  ],
  light: [
    [0, "#FFF5BB", 0.29],
    [0.28, "#FFE1A3", 0.17],
    [0.6, "#FFD085", 0.03],
    [1, "#361300", 0.33],
  ],
  depth: [
    [0, "#FFF3D6", 0],
    [0.72, "#552200", 0],
    [1, "#6B2700", 0.2],
  ],
  foam: [
    [0, "#FFFFFF", 1],
    [0.55, "#FFFDF5", 1],
    [1, "#EDE1C7", 1],
  ],
} as const;
const fallback: VesselGeometryDescriptor = {
  id: "pint_glass",
  token: "vessel/pint-glass",
  bodyPath: "M 45 45 H 115 L 105 220 Q 80 228 55 220 Z",
  clipPath: "M 48 48 H 112 L 102 216 Q 80 222 58 216 Z",
  rimPath:
    "M 45 45 A 35 4 0 1 0 115 45 A 35 4 0 1 0 45 45 Z M 48 45 A 32 2 0 1 1 112 45 A 32 2 0 1 1 48 45 Z",
  viewBox: "0 40 160 190",
  topY: 48,
  bottomY: 219,
  fillX: 45,
  fillWidth: 70,
  detailPaths: [],
  frontPaths: [],
};
const bubbleSpecs = [
  [0.18, 5, 2.3],
  [0.4, 10, 1.7],
  [0.62, 7, 2.1],
  [0.82, 15, 1.5],
  [0.3, 22, 1.4],
  [0.7, 27, 1.8],
  [0.1, 34, 1.2],
  [0.52, 39, 1.5],
  [0.9, 44, 1.1],
  [0.25, 50, 1.6],
  [0.68, 57, 1.3],
  [0.45, 64, 1.1],
  [0.08, 14, 1.5],
  [0.56, 18, 2],
  [0.78, 25, 1.2],
  [0.32, 31, 1.8],
  [0.92, 38, 1.3],
  [0.15, 45, 1.1],
  [0.58, 51, 1.4],
  [0.83, 58, 1.7],
  [0.38, 67, 1.2],
  [0.72, 76, 1.4],
  [0.24, 86, 1.1],
  [0.64, 95, 1.3],
];

export function VesselSvg({
  graphic = fallback,
  fillPercent,
  color,
  label,
}: {
  readonly graphic?: VesselGeometryDescriptor | undefined;
  readonly fillPercent: number | null;
  readonly color: string;
  readonly label: string;
}) {
  const clip = useId();
  const gradient = (name: string) => `url(#${clip}-${name})`;
  const paint = (value: string) => (Object.hasOwn(paints, value) ? gradient(value) : value);
  const svg = useRef<SVGSVGElement>(null);
  const initial = useRef({ graphic: graphic.token, fillPercent });
  if (initial.current.graphic !== graphic.token)
    initial.current = { graphic: graphic.token, fillPercent };
  const percent = Math.max(0, Math.min(100, initial.current.fillPercent ?? 0));
  const depth = graphic.bottomY - graphic.topY;
  const height = (depth * percent) / 100;
  const y = graphic.bottomY - height;
  const liquid = { x: graphic.fillX, width: graphic.fillWidth, y, height };
  const fill = /^#[0-9a-f]{6}$/iu.test(color) ? color : "#D97706";
  const center = graphic.fillX + graphic.fillWidth / 2;
  useLayoutEffect(() => {
    const node = svg.current;
    if (!node) return;
    updateVesselFill(node, graphic, fillPercent ?? 0, fill);
  }, [graphic, fillPercent, fill]);
  useLayoutEffect(() => {
    const node = svg.current;
    return () => {
      if (node) cancelVesselAnimation(node);
    };
  }, []);
  const path = (part: VesselDetailPath, index: number) => (
    <path
      key={index}
      class={part.className}
      d={part.d}
      fill={paint(part.fill)}
      stroke={paint(part.stroke)}
      stroke-width={part.strokeWidth}
      opacity={part.opacity}
      fill-rule="evenodd"
      stroke-linecap="round"
      stroke-linejoin="round"
      data-glass-contour={part.contour || undefined}
    />
  );
  return (
    <svg
      ref={svg}
      class="tap-graphic"
      role="img"
      aria-label={label + " fill level"}
      viewBox={graphic.viewBox}
      data-artwork-version="astra-1"
      data-graphic-id={graphic.id}
      data-graphic-token={graphic.token}
      data-fill-top-y={graphic.topY}
      data-fill-bottom-y={graphic.bottomY}
      data-rendered-fill-percent={percent}
    >
      <title>{label} fill level</title>
      <defs>
        {Object.entries(paints).map(([name, stops]) => {
          const vertical = ["base", "rim", "depth", "foam"].includes(name);
          return (
            <linearGradient
              key={name}
              id={clip + "-" + name}
              x1="0%"
              y1="0%"
              x2={vertical ? "0%" : "100%"}
              y2={vertical ? "100%" : "0%"}
            >
              {stops.map(([offset, stop, opacity]) => (
                <stop key={offset} offset={offset} stop-color={stop} stop-opacity={opacity} />
              ))}
            </linearGradient>
          );
        })}
        <clipPath id={clip} class="beer-liquid-clip">
          <path d={graphic.clipPath} />
        </clipPath>
        <clipPath id={clip + "-bubbles"} data-vessel-part="bubble-clip">
          <rect {...liquid} data-vessel-part="bubble-clip-rect" />
        </clipPath>
      </defs>
      {graphic.detailPaths.map(path)}
      <path
        class="glass"
        d={graphic.bodyPath}
        fill={gradient("glass")}
        stroke="var(--glass-outline)"
        stroke-width="1.35"
        data-glass-contour="true"
      />
      <g class="beer-liquid-clip" clip-path={`url(#${clip})`}>
        <rect
          {...liquid}
          class="liquid beer-liquid-rect"
          fill={fill}
          data-field="fill-graphic"
          data-fill-percent={percent}
        />
        <rect {...liquid} class="beer-liquid-shadow" fill={gradient("light")} />
        <rect {...liquid} data-vessel-part="liquid-depth" fill={gradient("depth")} />
        <rect
          class="beer-pour-stream"
          x={center - Math.max(2, graphic.fillWidth * 0.025)}
          y={graphic.topY - 32}
          width={Math.max(4, graphic.fillWidth * 0.05)}
          height={y - graphic.topY + 32}
          fill={fill}
          opacity="0"
        />
        <g class="beer-bubbles" clip-path={gradient("bubbles")} hidden={percent === 0}>
          {bubbleSpecs.map(([position, offset, radius], index) => (
            <circle
              key={index}
              class="beer-bubble"
              cx={graphic.fillX + graphic.fillWidth * position!}
              cy={graphic.bottomY - (depth * offset!) / 180}
              r={radius! * 0.65}
              fill="var(--glass-bubbles)"
              fill-opacity=".12"
              stroke="var(--glass-bubbles)"
              stroke-opacity=".65"
              stroke-width=".55"
            />
          ))}
        </g>
        <g
          class="beer-cloud-foam"
          data-base-y={y}
          transform={`translate(0 ${y})`}
          hidden={percent === 0}
        >
          <g transform={`translate(${graphic.fillX} 0) scale(${graphic.fillWidth / 74} 1)`}>
            <path
              d="M 0 -2 C 1 -6 5 -8 9 -7 C 8 -12 14 -16 20 -12 C 23 -17 30 -17 34 -12 C 38 -15 44 -13 47 -9 C 51 -13 58 -12 60 -7 C 66 -9 71 -6 74 -2 L 74 6 C 65 10 56 6 46 8 C 36 10 26 6 16 7 C 9 8 4 7 0 5 Z"
              fill={gradient("foam")}
            />
            <path
              d="M 12 -8 C 14 -12 18 -12 21 -9 M 25 -12 C 27 -14 31 -13 33 -10 M 48 -6 C 51 -9 55 -8 57 -5"
              fill="none"
              stroke="var(--glass-reflection)"
              stroke-opacity=".85"
              stroke-width="1.4"
              stroke-linecap="round"
            />
          </g>
        </g>
      </g>
      <g class="glass-front">{graphic.frontPaths.map(path)}</g>
      <path
        class="rim"
        d={graphic.rimPath}
        fill={gradient("rim")}
        stroke="var(--glass-rim)"
        stroke-width=".8"
        fill-rule="evenodd"
        stroke-linejoin="round"
      />
    </svg>
  );
}

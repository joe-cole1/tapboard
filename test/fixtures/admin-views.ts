import { beverageViewPath } from "./beverage-views.ts";
import { connectionViewPath } from "./connection-views.ts";
import { displayViewPath } from "./display-views.ts";
import { eventsViewPath } from "./events-views.ts";
import { hardwareViewPath } from "./hardware-views.ts";
import { kegRoomViewPath } from "./keg-room-views.ts";
import { tapViewPath } from "./tap-views.ts";

/** The JSON address that a Preact Admin page reads, or null for a page the server renders. */
export const adminViewPath = (path: string): string | null =>
  tapViewPath(path) ??
  beverageViewPath(path) ??
  kegRoomViewPath(path) ??
  eventsViewPath(path) ??
  displayViewPath(path) ??
  hardwareViewPath(path) ??
  connectionViewPath(path);

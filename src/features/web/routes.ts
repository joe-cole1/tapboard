import { sendJson } from "../../infrastructure/http/error-mapper.ts";
import { registerAdminFoundation } from "./admin/foundation.ts";
import { adminContext } from "./admin/context.ts";
import { registerPartyJudgingAdmin } from "./admin/party-judging.ts";
import { registerUnifiedParties } from "./judging-party-routes.ts";
import { registerAdminJudging } from "./admin/judging.ts";
import { registerActivities } from "./admin/activities.ts";
import { registerTastings } from "./admin/tastings.ts";
import { registerAdminNotFound } from "./admin/not-found.ts";
import { registerPublicRoutes } from "./public-routes.ts";
import { registerPartyRoutes } from "./party-routes.ts";
import {
  registerAdminTastingPartyActions,
  registerAdminTastingPartyPages,
} from "./admin/tasting-parties.ts";
import { registerAuthenticationRoutes } from "./authentication-routes.ts";
import { registerAdminOverview, registerAdminEventRoutes } from "./admin/overview.ts";
import { registerConnectionMapping } from "./admin/connection-mapping.ts";
import { registerConnectionOutputs } from "./admin/connection-outputs.ts";
import { registerConnectionPages, registerConnectionMutations } from "./admin/connections.ts";
import { registerEquipmentPages } from "./admin/equipment.ts";
import { registerBeveragePages } from "./admin/beverages.ts";
import { registerKegMutations, registerKegPages } from "./admin/kegs.ts";
import { registerKegRoomMutations, registerKegRoomPages } from "./admin/keg-room.ts";
import { registerTapPages } from "./admin/taps.ts";
import { registerScalePages } from "./admin/scales.ts";
import { registerTagPages } from "./admin/tags.ts";
import {
  registerTapWarsPages,
  registerAdminTapWarsApi,
  registerTapWarsMutations,
} from "./admin/tap-wars.ts";
import { registerMysteryTaps } from "./admin/mystery-taps.ts";
import { registerDisplayPages } from "./admin/display.ts";
import { registerSystemPages } from "./admin/system.ts";
import { registerLogsMutations, registerLogsPages } from "./admin/logs.ts";
import { registerSystemMutations } from "./admin/system.ts";
import { registerDisplayMutations } from "./admin/display.ts";
import { registerBeverageMutations } from "./admin/beverages.ts";
import { registerTapMutations } from "./admin/taps.ts";
import type { WebRouteDependencies } from "./contracts.ts";
export type { WebRouteDependencies } from "./contracts.ts";

export function registerWebRoutes(dependencies: WebRouteDependencies): void {
  registerAdminNotFound(dependencies);
  registerPublicRoutes(dependencies);
  // Preview eligibility is queried separately from the shared public projection.
  dependencies.router.get("/api/admin/display/access", (request, response) => {
    const authorized = adminContext(request, dependencies.authService) !== undefined;
    if (!authorized) {
      sendJson(response, 401, {
        error: { code: "auth.unauthorized", message: "Sign in to continue." },
      });
      return;
    }
    response.writeHead(204, { "cache-control": "no-store" });
    response.end();
  });
  registerPartyRoutes(dependencies, registerUnifiedParties(dependencies));
  registerAuthenticationRoutes(dependencies);
  registerAdminFoundation(dependencies);
  // Preserve the original page and API registration pass.
  registerAdminOverview(dependencies);
  registerConnectionPages(dependencies);
  registerBeveragePages(dependencies);
  registerTastings(dependencies);
  registerActivities(dependencies);
  registerAdminJudging(dependencies);
  registerPartyJudgingAdmin(dependencies);
  registerAdminTastingPartyPages(dependencies);
  registerKegPages(dependencies);
  registerKegRoomPages(dependencies);
  registerTapPages(dependencies);
  registerScalePages(dependencies);
  registerTagPages(dependencies);
  registerEquipmentPages(dependencies);
  registerTapWarsPages(dependencies);
  registerMysteryTaps(dependencies);
  registerDisplayPages(dependencies);
  registerSystemPages(dependencies);
  registerLogsPages(dependencies);
  registerAdminEventRoutes(dependencies);
  registerAdminTapWarsApi(dependencies);
  // Preserve the original mutation pass.
  registerSystemMutations(dependencies);
  registerLogsMutations(dependencies);
  registerConnectionMutations(dependencies);
  registerConnectionMapping(dependencies);
  registerConnectionOutputs(dependencies);
  registerDisplayMutations(dependencies);
  registerBeverageMutations(dependencies);
  registerKegMutations(dependencies);
  registerKegRoomMutations(dependencies);
  registerTapMutations(dependencies);
  registerTapWarsMutations(dependencies);
  registerAdminTastingPartyActions(dependencies);
}

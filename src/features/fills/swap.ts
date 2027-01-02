import type { DatabaseConnection } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type { MaintenanceActor, MaintenanceService } from "../maintenance/service.ts";
import type { TapService } from "../taps/service.ts";
import type { FillService } from "./service.ts";

export interface KegSwap {
  /** The Filled Keg the operator saw on the Tap; null for an empty Tap. */
  readonly expectedFillId: string | null;
  /** The one that goes on it; null leaves the Tap empty. */
  readonly nextFillId: string | null;
  readonly lineCleaned: boolean;
  readonly mystery: boolean;
}

export interface KegSwapDependencies {
  readonly database: DatabaseConnection;
  readonly fillService: Pick<FillService, "kickFill">;
  readonly maintenanceService: Pick<MaintenanceService, "logLines">;
  readonly tapService: Pick<TapService, "assignFill" | "getTap">;
}

/**
 * Kicks the keg on a Tap, logs the line as cleaned and puts the next keg on: all of it, or, when
 * anything about it can't be done, none of it.
 */
export async function swapKeg(
  { database, fillService, maintenanceService, tapService }: KegSwapDependencies,
  tapId: string,
  swap: KegSwap,
  actor: Omit<MaintenanceActor, "actorType">,
  recordReply?: () => void,
): Promise<void> {
  const by = { ...actor, actorType: "admin" } as const;
  if ((tapService.getTap(tapId).activeAssignment?.fillId ?? null) !== swap.expectedFillId)
    throw new ApplicationError({
      category: "conflict",
      code: "swap.tap_changed",
      clientMessage:
        "Nothing changed: another keg is on this Tap now. Check the page and try again.",
    });
  const finish = (): void => {
    if (swap.lineCleaned)
      maintenanceService.logLines(tapId, "line_cleaned", { skipRepeats: true }, by);
    if (swap.nextFillId !== null)
      tapService.assignFill(tapId, { fillId: swap.nextFillId, mystery: swap.mystery }, by);
    recordReply?.();
  };
  if (swap.expectedFillId === null) database.withTransaction(finish);
  else await fillService.kickFill(swap.expectedFillId, {}, { ...by, inTransaction: finish });
}

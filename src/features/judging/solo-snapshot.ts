import { createHmac, timingSafeEqual } from "node:crypto";
import { judgingConflict } from "./service.ts";
import type { JudgingSnapshot } from "../../shared/judging/types.ts";

function signSolo(payload: string, session: string, evaluation: string, beverage: string) {
  return createHmac("sha256", session)
    .update("tapboard:solo-judging:v1:")
    .update(evaluation)
    .update(beverage)
    .update(payload)
    .digest();
}

export function sealSoloSnapshot(
  snapshot: JudgingSnapshot,
  session: string,
  evaluation: string,
  beverage: string,
) {
  const payload = Buffer.from(JSON.stringify(snapshot)).toString("base64url");
  return {
    payload,
    signature: signSolo(payload, session, evaluation, beverage).toString("base64url"),
  };
}

export function openSoloSnapshot(
  payload: string,
  signature: string,
  session: string,
  evaluation: string,
  beverage: string,
) {
  if (payload.length > 24_000 || !/^[\w-]+$/u.test(payload) || !/^[\w-]{43}$/u.test(signature))
    judgingConflict("Reload the solo evaluation setup before saving.");
  const supplied = Buffer.from(signature, "base64url");
  if (!timingSafeEqual(supplied, signSolo(payload, session, evaluation, beverage)))
    judgingConflict(
      "The evaluation setup has changed. Start a new evaluation to use the latest setup.",
    );
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as JudgingSnapshot;
}

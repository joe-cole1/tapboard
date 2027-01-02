import { createHmac, timingSafeEqual } from "node:crypto";
import type { PartyAnswer } from "../../shared/tasting-parties/answers.ts";

const SIGNATURE_LENGTH = 43;
const MAX_RECEIPT_LENGTH = 1024;

function signature(key: string, partyId: string, browserDigest: string, payload: string) {
  return createHmac("sha256", Buffer.from(key, "base64url"))
    .update(`tasting-party:v1:${partyId}:${browserDigest}:${payload}`)
    .digest("base64url");
}

export function signReceipt(
  key: string,
  partyId: string,
  browserDigest: string,
  answer: PartyAnswer,
) {
  const payload = Buffer.from(JSON.stringify(answer)).toString("base64url");
  return payload + "." + signature(key, partyId, browserDigest, payload);
}

export function verifyReceipt(
  key: string,
  partyId: string,
  browserDigest: string,
  receipt: string,
): PartyAnswer | undefined {
  if (receipt.length > MAX_RECEIPT_LENGTH) return undefined;
  const [payload, signed, extra] = receipt.split(".");
  if (
    !payload ||
    extra !== undefined ||
    signed?.length !== SIGNATURE_LENGTH ||
    !/^[A-Za-z0-9_-]+$/u.test(payload) ||
    !/^[A-Za-z0-9_-]+$/u.test(signed)
  )
    return undefined;
  const expected = signature(key, partyId, browserDigest, payload);
  if (!timingSafeEqual(Buffer.from(signed), Buffer.from(expected))) return undefined;
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as PartyAnswer;
}

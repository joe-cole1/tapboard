import assert from "node:assert/strict";
import type { Bootstrap, PublicPage } from "../../src/shared/web/bootstrap.ts";

export function publicBootstrap(html: string): Bootstrap<PublicPage> {
  const script = /<script type="application\/json" id="tapboard-bootstrap">([^<]*)<\/script>/u.exec(
    html,
  );
  assert.ok(script, "The response includes inert public bootstrap JSON.");
  return JSON.parse(script[1]!) as Bootstrap<PublicPage>;
}

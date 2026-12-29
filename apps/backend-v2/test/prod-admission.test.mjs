import test from "node:test";
import assert from "node:assert/strict";
import { waitForProdIdle, ProdAdmissionUnavailable } from "../dist/mysql/prod-admission.js";
const url = "https://prod.example.test/health/db-admission";
const response = (allow_test, environment = "prod") => Response.json({ version: 1, environment, allow_test });
test("TEST proceeds only after PROD reports idle", async () => {
  let calls = 0;
  await waitForProdIdle(url, 1000, async () => response(++calls >= 2));
  assert.equal(calls, 2);
});
test("busy, unavailable, malformed and wrong-environment responses fail closed", async () => {
  for (const fetcher of [
    async () => response(false),
    async () => { throw new Error("offline"); },
    async () => response(true, "test"),
    async () => Response.json({ok: true}),
    async () => new Response("invalid"),
  ]) {
    await assert.rejects(waitForProdIdle(url, 30, fetcher), ProdAdmissionUnavailable);
  }
});
test("a valid idle response allows immediate admission", async () => {
  await waitForProdIdle(url, 1000, async () => response(true));
});


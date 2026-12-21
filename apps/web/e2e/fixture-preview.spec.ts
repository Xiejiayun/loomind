import { expect, test } from "@playwright/test";

test("the fixture preview rejects unmatched API reads and writes locally", async ({ request }) => {
  for (const method of ["GET", "POST"]) {
    const response = await request.fetch("/api/e2e/fixture-probe", { method });
    expect(response.status()).toBe(501);
    expect(await response.json()).toMatchObject({ code: "UNHANDLED_FIXTURE_API" });
  }
});

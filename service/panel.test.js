import test from "node:test";
import assert from "node:assert/strict";
import { panel } from "./panel.js";

test("SDK pagination uses individual cards for ownership and tolerates a deleted user", async () => {
  const calls = [];
  const cards = new Map([
    ["/api/v1/tariffs", [{ id: 8, name: "Standard" }]],
    ["/api/v1/users", { total: 3, items: [{ id: 7 }, { id: 8 }] }],
    [
      "/api/v1/users/7",
      {
        id: 7,
        name: "Example",
        state: "active",
        resets_at: "2030-01-01T00:00:00Z",
        tariff_id: 8,
        telegram: { id: 99 },
        sub_url: "https://sub.example/7",
      },
    ],
  ]);
  const api = panel("https://panel.example/api/v1", "mk_test", async (req) => {
    const url = new URL(req.url);
    assert.equal(req.headers.get("authorization"), "Bearer mk_test");
    assert.equal(req.redirect, "error");
    calls.push(url.pathname);
    if (url.pathname.endsWith("/users"))
      assert.equal(url.searchParams.get("offset"), "0");
    return Response.json(cards.get(url.pathname) ?? {}, {
      status: cards.has(url.pathname) ? 200 : 404,
    });
  });
  const result = await api.list(0, 2);
  assert.equal(result.next, 2);
  assert.equal(result.users.length, 1);
  assert.equal(result.users[0].tg_id, 99);
  assert.equal(result.users[0].tariff_name, "Standard");
  assert.equal(result.users[0].sub_url, undefined);
  assert.equal((await api.rpc("User", [7])).SDKLink, "https://sub.example/7");
  assert.equal((await api.rpc("User", [7])).SDKResetsAt, 1893456000);
  assert.deepEqual(await api.tariffNames(), ["Standard"]);
  await assert.rejects(api.rpc("Shop.Invoice", []));
  assert.ok(calls.every((path) => path.startsWith("/api/v1/")));
});

test("SDK refusals never expose a credential or a private panel URL", async () => {
  const api = panel(
    "https://secret.example/private/api/v1",
    "mk_secret",
    async () => Response.json({}, { status: 403 }),
  );
  await assert.rejects(
    api.rpc("Config", []),
    (err) => err.status === 403 && err.message === "SDK HTTP 403",
  );
});

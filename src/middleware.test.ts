import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config, middleware } from "./middleware";
import robots from "./app/robots";

test("project routes require a session while public opportunities and client links remain open", () => {
  const matches = (url: string) =>
    unstable_doesMiddlewareMatch({ config, nextConfig: {}, url });

  for (const path of ["/projects", "/projects/p_1", "/projects/p_1/reviews"]) {
    assert.equal(matches(path), true, path);
    const response = middleware(new NextRequest(`https://example.test${path}?tab=details`));
    const location = new URL(response.headers.get("location")!);
    assert.equal(location.pathname, "/signin");
    assert.equal(location.searchParams.get("next"), `${path}?tab=details`);
  }

  const signedIn = middleware(new NextRequest("https://example.test/projects", {
    headers: { cookie: "authjs.session-token=example" },
  }));
  assert.equal(signedIn.headers.get("x-middleware-next"), "1");

  for (const path of ["/jobs", "/jobs/job_1", "/contracts", "/contracts/p_1", "/contracts/p_1/tracker", "/store"]) {
    assert.equal(matches(path), false, path);
  }
  assert.equal(matches("/contracts/new"), true);
});

test("crawler rules keep projects private and allow public opportunity pages", () => {
  const rules = robots().rules;
  for (const rule of Array.isArray(rules) ? rules : [rules]) {
    const disallowed = Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow];
    assert.ok(disallowed.includes("/projects"));
    assert.ok(!disallowed.includes("/jobs"));
    assert.ok(!disallowed.includes("/contracts"));
  }
});

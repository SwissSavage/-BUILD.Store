/**
 * Every account menu list renders its rows keyed on the href, so a
 * repeated href collides (React warns, and may drop or duplicate a
 * row) and is two entries promising different things from one page.
 * Imports the real lists the menus render.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MOBILE_ACCOUNT_LINKS,
  MOBILE_MEMBER_LINKS,
  MOBILE_PUBLIC_AUTH_LINKS,
  MOBILE_PUBLIC_LINKS,
  PROFILE_MENU_LINKS,
} from "@/lib/account-menu-links";

const LISTS = {
  PROFILE_MENU_LINKS,
  MOBILE_MEMBER_LINKS,
  MOBILE_ACCOUNT_LINKS,
  MOBILE_PUBLIC_LINKS,
  MOBILE_PUBLIC_AUTH_LINKS,
};

test("no account menu list repeats an href", () => {
  for (const [name, links] of Object.entries(LISTS)) {
    assert.ok(links.length > 0, `${name} is empty`);
    const seen = new Map<string, string>();
    for (const l of links) {
      assert.ok(
        !seen.has(l.href),
        `${name}: "${l.label}" and "${seen.get(l.href)}" both go to ${l.href}`,
      );
      seen.set(l.href, l.label);
    }
  }
});

test("the agreements page is one entry in each signed-in menu", () => {
  for (const links of [PROFILE_MENU_LINKS, MOBILE_ACCOUNT_LINKS]) {
    const rows = links.filter((l) => l.href === "/profile/edit/paperwork");
    assert.deepEqual(rows.map((l) => l.label), ["Agreements"]);
  }
});

test("menu copy has no em-dashes", () => {
  for (const links of Object.values(LISTS)) {
    for (const l of links) {
      const copy = [l.label, "blurb" in l ? (l as { blurb?: string }).blurb ?? "" : ""].join(" ");
      assert.ok(!copy.includes("\u2014"), `em-dash in "${copy}"`);
    }
  }
});

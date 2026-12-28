import test from "node:test";
import assert from "node:assert/strict";
import { pool, maxBlock, shiftDie } from "../module/rules.mjs";

test("shifting", () => { assert.equal(shiftDie(12, 1), 12); assert.equal(shiftDie(6, -1), 0); });
test("injury caps dice type", () =>
  assert.deepEqual(pool({ dice: 3, die: 10 }, [], { start: 10, current: 6 }), { dice: 3, die: 6 }));
test("no-dice beats bonuses", () => assert.equal(pool({ dice: 2, die: 8 }, [{ dice: 1 }, { noDice: true }]).die, 0));
test("blocking", () => { assert.equal(maxBlock([4, 6], [5, 5]), 1); assert.equal(maxBlock([8, 8, 2], [4, 7]), 2); });

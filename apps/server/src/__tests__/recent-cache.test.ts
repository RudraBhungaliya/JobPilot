import assert from "node:assert/strict";
import { test } from "node:test";
import { Recent } from "../core/recent.js";

test("shares a result for a short time, and never a failure", async () => {
    const recent = new Recent<number>(100, 2);
    let runs = 0;
    const compute = async () => ++runs;
    assert.deepEqual(await Promise.all([recent.get("a", compute, 0), recent.get("a", compute, 0)]), [1, 1]);
    assert.equal(await recent.get("a", compute, 99), 1);
    assert.equal(await recent.get("a", compute, 100), 2, "old results are computed again");
    assert.equal(await recent.get("b", compute, 100), 3);
    assert.equal(await recent.get("c", compute, 100), 4);
    assert.equal(await recent.get("a", compute, 100), 5, "the oldest makes room");
    await assert.rejects(recent.get("d", async () => { throw new Error("down"); }, 100));
    assert.equal(await recent.get("d", compute, 100), 6);
});

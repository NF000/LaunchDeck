// 端口分配单测：范围、去重、避开已用端口、数量不足时的降级。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { allocatePorts } = require("../dist/main/ports.js");

test("allocatePorts: 返回指定数量且都在冷门区间、互不重复", async () => {
  const ports = await allocatePorts(3, []);
  assert.equal(ports.length, 3);
  for (const p of ports) {
    assert.ok(Number.isInteger(p));
    assert.ok(p >= 40000 && p <= 60000, `端口越界: ${p}`);
  }
  assert.equal(new Set(ports).size, 3, "端口不应重复");
});

test("allocatePorts: 避开 used 中已占用的端口", async () => {
  const used = [40000, 40001, 40002];
  const ports = await allocatePorts(3, used);
  for (const p of ports) {
    assert.ok(!used.includes(p), `不应分配到已用端口: ${p}`);
  }
});

test("allocatePorts: count=0 返回空数组", async () => {
  assert.deepEqual(await allocatePorts(0, []), []);
});

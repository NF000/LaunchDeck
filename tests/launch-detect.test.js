// 启动方式探测单测（N3 异步化后）：验证返回 Promise、各类项目识别、不存在路径安全返回。
// 用临时目录造样本，不碰真实项目文件。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { detectLaunch } = require("../dist/main/launch-detect.js");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pl-detect-"));
}

test("detectLaunch: 返回 Promise（异步，不阻塞主进程）", async () => {
  const dir = tempDir();
  try {
    const ret = detectLaunch(dir);
    assert.ok(ret instanceof Promise, "detectLaunch 必须返回 Promise");
    const r = await ret;
    assert.equal(r.kind, "unknown");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("detectLaunch: 不存在路径安全返回 unknown", async () => {
  const r = await detectLaunch(path.join(os.tmpdir(), "pl-no-such-dir-" + Date.now()));
  assert.equal(r.kind, "unknown");
  assert.equal(r.primary, null);
  assert.deepEqual(r.alternatives, []);
});

test("detectLaunch: 识别 npm 项目（package.json scripts）", async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({
    scripts: { dev: "vite", start: "node index.js" },
  }));
  try {
    const r = await detectLaunch(dir);
    assert.equal(r.kind, "npm");
    assert.match(r.primary.command, /npm run dev/);
    assert.equal(r.primary.workDir, ".");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("detectLaunch: 识别 python 入口，且建议用探测环境", async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "app.py"), "print('hi')\n");
  try {
    const r = await detectLaunch(dir);
    assert.equal(r.kind, "python");
    assert.match(r.primary.command, /python app\.py/);
    assert.equal(r.primary.useDetectedEnv, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("detectLaunch: exe 优先于 npm，且 workDir 指向 exe 所在目录", async () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "dist"));
  fs.writeFileSync(path.join(dir, "dist", "MyApp.exe"), "MZ");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
  try {
    const r = await detectLaunch(dir);
    assert.equal(r.kind, "exe");
    assert.equal(r.primary.command, "MyApp.exe");
    assert.equal(r.primary.workDir, "dist");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("detectLaunch: 并发调用互不干扰", async () => {
  const a = tempDir();
  const b = tempDir();
  fs.writeFileSync(path.join(a, "app.py"), "");
  fs.writeFileSync(path.join(b, "package.json"), JSON.stringify({ scripts: { start: "node x" } }));
  try {
    const [ra, rb] = await Promise.all([detectLaunch(a), detectLaunch(b)]);
    assert.equal(ra.kind, "python");
    assert.equal(rb.kind, "npm");
  } finally {
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  }
});

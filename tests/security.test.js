// 安全模块单测：URL 白名单/规范化 + 配置恢复结构校验。
// 直接 require 编译后的 dist 模块（npm test 会先 build）。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeExternalUrl,
  isSafeExternalUrl,
  validateProjects,
} = require("../dist/main/security.js");

test("normalizeExternalUrl: 合法 http/https 返回规范化 href", () => {
  assert.equal(normalizeExternalUrl("http://localhost:3000"), "http://localhost:3000/");
  assert.equal(normalizeExternalUrl("https://example.com/a?b=1"), "https://example.com/a?b=1");
});

test("normalizeExternalUrl: 危险协议一律拒绝", () => {
  for (const u of [
    "file:///C:/Windows/system32/cmd.exe",
    "cmd: /c calc",
    "javascript:alert(1)",
    "data:text/html,<script>",
    "ftp://example.com",
  ]) {
    assert.equal(normalizeExternalUrl(u), null, `应拒绝: ${u}`);
    assert.equal(isSafeExternalUrl(u), false, `isSafe 应拒绝: ${u}`);
  }
});

test("normalizeExternalUrl: 畸形 URL（首尾空白/控制字符/换行）拒绝", () => {
  for (const u of [
    "  http://example.com",
    "http://example.com  ",
    "http://example.com\ncmd.exe",
    "http://example.com\tfoo",
    "http://example.com\x00foo",
    "",
    "   ",
  ]) {
    assert.equal(normalizeExternalUrl(u), null, `应拒绝畸形: ${JSON.stringify(u)}`);
  }
});

test("isSafeExternalUrl: 与规范化结果一致", () => {
  assert.equal(isSafeExternalUrl("http://a.com"), true);
  assert.equal(isSafeExternalUrl("not a url"), false);
});

const minimalProject = {
  id: "p1", name: "测试", path: "D:/proj/demo",
  actions: [{ id: "a1", kind: "command", command: "npm run dev" }],
  port: 3000,
};

test("validateProjects: 合法配置通过", () => {
  const r = validateProjects([minimalProject]);
  assert.equal(r.ok, true);
  assert.equal(r.projects.length, 1);
});

test("validateProjects: 非法 url 协议被拒", () => {
  const bad = {
    ...minimalProject,
    actions: [{ id: "a1", kind: "url", url: "file:///C:/evil.exe" }],
  };
  const r = validateProjects([bad]);
  assert.equal(r.ok, false);
  assert.match(r.error, /协议/);
});

test("validateProjects: 畸形字段类型被拒", () => {
  for (const patch of [
    { id: 123 },
    { name: "" },
    { path: null },
    { actions: "nope" },
    { port: 99999 },
    { favorite: "yes" },
  ]) {
    const r = validateProjects([{ ...minimalProject, ...patch }]);
    assert.equal(r.ok, false, `应拒绝字段: ${JSON.stringify(patch)}`);
  }
});

test("validateProjects: 非数组输入被拒", () => {
  assert.equal(validateProjects(null).ok, false);
  assert.equal(validateProjects({}).ok, false);
});

test("validateProjects: 现有真实 projects.json 必须全部通过（防止启动误隔离）", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const file = path.join(__dirname, "..", "projects.json");
  const r = validateProjects(JSON.parse(fs.readFileSync(file, "utf-8")));
  assert.equal(r.ok, true, r.ok ? "" : r.error);
  assert.ok(r.projects.length >= 1);
});

// applyEnvToCommand 单测：解释器替换与 PATH 前缀、python3.11 等版本号支持。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { applyEnvToCommand } = require("../dist/main/environment.js");

const env = {
  type: "venv",
  pythonPath: "D:\\proj\\.venv\\Scripts\\python.exe",
  scriptsDir: "D:\\proj\\.venv\\Scripts",
  label: ".venv",
};

test("applyEnvToCommand: python 开头替换为绝对路径解释器", () => {
  assert.equal(
    applyEnvToCommand("python app.py", env),
    '"D:\\proj\\.venv\\Scripts\\python.exe" app.py',
  );
});

test("applyEnvToCommand: 支持 python3 / python3.11 / py", () => {
  assert.equal(
    applyEnvToCommand("python3.11 -m uvicorn app:app", env),
    '"D:\\proj\\.venv\\Scripts\\python.exe" -m uvicorn app:app',
  );
  assert.equal(
    applyEnvToCommand("python3 app.py", env),
    '"D:\\proj\\.venv\\Scripts\\python.exe" app.py',
  );
  assert.equal(
    applyEnvToCommand("py -m pytest", env),
    '"D:\\proj\\.venv\\Scripts\\python.exe" -m pytest',
  );
});

test("applyEnvToCommand: python.exe 结尾也识别", () => {
  assert.equal(
    applyEnvToCommand("python.exe run.py", env),
    '"D:\\proj\\.venv\\Scripts\\python.exe" run.py',
  );
});

test("applyEnvToCommand: 非 python 命令前置 PATH", () => {
  assert.equal(
    applyEnvToCommand("uvicorn app:app", env),
    'set "PATH=D:\\proj\\.venv\\Scripts;%PATH%" && uvicorn app:app',
  );
});

test("applyEnvToCommand: type=none 时原样返回", () => {
  const none = { type: "none", pythonPath: "", scriptsDir: "", label: "" };
  assert.equal(applyEnvToCommand("python app.py", none), "python app.py");
});

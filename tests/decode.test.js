// 日志解码单测：UTF-8 优先 + GB18030 回退 + 按完整行处理跨 chunk 边界。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { decodeLogLine, LogLineDecoder } = require("../dist/main/processes.js");

const gbk = (text) => {
  // Node 内置无 GBK 编码器，这里用 iconv 风格的少量固定字节做回退验证。
  // "中文" 的 GBK 编码：D6 D0 CE C4
  return Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
};

test("decodeLogLine: UTF-8 正常解码", () => {
  assert.equal(decodeLogLine(Buffer.from("hello 世界", "utf-8")), "hello 世界");
});

test("decodeLogLine: GBK 字节回退解码", () => {
  assert.equal(decodeLogLine(gbk("中文")), "中文");
});

test("decodeLogLine: 非法字节不抛异常", () => {
  assert.doesNotThrow(() => decodeLogLine(Buffer.from([0xff, 0xfe, 0x80])));
});

test("LogLineDecoder: 按换行切行并去 \\r", () => {
  const out = [];
  const d = new LogLineDecoder((t) => out.push(t));
  d.push(Buffer.from("line1\r\nline2\n", "utf-8"));
  assert.deepEqual(out, ["line1", "line2"]);
});

test("LogLineDecoder: 跨 chunk 的多字节中文不乱码", () => {
  const out = [];
  const d = new LogLineDecoder((t) => out.push(t));
  const bytes = Buffer.from("中文测试\n", "utf-8");
  // 在任意字节位置切开，模拟网络/管道 chunk 边界
  d.push(bytes.subarray(0, 1));
  d.push(bytes.subarray(1, 5));
  d.push(bytes.subarray(5));
  assert.deepEqual(out, ["中文测试"]);
});

test("LogLineDecoder: flush 输出末尾未换行残留", () => {
  const out = [];
  const d = new LogLineDecoder((t) => out.push(t));
  d.push(Buffer.from("a\nb", "utf-8"));
  assert.deepEqual(out, ["a"]);
  d.flush();
  assert.deepEqual(out, ["a", "b"]);
});

test("LogLineDecoder: 忽略空行", () => {
  const out = [];
  const d = new LogLineDecoder((t) => out.push(t));
  d.push(Buffer.from("\n\nfoo\n\n", "utf-8"));
  assert.deepEqual(out, ["foo"]);
});

// 端口自动分配：给需要 Web 服务的项目分配一个冷门固定端口。
// 原则是「分配一次、之后固定」——分配结果存进 projects.json，后续不再变动。
import net from "node:net";

/** 冷门端口区间：避开 3000/5000/8080 等常见默认端口，降低冲突概率 */
const PORT_MIN = 40000;
const PORT_MAX = 60000;

/** 探测单个端口是否空闲（没有进程在监听） */
function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "127.0.0.1");
  });
}

/**
 * 分配 count 个空闲端口。
 * @param used 已被其它项目占用的端口（本次分配要避开）
 * @returns 长度 count 的端口数组，全部互不重复、未被监听、且避开 used
 */
export async function allocatePorts(count: number, used: number[] = []): Promise<number[]> {
  const taken = new Set<number>(used.filter((p) => Number.isInteger(p) && p > 0));
  const result: number[] = [];
  const span = PORT_MAX - PORT_MIN + 1;

  for (let i = 0; i < count; i++) {
    let picked = -1;
    // 随机起点线性探测，最多尝试 span 次（理论上一定能找到空闲端口）
    const start = PORT_MIN + Math.floor(Math.random() * span);
    for (let step = 0; step < span; step++) {
      const candidate = PORT_MIN + ((start - PORT_MIN + step) % span);
      if (taken.has(candidate)) continue;
      if (await isPortFree(candidate)) {
        picked = candidate;
        break;
      }
    }
    if (picked < 0) {
      // 极端情况：区间内全被占用，放弃分配（调用方会保留原值）
      break;
    }
    taken.add(picked);
    result.push(picked);
  }
  return result;
}
// 注：replaceUrlPort 只在使用 module:"none" 的 renderer.ts 里需要
// （主进程的 ports.ts 无法被 renderer import 值），故那份实现保留在 renderer.ts，
// 这里不再重复定义无引用的死代码。

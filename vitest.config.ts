import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    // jsdom 模拟浏览器环境，支持 DOM API 和 localStorage
    environment: "jsdom",
    // 全局注入 expect、describe、it 等，无需每个文件手动 import
    globals: true,
    // 在每个测试文件运行前执行的 setup（引入 @testing-library/jest-dom 扩展）
    setupFiles: ["./src/test/setup.ts"],
    // 不要扫 .worktrees/——那里是别的分支的工作树副本。
    //
    // vitest 不读 .gitignore（那个目录在 git 里已经 ignore 了），于是每个测试文件
    // 被当成 N+1 份跑。三个后果，按发现顺序：
    //   ① 测试数虚高（实测 72 文件/645 测试 被报成 168/1277），于是「少跑了一半」
    //      这种真问题反而看不出来；
    //   ② 会报别的分支的失败——那边的代码不在本分支上，排查时找不到对应源码；
    //   ③ 同一文件并发跑 3 份，`user.type()` 这类逐字符输入的测试在 vitest 默认
    //      5s 超时下偶发超时。实测排除后连跑 3 次全稳，排除前 3 次失败 1 次。
    //
    // 前两项是 vitest 的默认值（`defaultExclude`），必须照抄——这个字段是覆盖而非
    // 追加，只写 .worktrees 会把 node_modules 重新纳入扫描。
    exclude: ["**/node_modules/**", "**/.git/**", "**/.worktrees/**"],
    // 覆盖率报告
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/test/**", "src/vite-env.d.ts", "src/styles.ts"],
    },
  },
});

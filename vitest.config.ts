import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "web/test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "server/**/*.ts"],
      reporter: ["text", "text-summary"],
    },
  },
});

import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    strictPort: true,
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem}",
        "**/.git/**",
        "**/.local/**",
        "**/server/**",
        "**/supabase/**",
        "**/docs/**",
        "**/tests/**",
      ],
    },
  },
  test: {
    include: [
      "tests/unit/**/*.test.ts",
      "supabase/tests/**/*.test.ts",
      "server/**/*.test.ts",
    ],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 30000,
  },
});

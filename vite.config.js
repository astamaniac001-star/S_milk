import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.js"],
    include: [
      "src/**/*.test.{js,jsx}",
      // public/sw.js is a raw browser script; its contract test reads the file
      // as text (no browser needed) — see public/sw.test.js.
      "public/**/*.test.js",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      reportsDirectory: "./coverage",
      // FIX: Expanded coverage to include ALL source files, not just src/lib/
      include: ["src/**/*.{js,jsx}"],
      exclude: ["src/test/**", "src/**/*.test.{js,jsx}", "node_modules/**"],
      // Floors were raised 2026-11-28 after MEASURING (`npm run
      // test:coverage`): global 64/53/62/64 stmts/branches/functions/lines,
      // api.js 92/73, validation 93/92, handlers 55/41. The numbers below sit
      // ~40% under the measured values so ordinary change doesn't flap the
      // gate, but a real drop fails. Don't lower them to make a run green.
      thresholds: {
        lines: 45,
        branches: 35,
        functions: 45,
        statements: 45,
        "src/lib/api.js": { lines: 70, branches: 55 },
        "src/lib/validation/**/*.js": { lines: 70, branches: 65 },
        "src/hooks/handlers/**/*.js": { lines: 40, branches: 30 },
      },
    },
  },
  build: {
    target: "es2020",
    // SECURITY: no sourcemaps in prod. Hidden maps leak anon key + source.
    // If Sentry/error-tracker is added later, wire a separate upload step.
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (
              /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)
            ) {
              return "vendor-react";
            }
            if (/[\\/]node_modules[\\/](@supabase|isows)[\\/]/.test(id)) {
              return "vendor-supabase";
            }
            if (/[\\/]node_modules[\\/]lucide-react[\\/]/.test(id)) {
              return "vendor-icons";
            }
          }
        },
      },
    },
  },
});

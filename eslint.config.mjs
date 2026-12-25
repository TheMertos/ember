import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import security from "eslint-plugin-security";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  security.configs.recommended,
  globalIgnores([".next/**", "dist/**", "src/generated/**", "node_modules/**", "e2e-artifacts/**", "test-results/**", ".scratch/**", "next-env.d.ts"]),
  {
    rules: {
      "security/detect-object-injection": "off", // noisy on typed record lookups; reviewed manually
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "react-hooks/set-state-in-effect": "off", // mount-time fetch into state is the intended pattern here
      "security/detect-non-literal-fs-filename": "off", // paths are validated by sources.ts (allowlist, realpath, O_NOFOLLOW); reviewed
    },
  },
  {
    files: ["e2e/**", "tests/**", "scripts/**", "playwright.config.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off", "security/detect-non-literal-fs-filename": "off", "security/detect-child-process": "off", "security/detect-non-literal-regexp": "off" },
  },
]);

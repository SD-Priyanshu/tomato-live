import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "coverage/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["scripts/verify-production.mjs"],
    languageOptions: { globals: globals.node }
  },
  {
    files: ["**/*.ts"],
    languageOptions: { globals: { ...globals.node, ...globals.vitest } },
    rules: { "@typescript-eslint/no-explicit-any": "error" }
  },
  {
    files: ["src/middleware/auth.ts"],
    rules: { "@typescript-eslint/no-namespace": "off" }
  },
  {
    files: ["scripts/load-test.js"],
    languageOptions: {
      globals: { __ENV: "readonly", __VU: "readonly", __ITER: "readonly" }
    }
  }
);

import { defineConfig } from "eslint/config"
import expo from "eslint-config-expo/flat.js"
import { parser } from "typescript-eslint"

export default defineConfig(
  { ignores: ["build/**", "ios/**", "android/**", "dist/**", ".expo/**"] },
  expo,
  {
    files: ["*.ts", "*.tsx", "src/**/*.ts", "src/**/*.tsx"],
    languageOptions: { parser, parserOptions: { project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
    },
  },
)

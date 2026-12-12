import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/.tmp/**",
      "**/.temp/**",
      "**/.worktrees/**",
      "**/.wrangler/**",
      "**/node_modules/**",
      "apps/web/worker/env.d.ts",
      "docs/**/*",
      "!docs/recovery/**",
      "docs/recovery/**/*.md",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,mjs,js}"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: {
        ...globals.es2024,
      },
    },
    rules: {
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    files: [
      "packages/editor/src/**/*.{ts,tsx}",
      "apps/web/src/**/*.{ts,tsx}",
      "examples/**/*.{ts,tsx}",
      "docs/recovery/**/*.js",
    ],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.es2024,
      },
    },
  },
  {
    files: ["packages/core/src/**/*.ts", "packages/ai/src/**/*.ts"],
    languageOptions: {
      globals: {
        ...globals.worker,
        ...globals.es2024,
      },
    },
  },
  {
    files: ["apps/web/worker/**/*.ts"],
    languageOptions: {
      globals: {
        ...globals.serviceworker,
        ...globals.es2024,
      },
    },
  },
  {
    files: ["packages/editor/src/**/*.{ts,tsx}", "apps/web/src/**/*.{ts,tsx}", "examples/**/*.{ts,tsx}"],
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
  {
    files: [
      "scripts/**/*.{js,mjs,ts}",
      "apps/web/scripts/**/*.{js,mjs}",
      "evals/**/*.{js,mjs}",
      "apps/web/e2e/**/*.ts",
      "apps/web/test/**/*.ts",
      "packages/*/test/**/*.ts",
      "*.config.{ts,mjs,js}",
      "apps/web/*.config.{ts,mjs,js}",
      "packages/*/*.config.{ts,mjs,js}",
    ],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.es2024,
      },
    },
  },
  {
    files: ["apps/web/test/**/*.ts", "packages/*/test/**/*.ts", "apps/web/e2e/**/*.ts"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.es2024,
      },
    },
  },
  {
    files: ["apps/web/e2e/**/*.ts"],
    rules: {
      // Playwright fixture definitions require an empty object pattern when taking no fixtures.
      "no-empty-pattern": "off",
    },
  },
);

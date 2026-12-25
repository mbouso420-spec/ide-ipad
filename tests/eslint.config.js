import js from "@eslint/js";
import globals from "globals";

export const sharedRules = {
  ...js.configs.recommended.rules,
  "no-undef": "error",
  "no-unused-vars": [
    "error",
    {
      argsIgnorePattern: "^_",
      varsIgnorePattern: "^_",
      caughtErrorsIgnorePattern: "^_"
    }
  ],
  "no-unreachable": "error",
  "no-dupe-keys": "error",
  "no-redeclare": "error",
  "no-const-assign": "error",
  "no-import-assign": "error",
  "no-func-assign": "error",
  "use-isnan": "error",
  "valid-typeof": "error",
  "no-unsafe-finally": "error",
  "no-dupe-else-if": "error",
  "no-self-assign": "error",
  "no-eval": "error",
  "no-implied-eval": "error",
  "no-cond-assign": "error",
  "no-constant-condition": "error",
  "no-ex-assign": "error",
  "no-fallthrough": "error",
  "no-global-assign": "error",
  "no-useless-catch": "error",
  // Permitir bloques catch vacíos intencionales (ej. fallbacks de localStorage/DOM en modo privado iPadOS)
  "no-empty": ["error", { allowEmptyCatch: true }],
  // Permitir regex de sanitización de caracteres de control (\x00-\x1f) y marcadores centinela (\x00)
  "no-control-regex": "off"
};

export default [
  {
    files: ["js/**/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.browser }
    },
    rules: sharedRules
  },
  {
    files: ["sw.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "script",
      globals: { ...globals.serviceworker }
    },
    rules: sharedRules
  },
  {
    files: ["scripts/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.node }
    },
    rules: sharedRules
  },
  {
    files: ["tests/eslint.config.js", "tests/lint.test.js", "tests/helpers/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.node }
    },
    rules: sharedRules
  },
  {
    // Tests unitarios y E2E ejecutan tanto APIs de Node como mocks DOM / callbacks page.evaluate
    files: ["tests/*.test.js", "tests/setup.js", "tests/*.e2e.mjs"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.node, ...globals.browser }
    },
    rules: sharedRules
  }
];

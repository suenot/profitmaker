import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
      "@typescript-eslint/no-unused-vars": "off",
      // `const self = this` keeps the outer instance reachable from object-literal
      // methods, which get their own `this`; only that one name is allowed.
      "@typescript-eslint/no-this-alias": ["error", { allowedNames: ["self"] }],
      // Existing `any`s are a backlog, not a gate (#107). They warn, and the
      // lint script's --max-warnings budget stops new ones from landing; lower
      // the budget as they are typed.
      "@typescript-eslint/no-explicit-any": "warn",
    },
  }
);

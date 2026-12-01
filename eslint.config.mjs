import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  globalIgnores([".next/**", "node_modules/**", "engine/**", "tools/**", "data/**", "public/pdfjs/**", "tests/.tmp/**", "tests/ui/screenshots/**", "next-env.d.ts"]),
  {
    rules: {
      // Underscore-prefixed names mark values that are intentionally unused (for example when dropping a key from an object).
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
      // Effects in this code base load data and reset view state when their inputs change
      // (a new file, a new route). That is what this rule flags; it targets the React Compiler, which is not used here.
      "react-hooks/set-state-in-effect": "off",
    },
  },
  {
    // Tests read JSON answers from the server; typing every one of them would add nothing.
    files: ["tests/**"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
]);

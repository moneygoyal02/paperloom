import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  globalIgnores([
    ".next/**",
    "out/**",
    "out-preview/**",
    "node_modules/**",
    "local-engine/**",
    "public/pdfjs/**",
    "public/engine/**",
    "public/check-samples/**",
    "src/engine/generated/**",
    "tests/.tmp/**",
    "tests/.venv/**",
    "tests/engine/reference/**",
    "tests/ui/screenshots/**",
    "next-env.d.ts",
  ]),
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
    // Tests read what a worker or a page answers; typing every one of those answers would add nothing.
    files: ["tests/**"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    // The site has no path that sends data (docs/09-phase-2-plan.md, section 7.2). One module
    // fetches the engine's own files, and the check page fetches its samples and tries the doors
    // that have to be shut; nothing else in src may make a request or open a connection of any
    // kind. lockdown.ts is where these interfaces are closed, so it names them.
    files: ["src/**"],
    ignores: ["src/engine/assets.ts", "src/engine/lockdown.ts", "src/engine/generated/**", "src/components/engine-check/suite.ts"],
    rules: {
      "no-restricted-globals": [
        "error",
        ...["fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "EventSource", "WebTransport", "RTCPeerConnection", "RTCDataChannel", "importScripts"].map((name) => ({
          name,
          message: "The site does not make requests. Only src/engine/assets.ts fetches, and only the engine's own files.",
        })),
      ],
      "no-restricted-properties": [
        "error",
        ...["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "RTCPeerConnection"].flatMap((property) =>
          ["window", "self", "globalThis"].map((object) => ({ object, property, message: "The site does not make requests." })),
        ),
        { object: "navigator", property: "sendBeacon", message: "The site does not make requests." },
      ],
    },
  },
]);

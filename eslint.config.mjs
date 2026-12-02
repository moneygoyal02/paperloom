import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  globalIgnores([
    ".next/**",
    "out/**",
    "node_modules/**",
    "engine/**",
    "tools/**",
    "data/**",
    "local-engine/**",
    "public/pdfjs/**",
    "public/engine/**",
    "public/check-samples/**",
    "src/engine/generated/**",
    "tests/.tmp/**",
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
    // Tests read JSON answers from the server; typing every one of them would add nothing.
    files: ["tests/**"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    // The local engine has no path that sends data (docs/09-phase-2-plan.md, section 7.2). One
    // module fetches the engine's own files; nothing else in src/engine may make a request or open
    // a connection of any kind. lockdown.ts is where these interfaces are closed, so it names them.
    files: ["src/engine/**"],
    ignores: ["src/engine/assets.ts", "src/engine/lockdown.ts", "src/engine/generated/**"],
    rules: {
      "no-restricted-globals": [
        "error",
        ...["fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "EventSource", "WebTransport", "RTCPeerConnection", "RTCDataChannel", "importScripts"].map((name) => ({
          name,
          message: "The local engine does not make requests. Only src/engine/assets.ts fetches, and only the engine's own files.",
        })),
      ],
      "no-restricted-properties": [
        "error",
        ...["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "RTCPeerConnection"].flatMap((property) =>
          ["window", "self", "globalThis"].map((object) => ({ object, property, message: "The local engine does not make requests." })),
        ),
        { object: "navigator", property: "sendBeacon", message: "The local engine does not make requests." },
      ],
    },
  },
]);

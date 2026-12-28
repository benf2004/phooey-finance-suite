import { readdirSync } from "node:fs";
import { join } from "node:path";

// Miniflare's single-script adapter does not include imported binary modules.
export function workerModules(root = "dist/hosted") {
  const files = readdirSync(root);
  const main = files.find((name) => name.endsWith(".js"));
  if (!main) throw new Error("Build the Worker before running tests.");
  return [
    { type: "ESModule" as const, path: join(root, main) },
    ...files
      .filter((name) => name.endsWith(".wasm"))
      .map((name) => ({
        type: "CompiledWasm" as const,
        path: join(root, name),
      })),
  ];
}

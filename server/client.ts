import { readFile } from "node:fs/promises";
import { build } from "vite";

// Serve a snapshot of the local client. No filesystem middleware or HMR sockets.
export async function buildClient(demo = false) {
  const result = await build({
    mode: demo ? "fictional" : "localdev",
    logLevel: "warn",
    build: { write: false, sourcemap: false },
  });
  const files = new Map<string, { body: string | Uint8Array; type: string }>();
  for (const bundle of [result].flat()) {
    if (!("output" in bundle)) throw new Error("Expected a single Vite build.");
    for (const file of bundle.output) {
      const name = "/" + file.fileName;
      if (file.type === "chunk")
        files.set(name, { body: file.code, type: "text/javascript" });
      else if (name.endsWith(".css"))
        files.set(name, { body: file.source, type: "text/css" });
      else if (name === "/index.html")
        files.set(name, { body: file.source, type: "text/html" });
    }
  }
  const index = files.get("/index.html");
  if (!index) throw new Error("Missing Vite entry point.");
  files.set("/", index);
  files.set("/rings.svg", {
    body: await readFile("public/rings.svg"),
    type: "image/svg+xml",
  });
  return files;
}

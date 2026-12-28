import { copyFile, readFile, writeFile } from "node:fs/promises";
import { build } from "vite";
await build({
  build: {
    target: "firefox140",
    rolldownOptions: { input: ["dashboard.html", "popup.html", "demo.html"] },
  },
});
for (const name of ["background", "content"]) {
  await build({
    publicDir: false,
    build: {
      target: "firefox140",
      emptyOutDir: false,
      lib: {
        entry: "src/" + name + "/index.ts",
        formats: ["iife"],
        name: "TubeCurator",
        fileName: () => name + ".js",
      },
    },
  });
}

await copyFile("../LICENSE", "dist/LICENSE.txt");
const notices = await Promise.all(
  ["preact", "idb"].map(async (name) => {
    const license = await readFile(`node_modules/${name}/LICENSE`, "utf8");
    return `${name}\n\n${license}`;
  }),
);
await writeFile("dist/THIRD-PARTY-NOTICES.txt", notices.join("\n"));

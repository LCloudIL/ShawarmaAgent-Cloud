import { defineConfig } from "vite";
// A build-time switch: no second app or stylesheet in the active bundle.
export default defineConfig(({ mode }) =>
  mode === "legacy"
    ? {}
    : {
        plugins: [
          {
            name: "design2-entry",
            enforce: "pre",
            transformIndexHtml: {
              order: "pre",
              handler(html) {
                return html
                  .replace("/src/main.tsx", "/src/design2/App.tsx")
                  .replace("maximum-scale=1,", "")
                  .replace('id="root"', 'id="root" data-ui="design2"');
              },
            },
            transform(code, id) {
              if (
                !id.includes("/src/") ||
                id.includes("/node_modules/") ||
                id.includes("/src/design2/") ||
                !id.endsWith(".tsx")
              )
                return;
              return code.replace(
                /^import ["']\.\.?\/[^"']+\.css["'];?\s*$/gm,
                "",
              );
            },
            generateBundle(_, bundle) {
              const modules = Object.values(bundle)
                .filter((x) => x.type === "chunk")
                .flatMap((x) => Object.keys(x.modules))
                .map((x) => x.replace(process.cwd() + "/", ""))
                .filter((x) => x.startsWith("src/"));
              const forbidden = modules.filter(
                (x) =>
                  (x.endsWith(".css") && !x.startsWith("src/design2/")) ||
                  x === "src/main.tsx",
              );
              if (forbidden.length)
                this.error("Legacy dependency " + forbidden.join(","));
              this.emitFile({
                type: "asset",
                fileName: "design2-modules.json",
                source: JSON.stringify(modules.sort(), null, 2),
              });
            },
          },
        ],
      },
);

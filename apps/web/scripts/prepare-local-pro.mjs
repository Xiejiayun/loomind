import { readFile, writeFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", source);
if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));

const local = {
  ...config, name: "loomind-pro-local", routes: [], workers_dev: false,
  // Wrangler loads optional .dev.vars entries when their names are declared in vars.
  vars: { ...config.vars, PRO_LLM_API_MODE: "auto", TAVILY_API_KEY: "" },
  secrets: { required: [...config.secrets.required, "PRO_LLM_BASE_URL", "PRO_LLM_API_KEY"] },
};
await writeFile(new URL("../wrangler.pro-local.jsonc", import.meta.url), `${JSON.stringify(local, null, 2)}\n`);

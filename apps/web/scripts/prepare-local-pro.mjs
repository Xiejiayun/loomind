import { readFile, writeFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", source);
if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));

const local = {
  ...config, name: "loomind-pro-local", routes: [], workers_dev: false,
  // Wrangler loads optional .dev.vars entries when their names are declared in vars.
  vars: {
    ...config.vars,
    PRO_LLM_API_MODE: "auto",
    PRO_ROUTER_MODEL: "",
    PRO_ROUTER_BASE_URL: "",
    PRO_ROUTER_API_KEY: "",
    PRO_CRITIC_MODEL: "",
    PRO_CRITIC_BASE_URL: "",
    PRO_CRITIC_API_KEY: "",
    PRO_MEDIA_SEARCH_MODEL: "",
    PRO_MEDIA_SEARCH_BASE_URL: "",
    PRO_MEDIA_SEARCH_API_KEY: "",
    PRO_IMAGE_SEARCH_REQUIRED: "false",
    PRO_SEARCH_MODEL: "",
    PRO_SEARCH_BASE_URL: "",
    PRO_SEARCH_API_KEY: "",
    PRO_SEARCH_TOOL: "",
  },
  secrets: { required: [...config.secrets.required, "PRO_LLM_BASE_URL", "PRO_LLM_API_KEY"] },
};
await writeFile(new URL("../wrangler.pro-local.jsonc", import.meta.url), `${JSON.stringify(local, null, 2)}\n`);

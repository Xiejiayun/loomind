import { readFile, writeFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", source);
if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));

// Wrangler filters local secrets by this list; the generated file contains names only.
const local = {
  ...config, name: "loomind-voice-local", routes: [], workers_dev: false,
  secrets: { required: [...config.secrets.required, "DEEPGRAM_API_KEY"] },
};
await writeFile(new URL("../wrangler.voice-local.jsonc", import.meta.url), `${JSON.stringify(local, null, 2)}\n`);

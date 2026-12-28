import { createClient } from "@flash_board/client";
import { writeFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
const [dest] = process.argv.slice(2);
const { BI_URL, ADMIN_TOKEN, USAGE_READER_URL } = process.env;
if (
  !BI_URL ||
  !ADMIN_TOKEN ||
  !USAGE_READER_URL ||
  !dest ||
  !isAbsolute(dest) ||
  dest.startsWith(process.cwd() + "/")
)
  throw Error(
    "Pass the absolute path of a new private file outside this project.",
  );
const client = createClient({ baseUrl: BI_URL, token: ADMIN_TOKEN });
const connection = await client.createConnection({
  name: "Usage reader",
  connectionString: USAGE_READER_URL,
});
const dataset = await client.createDataset({
  name: "Usage",
  connectionId: connection.id,
  schema: "public",
  table: "usage_event",
  columns: ["tenant", "model", "input", "output"],
});
const board = await client.createDashboard({
  title: "Workspace tokens",
  charts: [
    {
      id: "inputs",
      title: "Input tokens",
      type: "metric",
      y: "tokens",
      query: {
        datasetId: dataset.id,
        metrics: [{ op: "sum", field: "input", as: "tokens" }],
      },
    },
    {
      id: "outputs",
      title: "Output by model",
      type: "bar",
      x: "model",
      y: "tokens",
      query: {
        datasetId: dataset.id,
        dimensions: ["model"],
        metrics: [{ op: "sum", field: "output", as: "tokens" }],
      },
    },
  ],
});
const issuer = await client.createServiceCredential({
  name: "Usage host",
  connectionIds: [connection.id],
  scopes: ["embeds:write"],
  expiresIn: 3600,
});
try {
  await writeFile(
    dest,
    "BI_URL=" +
      BI_URL +
      "\nBI_BOARD=" +
      board.id +
      "\nBI_ISSUER=" +
      issuer.token +
      "\n",
    { mode: 0o600, flag: "wx" },
  );
} catch (error) {
  await client.revokeServiceCredential(issuer.credential.id);
  throw error;
}

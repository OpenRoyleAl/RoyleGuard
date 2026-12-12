/* Read JSONL {"id":..,"text":..} on stdin, write JSONL audits on stdout. */
const { audit } = require("../engine.js");
const fs = require("fs");
const lines = fs.readFileSync(0, "utf8").split("\n").filter(Boolean);
for (const line of lines) {
  const row = JSON.parse(line);
  process.stdout.write(JSON.stringify({ id: row.id, audit: audit(row.text) }) + "\n");
}

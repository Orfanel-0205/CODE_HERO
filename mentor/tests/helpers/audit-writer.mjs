// A second process that writes to the same audit log (the cross-process lock test).
// Usage: node audit-writer.mjs <dir> <secureDir> <count> <label>

import { AuditLog } from "../../audit.js";

const [dir, secureDir, count, label] = process.argv.slice(2);
const audit = new AuditLog({ dir, secureDir });
const status = audit.open();
if (status.state !== "ok") {
  console.error(`open failed: ${status.message}`);
  process.exit(1);
}
await Promise.all(Array.from({ length: Number(count) }, (_, i) => audit.record("writer.event", { label, i })));
await audit.flush();

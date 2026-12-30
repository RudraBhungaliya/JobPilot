import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

// A module of its own, because imports run before any other code of the file they are in:
// the logger and others read the settings as soon as they are imported.
for (const file of [".env", "../../.env", "../.env"].map((name) => path.resolve(process.cwd(), name))) {
    if (fs.existsSync(file)) dotenv.config({ path: file });
}

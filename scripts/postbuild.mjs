// Standalone output needs static assets and public/ next to server.js.
import fs from "node:fs";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "..");
const sa = path.join(root, ".next/standalone");
if (!fs.existsSync(sa)) throw new Error("standalone output missing");
fs.cpSync(path.join(root, ".next/static"), path.join(sa, ".next/static"), { recursive: true });
fs.cpSync(path.join(root, "public"), path.join(sa, "public"), { recursive: true });
console.log("postbuild: copied static + public into standalone");

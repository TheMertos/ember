// CycloneDX SBOM of production dependencies, generated offline from node_modules.
import { execFileSync } from "node:child_process";
execFileSync("node", ["node_modules/@cyclonedx/cyclonedx-npm/bin/cyclonedx-npm-cli.js", "--omit", "dev", "--ignore-npm-errors", "--output-format", "JSON", "--output-file", "sbom.json", "--spec-version", "1.5"], { stdio: "inherit" });
console.log("sbom.json written");

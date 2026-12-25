#!/usr/bin/env bash
# Runs every release gate in one uninterrupted pass and prints a table. Exit code = number of failed gates.
# DOCKER=0 skips the image build.
set -u
cd "$(dirname "$0")/.."
mkdir -p .scratch/gates
NAMES=(); CODES=()
run() { local name=$1; shift; printf '== %s\n' "$name"; "$@" >".scratch/gates/$name.log" 2>&1; local c=$?; NAMES+=("$name"); CODES+=("$c"); printf '   exit %s\n' "$c"; }

fresh_migrate() {
  local f; f="$PWD/.scratch/gates/fresh-$$.sqlite"; rm -f "$f"
  DATABASE_URL="file:$f" yarn -s prisma migrate deploy || return 1
  node -e '
    const D=require("better-sqlite3"); const d=new D(process.argv[1], {readonly:true});
    const t=d.prepare("select name from sqlite_master where type=\"table\" and name not like \"sqlite_%\" and name not like \"_prisma%\"").all().map(r=>r.name).sort();
    const want=["Approval","AuditEvent","Link","LoginFailure","Operator","SecretBlob","Session","SetupToken"];
    if (JSON.stringify(t)!==JSON.stringify(want)) { console.error("tables:", t); process.exit(1); }
    console.log("fresh database has", t.length, "tables");' "$f"
}

run eslint yarn -s eslint . --max-warnings 0
run tsc yarn -s typecheck
run vitest yarn -s vitest run
run prisma-migrate-fresh fresh_migrate
run build-standalone yarn -s build
run playwright-e2e yarn -s playwright test
run audit-prod yarn -s audit:deps
run licenses yarn -s licenses
if [ "${DOCKER:-1}" = "1" ]; then run docker-build docker build -t ember:local .; fi

printf '\n%-24s %s\n' GATE EXIT; fails=0
for i in "${!NAMES[@]}"; do printf '%-24s %s\n' "${NAMES[$i]}" "${CODES[$i]}"; [ "${CODES[$i]}" != 0 ] && fails=$((fails+1)); done
exit "$fails"

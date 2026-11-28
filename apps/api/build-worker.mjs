import { spawnSync } from "node:child_process";

function runGo(args, env = process.env) {
  const { status, signal, error } = spawnSync("go", args, { env, stdio: "inherit" });
  if (error) throw error;
  if (signal) throw new Error(`Go build interrupted by ${signal}`);
  if (status !== 0) process.exit(status);
}

runGo(["run", "github.com/syumai/workers-go/cmd/workers-assets-gen", "-mode=go"]);
runGo(["build", "-o", "./build/app.wasm", "./cmd/worker"], { ...process.env, GOOS: "js", GOARCH: "wasm" });

const { spawnSync } = require("node:child_process");

const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";

function runScript(scriptName) {
  const result =
    process.platform === "win32"
      ? spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `${npmCommand} run ${scriptName}`], {
          stdio: "inherit",
        })
      : spawnSync(npmCommand, ["run", scriptName], { stdio: "inherit" });

  return result.status ?? 1;
}

const startupStatus = runScript("test:e2e:up");
let testStatus = startupStatus;

if (startupStatus === 0) {
  testStatus = runScript("test:e2e");
}

const teardownStatus = runScript("test:e2e:down");
process.exitCode = testStatus || teardownStatus;

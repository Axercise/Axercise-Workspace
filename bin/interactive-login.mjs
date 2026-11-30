// Start in an interactive Windows console so Hermes can use its model picker.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const cli = fileURLToPath(new URL("./axercise.mjs", import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { stdio: "inherit" });
const provider = process.env.AXERCISE_LOGIN_PROVIDER;
const login = provider ? run("login", "--provider", provider) : run("login");
run("start");
process.exitCode = login.status ?? 1;

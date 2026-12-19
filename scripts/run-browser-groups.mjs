import { execFileSync } from "node:child_process";

// Each pair gets fresh emulators. A prior project must not change the number
// of published events, the authentication state or the age of the QR fixture.
for (const projects of ["chromium,mobile", "tablet,firefox", "webkit"]) {
  execFileSync("npm", ["run", "test:e2e:full:emulator"], {
    env: { ...process.env, AIZU_E2E_PROJECTS: projects },
    stdio: "inherit",
  });
}

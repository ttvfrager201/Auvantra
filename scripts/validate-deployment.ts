import { deploymentProblems } from "../src/lib/deployment-validation";
import { runtimeRole } from "../src/lib/deployment";
const problems = deploymentProblems(process.env);
if (problems.length) {
  console.error(
    "Deployment configuration is incomplete:\n" +
      problems.map((problem) => `- ${problem}`).join("\n"),
  );
  process.exitCode = 1;
} else
  console.log(
    `Deployment configuration valid for ${runtimeRole()} (provider connectivity not yet checked).`,
  );

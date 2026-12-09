import { writeFileSync } from "node:fs";
writeFileSync("/workspace/tool-result.txt", "SHELL_SIDE_EFFECT");
console.log("LOCAL_SHELL_EXECUTED");

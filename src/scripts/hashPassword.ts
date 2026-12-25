import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { hashPassword } from "../auth/password.js";

async function main(): Promise<void> {
  const arg = process.argv[2];
  let password = arg;

  if (!password) {
    const rl = readline.createInterface({ input, output });
    try {
      password = await rl.question("Enter owner passphrase to hash: ");
    } finally {
      rl.close();
    }
  }

  if (!password || password.length < 8) {
    console.error("Passphrase must be at least 8 characters.");
    process.exit(1);
  }

  console.log("\nSet this as OWNER_PASSWORD_HASH on Railway:\n");
  console.log(hashPassword(password));
}

void main();

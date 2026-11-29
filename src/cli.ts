#!/usr/bin/env node
import { install } from "./install.ts";
import { list } from "./list.ts";
import { remove } from "./remove.ts";
import { setup } from "./setup.ts";
import { check, drop, finish, pull, review } from "./sync.ts";
import { update } from "./update.ts";

const main = (args: string[]) => {
  const [name, ...rest] = args;

  if (!name || name === "help" || name === "--help" || name === "-h") {
    const width = Math.max(...COMMANDS.map((command) => command.usage.length)) + 2;
    const lines = COMMANDS.map((command) => `  ${command.usage.padEnd(width)}${command.summary}`);
    console.log(["Usage: knack <command>   (short alias: knk)", "", "Commands:", ...lines].join("\n"));
    return;
  }

  const command = COMMANDS.find((candidate) => candidate.name === name);
  if (!command) {
    console.error(`Unknown command "${name}". Run "knack help" to see all commands.`);
    process.exitCode = 1;
    return;
  }

  if (!command.run) {
    console.error(`"knack ${command.name}" isn't built yet.`);
    process.exitCode = 1;
    return;
  }

  command.run(rest);
};

type Command = { name: string; usage: string; summary: string; run?: (args: string[]) => void };

const COMMANDS: Command[] = [
  { name: "update", usage: "update", summary: "Update knack and its bundled skill", run: update },
  { name: "setup", usage: "setup <repo>", summary: "Bring your skills repo into this folder", run: setup },
  { name: "list", usage: "list", summary: "Show your skills and which ones are installed here", run: list },
  { name: "install", usage: "install <names...>", summary: "Link skills into this folder", run: install },
  { name: "remove", usage: "remove <names...>", summary: "Remove skill links from this folder", run: remove },
  { name: "check", usage: "check", summary: "Check GitHub for updates (run by the session-start hook)", run: check },
  { name: "pull", usage: "pull", summary: "Update main with the latest skills", run: pull },
  { name: "review", usage: "review", summary: "Push your change branch and open a pull request", run: review },
  { name: "finish", usage: "finish", summary: "Squash-merge your pull request into main", run: finish },
  { name: "drop", usage: "drop", summary: "Close your pull request and delete the branch", run: drop },
];

main(process.argv.slice(2));

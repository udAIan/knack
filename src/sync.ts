import { spawn, spawnSync } from "node:child_process";
import { ensureSetUp, KNACK_DIR, removeDeadLinks, syncExcludes } from "./folder.ts";
import { git } from "./git.ts";
import { KNACK_ROOT } from "./update.ts";

// Run by the session-start hook: quick, never prompts, and its output goes to the agent.
export const check = async () => {
  if (!ensureSetUp()) {
    return;
  }
  const removed = removeDeadLinks();
  syncExcludes();

  const lines = ['This folder\'s skills come from knack (the repo is in .knack/). Use the "knack" skill when changing them.'];
  if (removed.length > 0) {
    lines.push(`knack removed links to skills that were deleted from the repo: ${removed.join(", ")}.`);
  }

  // BatchMode makes ssh fail instead of asking for a passphrase, unless the user set their own ssh command.
  const sshCommand = process.env.GIT_SSH_COMMAND ?? git(KNACK_DIR, ["config", "core.sshCommand"]).stdout;
  const env = sshCommand ? process.env : { ...process.env, GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=5" };
  // The skills repo and knack's own repo are fetched at the same time, so a slow network only delays the session once.
  const [skillsFetched, knackFetched] = await Promise.all(
    [KNACK_DIR, KNACK_ROOT].map(
      (dir) =>
        new Promise<boolean>((resolve) => {
          const fetching = spawn("git", ["-C", dir, "fetch", "--quiet", "origin", "main"], {
            stdio: "ignore",
            timeout: 8000,
            env: { ...env, GIT_TERMINAL_PROMPT: "0" },
          });
          fetching.on("close", (code) => resolve(code === 0));
          fetching.on("error", () => resolve(false));
        }),
    ),
  );

  if (skillsFetched) {
    // Each change lands on main as one squashed commit named after its pull request.
    const changes = git(KNACK_DIR, ["log", "--reverse", "--no-merges", "--format=%s", "main..origin/main"]).stdout;
    if (changes) {
      const titles = changes.split("\n");
      lines.push(
        `GitHub has ${plural(titles.length, "newer change")} for this folder's skills:`,
        ...titles.map((title) => `- ${title}`),
        'Tell the user, and run "knack pull" only if they say yes.',
      );
    }
  }

  if (knackFetched) {
    // knack's pull requests land as merge commits ("Merge pull request #N from …", with the title as the body) or squashed ("Title (#N)").
    const titles = git(KNACK_ROOT, ["log", "--reverse", "--first-parent", "--format=%s%n%b%x00", "HEAD..origin/main"])
      .stdout.split("\0")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [subject, title] = entry.split("\n");
        const merged = subject.match(/^Merge pull request (#\d+) from /);
        return merged && title ? `${title} (${merged[1]})` : subject;
      });
    if (titles.length > 0) {
      lines.push(
        "A newer version of knack is available:",
        ...titles.map((title) => `- ${title}`),
        'Tell the user, and run "knack update" only if they say yes.',
      );
    }
  }
  console.log(lines.join("\n"));
};

export const pull = () => {
  if (!ensureSetUp()) {
    return;
  }
  const branch = git(KNACK_DIR, ["symbolic-ref", "--quiet", "--short", "HEAD"]).stdout;
  const before = git(KNACK_DIR, ["rev-parse", "main"]).stdout;

  // When this folder's change was merged on GitHub, pull moves the folder back to main.
  let merged: Pr | undefined;
  if (branch && branch !== "main") {
    if (!ghReady()) {
      return;
    }
    const pr = findPr(branch);
    if (pr === undefined) {
      return;
    }
    if (pr?.state === "MERGED") {
      if (!tidyUp(branch, pr.number, pr.headRefOid)) {
        return;
      }
      merged = pr;
    }
  }

  if (branch === "main") {
    if (!isClean()) {
      fail('There are uncommitted changes on main in .knack/. Move them to a branch first: "git switch -c <name>" in .knack/.');
      return;
    }
    if (!run(["pull", "--quiet", "--ff-only", "origin", "main"])) {
      fail('Couldn\'t update main. Fix the git error above, then run "knack pull" again.');
      return;
    }
  } else if (!merged && !run(["fetch", "--quiet", "origin", "main:main"])) {
    fail('Couldn\'t update main. Fix the git error above, then run "knack pull" again.');
    return;
  }

  const removed = removeDeadLinks();
  syncExcludes();
  const pulled = Number(git(KNACK_DIR, ["rev-list", "--count", `${before}..main`]).stdout);
  if (merged) {
    console.log(`PR #${merged.number} was merged on GitHub. This folder is back on main with the latest skills.`);
  } else if (pulled === 0) {
    console.log("Your skills are already up to date.");
  } else if (branch === "main") {
    console.log(`Updated your skills (${plural(pulled, "new commit")}).`);
  } else {
    console.log(
      `Updated main (${plural(pulled, "new commit")}). This folder stays on ${branch} and keeps using your change until you finish it.`,
    );
  }
  if (removed.length > 0) {
    console.log(`Removed links to skills that were deleted from the repo: ${removed.join(", ")}.`);
  }
};

export const review = () => {
  const branch = changeBranch();
  if (!branch) {
    return;
  }
  if (!isClean()) {
    fail('There are uncommitted changes in .knack/. Commit them first, then run "knack review" again.');
    return;
  }
  const commits = commitCount(branch);
  if (commits === 0) {
    fail(`There are no commits on ${branch} yet. Commit your change in .knack/ first.`);
    return;
  }
  if (!ghReady()) {
    return;
  }
  const pr = findPr(branch);
  if (pr === undefined) {
    return;
  }
  if (pr?.state === "MERGED") {
    fail(`PR #${pr.number} for ${branch} was already merged on GitHub. Run "knack finish" to tidy up.`);
    return;
  }
  if (!run(["push", "--quiet", "--set-upstream", "origin", branch])) {
    fail('Couldn\'t push your change. Fix the git error above, then run "knack review" again.');
    return;
  }

  if (pr?.state === "OPEN") {
    console.log(`Updated PR #${pr.number} (${plural(commits, "commit")}): ${pr.url}`);
    return;
  }
  const opened = openPr(branch);
  if (!opened) {
    fail(`Pushed ${branch}, but couldn't open its pull request. Fix the gh error above, then run "knack review" again.`);
    return;
  }
  console.log(`Opened PR #${opened.number} (${plural(commits, "commit")}): ${opened.url}`);
};

export const finish = () => {
  const branch = changeBranch();
  if (!branch) {
    return;
  }
  if (!isClean()) {
    fail("There are uncommitted changes in .knack/. Commit them first (if you're fixing a conflict, finish it and commit).");
    return;
  }
  if (!ghReady()) {
    return;
  }
  const pr = findPr(branch);
  if (pr === undefined) {
    return;
  }
  if (pr?.state === "MERGED") {
    if (tidyUp(branch, pr.number, pr.headRefOid)) {
      console.log(`PR #${pr.number} was already merged on GitHub. This folder is back on main.`);
    }
    return;
  }
  if (pr?.state !== "OPEN") {
    fail(`${branch} has no open pull request. Run "knack review" first, so the change can be looked over.`);
    return;
  }
  if (!run(["fetch", "--quiet", "--prune", "origin"])) {
    fail('Couldn\'t reach GitHub. Fix the git error above, then run "knack finish" again.');
    return;
  }
  if (git(KNACK_DIR, ["merge-base", "--is-ancestor", "main", "origin/main"]).status !== 0) {
    fail("Local main in .knack/ has commits that aren't on GitHub. Sort out main first, then run \"knack finish\" again.");
    return;
  }

  // Newer skills from GitHub go into the change branch first, so any conflict gets fixed here.
  if (git(KNACK_DIR, ["merge-base", "--is-ancestor", "origin/main", branch]).status !== 0) {
    if (!run(["merge", "--quiet", "--no-edit", "origin/main"])) {
      const conflicts = git(KNACK_DIR, ["diff", "--name-only", "--diff-filter=U"]).stdout.split("\n").join(", ");
      fail(
        `Your change conflicts with newer skills on GitHub in: ${conflicts}. Fix the conflicts in .knack/, commit, then run "knack finish" again.`,
      );
      return;
    }
  }
  if (!run(["push", "--quiet", "origin", branch])) {
    fail('Couldn\'t push your change. Fix the git error above, then run "knack finish" again.');
    return;
  }

  // GitHub merges only if the pull request still ends at the commit knack just checked and pushed.
  const head = git(KNACK_DIR, ["rev-parse", "HEAD"]).stdout;
  if (!waitForPr(pr.number, head)) {
    fail(`GitHub hasn't finished checking PR #${pr.number} yet. Run "knack finish" again in a moment.`);
    return;
  }
  const squashed = gh([
    "pr",
    "merge",
    String(pr.number),
    "--squash",
    "--match-head-commit",
    head,
    "--subject",
    `${pr.title} (#${pr.number})`,
    "--body",
    changeLog(branch, "%B"),
  ]);
  if (squashed.status !== 0) {
    fail(`Couldn't merge PR #${pr.number}. Fix the gh error above, then run "knack finish" again. Your change is still on its branch.`);
    return;
  }
  if (tidyUp(branch, pr.number, head)) {
    console.log(`Merged PR #${pr.number} into main. Other folders get it with "knack pull".`);
  }
};

export const drop = () => {
  const branch = changeBranch();
  if (!branch) {
    return;
  }

  // Committed work stays on GitHub as a closed pull request, which can restore the branch later.
  let closed: { number: number; url: string } | undefined;
  if (commitCount(branch) > 0) {
    if (!ghReady()) {
      return;
    }
    const pr = findPr(branch);
    if (pr === undefined) {
      return;
    }
    if (pr?.state === "MERGED") {
      fail(`PR #${pr.number} for ${branch} was already merged on GitHub, so there's nothing to drop. Run "knack finish" to tidy up.`);
      return;
    }
    if (!run(["push", "--quiet", "origin", branch])) {
      fail('Couldn\'t push the change to keep a copy on GitHub. Fix the git error above, then run "knack drop" again.');
      return;
    }
    closed = pr?.state === "OPEN" ? pr : openPr(branch);
    if (!closed) {
      fail('Couldn\'t open a pull request to keep a copy of the change. Fix the gh error above, then run "knack drop" again.');
      return;
    }
    // Closing before GitHub sees the push would leave the newest commits out of the closed pull request.
    if (!waitForPr(closed.number, git(KNACK_DIR, ["rev-parse", "HEAD"]).stdout)) {
      fail(`GitHub hasn't caught up with PR #${closed.number} yet. Run "knack drop" again in a moment.`);
      return;
    }
    if (gh(["pr", "close", String(closed.number)]).status !== 0) {
      fail(`Couldn't close PR #${closed.number}. Fix the gh error above, then run "knack drop" again.`);
      return;
    }
  }

  const dropped =
    run(["reset", "--quiet", "--hard"]) &&
    run(["clean", "--quiet", "-fd"]) &&
    run(["switch", "--quiet", "main"]) &&
    run(["branch", "--quiet", "-D", branch]);
  if (!dropped) {
    fail('Couldn\'t drop the change. Fix the git error above, then run "knack drop" again.');
    return;
  }

  if (git(KNACK_DIR, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]).status === 0) {
    if (!run(["push", "--quiet", "origin", "--delete", branch])) {
      console.warn(`Couldn't delete ${branch} on GitHub. You can delete it there.`);
    }
  }
  console.log(
    closed
      ? `Dropped ${branch}: closed PR #${closed.number} and deleted the branch. To get it back, open the PR and click Restore branch: ${closed.url}`
      : `Dropped ${branch}. This folder is back on main.`,
  );
};

const changeBranch = () => {
  if (!ensureSetUp()) {
    return undefined;
  }
  const branch = git(KNACK_DIR, ["symbolic-ref", "--quiet", "--short", "HEAD"]).stdout;
  if (!branch || branch === "main") {
    fail(
      `There's no change in progress: .knack/ is on ${branch || "a detached commit"}. Start one with "git switch -c <name>" in .knack/.`,
    );
    return undefined;
  }
  return branch;
};

const fail = (message: string) => {
  console.error(message);
  process.exitCode = 1;
};

const isClean = () => git(KNACK_DIR, ["status", "--porcelain"]).stdout === "";

const commitCount = (branch: string) => Number(git(KNACK_DIR, ["rev-list", "--count", `main..${branch}`]).stdout);

// git's output shows only when a step fails, so the user sees knack's short messages instead of git's.
const run = (args: string[]) => {
  const result = spawnSync("git", ["-C", KNACK_DIR, ...args], { encoding: "utf8", stdio: ["inherit", "pipe", "pipe"] });
  if (result.status !== 0) {
    process.stderr.write(`${result.stdout ?? ""}${result.stderr ?? ""}`);
  }
  return result.status === 0;
};

// Pull requests go through gh. git itself keeps using SSH, and knack never logs gh in or out.
const ghReady = () => {
  if (!githubRepo()) {
    const origin = git(KNACK_DIR, ["remote", "get-url", "origin"]).stdout;
    fail(`.knack/ uses ${origin}, which isn't on GitHub. knack's pull requests need a GitHub repo.`);
    return false;
  }
  const status = spawnSync("gh", ["auth", "status", "--hostname", "github.com"], { stdio: "ignore" });
  if (status.error) {
    fail(
      `knack needs the GitHub CLI (gh) for pull requests, and it isn't installed. Install it from https://cli.github.com, then log in once with "${GH_LOGIN}".`,
    );
    return false;
  }
  if (status.status !== 0) {
    fail(`gh isn't logged in to GitHub. Log in once with "${GH_LOGIN}", then try again.`);
    return false;
  }
  return true;
};

// Choosing SSH keeps git on the user's SSH key, so git never stores a GitHub token of its own.
const GH_LOGIN = "gh auth login --hostname github.com --git-protocol ssh --skip-ssh-key --web";

const githubRepo = () => git(KNACK_DIR, ["remote", "get-url", "origin"]).stdout.match(/github\.com[:/](.+?)(?:\.git)?$/)?.[1];

type Pr = { number: number; state: "OPEN" | "CLOSED" | "MERGED"; title: string; url: string; headRefOid: string };

// undefined means the lookup failed, and null means the branch has no pull request.
const findPr = (branch: string): Pr | null | undefined => {
  const listed = gh(["pr", "list", "--head", branch, "--state", "all", "--json", "number,state,title,url,headRefOid"]);
  if (listed.status !== 0) {
    fail("Couldn't look up the pull request on GitHub. Fix the gh error above, then try again.");
    return undefined;
  }
  const prs: Pr[] = JSON.parse(listed.stdout);
  // Branch names get reused, so a closed or merged pull request counts only if its commits are on this branch.
  return (
    prs.find(
      (pr) => pr.state === "OPEN" || git(KNACK_DIR, ["merge-base", "--is-ancestor", pr.headRefOid, branch]).status === 0,
    ) ?? null
  );
};

// gh never prompts here. Its messages show only when it fails, followed by knack's own.
const gh = (args: string[]) => {
  const result = spawnSync("gh", args, {
    cwd: KNACK_DIR,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_REPO: githubRepo() },
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr ?? "");
  }
  return { status: result.status, stdout: result.stdout?.trim() ?? "" };
};

// The first commit's message is the title, and every commit's message goes in the description.
const openPr = (branch: string) => {
  const title = changeLog(branch, "%s").split("\n")[0];
  const created = gh(["pr", "create", "--base", "main", "--head", branch, "--title", title, "--body", changeLog(branch, "%B")]);
  const url = created.stdout.split("\n").at(-1) ?? "";
  const number = Number(url.match(/\/pull\/(\d+)$/)?.[1]);
  if (created.status !== 0 || !number) {
    return undefined;
  }
  return { number, url };
};

// GitHub takes a few seconds to see a push and to check whether the pull request can merge.
// Waits up to 30 seconds for both.
const waitForPr = (number: number, head: string) => {
  for (let second = 0; second < 30; second++) {
    const viewed = gh(["pr", "view", String(number), "--json", "headRefOid,mergeable"]);
    if (viewed.status !== 0) {
      return false;
    }
    const pr: { headRefOid: string; mergeable: string } = JSON.parse(viewed.stdout);
    if (pr.headRefOid === head && pr.mergeable !== "UNKNOWN") {
      return true;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  }
  return false;
};

// The change's own commits, oldest first, leaving out merges that brought in newer skills.
const changeLog = (branch: string, format: string) =>
  git(KNACK_DIR, ["log", "--reverse", "--no-merges", `--format=${format}`, `origin/main..${branch}`]).stdout;

// Moves the folder back to an up-to-date main, then deletes the merged branch here and on GitHub.
// It stops first if the branch has work that GitHub didn't merge, so nothing is lost.
const tidyUp = (branch: string, number: number, mergedHead: string) => {
  if (!isClean() || git(KNACK_DIR, ["rev-parse", "HEAD"]).stdout !== mergedHead) {
    fail(
      `PR #${number} was merged on GitHub, but ${branch} has newer work that isn't in it. Move that work to a new branch from main, then run "knack review".`,
    );
    return false;
  }
  if (!run(["fetch", "--quiet", "--prune", "origin"])) {
    fail(`PR #${number} is merged, but knack couldn't reach GitHub. Fix the git error above, then run "knack pull".`);
    return false;
  }
  if (git(KNACK_DIR, ["merge-base", "--is-ancestor", "main", "origin/main"]).status !== 0) {
    fail(`PR #${number} is merged, but local main in .knack/ has commits that aren't on GitHub. Sort out main first, then run "knack pull".`);
    return false;
  }
  if (!run(["switch", "--quiet", "main"]) || !run(["merge", "--quiet", "--ff-only", "origin/main"])) {
    fail(`PR #${number} is merged, but knack couldn't move .knack/ back to main. Fix the git error above, then run "knack pull".`);
    return false;
  }

  // -D, because the squashed commit on main doesn't contain the branch's own commits.
  run(["branch", "--quiet", "-D", branch]);
  if (git(KNACK_DIR, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]).status === 0) {
    if (!run(["push", "--quiet", "origin", "--delete", branch])) {
      console.warn(`Couldn't delete ${branch} on GitHub. You can delete it there.`);
    }
  }
  return true;
};

const plural = (count: number, word: string) => `${count} ${count === 1 ? word : `${word}s`}`;

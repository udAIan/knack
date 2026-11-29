# knack

Keep your agent skills in a GitHub repo, and use them in any folder with Claude Code and Codex.

## How it works

- A skillset is a GitHub repo of [Agent Skills](https://agentskills.io), one per folder under `skills/<name>/`. You can have as many skillsets as you like, for example one for coding and one for writing.
- In a folder where you work, `knack setup` clones a skillset into `.knack/`. `knack install` links the skills you pick into `.claude/skills/` (Claude Code) and `.agents/skills/` (Codex). Nothing outside the folder changes.
- When a skill gets in your way, you change it right there and try it. `knack review` opens a pull request on GitHub, `knack finish` merges it, and your other folders get it with `knack pull`.
- At the start of each session, a hook checks GitHub and tells the agent which newer skills are available, and whether a newer knack is. Nothing updates without you saying so.

Agents run knack most of the time. The bundled `knack` skill teaches them how.

## Requirements

- Mac or Linux
- git, with an SSH key added to GitHub (git only uses SSH)
- The [GitHub CLI](https://cli.github.com) (`gh`), for pull requests
- Node 22.18 or newer

## Install

```
git clone git@github.com:udAIan/knack.git ~/.local/share/knack
sh ~/.local/share/knack/install.sh
```

This links `knack` (and the short alias `knk`) into `~/.local/bin`, and the bundled skill into `~/.claude/skills/` and `~/.agents/skills/`. If `~/.local/bin` isn't on your PATH, the installer tells you the line to add.

The session-start note tells you when a newer knack is available. To update, run `knack update`, then start a new session to use the updated skill.

## Log in to GitHub

git reaches your skills over SSH, and `gh` is used only for pull requests. Log in to `gh` once per machine:

```
gh auth login --hostname github.com --git-protocol ssh --skip-ssh-key --web
```

Choosing SSH keeps git on your SSH key, so git never saves a GitHub token of its own. To log out fully, run `gh auth logout`, then revoke GitHub CLI in [your GitHub settings](https://github.com/settings/applications), because logging out doesn't cancel the token on GitHub.

## Set up a folder

1. Create a private repo for your skillset on GitHub. It can be empty.
2. In your folder, run:

   ```
   knack setup git@github.com:<you>/<skillset>.git
   ```

3. In Codex, approve knack's session-start hook once with `/hooks`.

If the folder is a git repo, knack hides its own files from it in `.git/info/exclude`, so your project doesn't change.

## Commands

| Command | What it does |
| --- | --- |
| `knack setup <repo>` | Brings a skillset into this folder |
| `knack list` | Shows the skills and which ones are installed here |
| `knack install <names>` | Links skills into this folder |
| `knack remove <names>` | Removes those links |
| `knack pull` | Gets newer skills from GitHub, and moves back to `main` once your pull request is merged |
| `knack review` | Pushes your change branch and opens a pull request |
| `knack finish` | Squash-merges your pull request into `main` |
| `knack drop` | Closes your pull request and deletes the branch. The closed pull request can restore it. |
| `knack check` | Checks for updates (run by the session-start hook) |
| `knack update` | Updates knack and its bundled skill |

## License

[MIT](LICENSE)

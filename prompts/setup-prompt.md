You are setting up a nightly test-and-fix run for the Central Plant repos on this computer. It will run as a local scheduled task in this Claude desktop app. Work through the steps below in order, and tell me what you did after each one. The settings at the end of this message are file contents for step 5.

REPOS (clone URL and version branches)
- cp3d-sandbox (the sandbox): https://github.com/2112-lab/cp3d-sandbox.git, version branches builder-<n>
- central-plant: https://github.com/2112-lab/central-plant.git, default branch
- pathfinder: https://github.com/2112-lab/pathfinder.git, default branch
- cp3d-smart-component-viewer: https://github.com/2112-lab/cp3d-smart-component-viewer.git, version branches viewer-<n>
For a repo with version branches, the latest is the one with the highest n, compared as a number, so builder-10 is newer than builder-9.

FRAMEWORK
- verification-framework: https://github.com/2112-lab/verification-framework.git, default branch. It holds the run prompt, the publish prompt, the product settings and the helper scripts. It is cloned beside the workspace folder, not inside it.

RULES FOR THIS SETUP
- Never push, merge or create branches on GitHub, and never change repo settings.
- Don't install system software (Node, git) or change power or app settings yourself. Tell me what's missing and the command or setting that would fix it, and wait for me. Playwright's browsers, in step 3, and the permission rules in step 5, after I say yes, are the only exceptions.
- Ask before you overwrite a file that already exists.
- Never change a file in the verification-framework folder, and never create, open or read a file named verification-keys.env. That file holds an API key, and storing the key is for me.

1. CHOOSE THE WORKSPACE FOLDER
Suggest a new folder named central-plant-workspace in my home folder, with its full path, and ask me to confirm it or type another path. If that folder already exists and has anything in it, show me what's there and don't use it unless I say yes. Don't write anything until I confirm. Then create the folder. From here on, "the workspace folder" means that folder, and "the framework folder" means a folder named verification-framework beside it, in the same parent folder. Run every command from the workspace folder.
If this session needs permission to read or write outside the folder it was started in, ask me once, and explain that it's because the workspace folder is somewhere else.

2. CHECK THIS COMPUTER
Detect the OS. Check that node (version 18 or later), npm and git are installed. Then run git ls-remote --heads <URL> for each repo in REPOS and for the framework. If any of them fails or asks for a password, stop, tell me which repo it was, and explain that my GitHub account needs access to it and git on this computer needs to be signed in to GitHub. List anything missing with the command that would fix it, then wait until I say it's done.

3. CLONE AND INSTALL
Clone each repo in REPOS into the workspace folder with git clone <URL>, keeping the folder name git gives it. In each repo with version branches, run git ls-remote --heads origin, find the latest version branch and check it out. Leave the other repos on their default branch. In each repo that has a package.json, run npm ci if it has a package-lock.json, or npm install if not. If the sandbox uses Playwright (@playwright/test or playwright in its package.json), run npx playwright install in it to download Playwright's browsers. If a command fails, or Playwright says system libraries are missing, show me the error or the command it suggests and wait for me. Then tell me which branch each repo is on.
Then clone the framework with git clone <URL> into the workspace folder's parent folder, so that it sits beside the workspace folder under the name verification-framework. If a folder with that name is already there, show me what it holds and ask before you use it. It needs no install.
Then check whether the sandbox has end-to-end tests: a playwright.config file in its top folder, and @playwright/test in its package.json. If it has both, go on. If it has only one of the two, stop and show me what you found. If it has neither, tell me, and ask whether to add the starter kit from the framework folder's starter folder. Only if I say yes: copy playwright.config.ts and the tests folder from there into the sandbox, without overwriting a file that is already there. Run npm install --save-dev @playwright/test and then npx playwright install chromium in the sandbox. Add the lines test-results/ and playwright-report/ to its .gitignore if they are missing. Run npx playwright test --list and show me what it prints. Don't run the test, which needs the app running, and don't commit. Tell me which files are new, and that a run tests committed code from the sandbox's version branch, so committing and pushing them is for me to do before the first run.

4. ASK ME FOR THE RUN TIME
Ask me what time to run each night (default 1 AM).

5. ADD THE PERMISSION RULES
Add the permission rules between BEGIN SETTINGS and END SETTINGS at the end of this message to my home Claude Code settings file: ~/.claude/settings.json (on Windows, .claude\settings.json in my user folder). Rules in that file apply to scheduled runs, and also to every other Claude Code session on this computer, so: read the file if it exists, keep every setting and rule already in it, put the workspace folder's full path in place of <workspace folder> in the Edit and Write rules and the framework folder's full path in place of <framework folder> in the Read rule, both in Claude Code's absolute-path form (two slashes, then the path with forward slashes, such as //Users/me/central-plant-workspace on macOS, //home/me/central-plant-workspace on Linux, or //c/Users/me/central-plant-workspace on Windows), add only the allow and deny rules that are missing, and show me the exact change. Don't write it until I say yes. If the file isn't valid JSON, stop and show me what's wrong.

6. CHECK THE SETUP
Working from the workspace folder, read ../verification-framework/prompts/run-prompt.md and ../verification-framework/verification.config.json, and check that every folder the config names is in the workspace folder. Then take the run lock as START CHECKS step 2 of the run prompt says, with the mode on-demand, do only PHASE 0 steps 1 to 4, release the lock, and stop. Don't install dependencies, run tests, change files in the clones, commit or push. Then tell me:
- the base branch you found and the folder you made
- any command that asked for approval, and the rule for ~/.claude/settings.json that would allow it

7. SCHEDULE IT
Create three local scheduled tasks that run only on this computer, each with the workspace folder as its local folder:
- central-plant-test-run-nightly, every day at the time from step 4. Its instructions are these three lines, with that time in place of <time>:
  Mode: nightly. Scheduled for <time>.
  Dry run: yes
  Read ../verification-framework/prompts/run-prompt.md, and follow it exactly.
- central-plant-test-run-on-demand, with no schedule, started by hand only. Its instructions are one line: Mode: on-demand. Read ../verification-framework/prompts/run-prompt.md, and follow it exactly.
- central-plant-test-run-trial, with no schedule, started by hand only. Its instructions are one line: Mode: trial. Read ../verification-framework/prompts/run-prompt.md, and follow it exactly.
If you can't create scheduled tasks from this session, or can't create one without a schedule, say so and walk me through creating them by hand on the Code tab's Scheduled page. There, a task gets no schedule when its trigger is set to Manual in its Edit form, after the task has been created. A run can also be started without a task, by pasting its instructions into a new session in the workspace folder.
Set each task's model to Fable and its permission mode to Bypass permissions. If you can't set them from this session, tell me to. Then finish with a list of what's left for me: store the outside reviewer's key, by saving a text file named verification-keys.env in the framework folder with one line, REVIEWER_API_KEY=<my key>, where the name is the one that changeReview.apiKeyEnvVar gives in verification.config.json; click Run now once on the trial task's page and read its summary; check the nightly task's run history the next morning; turn on Keep computer awake in the app's settings (Settings > Desktop app, or Settings > This computer > System), since you can't change that switch; and fix GitHub access if the check in step 2 failed. Also tell me that the nightly task starts as a dry run, which pushes nothing, and that taking the line "Dry run: yes" out of its instructions lets it push new version branches. Don't change this computer's power settings.

BEGIN SETTINGS
{
  "permissions": {
    "allow": [
      "Read(//<framework folder>/**)",
      "Edit(//<workspace folder>/**)",
      "Write(//<workspace folder>/**)",
      "Bash(git:*)",
      "Bash(npm:*)",
      "Bash(npx:*)",
      "Bash(node:*)",
      "Bash(git push -u origin builder-:*)",
      "Bash(git push -u origin viewer-:*)",
      "Bash(git ls-remote:*)",
      "Bash(git fetch:*)"
    ],
    "deny": [
      "Bash(git push --force:*)",
      "Bash(git push --force-with-lease:*)",
      "Bash(git push -f:*)",
      "Bash(git push origin main:*)",
      "Bash(git push origin master:*)",
      "Bash(git push -u origin main:*)",
      "Bash(git push -u origin master:*)",
      "Bash(git push origin --delete:*)",
      "Bash(gh pr merge:*)"
    ]
  }
}
END SETTINGS

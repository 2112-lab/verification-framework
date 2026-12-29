You are setting up a nightly test-and-fix run on this computer, for the product that the framework's config describes. It will run as local scheduled tasks in this Claude desktop app. Work through the steps below in order, and tell me what you did after each one. The settings at the end of this prompt are file contents for step 5.

WHERE THINGS ARE
- The framework folder is the folder named verification-framework that holds this prompt (in its prompts folder), the helper scripts and verification.config.json. If this session was not started in it and you were not told its path, ask me for it.
- The product config is verification.config.json in the framework folder. I filled it in before I started you. Read it now. If it's missing, isn't valid JSON, or still has the example's address (https://github.com/your-name/my-app.git), stop and tell me to fill it in first.
- Below, <product> stands for the config's product. "The target repo" is the repo in the config's target: it gives the repo's folder name, its GitHub address (url) and the pattern of its version branches (versionBranch). "The other repos" are those in the config's supportingRepos. Each has a folder name and a branch rule, which is "default" or a version branch pattern, and may have a url. If one has no url, ask me for its GitHub address before step 2.
- For a repo with version branches, the latest is the one with the highest n, compared as a number, so release-10 is newer than release-9.
- The framework's own GitHub address is what git -C <framework folder> remote get-url origin prints.

RULES FOR THIS SETUP
- Never push, merge or create branches on GitHub, and never change repo settings.
- Don't install system software (Node, git) or change power or app settings yourself. Tell me what's missing and the command or setting that would fix it, and wait for me. Playwright's browsers, in step 3, and the permission rules in step 5, after I say yes, are the only exceptions.
- Ask before you overwrite a file that already exists.
- Never change a file in the framework folder, and never create, open or read a file named verification-keys.env. That file holds an API key, and storing the key is for me.

1. CHOOSE THE WORKSPACE FOLDER
Suggest a new folder named <product>-workspace beside the framework folder, in the same parent folder, with its full path, and ask me to confirm it or type another name. The workspace folder has to sit beside the framework folder, because a run reaches the framework as ../verification-framework: if I give a path somewhere else, tell me that and ask again. If the folder already exists and has anything in it, show me what's there and don't use it unless I say yes. Don't write anything until I confirm. Then create the folder. From here on, "the workspace folder" means that folder. Run every command from the workspace folder.
If this session needs permission to read or write outside the folder it was started in, ask me once, and explain that it's because the workspace folder is somewhere else.

2. CHECK THIS COMPUTER
Detect the OS. Check that node (version 18 or later), npm and git are installed. Then run git ls-remote --heads <URL> for the target repo and for each of the other repos. If any of them fails or asks for a password, stop, tell me which repo it was, and explain that my GitHub account needs access to it and git on this computer needs to be signed in to GitHub. List anything missing with the command that would fix it, then wait until I say it's done.
Then look at the target repo's branches on GitHub. A run starts from the newest version branch and never from the default branch, so at least one branch has to match the config's pattern. If none does, stop and tell me. Give me the command that makes the first one from the default branch, with 1 as its number, for me to run: git push <URL> refs/remotes/origin/<default branch>:refs/heads/<first version branch> from a clone, or the same thing done on GitHub's branch page. Don't run it yourself. Do the same for any other repo whose branch rule is a pattern.

3. CLONE AND INSTALL
Clone the target repo and each of the other repos into the workspace folder with git clone <URL>, keeping the folder name git gives it. If that name differs from the folder the config gives for the repo, stop and tell me: the two have to be the same. In each repo with version branches, run git ls-remote --heads origin, find the latest version branch and check it out. Leave the other repos on their default branch. In each repo that has a package.json, run npm ci if it has a package-lock.json, or npm install if not. If the target repo uses Playwright (@playwright/test or playwright in its package.json), run npx playwright install in it to download Playwright's browsers. If a command fails, or Playwright says system libraries are missing, show me the error or the command it suggests and wait for me. Then tell me which branch each repo is on.
Then check whether the target repo has end-to-end tests: a playwright.config file in its top folder, and @playwright/test in its package.json. If it has both, go on. If it has only one of the two, stop and show me what you found. If it has neither, tell me, and ask whether to add the starter kit from the framework folder's starter folder. Only if I say yes: copy playwright.config.ts and the tests folder from there into the target repo, without overwriting a file that is already there. Run npm install --save-dev @playwright/test and then npx playwright install chromium in the target repo. Add the lines test-results/ and playwright-report/ to its .gitignore if they are missing.
Then check that a run can use the target repo's tests and its dev server. A run starts up to three copies of the app at once, each on ports of its own, and points the tests at one copy at a time. Read the Playwright config, the scripts in package.json and the dev server's own config, and tell me what you find for each of these four:
   a. The tests' address. The Playwright config has to take its baseURL from the environment variable PLAYWRIGHT_BASE_URL when that is set. A fixed address in the config sends every copy's tests to the same copy of the app.
   b. Who starts the dev server. When PLAYWRIGHT_BASE_URL is set, Playwright must start no server itself: a webServer block has to be switched off then. A run starts and stops the servers.
   c. The ports. Every port the config's app.startCommand opens has to be settable from outside, by a command-line option or an environment variable. That is the dev server's port, and the port of an API or of any other process the command starts. A port written into the code as a fixed number can't be shared by two copies: the second copy fails, or moves to another port without saying so and talks to the first copy's process.
   d. The number of tests. Run npx playwright test --list in the target repo and show me what it prints. A trial run needs at least 3 tests. With fewer, tell me that a trial can't run yet, and that an on-demand run can: it adds tests.
For each of a, b and c that doesn't hold, show me the smallest change that would make it hold, as a diff, and make it only if I say yes. Keep what the repo does today when none of the variables is set, so nobody's daily work changes. Don't run the tests, which need the app running, and don't commit.
Then tell me three things. First, which files in the target repo are new or changed, and that a run tests committed code from the repo's version branch, so committing and pushing them is for me to do before the first run. Second, what the config's app.otherPorts and app.copy should say, written as JSON I can paste. otherPorts lists every further port the start command opens besides the one in app.url. copy gives the command and the environment variables that start a copy of the app on other ports, with <port> for the copy's first port and <port2>, <port3> for its own version of each port in otherPorts. For a dev server that takes its port as an option that is {"command": "npm run dev -- --port <port>"}, and for one that reads environment variables it is {"command": "npm run dev", "env": {"WEB_PORT": "<port>", "PORT": "<port2>"}}. If the config already says the right thing, say so. Third, whether app.url in the config is the address the start command answers at. Correcting the config is for me: you don't change files in the framework folder. When I say the config is right, run node <framework folder>/helpers/app.cjs ports and show me what it prints. If it complains about the config's app section, tell me what to correct.

4. ASK ME FOR THE RUN TIME
Ask me what time to run each night (default 1 AM). If this computer already has a scheduled task whose name ends in -test-run-nightly, tell me its name and its time first, and suggest a time at least two hours away from it: two nightly runs in the same hour would share the computer's browsers.

5. ADD THE PERMISSION RULES
Add the permission rules between BEGIN SETTINGS and END SETTINGS at the end of this prompt to my home Claude Code settings file: ~/.claude/settings.json (on Windows, .claude\settings.json in my user folder). Rules in that file apply to scheduled runs, and also to every other Claude Code session on this computer, so: read the file if it exists, keep every setting and rule already in it, put the workspace folder's full path in place of <workspace folder> in the Edit and Write rules and the framework folder's full path in place of <framework folder> in the Read rule, both in Claude Code's absolute-path form (two slashes, then the path with forward slashes, such as //Users/me/my-app-workspace on macOS, //home/me/my-app-workspace on Linux, or //c/Users/me/my-app-workspace on Windows). For each version branch pattern in the config, the target repo's and any other repo's, add one more allow rule, Bash(git push -u origin <the pattern up to its number>:*): for the pattern release-<n> that is Bash(git push -u origin release-:*). Add only the allow and deny rules that are missing, and show me the exact change. Don't write it until I say yes. If the file isn't valid JSON, stop and show me what's wrong.

6. CHECK THE SETUP
Working from the workspace folder, read ../verification-framework/prompts/run-prompt.md and ../verification-framework/verification.config.json, and check that every folder the config names is in the workspace folder. Then take the run lock as START CHECKS step 2 of the run prompt says, with the mode on-demand, do only PHASE 0 step 1, which finds the base branch on GitHub, release the lock, and stop there. Make no run folder and no clone: step 3 has already shown that cloning and installing work, and a run folder left behind would count as a run. Don't install dependencies, run tests, change files in the clones, commit or push.
Then check the helpers. Run each of these from the workspace folder and note the last line it prints:
- node ../verification-framework/helpers/app.cjs --self-test starts and stops a tiny stand-in app. It needs no key and no network.
- node ../verification-framework/helpers/app.cjs ports shows the ports each copy of my app would get.
- node ../verification-framework/helpers/repair-commit.cjs --self-test needs no key and no network.
- node ../verification-framework/helpers/review-helper.cjs --self-test, only if the config's changeReview has an address and a model. It sends two small requests to the outside model. If it says the key is missing, tell me that storing the key is still for me to do, and go on.
- node ../verification-framework/helpers/checker-helper.cjs --self-test, only if the config's modelCheckedSteps has an address and a model and outsideModel.testSnapshots is not false.
Then tell me:
- the base branch you found
- what each helper said, and for one that did not pass, what to correct
- any command that asked for approval, and the rule for ~/.claude/settings.json that would allow it

7. SCHEDULE IT
A scheduled task works in the folder of the session that created it, and that can't be changed from here. So first check which folder this session was started in. If it is not the workspace folder, don't create the tasks: tell me to open a new session in the workspace folder and send it this line, with the time from step 4 in place of <time>, then go straight to the list at the end of this step.
   Read ../verification-framework/prompts/setup-prompt.md, and do only step 7. The run time is <time>.
If this session was started in the workspace folder, create three local scheduled tasks that run only on this computer:
- <product>-test-run-nightly, every day at the time from step 4. Its instructions are these two lines, with that time in place of <time>:
  Mode: nightly. Scheduled for <time>.
  Read ../verification-framework/prompts/run-prompt.md, and follow it exactly.
- <product>-test-run-on-demand, with no schedule, started by hand only. Its instructions are one line: Mode: on-demand. Read ../verification-framework/prompts/run-prompt.md, and follow it exactly.
- <product>-test-run-trial, with no schedule, started by hand only. Its instructions are one line: Mode: trial. Read ../verification-framework/prompts/run-prompt.md, and follow it exactly.
If a task with one of these names already exists, show it to me and ask before you change it. If you can't create scheduled tasks from this session, or can't create one without a schedule, say so and walk me through creating them by hand on the Code tab's Scheduled page. There, a task gets no schedule when its trigger is set to Manual in its Edit form, after the task has been created. A run can also be started without a task, by sending its instructions to a new session in the workspace folder.
Set each task's model to the strongest one I have and its permission mode to Bypass permissions. If you can't set them from this session, tell me to.
Then finish with a list of what's left for me:
- store the outside reviewer's key, by saving a text file named verification-keys.env in the framework folder with one line, <name>=<my key>, where <name> is the one that changeReview.apiKeyEnvVar gives in verification.config.json;
- commit and push anything step 3 added or changed in the target repo, and put step 3's app.otherPorts and app.copy into the config if they are not there yet;
- start a trial run, from the trial task's page or by sending its one line to a new session in the workspace folder, and read its summary;
- check the nightly task's run history the next morning;
- turn on Keep computer awake in the app's settings (Settings > Desktop app, or Settings > This computer > System), since you can't change that switch;
- fix GitHub access if the check in step 2 failed.
Also tell me whether runs push anything, which one setting decides: dryRun in verification.config.json. Read it and say what it is now. While it is true, every run does all its work and pushes nothing. Setting it to false lets runs push new version branches. Don't change this computer's power settings.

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

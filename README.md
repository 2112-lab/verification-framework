# Verification framework

Every night, a team of AI helpers tests your web app. A test is a small script that uses the app
the way a person would and checks that it still works. Where a test finds something broken, the
helpers fix it. Then a second AI, made by a different company, checks every fix. In the morning
you have a report, and the fixes that passed are saved as a new version of your app.

- It works on its own copies. Your main code is never touched.
- Nothing is saved unless every test passes and the second AI agrees.
- It is not built for one app. You describe your app in one settings file.
- It runs every night on one product, Central Plant. It also passed three trial runs on a second,
  unrelated app.

## How it works

```mermaid
flowchart LR
    A["Starts by itself<br/><br/>Every night, at the time you choose"]
    B["Checks the tests<br/><br/>Weak or missing tests are improved"]
    C["Tests and fixes<br/><br/>Runs each test. If the app is broken, it fixes the app"]
    D["Second check<br/><br/>Another company's AI reads every change. A bad one is redone"]
    E["Report<br/><br/>You get a report. Good fixes become a new version"]
    A --> B --> C --> D --> E
    style A fill:#a4cff7,stroke:#000000,color:#000000
    style B fill:#f9c09b,stroke:#000000,color:#000000
    style C fill:#f9c09b,stroke:#000000,color:#000000
    style D fill:#d9bff9,stroke:#000000,color:#000000
    style E fill:#9bdeda,stroke:#000000,color:#000000
```

To see every stage in detail, open the [full diagram](https://canva.link/74kf0v8cprde2tu). It has
8 pages, one for each stage.

## How to add it to your app

You need three things: the Claude desktop app, your app in a GitHub repo with Playwright tests,
and a key for the second AI, which works like a password. Playwright is the tool that runs the
tests in a browser.

1. **Download the framework.** Clone this repo into the folder where you keep your projects.
2. **Describe your app.** Copy `verification.config.example.json` to `verification.config.json`,
   and fill in your app's name, its GitHub address and the command that starts it.
3. **Save the key** for the second AI in a small text file, `verification-keys.env`.
4. **Let Claude set it up.** Open Claude in this folder and send this one line:

   ```
   Read prompts/setup-prompt.md, and follow it exactly.
   ```

   It makes its own copy of your app next to this folder, and asks before it changes anything.
5. **Try it.** Start the trial run. It takes about 25 minutes, works on 3 tests and saves nothing.

After that it runs by itself every night. At first it only practises: it does all the work and
saves nothing to GitHub, until you switch that off in the settings file.

Your app may need a small change so that several copies of it can run side by side. The setup
checks this and offers to make the change. Today the framework handles web apps with Playwright
tests on GitHub, and it has only been run on Windows.

## More

The [full guide](GUIDE.md) has the details: what you need, every setting, what your repo has to
allow, what the framework does not do yet, and the license.

# Quick setup (Mac, Windows or Linux)

This is a job-search assistant built on Claude Code. Every night it scans job boards for your keywords, scores each new posting against your resume and the company, and leaves the results in a web dashboard on your own computer. For the jobs worth applying to, it writes a tailored resume, a cover letter and outreach messages.

Plan on about an hour: 15 minutes of installs, then 30–45 minutes of Claude interviewing you about your background. The interview time matters most, because everything gets scored against your answers.

Once it's set up, you'll work mostly in the dashboard (the "portal"). You only need the terminal for installing, the one-time LinkedIn login and the nightly job.

## What it costs

- **Claude subscription.** Max ($100/month) is what makes daily use comfortable. Pro works, but in practice it runs out after about 30 job evaluations every 5 hours, so keep the nightly job small (see step 7).
- **Job boards.** LinkedIn, Built In, Dice and company career sites are free. Indeed and Workday go through Apify, which bills per run. Skip those until the free sources are working.

## 1. Install the basics

| | Mac | Windows |
|---|---|---|
| **Node.js** 22.13 or newer | [nodejs.org](https://nodejs.org), LTS button | same |
| **Git** | Run `xcode-select --install` in Terminal | [git-scm.com](https://git-scm.com), keep every default (the nightly job needs its Git Bash) |
| **Claude Code** | [Install guide](https://docs.claude.com/en/docs/claude-code/setup), then run `claude` once and sign in | same |

Close and reopen your terminal afterwards (on Windows, a restart is safest) so the new commands are found.

## 2. Get the code and install it

In Terminal (Mac) or PowerShell (Windows):

```bash
git clone --branch personal/dev-snapshot --single-branch https://github.com/ageem23/career-ops.git
cd career-ops
node quick-setup.mjs
```

`quick-setup.mjs` installs everything: the packages, the browser it uses for PDFs, and the portal. The portal is installed as a service that starts by itself whenever you log in and restarts if it stops. The first time, the script waits a few minutes while the portal builds, then opens it in your browser. When it finishes, it prints what is still missing. If a step fails, it tells you the command to retry.

On a Mac, run it from a normal Terminal window on your own login (not over SSH), because the service needs your desktop session.

## 3. Open the portal

Go to **`http://127.0.0.1:3000`** and bookmark it. It only runs on your computer; nobody else can see it.

Don't also run `npm run ui`. The service is already serving the portal, and a second copy can't start on the same port. If the portal ever stops answering:

```bash
node web/scripts/web-service.mjs status    # is it running?
node web/scripts/web-service.mjs restart   # restart it
```
Then go to **Config** → **AI Engine** and check that Claude Code is selected (setup usually picks it already). If you change it, click **Save config**. The portal's buttons run Claude for you in the background, using your subscription.

## 4. Set up your profile

1. **Your resume.** On **Today**, under "Drop your CV. See who's hiring you in 60 seconds.", click **Choose file** and pick your resume (PDF, Word or Markdown), or paste its text into the box. Click **Read my CV**, check the result, then click **Save & find my matches**.
2. **Your profile.** Today then shows "Let's finish setting you up". Click **Set me up with the assistant**. Claude asks about your location, target roles, salary range and the job titles you want, then writes your profile and job-board filters.
3. **Your proof points.** Click **Ask** (the assistant) and say: *"Help me build article-digest.md, my proof points, from my CV. Ask me follow-up questions."* These are the 4–6 accomplishments you'd lead with in an interview, with numbers.
4. *Optional:* if you have a LinkedIn data export (LinkedIn → Settings → Data privacy → Get a copy of your data), put it in `documents/linkedin/`, open the folder in Claude Code and type `/career-ops intake`. This is the one setup step the portal can't do yet.

**Then read everything it wrote and fix anything wrong.** Scoring depends on it:

| File | What it holds | Where to edit |
|---|---|---|
| `cv.md` | Your resume. The only source for facts about you. | **CV** page, then **Save** |
| `config/profile.yml` | Contact details, target roles, salary, location. | Ask the assistant, or a text editor |
| `modes/_profile.md` | Your archetypes (the kinds of roles you fit) and how to pitch you. Edit this most carefully. | Ask the assistant, or a text editor |
| `article-digest.md` | Your proof points. | Ask the assistant, or a text editor |
| `portals.yml` | Which job boards to scan, and the title filters. | Ask the assistant, or a text editor |

Any text editor works for these files. VS Code is the easiest. None of them are shared: they stay on your computer and are never uploaded to GitHub.

## 5. Test it

On **Today**, paste any job posting URL into "Paste a job URL to evaluate…" and click **Evaluate**. A few minutes later the job shows up in **Pipeline** with a 1–5 score and a full report. If the score looks wrong, click **Ask** and tell Claude why. It will fix your profile so the next one comes out right.

## 6. Point it at job boards

`portals.yml` decides which postings come in. Getting it right is the most important tuning you'll do. The **Portals** page shows what's configured and has **Check portal health**. To add or change a search, ask the assistant or edit the file.

**How the title filter works:**

- **Negative** keywords always win: a title containing one is thrown out, even if it also matches a positive keyword. List everything you don't want (`intern`, `sales`, `research`…). Watch short words: `intern` also matches "Internal". Write `word:intern` to match only the whole word.
- **Positive** keywords let a title straight in. Keep it to 3–5 titles you'd definitely apply for.
- A title that matches **neither** list is compared against your archetypes, and kept if it's close enough.
- `seniority_boost` raises the score of senior titles; it never filters anything out.

**Start small.** One or two searches that return jobs you'd really want are better than ten noisy ones. Run a search on the job board's own site first, and when the results look right, click **Ask** and say: *"Add a LinkedIn search for 'Engineering Manager' near Chicago to portals.yml."* It writes the entry for you.

LinkedIn needs a one-time login. Run this in the terminal, in the `career-ops` folder, then sign in in the window that opens:

```bash
node scan.mjs --login linkedin
```

Example entries:

```yaml
  - name: "LinkedIn — Engineering Manager"
    provider: linkedin
    enabled: true
    search: "Engineering Manager"
    date_posted: "2"            # "24" = last day, "2" = last 2 days, "Week", "Month"
    location: "Chicago, Illinois, United States"
    distance: 50
    work_mode: ["Remote", "On-site", "Hybrid"]
    max_results: 25

  - name: "Built In — Engineering Manager"
    provider: builtin
    builtin:
      queries: ["engineering manager"]
      host: www.builtinchicago.org   # optional: a city site; default is builtin.com
    enabled: true
```

Indeed and Workday boards go through Apify. Each needs an `APIFY_TOKEN` in `.env` and costs money per run, so add them last. Ask the assistant to set them up when you're ready.

## 7. Set up the nightly job (recommended)

This is what turns the tool from something you run into something that works for you. Each night it:

1. scans your job boards
2. scores up to 20 new postings
3. writes a morning summary that appears on **Today** as "Last night's batch"

You wake up to scored jobs.

It has to start **between midnight and 3 AM**. The morning summary only counts work done overnight, so a run at 10 PM would show up as the wrong night.

**First, try it once by hand with a small cap** (in the `career-ops` folder):

```bash
# Mac
bash nightly-careerops.sh --late --cap=3
```

```powershell
# Windows (PowerShell)
& "C:\Program Files\Git\bin\bash.exe" nightly-careerops.sh --late --cap=3
```

If it finishes and the jobs appear in **Pipeline**, schedule it.

**Mac.** In Terminal, in the `career-ops` folder:

```bash
(crontab -l 2>/dev/null; echo "0 2 * * * /bin/bash \"$PWD/nightly-careerops.sh\" --late --cap=20") | crontab -
sudo pmset repeat wakeorpoweron MTWRFSU 01:55:00   # wakes the Mac for it
```

**Windows.** In PowerShell, in the `career-ops` folder:

```powershell
$script = ($PWD.Path -replace '\\','/') + '/nightly-careerops.sh'
$action = New-ScheduledTaskAction -Execute 'C:\Program Files\Git\bin\bash.exe' -Argument "`"$script`" --late --cap=20" -WorkingDirectory $PWD.Path
$trigger = New-ScheduledTaskTrigger -Daily -At 2am
$settings = New-ScheduledTaskSettingsSet -WakeToRun -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 6)
Register-ScheduledTask -TaskName 'career-ops-nightly' -Action $action -Trigger $trigger -Settings $settings
```

**Things to know:**

- **The computer has to be on, or asleep and able to wake.** Leave it plugged in. A laptop that's shut down, or that doesn't wake from sleep reliably, will miss runs. On Windows the task catches up the next time the computer is on.
- **`--cap=20` is the number of jobs scored per night.** On a Pro plan, use `--cap=10`. On Max, you can raise it.
- **A log of each run is saved in `tmp/`** (for example `tmp/nightly-2026-12-10-late.log`). If "Last night's batch" looks wrong, click **Investigate in Claude Code** on that card.
- **To turn it off:** on Mac, `crontab -e` and delete the line. On Windows, `Unregister-ScheduledTask career-ops-nightly`.

## 8. Daily routine in the portal

- **Today.** Check "Last night's batch" (look at "Worth a look (4.0+)" first), "Awaiting your decision" and "Follow-ups due".
- **Pipeline.** Every scored job, with its report. The **Inbox** tab holds postings that came in but haven't been scored yet. Click **Save** on the ones you like (or select several and click **Save to shortlist**), then click **Score N now**.
- **Scan on demand.** Go to **Scheduled scans** → **New scheduled scan**, set "Where to check" to **Saved companies** (your `portals.yml`) and click **Save Scheduled Scan**. Then click **Run now** whenever you want a fresh scan. The nightly job already covers the schedule, so you can skip the background-task install that page mentions.
- **Explore.** Click **Discover (free)** to search a wide set of company career sites beyond your own list. Click **Evaluate** on anything interesting.

## 9. Applying to a job you like (example: Vanta)

Open the job from **Pipeline**. Everything happens on its page:

1. **Deep research.** In the Deep Research panel, click **Research in Claude**. It copies a research prompt and opens Claude. Paste the prompt in, let it run, paste the answer back into the box, and click **Save and review**.
2. **Tailored resume.** Click **Generate tailored CV (PDF)**, then **Review and customize** to see and edit it.
   **Check it line by line. It can make things up.** When something is wrong, fix it there or tell the assistant. When it's right, click **Mark PDF ready**.
   To change the resume's look, give the assistant a screenshot of a design you like (an image, not a PDF).
3. **Cover letter.** Click **Draft cover letter** if the application wants one.
4. **Apply.** **Apply** and **Apply checklist** help you prepare the application. Nothing is ever submitted for you: you always click Submit yourself. Then set the status dropdown to **Applied**.
5. **Outreach.** Once the job is marked Applied, an Outreach panel appears. Click **Find contacts in Claude**, paste Claude's reply back and click **Add tasks**. Your follow-ups then show up under **Tasks** and **Follow-ups**.
6. **Who you know.** On **Network**, import your LinkedIn connections (Connections.csv from the LinkedIn data export) to see who you know at each company. A warm intro beats a cold message.

## Updating

```bash
git pull
node quick-setup.mjs
```

This also reinstalls the portal service, which rebuilds it with the new code (a few minutes; the portal is unavailable meanwhile). Your resume, profile, reports and tracker are never touched by an update.

## When something breaks

- Each job's page has a **Claude Code** menu (for example "Ask about this application"), and the "Last night's batch" card has "Fix in Claude Code" / "Investigate in Claude Code". They open Claude Code with the question already typed in. Nothing runs until you press Enter.
- In the terminal, `node doctor.mjs` checks the whole setup and says what to fix.
- Or open the folder in Claude Code, describe the problem in plain words and let it read the error. It can usually fix it.

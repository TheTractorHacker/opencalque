# Home Assistant, EnergyPlus and AI (desktop app)

The desktop app (Windows installer or portable, Linux AppImage) can do some things the browser editor cannot:

- read history from Home Assistant and keep it for use offline,
- run EnergyPlus on a model made from your rooms,
- let an AI agent on your computer work on the open drawing.

**How far this was tried.** Everything on this page was tried on Linux only, from a developer build of the app. The installers and the AppImage themselves, and Windows, were not tried. Home Assistant was a **fake server** written for this guide, and EnergyPlus was a **stand-in program** that computes nothing. All the readings and results in the pictures are invented. In the pictures, the folder of the stand-in program and the path of the app in the agent commands are shortened or replaced.

The first two tools are in the HomeOS planner window. Open it from the **HomeOS** menu with **HomeOS planner**.

![The HomeOS menu open, showing HomeOS planner and Add the HomeOS planning layers](images/desktop/homeos-menu.png)

(Picture from 3.0.0. Version 3.1.0 also has **Flow simulation** there, which can use these readings: see
[chapter 6](06-airflow-and-thermal.md#home-assistant-and-history).)

## Home Assistant

The app only reads from Home Assistant. It changes nothing there.

### Make an access token

Use a separate user with as few rights as possible, not your own administrator account. These steps happen in Home Assistant itself. They were **not tried** for this guide, and the names may differ in your version.

1. In Home Assistant, go to **Settings > People > Users** and add a user. Leave **Administrator** off.
2. Sign out, then sign in as the new user.
3. Click the user's name at the bottom of the sidebar, and open the **Security** tab.
4. Under **Long-lived access tokens**, choose **Create token** and give it a name.
5. Copy the token at once. Home Assistant shows it only once.

As far as we know, a token from an ordinary user is not a read-only token: whoever holds it can still control devices. This was not checked against a real Home Assistant. Keep it private, and delete it in Home Assistant when you no longer need it.

### Connect and test

1. In the HomeOS planner, open the **History** tab and find **Home Assistant**.

   ![The History tab with the empty Home Assistant section: Address, Access token and four buttons](images/desktop/ha-empty.png)

2. Type the **Address**, for example `http://homeassistant.local:8123`.
3. Paste the token into **Access token**.
4. Press **Save**. For an address that is not on this computer, the app asks "Send the Home Assistant token to (address)?" before it saves. Choose **Allow** only if you typed that address yourself. If you choose **Do not allow**, you see "Not saved: the connection was not allowed."
5. Press **Test the connection**. Success reads "Connected: Home Assistant (version)."

   ![The message Connected: Home Assistant 0.0-fake under the buttons](images/desktop/ha-connected.png)

If it fails:

| Message | What to do |
| --- | --- |
| Home Assistant refused the token. | Make a new token, paste it, press **Save** and test again. |
| Home Assistant could not be reached. | Check the address, and that Home Assistant is running and on your network. |
| Check the address, the token and what is chosen. | Read the line under it. For example, the app will not send a token over plain `http` to a public web address: use `https`. The line also says "or allow insecure http explicitly", but the app has no setting for that. |

![The message Home Assistant refused the token, with advice to make a new one](images/desktop/ha-refused.png)

### Pick entities and dates, then sync

1. Press **List the entities**. Each entity is listed with its name, its state now and its unit.
2. To shorten a long list, type in **Find an entity**.
3. Tick the entities you want. The count below reads, for example, "2 entities chosen".
4. Set **First day** and **Last day**. By default they cover the last 10 days. Home Assistant keeps raw history for 10 days unless its recorder is set otherwise, so older days may come back empty.

   ![Three invented sensors with two ticked, the two day fields and the Sync now button](images/desktop/ha-entities.png)

5. Press **Sync now**. When it finishes, the app says how many new readings there are. A **Cancel** button is shown while it runs. If you cancel, you see "Cancelled. Nothing was added."

   ![The message 918 new readings below Sync now](images/desktop/ha-synced.png)

Syncing the same days again adds only what is new ("0 new readings" if nothing is).

### Put the readings on your plan

The readings become a dataset named after the server, shown under **Readings** with a chart, a summary and, for power or energy sensors, an **Energy** total.

1. Choose an **Entity**.
2. Under **Place on the plan**, choose a room or an object.

Times on the chart are shown in UTC, not in your local time.

![Readings of an invented power sensor placed in the room Office, with a chart and summary table](images/desktop/ha-readings.png)

### Use it without a connection

What you synced is kept by the app and stays there when Home Assistant is off or out of reach. After closing and reopening the app, the chart and **Last sync** are still shown. Datasets are not saved inside your drawing: use **Export CSV…** or **Export JSON…** at the top of the tab to keep a copy.

![The app reopened with the fake server stopped: Last sync and the chart are still there](images/desktop/ha-offline.png)

If the app asked you to type the token again after reopening (see below), **Sync now** is not shown until you paste it and press **Save**. Pressing **Sync now** with the server stopped shows this, and keeps what you already have:

![The message Home Assistant could not be reached, with the old chart below](images/desktop/ha-offline-error.png)

### Where the token is kept

- The app does not show the token again after you save it. The field reads "Saved. Type a new one to replace it."
- The app is designed to store the token encrypted by your operating system. This was **not tried**, including on Windows.
- Where the system cannot encrypt (for example Linux without a keyring), the app says so and does not write the token to disk. This is what happened in our test: after reopening the app, you must paste the token and press **Save** again. The address is remembered.
- **Forget** removes the address and the token. Datasets already synced stay.

## Run EnergyPlus

EnergyPlus is a separate, free building energy program. It does not come with HomeOS Planner: install it yourself. The app makes models for version 25.1. A real EnergyPlus was **not run** for this guide.

You need a drawing with at least one room: a closed set of walls with a room name in it.

### Make the model

1. Open the HomeOS planner and the **Simulation** tab.
2. Under **Weather**, choose **A weather file** or **A design day you type**.
3. With a weather file, set **First day: month**, **First day: day**, **Last day: month** and **Last day: day** (at first 1 January to 31 January). **Latitude** and **Longitude** can stay empty.
4. With a design day, fill in **Highest air temperature °C**, **Daily temperature swing, K** and **Wet-bulb temperature °C**, and check the other fields, which are already filled in. Also type **Latitude** and **Longitude**: the fields say "optional", but a design day is refused without them when the drawing has no location of its own. If something is missing, you see "The drawing cannot be modelled yet:" with a list. That list is in technical English.

   ![A winter design day filled in, with the Make the model button](images/desktop/ep-design-day.png)

5. Press **Make the model**. A table lists one zone for each room. Open **Assumptions and what is left out** to see what the model guesses.

   ![The zone table with the room Office, above the Run EnergyPlus section](images/desktop/ep-model.png)

### Choose the program and run

1. Under **Run EnergyPlus**, press **Choose EnergyPlus…** and pick the EnergyPlus program in the file window (`energyplus.exe` on Windows, `energyplus` on Linux). A program that does not answer as EnergyPlus is refused.

   ![A notice saying that another program did not answer as EnergyPlus](images/desktop/ep-wrong-program.png)

2. With a weather file, also press **Choose a weather file…** and pick an `.epw` file for your area.
3. Press **Run EnergyPlus**. While it runs you see the time taken, the program's latest line and a **Cancel** button.

   ![A run in progress with a progress bar and a Cancel button](images/desktop/ep-running.png)

4. When it ends you see "EnergyPlus completed.", the number of warnings and errors, and **Error file (eplusout.err)**.

   ![A completed run with a weather file, followed by the results table](images/desktop/ep-weather.png)

5. Read **EnergyPlus results**: lowest and highest temperature, and heating and cooling delivered, for each room. These are estimates from an uncalibrated model, not readings. Heat delivered is not the energy you pay for.

   ![The results table for the room Office, with invented figures from the stand-in program](images/desktop/ep-results.png)

The line with the counts reads "1 warnings" even when there is only one.

If the run fails, you see "EnergyPlus did not complete. No results are read from this run." with the error text. **Save the error file…** keeps it. If you change the drawing after making the model, you see "The drawing changed since this model was made. Make it again." and **Run EnergyPlus** is greyed out until you do.

![A failed run showing the stand-in program's invented error messages](images/desktop/ep-failed.png)

The chosen program and weather file are remembered when you reopen the app. The model is not: press **Make the model** again.

## AI assistant and agents

No AI service was used for this guide, so **the built-in assistant was never asked to draw anything**. What follows shows only what could be tried without an account or a key.

### The assistant

1. Find the **Assistant** panel at the lower right. It is shown when you first open the app; if you do not see it, press `Ctrl+J` (the same key hides it again). Until you set up a service it reads "No AI provider set up".

   ![The Assistant panel saying No AI provider set up, with a link to Preferences](images/desktop/assistant-not-set-up.png)

2. Click **Set it up in Preferences**.
3. Under **Services**, **Claude, with an API key** is already switched on. Use it, or switch on one of: **Claude, through the Claude Code CLI on this computer**; **Local model, through Ollama**; or **Other (OpenAI-compatible)**. Then fill in what it asks for. **Test connection** sends one short message, which may cost money with a paid service.

   ![Preferences, AI page, with the four services and the API key field](images/desktop/ai-services.png)

Before you use it:

- When you use the assistant, your drawing is sent to the service you chose.
- **Apply its changes** is set to **Full access** at first: changes are applied without asking. Undo takes them back.
- On a system that cannot encrypt, the app says the API key is stored on this computer **unencrypted**. Read the line under the key field.

### Let an agent work on the open drawing

An agent is a program such as Claude Code or Codex that can use the app through MCP. This is off until you turn it on.

1. Click the **Preferences** menu, then **Preferences** (or press `Ctrl+,`). Click **AI** and scroll to **Agents**.
2. Switch on **Let agents on this computer work on the open drawing**.
3. Copy the line for your agent with **Copy** and run it once in a terminal. The path in the picture is replaced by a placeholder; yours shows where the app really is.

   ![The Agents setting switched on, with a command line for Claude Code and one for Codex](images/desktop/ai-agents-on.png)

4. Keep the app open and ask your agent to work on the drawing. Press `Ctrl+Z` to undo a change.

We tried this with a small test script in place of an agent. It connected, added one text to the drawing, and `Ctrl+Z` removed it. Claude Code and Codex themselves were not tried.

![The text Added by an agent on the plan and in the Structure panel](images/desktop/ai-agent-edit.png)

Any program you run on your computer can reach the drawing while this is on. Switch it off when you are not using it.

## Limits

- Only tried on Linux, with a developer build. Windows and the released installers and AppImage were not tried for these features.
- Home Assistant was only a fake server. How the history of a real one comes through, including its units, is not verified. Check a few readings against Home Assistant.
- EnergyPlus was a stand-in program. The model and its results have not been compared with a real building.
- Temperatures are shown in Celsius only, and some warnings are in English only.
- Times on the history chart are shown in UTC.
- Encrypted storage of the Home Assistant token was not tried.
- The assistant was not tried with any AI service.
- The link **Other agents, and working on files** in Preferences points to a section that the project's README does not have.
- The agent connection was tried with the unpacked Linux build, which needed the extra option `--no-sandbox` on the test machine. If your agent cannot start the app on Linux, this may be why.

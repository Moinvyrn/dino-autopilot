# 🦖 Dino Autopilot

[![test](https://github.com/Moinvyrn/dino-autopilot/actions/workflows/test.yml/badge.svg)](https://github.com/Moinvyrn/dino-autopilot/actions/workflows/test.yml)

Lets Chrome's offline dino game play itself, all the way to **999,999**, the highest score the game can show.

Start it and watch. The dino jumps and ducks on its own, the terminal shows how it's going, and at 999,999 the game stops on the final score and saves it as the high score. There's nothing to set up: by default it plays in a Chrome window of its own. It can also play in one of your Chrome profiles.

![The dino playing on autopilot](docs/demo.gif)

## Quick start

You need [Google Chrome](https://www.google.com/chrome/). Download Dino Autopilot for your computer:

| Computer | Download |
| --- | --- |
| Windows | [dino-autopilot-windows-x64.exe](https://github.com/Moinvyrn/dino-autopilot/releases/latest/download/dino-autopilot-windows-x64.exe) |
| Mac with Apple silicon (M1 or newer) | [dino-autopilot-macos-arm64.zip](https://github.com/Moinvyrn/dino-autopilot/releases/latest/download/dino-autopilot-macos-arm64.zip) |
| Mac with an Intel processor | [dino-autopilot-macos-x64.zip](https://github.com/Moinvyrn/dino-autopilot/releases/latest/download/dino-autopilot-macos-x64.zip) |
| Linux | [dino-autopilot-linux-x64.tar.gz](https://github.com/Moinvyrn/dino-autopilot/releases/latest/download/dino-autopilot-linux-x64.tar.gz) |

Open it, and it asks where to play. Press Enter for the separate window, which needs no setup:

```
  Where should the dino play?

❯ 1  Separate window  no setup needed · uses its own Chrome profile
  2  Personal         last used
  3  Work

   ↑/↓ to move · Enter to choose · Ctrl+C to quit
```

Then sit back. A full game takes a while, about **14 hours**. To see it work in two minutes, start it from a terminal with `--target 2000`.

It needs no internet, so you can download it now and keep it for when you're offline.

### The first time you open it

The app isn't signed with a paid developer certificate, so your computer may warn you once:

- **Windows:** if it says "Windows protected your PC", click **More info**, then **Run anyway**.
- **macOS:** unzip it and double-click `dino-autopilot`. If macOS won't open it, go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.
- **Linux:** extract it and run `./dino-autopilot` in a terminal.

### With Node.js instead

If you have [Node.js](https://nodejs.org/) 22 or newer and [Git](https://git-scm.com/), you can install it with npm:

```sh
npm install -g github:Moinvyrn/dino-autopilot
```

Then run `dino-autopilot`, with or without internet. No Git? Download this repository (**Code → Download ZIP**), unzip it, and run `node bin/dino-autopilot.js` in that folder.

## Where it plays

### In a separate window

No setup, and it's the first choice in the menu. Chrome opens a window with its own clean profile: not signed in, no extensions, nothing shared with your own profiles. It lives in the app's data folder (see [Files](#files)), and so does its high score.

### In one of your Chrome profiles

The game opens in a new window of that profile, and the final score becomes that profile's dino high score. It's the same one you see when you play at `chrome://dino` yourself.

This needs Chrome 144 or newer and one setting, which the tool walks you through the first time:

1. Open a new tab and go to `chrome://inspect/#remote-debugging`.
2. Tick **Allow remote debugging for this browser instance**.
3. When the tool connects, Chrome may ask **Allow remote debugging?** Click **Allow**.

While that setting is on, other programs on your computer can connect to Chrome and control it. If you don't need it after the game, untick it.

## While it plays

```
  Score      48,212 of 999,999   ░░░░░░░░░░░░░░░░░░░░ 4.8%
  Speed     13.0 (top speed)    Cleared   2,941 obstacles
  Running   42m 37s             Finish    in ~13h 34m, 09:41 tomorrow
  Closest   21 px               Crashes   none

  ● Playing
```

- **Keep the game window visible.** Chrome stops the game while its window is minimized or its tab is in the background, and this can also happen when another window covers it completely. The dino waits and goes on when you bring the window back, and the terminal tells you while it's waiting.
- **Your keyboard and mouse don't reach the game** while the autopilot plays. A stray click can't make the dino crash.
- **Your computer stays awake** until the game is done or you stop it. That's needed for a 14-hour run.
- **If the dino ever crashes**, the autopilot starts a new game after a few seconds and keeps going. The terminal and the log tell you about it.
- **The game makes sounds**: a jump sound, and a beep every 100 points. To silence it, right-click the tab and choose **Mute site**.
- **Ctrl+C** stops the autopilot. The game stays where it is, and it's yours to play.

At the end, the game stops on the final score and the tool saves a screenshot of it in the folder you ran it from.

## Options

```
dino-autopilot                   pick where to play, then watch the dino play
dino-autopilot --profile NAME    play in this profile (its name, or its folder like "Profile 2")
dino-autopilot --separate        play in a separate Chrome window (no setup needed)

-t, --target SCORE        stop at this score instead (1 to 999,999)
-l, --list                list your Chrome profiles
    --chrome PATH         the Chrome program to use
    --user-data-dir DIR   Chrome's user data folder, if it isn't in the usual place
-h, --help                show this help
-v, --version             show the version
```

Examples:

```sh
dino-autopilot --separate --target 5000   # a five-minute demo, no setup
dino-autopilot --profile Work             # straight to the Work profile
dino-autopilot --list                     # which profiles are there?
```

## How long it takes

At top speed the score goes up by about 19.5 points a second, so 999,999 takes about 14 hours and 15 minutes. On a screen that runs at 30 Hz, for example a laptop on battery saver, it takes about 19 hours. The game moves in steps of at most 25 milliseconds, and at 30 Hz frames come every 33 ms, so the game runs at three quarters of its usual speed.

## Why 999,999?

The score counter starts with five digits, grows to six once you pass 99,999, and wraps back to 000000 after 999,999. So 999,999 is the highest score the game can show, and the autopilot stops there instead of letting it wrap.

## How it works

The tool talks to Chrome over the DevTools protocol, the one Chrome's own developer tools use. It opens a new window at a page of its own, finds that window by a one-time address, turns it into `chrome://dino`, and adds a small script to that one page. It never reads or changes any of your other tabs, and it doesn't touch the network.

The script doesn't change the game's rules, physics, or scoring. On every frame it reads where the dino and the obstacles are and presses the keys you would: jump, duck, or drop out of a jump early. To choose, it plays out the next moments with the game's own physics and collision boxes, and picks the moves that keep the most room around every obstacle.

A few details matter when the game runs for 14 hours on real computers:

- **Any refresh rate.** Frames come about 7 ms apart on a 144 Hz screen and 17 ms apart on a 60 Hz one, and the game's rounding behaves differently at each. The script plans with the actual frame times it sees. It's tested at 60, 120, 144 and 240 Hz.
- **Hiccups.** If Chrome stalls for a moment, the game would normally jump ahead by the whole stall in one step, sometimes straight into a cactus. The script keeps each step to at most 25 ms, so the game stays playable through the hiccup.
- **A quirk of fast screens.** If a quick drop out of a jump ends exactly at ground level, the game leaves the dino ducking but still in its jump, where it can't jump again. On 120 Hz and faster screens that can last half a second. The script lets go of the drop just before landing so it never happens.

## Questions

**It keeps saying "Waiting for remote debugging to be turned on…"**
Tick the box at `chrome://inspect/#remote-debugging` in the Chrome you're playing in. If you have more than one Chrome (for example Stable and Beta), point the tool at the right one with `--chrome` and `--user-data-dir`. Or use `--separate`, which needs no setup.

**"No answer from Chrome within 3 minutes."**
Chrome's Allow prompt may be hidden behind another window. Run the tool again and look for it in Chrome.

**After I reload the tab, HI shows 99999.**
The counter starts with five digits again after a reload, so it shows the last five digits of the saved score. The high score is still 999,999.

**Does it work on Windows and macOS?**
Yes. Before each release, the downloads are built on Windows, macOS and Linux, and each one plays a short game in a real Chrome window. Long runs have mostly been tried on Linux so far, so if something doesn't work, please open an issue.

**Has it really played a whole game?**
Yes, in the lab test: the real game in Chrome with a simulated clock, all the way to 999,999 at 60 Hz and at 144 Hz, without a single crash. At 60 Hz that's 14 hours and 15 minutes of game time and 63,705 obstacles, and the dino never came closer than 18 pixels to one.

**Is it safe to use my own profile?**
The script runs only in the dino tab the tool opened. The tool doesn't read your other tabs, history, passwords, or cookies. If you'd rather not turn on remote debugging at all, use `--separate`.

**How do I know a download really comes from this project?**
GitHub Actions builds every download from the code in this repository, plays a short game with it, and publishes it, with a signed record of each build. If you have the [GitHub CLI](https://cli.github.com/), you can check a file against that record:

```sh
gh attestation verify dino-autopilot-windows-x64.exe --repo Moinvyrn/dino-autopilot
```

## Files

The tool keeps its files in one folder:

| System | Folder |
| --- | --- |
| Linux | `~/.local/share/dino-autopilot` |
| macOS | `~/Library/Application Support/dino-autopilot` |
| Windows | `%LOCALAPPDATA%\dino-autopilot` |

- `logs/`: one log per run, with what happened and the details of any crash. Attach it if you report a problem.
- `chrome-profile/`: the separate window's Chrome profile.
- `app/`: the download version's program files. It unpacks them here each time it starts.

You can delete the folder at any time. Set `DINO_AUTOPILOT_HOME` to use another one.

## Development

```sh
npm test            # unit tests
npm run test:lab    # plays real games in a hidden Chrome, much faster than real time
```

The lab test runs the real game in a headless Chrome with a simulated clock, as fast as the computer allows: about 50 times faster than real time at 60 Hz. It uses realistic frame timing: refresh rate, jitter, and the odd dropped frame. A seed makes every run repeatable, and the test fails if the dino crashes even once. By default it plays to 5,000 at 60 Hz and 144 Hz. A whole game to 999,999 took 12 minutes at 60 Hz and 72 minutes at 144 Hz on a computer with four cores:

```sh
node test/lab/run.js --target 999999 --hz 60,144 --minutes 120 --traces crashes.jsonl
```

| Folder | What's in it |
| --- | --- |
| `bin/` | the command |
| `src/cli.js` | the terminal side: picking a profile, opening the game, the live status |
| `src/chrome.js` | finding Chrome and its profiles on each system |
| `src/cdp.js` | a small DevTools protocol client |
| `src/page/autopilot.js` | the script that plays the game |
| `test/lab/` | the lab test |
| `scripts/` | building the download version |

### Releases

`node scripts/build-standalone.mjs` builds the download for your own system into `dist/`. It needs Node.js 26.

To publish a release, push a tag whose message is the release notes, for example `git tag -a v1.2.0 -m "What's new"` and `git push origin v1.2.0`. GitHub Actions then builds the downloads for every system, plays a short game with each, signs a record of each build, and publishes the release.

## Not affiliated with Google

This is an independent project. Chrome and its dino game belong to Google. This project doesn't include or modify the game. It plays the copy that's built into your Chrome.

## License

[MIT](LICENSE)

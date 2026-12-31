<h1 align="center">FocusTube</h1>

<p align="center">A Chrome extension that checks each YouTube video against what you chose to watch, using AI that runs on your Mac.</p>

<table>
  <tr>
    <th align="center" width="50%">Blocked video</th>
    <th align="center" width="50%">Settings</th>
  </tr>
  <tr>
    <td><img src="docs/screenshot-blocked.png" alt="FocusTube's screen covering a blocked video, with a reason and an appeal option"></td>
    <td><img src="docs/screenshot-settings.png" alt="FocusTube's settings, with profiles and the types of video to allow"></td>
  </tr>
</table>

<p align="center"><img src="docs/option-b.gif" width="640" alt="Pressing Option+B asks for confirmation, then the background circles spiral together into a check mark"></p>
<p align="center"><i>Option+B blocks the video you're watching.</i></p>

## Features

### Your Rules

- 🎯 **Profiles**: start from Student, Software developer, Researcher / writer or Creator / media industry, or make your own
- 🎚️ **16 video types**: switch lectures, tutorials, podcasts, gaming, music and more on or off
- 📋 **Channel lists**: always allow or always block specific channels
- 🧑‍🏫 **Teach it**: paste a video it got wrong, and similar ones follow your correction

### On YouTube

- 🛑 **Checks before it plays**: covers the player while it decides, then plays or blocks the video
- ⌨️ **Option+B**: block the video you're watching, and others like it, without opening settings
- 📵 **No Shorts**: blocked outside your breaks
- 🙋 **Appeals**: say exactly what you need a blocked video for, and the AI checks that against the video
- ⚡ **Remembers verdicts**: videos you've already checked load instantly for 7 days

### Breaks

- ☕ **Break times**: YouTube is fully open during times you set, or during matching events on your Google, Apple or Outlook calendar

### Private by Default

- 🔒 **On-device AI**: uses Chrome's free built-in model (Gemini Nano)
- 🤖 **Claude, if you want it**: a paid option that needs your own Anthropic API key

## Requirements

- Chrome 138 or later on macOS 13 or later
- For the built-in AI: 22 GB of free disk space, and 16 GB of RAM or a GPU with 4 GB of memory

## Installation

### Chrome Web Store

Coming soon.

### Install from Source

1. Download this repository and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the folder.
4. Click the FocusTube icon to open settings.
5. Click **Download model**. It's a one-time download of a few GB.

## How It's Organized

- `background.js`: decisions, category filter, AI calls and break detection
- `offscreen.*`: hidden page that runs Chrome's built-in model
- `preferences.js`: video types, profiles and the rules sent to the AI
- `ics.js`: calendar parsing
- `content.js`, `content.css`: the block screen, Option+B and Shorts blocking
- `motion.js`: the parts of [Motion](https://github.com/motiondivision/motion) that run the check mark animation
- `options.*`, `settings.js`: the settings page

## Credits

Designed by Daksh Rana and built with Claude Code. Animation by [Motion](https://github.com/motiondivision/motion) ([MIT licence](docs/motion-LICENSE.md)). FocusTube isn't affiliated with YouTube or Google.

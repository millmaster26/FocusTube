# FocusTube

A Chrome extension that uses Chrome's free built-in AI (Gemini Nano, running on your Mac) to check each YouTube video against what the user has chosen to watch. Claude is an optional paid alternative.

- **Your preferences:** pick a profile (Student, Software developer, Researcher / writer, Creator / media industry) or go Custom, then switch 16 video types on or off: lectures, tutorials, documentaries, podcasts, vlogs, gaming, music and more. You can also add what you're working on, always-allow and always-block channel lists, and free-form notes.
- **Opening a video:** a "Checking…" screen covers the player. Channels on your lists, and videos in a YouTube category you've blocked (Gaming, Music, Comedy, Sports), are decided instantly. Everything else goes to the AI, which reads the title, channel and description and checks them against your rules. Tutorials and lectures play; entertainment stays blocked.
- **Shorts:** blocked outside breaks.
- **Breaks:** while a calendar event matching your keywords is on (Lunch, Break, …), everything is allowed.
- **Appeal:** on a blocked video, choose "I actually need this one" and say exactly what you need it for. The AI decides whether that fits the video.
- Verdicts are cached for 7 days, so videos you've already checked load instantly.

## Install
1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and pick this `focustube` folder.
3. Pin the extension and click its icon to open settings:
   - Leave the engine on **Chrome built-in AI** and click **Download model**. It's a one-time download of a few GB; you need Chrome 138+, macOS 13+, 22 GB free disk, and 16 GB RAM or a GPU with 4 GB+ memory.
   - (Optional) To use Claude instead, switch the engine and paste an Anthropic API key. That costs about $0.01 per new video.
   - Google Calendar → Settings → your calendar → **Integrate calendar** → copy **Secret address in iCal format** and paste it in. Click Save, approve calendar access, then **Check calendar now**.
4. Keep YouTube's own "history off" / feed blocking as it is; this extension adds to it.

## Files
- `background.js`: decisions, category pre-filter, the AI calls, metadata fetch, break detection
- `offscreen.*`: hidden page that runs Chrome's built-in model (it can't run in the background worker)
- `preferences.js`: video types, profile presets, channel/category rules, and the rules text sent to the AI
- `ics.js`: calendar parsing (recurring events, time zones, exceptions)
- `content.js` / `content.css`: overlay, search filtering, Shorts blocking
- `options.*`, `settings.js`: settings page (opened by clicking the toolbar icon)

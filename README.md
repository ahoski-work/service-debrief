# Sanctus Service Debrief

A voice-first weekend debrief form for Sanctus Church, built for computers. People pick their name, speak an answer for each question, check the text and submit. Answers go to the Service Debrief Data Google Sheet.

- `docs/index.html` is the form, served by GitHub Pages (Settings > Pages > Deploy from branch > `main` / `docs`).
- `apps-script/Code.gs` is the backend. It lives in an Apps Script project in Adam's Google account.

## How it fits together

Computer browser (GitHub Pages form) → Apps Script web app → Google Sheet

Speech becomes text using the browser's own free dictation (Chrome, Edge or Safari; not Firefox). No audio is recorded or stored, and there is no transcription bill. The backend also has an optional OpenAI transcription endpoint, unused for now; it would only matter if browser dictation proves too inaccurate.

## Setup

1. **Apps Script:** create a project at script.google.com named "Service Debrief Backend" and paste in `Code.gs`.
2. **Key (optional, not used for the pilot):** only if switching to OpenAI transcription, add `OPENAI_API_KEY` under Project Settings > Script properties. Adam pastes this himself.
3. **Check:** run `testSetup` once from the editor and approve the permissions.
4. **Deploy:** Deploy > New deployment > Web app, with Execute as **Me** and Who has access **Anyone**. Copy the `/exec` URL.
5. **Connect:** paste that URL into `API_URL` near the top of the script in `docs/index.html`, then commit. With `API_URL` empty, the form runs in test mode: it records and plays back but doesn't transcribe or save.

After changing `Code.gs`, use Deploy > Manage deployments > Edit > New version so the URL stays the same.

## Maintainers

Adam Hoskins and Michael Baxter.

## When something breaks

- **Form says it can't load:** open the `/exec` URL with `?action=ping` added. If that fails, the deployment or its access setting is the problem.
- **Voice doesn't work:** the person is probably in Firefox, or blocked the microphone. Use Chrome, or allow the mic from the icon in the address bar. Typing always works.
- **Name missing from the list:** the Roster tab has no rows for that Sunday. They can use "I'm not on this list".

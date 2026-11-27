# LectureBuddy — Understand any lecture, in your language

LectureBuddy helps international students who struggle to follow lectures in a foreign language. Paste lecture notes or a class transcript (English or Indonesian) and get:

- **📝 A plain-language summary** — short sentences, everyday words, only what matters for the exam
- **🌐 A translation** into your own language (Chinese by default; 8 languages supported)
- **🔑 Key terms explained simply** — one-sentence definitions with everyday examples
- **❓ A self-check quiz** — 3 questions with answers, generated from your lecture only

**Live demo:** https://lecture-buddy.museuser15416081.workers.dev

## Why hybrid AI?

LectureBuddy is built on **Firebase AI Logic hybrid inference** (Firebase JS SDK v13.3.0), which routes each request between **Gemini Nano on-device** (Chrome's built-in model, via the Prompt API) and a **cloud Gemini model**:

| Task | Route | Why |
| --- | --- | --- |
| Key terms, short summaries | `InferenceMode.PREFER_ON_DEVICE` | Quick lookups: private (text never leaves the device), offline-capable, zero cost |
| Long summaries, translation, quiz | `InferenceMode.PREFER_IN_CLOUD` | Heavy lifting: bigger context window, stronger multilingual and reasoning ability |

Every result card shows an honest **ON-DEVICE** or **CLOUD** badge taken from the actual `response.inferenceSource` reported by the SDK — and if the on-device model cannot run in a browser, the app transparently retries in the cloud and says so. On-device input is capped at 4,000 characters (Nano's small context); cloud input at 20,000.

The on-device model is initialized from the button click (`model.initializeDeviceModel()`), as the Prompt API requires, with download progress shown in the UI and a time cap so a slow model download never blocks the student.

## Tech

- Static web app — plain HTML/CSS/JS ES modules, no build step
- Firebase AI Logic (`firebase/ai`) with `GoogleAIBackend` (Gemini Developer API, free tier)
- Firebase App Check initialized in the app — this hackathon build presents a console-registered debug token (explicitly accepted by the #BuildHybridAI rules); a reCAPTCHA v3 provider is also configured in `app.js` for production use
- Cloud model: `gemini-3.5-flash-lite`; on-device: Gemini Nano via Chrome 139+

## Run it yourself

1. Create a Firebase project, register a web app, and enable **AI Logic** with the **Gemini Developer API** provider (free).
2. Put your web app's config in `firebase-config.js` (see the shipped file for the shape).
3. Serve the repository root statically (e.g. `npx serve .`) and open it.
4. For App Check, register the debug token from `index.html` under Firebase console → App Check → your web app → *Manage debug tokens*.

## Project layout

- `index.html` — UI, import map, App Check debug-token bootstrap
- `app.js` — Firebase init, hybrid routing, prompts, rendering
- `styles.css` — styling
- `firebase-config.js` — Firebase web configuration (public identifier)

## License

Apache License 2.0 — see [LICENSE](LICENSE).

Built for **#BuildHybridAI 2026** (Firebase AI Logic hackathon on Devpost).

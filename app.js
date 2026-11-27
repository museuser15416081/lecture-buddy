/**
 * LectureBuddy — hybrid on-device + cloud AI for international students.
 *
 * Built on Firebase AI Logic (Firebase JS SDK v13.3.0):
 *  - Quick tasks use InferenceMode.PREFER_ON_DEVICE (Gemini Nano in Chrome,
 *    via the Chrome Prompt API) and fall back to a cloud Gemini model.
 *  - Heavy tasks use InferenceMode.PREFER_IN_CLOUD and fall back on-device.
 *  - Every response carries `response.inferenceSource`, which the UI turns
 *    into an ON-DEVICE / CLOUD badge.
 *
 * Docs:
 *  - https://firebase.google.com/docs/ai-logic/hybrid/web/get-started
 *  - https://firebase.google.com/docs/ai-logic/hybrid/web/configuration-options
 */

import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaV3Provider } from "firebase/app-check";
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode } from "firebase/ai";
import { firebaseConfig } from "./firebase-config.js";

/**
 * reCAPTCHA v3 site key for Firebase App Check (public — it ships in the
 * page). The matching secret key lives only in the Firebase console under
 * App Check > lecture-buddy-web > reCAPTCHA.
 */
const RECAPTCHA_SITE_KEY = "6Ldf3TQuAAAAAKZPamq3_zANNSC1DzRxIzmXpoTv";

/** Cloud Gemini model used for heavy tasks and as the hybrid fallback. */
const CLOUD_MODEL = "gemini-3.5-flash-lite";

/** Input limits: Gemini Nano has a small context window; the cloud is roomier. */
const DEVICE_INPUT_LIMIT = 4000;
const CLOUD_INPUT_LIMIT = 20000;
/** Summaries at or below this length count as "short" and prefer on-device. */
const SHORT_SUMMARY_LIMIT = 3500;

/* ------------------------------------------------------------------ */
/* Firebase initialization (failures must never break the page UI)     */
/* ------------------------------------------------------------------ */

let ai = null;
let initError = null;

try {
  const app = initializeApp(firebaseConfig);

  // App Check protects the Gemini API from abuse, using reCAPTCHA v3 as
  // the attestation provider (registered for this app in the Firebase
  // console). An earlier build used a fixed App Check debug token instead;
  // its exchanged tokens kept coming back "invalid" (HTTP 401) from the AI
  // endpoint, so the production provider is now the only path. For local
  // development you can still set self.FIREBASE_APPCHECK_DEBUG_TOKEN
  // before this module loads and register that token in the console.
  try {
    initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(RECAPTCHA_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (appCheckError) {
    console.warn("App Check initialization failed:", appCheckError);
  }

  // Gemini Developer API backend (free tier, no billing setup required).
  ai = getAI(app, { backend: new GoogleAIBackend() });
} catch (error) {
  initError = error;
  console.error("Firebase initialization failed:", error);
}

/* ------------------------------------------------------------------ */
/* Models                                                              */
/* ------------------------------------------------------------------ */

let deviceModel = null;
let cloudModel = null;

/** Quick tasks: Gemini Nano on-device when available, cloud as fallback. */
function getDeviceModel() {
  if (!deviceModel) {
    deviceModel = getGenerativeModel(ai, {
      mode: InferenceMode.PREFER_ON_DEVICE,
      inCloudParams: {
        model: CLOUD_MODEL,
        generationConfig: { maxOutputTokens: 1024 },
      },
    });
  }
  return deviceModel;
}

/** Heavy tasks: cloud Gemini first, on-device model as offline fallback. */
function getCloudModel() {
  if (!cloudModel) {
    cloudModel = getGenerativeModel(ai, {
      mode: InferenceMode.PREFER_IN_CLOUD,
      inCloudParams: {
        model: CLOUD_MODEL,
        generationConfig: { maxOutputTokens: 2048 },
      },
    });
  }
  return cloudModel;
}

/**
 * The on-device model must be initialized from a user interaction (button
 * click) before the first prompt. This also triggers the Gemini Nano
 * download if needed; progress is reported to the status line. We cap the
 * wait so a slow download never blocks the student — generateContent()
 * will simply fall back to the cloud if Nano is not ready yet.
 */
async function warmUpDeviceModel(model, onProgress) {
  if (typeof model.initializeDeviceModel !== "function") return;
  try {
    await Promise.race([
      model.initializeDeviceModel((fraction) => {
        if (typeof fraction === "number" && fraction > 0 && fraction < 1) {
          onProgress(`Downloading the on-device model… ${Math.round(fraction * 100)}%`);
        }
      }),
      new Promise((resolve) => setTimeout(resolve, 45000)),
    ]);
  } catch (error) {
    console.warn("On-device model warm-up failed (cloud fallback still works):", error);
  }
}

/* ------------------------------------------------------------------ */
/* Task definitions: routing + prompts                                 */
/* ------------------------------------------------------------------ */

const TASKS = {
  summarize: {
    title: "Plain-language summary",
    route(text) {
      return text.length <= SHORT_SUMMARY_LIMIT
        ? { kind: "device", reason: "Short text — handled on your device when possible: private, offline, free." }
        : { kind: "cloud", reason: "Long document — sent to the cloud model, which has a much larger context window." };
    },
    prompt(text) {
      return (
        "You are helping an international student who struggles to follow lectures in a foreign language. " +
        "The lecture text below may be in English or Indonesian. Rewrite it as a clear, plain-language summary in simple English. " +
        "Use short sentences and everyday words, avoid jargon, and keep only the ideas that matter for an exam. " +
        "Format: 5 to 8 bullet points, each starting with '- '.\n\nLECTURE TEXT:\n" + text
      );
    },
  },

  translate: {
    title: "Translation",
    route() {
      return { kind: "cloud", reason: "Translation needs the cloud model's stronger multilingual ability; it can fall back to the on-device model when offline." };
    },
    prompt(text, lang) {
      return (
        `Translate the following lecture text into ${lang}. The original may be in English or Indonesian. ` +
        "Keep the meaning exact, but use clear, natural language that a student can understand easily. " +
        "Keep technical terms accurate; where a term is commonly used in English in class, you may keep the English term in brackets after the translation.\n\nLECTURE TEXT:\n" + text
      );
    },
  },

  terms: {
    title: "Key terms, explained simply",
    route() {
      return { kind: "device", reason: "A quick lookup task — handled on your device when possible: private, offline, free." };
    },
    prompt(text) {
      return (
        "You are helping an international student understand a lecture. The text below may be in English or Indonesian. " +
        "Pick the 5 to 8 most important technical terms or concepts a student must know. For each one, write:\n" +
        "**Term** — a one-sentence definition in very simple English.\n" +
        "Example: one short, everyday example.\n" +
        "Use simple words only.\n\nLECTURE TEXT:\n" + text
      );
    },
  },

  quiz: {
    title: "Self-check quiz",
    route() {
      return { kind: "cloud", reason: "Writing good questions needs the cloud model's stronger reasoning; it can fall back to the on-device model when offline." };
    },
    prompt(text) {
      return (
        "You are a friendly tutor. Based ONLY on the lecture text below (which may be in English or Indonesian), " +
        "create exactly 3 self-check quiz questions in simple English: one factual recall question, one 'explain why/how' question, and one small application question. " +
        "Number the questions 1 to 3. After the questions, add a section titled 'Answers' with a brief correct answer for each question.\n\nLECTURE TEXT:\n" + text
      );
    },
  },
};

/* ------------------------------------------------------------------ */
/* UI wiring                                                           */
/* ------------------------------------------------------------------ */

const inputEl = document.getElementById("lectureInput");
const charCountEl = document.getElementById("charCount");
const statusEl = document.getElementById("statusLine");
const resultsEl = document.getElementById("results");
const langEl = document.getElementById("langSelect");
const deviceStatusEl = document.getElementById("deviceStatus");
const actionButtons = [...document.querySelectorAll("[data-task]")];

const SAMPLE_TEXT =
  "Good morning everyone. Today we continue with price elasticity of demand. " +
  "Elasticity measures how much the quantity demanded changes when the price changes. " +
  "If a small price increase causes a large drop in quantity demanded, we say demand is elastic. " +
  "This usually happens when there are many substitutes. For example, if the price of one brand of coffee goes up, " +
  "customers can easily switch to another brand. On the other hand, demand for insulin is inelastic, " +
  "because patients need it and there are few substitutes, so quantity demanded barely changes when the price rises. " +
  "The formula is the percentage change in quantity demanded divided by the percentage change in price. " +
  "If the result is greater than one, demand is elastic; if it is less than one, demand is inelastic. " +
  "Businesses use this concept to decide pricing strategies, because total revenue moves in different directions depending on elasticity.";

function updateCharCount() {
  const n = inputEl.value.length;
  charCountEl.textContent = n ? `${n.toLocaleString()} characters` : "";
}
inputEl.addEventListener("input", updateCharCount);

document.getElementById("sampleBtn").addEventListener("click", () => {
  inputEl.value = SAMPLE_TEXT;
  updateCharCount();
  inputEl.focus();
});

actionButtons.forEach((btn) => {
  btn.addEventListener("click", () => runTask(btn.dataset.task));
});

function setBusy(busy) {
  actionButtons.forEach((b) => (b.disabled = busy));
}

function setStatus(message) {
  statusEl.textContent = message || "";
}

/* Show whether Gemini Nano is usable in this browser (informational only;
   the authoritative per-answer source is response.inferenceSource). */
async function showDeviceStatus() {
  try {
    if (self.LanguageModel && typeof LanguageModel.availability === "function") {
      const availability = await LanguageModel.availability();
      if (availability === "available") {
        deviceStatusEl.textContent = "⚡ On-device AI ready (Gemini Nano)";
        deviceStatusEl.classList.add("ready");
      } else if (availability === "downloadable" || availability === "downloading") {
        deviceStatusEl.textContent = "⚡ On-device AI available — model downloads on first use";
        deviceStatusEl.classList.add("ready");
      } else {
        deviceStatusEl.textContent = "☁️ On-device AI not available here — cloud mode";
        deviceStatusEl.classList.add("cloudonly");
      }
    } else {
      deviceStatusEl.textContent = "☁️ On-device AI needs desktop Chrome 139+ — cloud mode";
      deviceStatusEl.classList.add("cloudonly");
    }
  } catch {
    deviceStatusEl.textContent = "☁️ Cloud mode";
    deviceStatusEl.classList.add("cloudonly");
  }
}
showDeviceStatus();

/* ------------------------------------------------------------------ */
/* Running a task                                                      */
/* ------------------------------------------------------------------ */

async function runTask(taskKey) {
  const task = TASKS[taskKey];
  const rawText = inputEl.value.trim();

  if (!rawText) {
    setStatus("Please paste some lecture text first — or try the sample lecture.");
    inputEl.focus();
    return;
  }
  if (!ai) {
    addErrorCard(task.title, friendlyError(initError));
    return;
  }

  const routing = task.route(rawText);
  const limit = routing.kind === "device" ? DEVICE_INPUT_LIMIT : CLOUD_INPUT_LIMIT;
  const text = rawText.slice(0, limit);
  const truncated = rawText.length > limit;

  setBusy(true);
  setStatus(routing.kind === "device" ? "Working on your device…" : "Working in the cloud…");

  try {
    const model = routing.kind === "device" ? getDeviceModel() : getCloudModel();

    if (routing.kind === "device") {
      // Required by the Prompt API: initialize from a user interaction,
      // before sending the prompt.
      await warmUpDeviceModel(model, setStatus);
      setStatus("Working on your device…");
    }

    let result;
    let fellBackToCloud = false;
    try {
      result = await model.generateContent(task.prompt(text, langEl.value));
    } catch (firstError) {
      // The hybrid SDK does not always fall back on its own: in a browser
      // where Gemini Nano exists on paper but cannot actually run (model
      // not downloaded, Prompt API errors), generateContent() with
      // PREFER_ON_DEVICE can throw instead of using the cloud. Guarantee
      // the student still gets an answer: retry once with the cloud model.
      // The badge below comes from the retry's real inferenceSource, so
      // the label stays honest.
      if (routing.kind !== "device") throw firstError;
      console.warn("On-device-preferred call failed; retrying in the cloud:", firstError);
      fellBackToCloud = true;
      setStatus("On-device AI isn't available here — switching to the cloud…");
      try {
        result = await getCloudModel().generateContent(task.prompt(text, langEl.value));
      } catch (retryError) {
        // Surface both failures so the real cause is diagnosable from the UI.
        throw new Error(
          `On-device attempt: ${(firstError && firstError.message) || firstError} | Cloud retry: ${(retryError && retryError.message) || retryError}`
        );
      }
    }
    const response = result.response;
    const answer = response.text();

    addResultCard({
      title: task.title,
      routeReason:
        routing.reason +
        (fellBackToCloud ? " The on-device model wasn't available in this browser, so this answer ran in the cloud instead." : "") +
        (truncated ? ` (Only the first ${limit.toLocaleString()} characters were used.)` : ""),
      badge: badgeFor(response),
      bodyHtml: formatAnswer(answer),
    });
    setStatus("");
  } catch (error) {
    console.error(`Task "${taskKey}" failed:`, error);
    addErrorCard(task.title, friendlyError(error));
    setStatus("");
  } finally {
    setBusy(false);
  }
}

/** Turn response.inferenceSource into an honest ON-DEVICE / CLOUD badge. */
function badgeFor(response) {
  const source = response && response.inferenceSource ? String(response.inferenceSource).toLowerCase() : "";
  if (source.includes("device")) return { label: "⚡ ON-DEVICE · Gemini Nano", cls: "badge-device" };
  if (source.includes("cloud")) return { label: "☁️ CLOUD · Gemini", cls: "badge-cloud" };
  return { label: "HYBRID", cls: "badge-unknown" };
}

function friendlyError(error) {
  const message = (error && error.message) || String(error || "Unknown error");
  const code = (error && error.code) || "";
  if (/app-check|appcheck/i.test(message) || /app-check/i.test(code)) {
    return "The AI service is protected by Firebase App Check, and this build's App Check setup is not finished yet (console setup pending). Your text was not sent anywhere.";
  }
  if (/api-not-enabled|not enabled|permission|403/i.test(message)) {
    return "The AI service is not fully switched on for this project yet (Firebase AI Logic still needs to be enabled in the Firebase console). Please try again once setup is complete.";
  }
  if (/offline|network|fetch/i.test(message)) {
    return `That didn't go through — it looks like a network problem, and the on-device model wasn't ready either. Check your connection and try again. (Detail: ${code ? code + " — " : ""}${message.slice(0, 220)})`;
  }
  if (/on-device|on_device|LanguageModel|Prompt API/i.test(message)) {
    return "The on-device model isn't available in this browser, and the cloud fallback didn't complete. Try desktop Chrome 139+ for on-device AI, or check your connection.";
  }
  return `Something went wrong while generating that answer. (${message.slice(0, 180)})`;
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function addResultCard({ title, routeReason, badge, bodyHtml }) {
  const card = document.createElement("article");
  card.className = "card";

  const head = document.createElement("div");
  head.className = "card-head";
  const h = document.createElement("h3");
  h.textContent = title;
  const b = document.createElement("span");
  b.className = `badge ${badge.cls}`;
  b.textContent = badge.label;
  head.append(h, b);

  const route = document.createElement("p");
  route.className = "card-route";
  route.textContent = routeReason;

  const body = document.createElement("div");
  body.className = "card-body";
  body.innerHTML = bodyHtml;

  card.append(head, route, body);
  resultsEl.prepend(card);
}

function addErrorCard(title, message) {
  const card = document.createElement("article");
  card.className = "card card-error";
  const h = document.createElement("h3");
  h.textContent = `${title} — couldn't run`;
  const p = document.createElement("p");
  p.textContent = message;
  card.append(h, p);
  resultsEl.prepend(card);
}

/** Minimal, safe formatting: escape HTML, then **bold**, bullets, paragraphs. */
function formatAnswer(text) {
  const escaped = String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const bolded = escaped.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return bolded
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split("\n").filter((l) => l.trim() !== "");
      if (!lines.length) return "";
      if (lines.every((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l))) {
        return lines.map((l) => `<p class="li">${l}</p>`).join("");
      }
      return `<p>${lines.join("<br>")}</p>`;
    })
    .join("");
}

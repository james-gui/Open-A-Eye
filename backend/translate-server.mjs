import { createServer } from "node:http";

const PORT = Number(process.env.PORT || 8787);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization"
  });
  response.end(JSON.stringify(payload));
}

function getRequestBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";

    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error("Request body too large"));
        request.destroy();
      }
    });

    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(new Error("Invalid JSON body"));
      }
    });

    request.on("error", reject);
  });
}

async function translateText({ text, sourceLanguage, targetLanguage }) {
  const prompt =
    "You are a translation service. Translate the input faithfully and naturally. " +
    "Return only the translated text with no quotes, labels, explanations, or extra formatting.\n\n" +
    `Source language: ${sourceLanguage}\n` +
    `Target language: ${targetLanguage}\n` +
    `Text:\n${text}`;

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
    {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              text: prompt
            }
          ]
        }
      ]
    })
  });

  const json = await response.json();

  if (!response.ok) {
    const message =
      (json && json.error && json.error.message) ||
      `Gemini request failed with status ${response.status}`;
    throw new Error(message);
  }

  const translatedText =
    json &&
    json.candidates &&
    json.candidates[0] &&
    json.candidates[0].content &&
    json.candidates[0].content.parts &&
    json.candidates[0].content.parts[0] &&
    typeof json.candidates[0].content.parts[0].text === "string"
      ? json.candidates[0].content.parts[0].text.trim()
      : "";

  if (!translatedText) {
    throw new Error("Gemini response did not include translated text");
  }

  return translatedText;
}

const server = createServer(async (request, response) => {
  if (request.method === "OPTIONS") {
    response.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization"
    });
    response.end();
    return;
  }

  if (request.method === "GET" && request.url === "/health") {
    sendJson(response, 200, {
      ok: true,
      model: GEMINI_MODEL,
      hasApiKey: Boolean(GEMINI_API_KEY)
    });
    return;
  }

  if (request.method !== "POST" || request.url !== "/translate") {
    sendJson(response, 404, { error: "Not found" });
    return;
  }

  if (!GEMINI_API_KEY) {
    sendJson(response, 500, {
      error: "Missing GEMINI_API_KEY environment variable"
    });
    return;
  }

  try {
    const body = await getRequestBody(request);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const sourceLanguage =
      typeof body.sourceLanguage === "string" && body.sourceLanguage.trim()
        ? body.sourceLanguage.trim()
        : "es";
    const targetLanguage =
      typeof body.targetLanguage === "string" && body.targetLanguage.trim()
        ? body.targetLanguage.trim()
        : "en";

    if (!text) {
      sendJson(response, 400, { error: "Missing text" });
      return;
    }

    const translatedText = await translateText({
      text,
      sourceLanguage,
      targetLanguage
    });

    sendJson(response, 200, {
      translatedText,
      sourceLanguage,
      targetLanguage
    });
  } catch (error) {
    sendJson(response, 500, {
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

server.listen(PORT, () => {
  console.log(`Translation server listening on http://localhost:${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/health`);
});

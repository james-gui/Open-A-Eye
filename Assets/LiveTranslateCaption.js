// @input Asset.InternetModule internetModule
// @input Component.Text captionText
// @input Component.Text statusText {"optional":true}
// @input string translationUrl = "https://your-server.example.com/translate"
// @input string sourceLanguage = "es"
// @input string targetLanguage = "en"
// @input bool autoSwapSpanishEnglish = true
// @input bool startOnAwake = true
// @input bool asrOnlyMode = false
// @input bool translateInterimResults = true
// @input float interimDebounceSeconds = 0.45 {"widget":"slider","min":0.1,"max":1.5,"step":0.05}
// @input float captionYOffset = -0.08 {"widget":"slider","min":-0.5,"max":0.5,"step":0.01}
// @input float statusYOffset = 0.08 {"widget":"slider","min":-0.5,"max":0.5,"step":0.01}
// @input int silenceUntilTerminationMs = 1200
// @input string authHeaderName = ""
// @input string authHeaderValue = ""
// @input bool debugLogging = true

/*
Live Spanish-to-English captioning for Spectacles.

Attach this script to a SceneObject, then assign:
- `internetModule`: an Internet Module asset
- `captionText`: the Text component that should display captions
- `statusText`: optional Text component for status/debug state

Expected translation endpoint request body:
{
  "text": "hola, como estas",
  "sourceLanguage": "es",
  "targetLanguage": "en",
  "isFinal": false
}

Expected response body:
{
  "translatedText": "hello, how are you"
}
*/

const requiredAsrModule = require("LensStudio:AsrModule");
const asrModule = requiredAsrModule && typeof requiredAsrModule.startTranscribing === "function"
    ? requiredAsrModule
    : AsrModule;

const STATUS_IDLE = "Idle";
const STATUS_LISTENING = "Listening...";
const STATUS_TRANSLATING = "Translating...";
const STATUS_NO_INTERNET = "No internet";
const STATUS_AUTH = "Authentication required";
const STATUS_ERROR = "Translation error";
const STATUS_TRANSLATION_UNREACHABLE = "Translation service unreachable";
const STATUS_READY_TRANSLATE = "Listening for en/es";

var currentSessionOptions = null;
var pendingTranscript = "";
var pendingIsFinal = false;
var lastSentTranscript = "";
var requestSequence = 0;
var latestAppliedSequence = 0;
var requestInFlight = false;
var dispatchAtTime = -1;
var restartAtTime = -1;
var hasStarted = false;
var suppressStatusText = false;

function log(message) {
    if (script.debugLogging) {
        print("[LiveTranslateCaption] " + message);
    }
}

function setStatus(message) {
    if (script.statusText && !suppressStatusText) {
        script.statusText.text = message;
    }
    log(message);
}

function setCaption(message) {
    script.captionText.text = message || "";
}

function applyTextYOffset(textComponent, yOffset) {
    if (!textComponent || !textComponent.getSceneObject) {
        return;
    }

    var sceneObject = textComponent.getSceneObject();
    if (!sceneObject) {
        return;
    }

    var screenTransform = sceneObject.getComponent("Component.ScreenTransform");
    if (screenTransform) {
        var position = screenTransform.position;
        screenTransform.position = new vec3(position.x, yOffset, position.z);
        return;
    }

    var transform = sceneObject.getTransform();
    if (transform) {
        var localPosition = transform.getLocalPosition();
        transform.setLocalPosition(new vec3(localPosition.x, yOffset, localPosition.z));
    }
}

function isTranslationEnabled() {
    return !!(
        script.internetModule &&
        script.translationUrl &&
        script.translationUrl.indexOf("https://") === 0
    );
}

function configureTextLayout() {
    var captionObject = script.captionText && script.captionText.getSceneObject ? script.captionText.getSceneObject() : null;
    var statusObject = script.statusText && script.statusText.getSceneObject ? script.statusText.getSceneObject() : null;

    suppressStatusText = !!(
        script.statusText &&
        script.captionText &&
        (script.statusText === script.captionText || (captionObject && statusObject && captionObject.isSame(statusObject)))
    );

    applyTextYOffset(script.captionText, script.captionYOffset);

    if (!suppressStatusText) {
        applyTextYOffset(script.statusText, script.statusYOffset);
    }
}

function normalizeTranscript(text) {
    if (!text) {
        return "";
    }

    return text.replace(/\s+/g, " ").trim();
}

function detectLanguage(text) {
    var normalized = (text || "").toLowerCase();
    var spanishScore = 0;
    var englishScore = 0;

    if (!normalized) {
        return script.sourceLanguage || "es";
    }

    if (/[áéíóúñü¿¡]/.test(normalized)) {
        spanishScore += 3;
    }

    var spanishWords = [
        " el ", " la ", " de ", " que ", " y ", " en ", " un ", " una ",
        " hola ", " gracias ", " por favor ", " buenos ", " buenas ",
        " como ", " estoy ", " eres ", " estamos ", " donde ", " porque "
    ];
    var englishWords = [
        " the ", " and ", " is ", " are ", " hello ", " thanks ", " please ",
        " where ", " why ", " what ", " can ", " could ", " would ", " this ", " that "
    ];

    var padded = " " + normalized + " ";
    var i;
    for (i = 0; i < spanishWords.length; i++) {
        if (padded.indexOf(spanishWords[i]) >= 0) {
            spanishScore += 1;
        }
    }
    for (i = 0; i < englishWords.length; i++) {
        if (padded.indexOf(englishWords[i]) >= 0) {
            englishScore += 1;
        }
    }

    return spanishScore >= englishScore ? "es" : "en";
}

function getTranslationDirection(text) {
    var sourceLanguage = script.sourceLanguage || "es";
    var targetLanguage = script.targetLanguage || "en";

    if (script.autoSwapSpanishEnglish) {
        sourceLanguage = detectLanguage(text);
        targetLanguage = sourceLanguage === "es" ? "en" : "es";
    }

    return {
        sourceLanguage: sourceLanguage,
        targetLanguage: targetLanguage
    };
}

function validateInputs() {
    if (!asrModule || typeof asrModule.startTranscribing !== "function") {
        setStatus("ASR unavailable");
        setCaption("ASR unavailable");
        log("LiveTranslateCaption: ASR module is not available in this runtime.");
        return false;
    }

    if (!script.captionText) {
        log("LiveTranslateCaption: assign a Text component to captionText.");
        return false;
    }

    if (!isTranslationEnabled()) {
        return true;
    }

    if (!script.internetModule || !script.translationUrl || script.translationUrl.indexOf("https://") !== 0) {
        setCaption("Assign Internet Module");
        setStatus("Translation disabled");
        log("LiveTranslateCaption: add internetModule plus a valid https translationUrl to enable translation.");
        return false;
    }

    return true;
}

function makeHeaders() {
    var headers = {
        "Content-Type": "application/json",
        "Accept": "application/json"
    };

    if (script.authHeaderName && script.authHeaderValue) {
        headers[script.authHeaderName] = script.authHeaderValue;
    }

    return headers;
}

function scheduleDispatch(text, isFinal) {
    pendingTranscript = text;
    pendingIsFinal = isFinal;

    if (!text) {
        return;
    }

    if (isFinal) {
        dispatchAtTime = getTime();
        return;
    }

    if (!script.translateInterimResults) {
        return;
    }

    dispatchAtTime = getTime() + script.interimDebounceSeconds;
}

function scheduleRestart(delaySeconds) {
    restartAtTime = getTime() + delaySeconds;
}

function buildRequestBody(text, isFinal) {
    var direction = getTranslationDirection(text);

    return JSON.stringify({
        text: text,
        sourceLanguage: direction.sourceLanguage,
        targetLanguage: direction.targetLanguage,
        isFinal: isFinal === true
    });
}

function extractTranslatedText(responseJson) {
    if (!responseJson) {
        return "";
    }

    if (typeof responseJson.translatedText === "string") {
        return responseJson.translatedText;
    }

    if (typeof responseJson.translation === "string") {
        return responseJson.translation;
    }

    if (responseJson.data && typeof responseJson.data.translatedText === "string") {
        return responseJson.data.translatedText;
    }

    return "";
}

async function sendTranslationRequest(text, isFinal, sequenceId) {
    var response;

    try {
        response = await script.internetModule.fetch(script.translationUrl, {
            method: "POST",
            headers: makeHeaders(),
            body: buildRequestBody(text, isFinal)
        });
    } catch (error) {
        setStatus(STATUS_ERROR);
        requestInFlight = false;
        log("Network error: " + error);
        return;
    }

    if (!response) {
        setStatus(STATUS_ERROR);
        requestInFlight = false;
        return;
    }

    if (response.status === 401 || response.status === 403) {
        setStatus(STATUS_AUTH);
        requestInFlight = false;
        return;
    }

    if (response.status === 0) {
        setStatus(STATUS_TRANSLATION_UNREACHABLE);
        requestInFlight = false;
        log("Translation request returned status 0. Check translationUrl, device internet, and backend availability.");
        return;
    }

    if (response.status < 200 || response.status >= 300) {
        setStatus(STATUS_ERROR + " (" + response.status + ")");
        requestInFlight = false;
        return;
    }

    var responseJson = null;

    try {
        responseJson = await response.json();
    } catch (error) {
        setStatus(STATUS_ERROR);
        requestInFlight = false;
        log("JSON parse error: " + error);
        return;
    }

    var translatedText = extractTranslatedText(responseJson);

    requestInFlight = false;

    if (!translatedText) {
        setStatus(STATUS_ERROR);
        log("Response missing translatedText.");
        return;
    }

    if (sequenceId < latestAppliedSequence) {
        log("Ignoring stale translation response.");
        return;
    }

    latestAppliedSequence = sequenceId;
    setCaption(translatedText);
    setStatus(isFinal ? STATUS_LISTENING : STATUS_TRANSLATING);

    if (pendingTranscript && pendingTranscript !== lastSentTranscript && dispatchAtTime < 0) {
        dispatchAtTime = getTime();
    }
}

function dispatchPendingTranscript() {
    var text = normalizeTranscript(pendingTranscript);
    var direction;

    if (!text || requestInFlight || text === lastSentTranscript) {
        return;
    }

    requestInFlight = true;
    requestSequence += 1;
    lastSentTranscript = text;
    dispatchAtTime = -1;
    direction = getTranslationDirection(text);

    setStatus(STATUS_TRANSLATING + " " + direction.sourceLanguage + "->" + direction.targetLanguage);
    sendTranslationRequest(text, pendingIsFinal, requestSequence);
}

function handleTranscriptionUpdate(eventArgs) {
    var text = normalizeTranscript(eventArgs.text);

    if (!text) {
        return;
    }

    log("ASR update: " + text + " | final=" + eventArgs.isFinal);

    if (!isTranslationEnabled()) {
        setCaption(text);
        setStatus(eventArgs.isFinal ? "ASR final" : "ASR interim");
        return;
    }

    if (!eventArgs.isFinal && script.translateInterimResults) {
        setCaption(text);
    }

    scheduleDispatch(text, eventArgs.isFinal);

}

function handleTranscriptionError(errorCode) {
    switch (errorCode) {
        case AsrModule.AsrStatusCode.NoInternet:
            setStatus(STATUS_NO_INTERNET);
            break;
        case AsrModule.AsrStatusCode.Unauthenticated:
            setStatus(STATUS_AUTH);
            break;
        default:
            setStatus(STATUS_ERROR);
            break;
    }

    log("ASR error code: " + errorCode);

    if (errorCode === AsrModule.AsrStatusCode.InternalError) {
        hasStarted = false;
        setCaption("ASR failed to start");
        return;
    }

    hasStarted = false;
    scheduleRestart(1.0);
}

function beginTranscriptionSession() {
    if (hasStarted) {
        log("ASR session already active.");
        return;
    }

    currentSessionOptions = AsrModule.AsrTranscriptionOptions.create();
    currentSessionOptions.mode = AsrModule.AsrMode.Balanced;
    currentSessionOptions.silenceUntilTerminationMs = Math.max(300, script.silenceUntilTerminationMs);
    currentSessionOptions.onTranscriptionUpdateEvent.add(handleTranscriptionUpdate);
    currentSessionOptions.onTranscriptionErrorEvent.add(handleTranscriptionError);

    asrModule.startTranscribing(currentSessionOptions);
    hasStarted = true;
    restartAtTime = -1;
    setStatus(isTranslationEnabled() ? STATUS_READY_TRANSLATE : STATUS_LISTENING);
    log("ASR session started.");
}

function stopTranscriptionSession() {
    if (!hasStarted) {
        return;
    }

    asrModule.stopTranscribing().catch(function(error) {
        log("stopTranscribing error: " + error);
    });

    hasStarted = false;
}

script.startCaptioning = function() {
    if (!validateInputs()) {
        return;
    }

    beginTranscriptionSession();
};

script.stopCaptioning = function() {
    stopTranscriptionSession();
    hasStarted = false;
    setStatus(STATUS_IDLE);
};

script.createEvent("OnStartEvent").bind(function() {
    configureTextLayout();
    setCaption("");
    setStatus(STATUS_IDLE);

    if (!validateInputs()) {
        if (!isTranslationEnabled() && script.captionText) {
            setStatus("ASR only");
        } else {
            return;
        }
    }

    if (script.startOnAwake) {
        beginTranscriptionSession();
    } else {
        setStatus("startOnAwake is false");
        setCaption("Enable startOnAwake");
        log("LiveTranslateCaption: startOnAwake is false in the Inspector.");
    }
});

script.createEvent("UpdateEvent").bind(function() {
    if (dispatchAtTime >= 0 && getTime() >= dispatchAtTime) {
        dispatchPendingTranscript();
    }

    if (restartAtTime >= 0 && getTime() >= restartAtTime) {
        beginTranscriptionSession();
    }
});

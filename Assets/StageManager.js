// @input SceneObject eyeNormal
// @input SceneObject blade
// @input SceneObject eyeCrossSection
// @input SceneObject lens
// @input SceneObject lensIncision
// @input SceneObject lensAfter
// @input SceneObject modelRoot

const gestureModule = require("LensStudio:GestureModule");

const COOLDOWN_SECONDS = 0.8;
const TOTAL_STAGES = 5;

var currentStage = 0;
var lastPinchTime = -Infinity;

function applyStage(stage) {
    script.eyeNormal.enabled = (stage === 0);
    script.blade.enabled = true;
    script.eyeCrossSection.enabled = (stage === 1);
    script.lens.enabled = (stage === 2);
    script.lensIncision.enabled = (stage === 3);
    script.lensAfter.enabled = (stage === 4);
    print("Stage: " + stage);
}

function advanceStage() {
    currentStage = (currentStage + 1) % TOTAL_STAGES;
    applyStage(currentStage);
}

function onPinch() {
    var now = getTime();

    if (now - lastPinchTime < COOLDOWN_SECONDS) {
        return;
    }

    lastPinchTime = now;
    print("Pinch advance.");
    advanceStage();
}

script.createEvent("OnStartEvent").bind(function() {
    applyStage(0);
    gestureModule.getPinchDownEvent(GestureModule.HandType.Left).add(onPinch);
    gestureModule.getPinchDownEvent(GestureModule.HandType.Right).add(onPinch);
});

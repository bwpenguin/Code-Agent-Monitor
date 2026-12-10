/**
 * @file Provider identities supported by the lightweight lifecycle collector.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const LIFECYCLE_PROVIDERS = Object.freeze({
  hermes: "Hermes",
  codebuddy: "CodeBuddy",
  workbuddy: "WorkBuddy",
  antigravity: "Antigravity",
  dsh: "DSH",
});

function isLifecycleProvider(provider) {
  return typeof provider === "string" && Object.hasOwn(LIFECYCLE_PROVIDERS, provider);
}

module.exports = { LIFECYCLE_PROVIDERS, isLifecycleProvider };

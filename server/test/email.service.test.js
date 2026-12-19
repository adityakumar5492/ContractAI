import assert from "node:assert/strict";
import test from "node:test";
import { EmailConfigurationError, EmailDeliveryError, emailService } from "../src/services/email.service.js";

const configKeys = ["APP_URL", "CLIENT_URL", "BREVO_API_KEY", "EMAIL_FROM", "NODE_ENV"];
const withEnvironment = (t, values) => {
  const previous = Object.fromEntries(configKeys.map((key) => [key, process.env[key]]));
  for (const key of configKeys) {
    if (Object.hasOwn(values, key)) process.env[key] = values[key];
    else delete process.env[key];
  }
  t.after(() => configKeys.forEach((key) => previous[key] === undefined ? delete process.env[key] : process.env[key] = previous[key]));
};
const configureEmail = (t, mockFetch) => {
  const apiKey = "test-brevo-api-key";
  withEnvironment(t, { APP_URL: "https://contractai.example.test", BREVO_API_KEY: apiKey, EMAIL_FROM: "ContractAI <invites@example.test>", NODE_ENV: "production" });
  t.mock.method(globalThis, "fetch", mockFetch);
  return apiKey;
};
const makeMessage = (overrides = {}) => ({ to: "reviewer@example.test", companyName: "Example Company", token: "secure-token-value", expiresAt: new Date("2030-01-08T12:00:00.000Z"), ...overrides });
const response = (status) => ({ ok: status >= 200 && status < 300, status });

test("missing Brevo configuration reports required variable names", (t) => {
  withEnvironment(t, { APP_URL: "", CLIENT_URL: "", BREVO_API_KEY: "", EMAIL_FROM: "", NODE_ENV: "production" });
  assert.throws(emailService.assertConfigured, (error) => {
    assert.ok(error instanceof EmailConfigurationError);
    assert.deepEqual(error.missingVariables, ["BREVO_API_KEY", "EMAIL_FROM", "APP_URL"]);
    return true;
  });
});

test("production email configuration requires an HTTPS app URL", (t) => {
  withEnvironment(t, { APP_URL: "http://contractai.example.test", BREVO_API_KEY: "key", EMAIL_FROM: "invites@example.test", NODE_ENV: "production" });
  assert.throws(emailService.assertConfigured, EmailConfigurationError);
});

test("Brevo sends the preserved invitation email through its REST endpoint", async (t) => {
  const apiKey = configureEmail(t, async () => response(201));
  await emailService.sendReviewerInvitationEmail(makeMessage());
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(options.method, "POST");
  assert.equal(options.headers["api-key"], apiKey);
  const body = JSON.parse(options.body);
  assert.deepEqual(body.sender, { name: "ContractAI", email: "invites@example.test" });
  assert.deepEqual(body.to, [{ email: "reviewer@example.test" }]);
  assert.equal(body.subject, "You're invited to review contracts for Example Company");
  assert.match(body.textContent, /#token=secure-token-value/);
  assert.match(body.textContent, /If you were not expecting this invitation/);
  assert.match(body.textContent, /expires on/);
  assert.match(body.htmlContent, /Accept your invitation/);
});

for (const [name, status, category] of [
  ["authentication", 401, "authentication"], ["invalid request", 400, "invalid_request"],
  ["rate limit", 429, "rate_limit"], ["provider", 503, "provider"],
]) {
  test(`Brevo ${name} failures are safe and typed`, async (t) => {
    configureEmail(t, async () => response(status));
    await assert.rejects(emailService.sendReviewerInvitationEmail(makeMessage()), (error) => {
      assert.ok(error instanceof EmailDeliveryError);
      assert.equal(error.category, category);
      assert.equal(error.statusCode, status);
      assert.equal(JSON.stringify(error).includes("secure-token-value"), false);
      return true;
    });
  });
}

test("network errors do not expose provider details", async (t) => {
  configureEmail(t, async () => { throw new Error("sensitive transport detail"); });
  await assert.rejects(emailService.sendReviewerInvitationEmail(makeMessage()), (error) => {
    assert.equal(error.category, "network");
    assert.equal(JSON.stringify(error).includes("sensitive transport detail"), false);
    return true;
  });
});

test("request timeouts become a safe typed delivery error", async (t) => {
  configureEmail(t, (_url, { signal }) => new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true })));
  await assert.rejects(emailService.sendReviewerInvitationEmail(makeMessage()), (error) => error.category === "timeout" && error.code === "ETIMEDOUT");
});

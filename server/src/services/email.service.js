const BREVO_EMAIL_ENDPOINT = "https://api.brevo.com/v3/smtp/email";
const REQUEST_TIMEOUT_MS = 10_000;

class EmailConfigurationError extends Error {
  constructor(missingVariables = []) {
    super("Reviewer invitation email delivery is not configured");
    this.name = "EmailConfigurationError";
    this.missingVariables = missingVariables;
  }
}

class EmailDeliveryError extends Error {
  constructor({ category, statusCode, code } = {}) {
    super("Reviewer invitation email delivery failed");
    this.name = "EmailDeliveryError";
    this.category = category || "provider";
    this.statusCode = statusCode;
    this.code = code;
  }
}

const getEmailConfiguration = () => {
  const appUrl = process.env.APP_URL ||
    (process.env.NODE_ENV === "production" ? "" : process.env.CLIENT_URL || "http://localhost:5173");
  const missingVariables = [
    !process.env.BREVO_API_KEY && "BREVO_API_KEY",
    !process.env.EMAIL_FROM && "EMAIL_FROM",
    !appUrl && "APP_URL",
  ].filter(Boolean);
  if (missingVariables.length) throw new EmailConfigurationError(missingVariables);

  let parsedAppUrl;
  try { parsedAppUrl = new URL(appUrl); } catch { throw new EmailConfigurationError(["APP_URL"]); }
  if (process.env.NODE_ENV === "production" && parsedAppUrl.protocol !== "https:") {
    throw new EmailConfigurationError(["APP_URL"]);
  }
  return { apiKey: process.env.BREVO_API_KEY, from: process.env.EMAIL_FROM, appUrl: parsedAppUrl };
};

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]));

const buildInvitationUrl = (appUrl, token) => {
  const invitationUrl = new URL("/accept-reviewer-invitation", appUrl);
  invitationUrl.hash = new URLSearchParams({ token }).toString();
  return invitationUrl.toString();
};

const assertConfigured = () => { getEmailConfiguration(); };

const classifyStatus = (status) => {
  if (status === 401 || status === 403) return "authentication";
  if (status === 400 || status === 404 || status === 422) return "invalid_request";
  if (status === 429) return "rate_limit";
  return "provider";
};

const parseSender = (from) => {
  const match = String(from).match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
  return match ? { name: match[1], email: match[2] } : { email: from };
};

const sendReviewerInvitationEmail = async ({ to, companyName, token, expiresAt }) => {
  const config = getEmailConfiguration();
  const invitationUrl = buildInvitationUrl(config.appUrl, token);
  const safeCompanyName = escapeHtml(companyName || "your company");
  const expiration = new Date(expiresAt).toUTCString();
  const subject = `You're invited to review contracts for ${companyName || "your company"}`;
  const text = [
    `You have been invited to join ${companyName || "your company"} on ContractAI as a contract reviewer.`,
    "", `Accept the invitation: ${invitationUrl}`, `This invitation expires on ${expiration}.`, "",
    "If you were not expecting this invitation, you can ignore this email.",
  ].join("\n");
  const html = `
    <p>You have been invited to join <strong>${safeCompanyName}</strong> on ContractAI as a contract reviewer.</p>
    <p><a href="${escapeHtml(invitationUrl)}">Accept your invitation</a></p>
    <p>This invitation expires on ${escapeHtml(expiration)}.</p>
    <p>If you were not expecting this invitation, you can ignore this email.</p>
  `;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    let response;
    try {
      response = await fetch(BREVO_EMAIL_ENDPOINT, {
        method: "POST",
        headers: { "api-key": config.apiKey, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ sender: parseSender(config.from), to: [{ email: to }], subject, htmlContent: html, textContent: text }),
        signal: controller.signal,
      });
    } catch (error) {
      throw new EmailDeliveryError({ category: error?.name === "AbortError" ? "timeout" : "network", code: error?.name === "AbortError" ? "ETIMEDOUT" : "NETWORK_ERROR" });
    }
    if (!response.ok) {
      throw new EmailDeliveryError({ category: classifyStatus(response.status), statusCode: response.status });
    }
  } finally {
    clearTimeout(timeout);
  }
};

export const emailService = { assertConfigured, sendReviewerInvitationEmail };
export { EmailConfigurationError, EmailDeliveryError };

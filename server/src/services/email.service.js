class EmailConfigurationError extends Error {
  constructor(missingVariables = []) {
    super("Reviewer invitation email delivery is not configured");
    this.name = "EmailConfigurationError";
    this.missingVariables = missingVariables;
  }
}

class EmailDeliveryError extends Error {
  constructor({ statusCode, providerError, networkError } = {}) {
    super("Reviewer invitation email delivery failed");
    this.name = "EmailDeliveryError";
    this.statusCode = statusCode;
    this.providerError = providerError;
    this.networkError = networkError;
  }
}

const getEmailConfiguration = () => {
  const appUrl =
    process.env.APP_URL ||
    (process.env.NODE_ENV === "production"
      ? ""
      : process.env.CLIENT_URL || "http://localhost:5173");

  const missingVariables = [
    !process.env.RESEND_API_KEY && "RESEND_API_KEY",
    !process.env.EMAIL_FROM && "EMAIL_FROM",
    !appUrl && "APP_URL",
  ].filter(Boolean);
  if (missingVariables.length > 0) {
    throw new EmailConfigurationError(missingVariables);
  }

  let parsedAppUrl;
  try {
    parsedAppUrl = new URL(appUrl);
  } catch {
    throw new EmailConfigurationError(["APP_URL"]);
  }

  if (
    process.env.NODE_ENV === "production" &&
    parsedAppUrl.protocol !== "https:"
  ) {
    throw new EmailConfigurationError(["APP_URL"]);
  }

  return {
    apiKey: process.env.RESEND_API_KEY,
    from: process.env.EMAIL_FROM,
    appUrl: parsedAppUrl,
  };
};

const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });

const buildInvitationUrl = (appUrl, token) => {
  const invitationUrl = new URL("/accept-reviewer-invitation", appUrl);
  invitationUrl.hash = new URLSearchParams({ token }).toString();
  return invitationUrl.toString();
};

const assertConfigured = () => {
  getEmailConfiguration();
};

const sendReviewerInvitationEmail = async ({
  to,
  companyName,
  token,
  expiresAt,
}) => {
  const config = getEmailConfiguration();
  const invitationUrl = buildInvitationUrl(config.appUrl, token);
  const safeCompanyName = escapeHtml(companyName || "your company");
  const expiration = new Date(expiresAt).toUTCString();
  const subject = `You're invited to review contracts for ${companyName || "your company"}`;
  const text = [
    `You have been invited to join ${companyName || "your company"} on ContractAI as a contract reviewer.`,
    "",
    `Accept the invitation: ${invitationUrl}`,
    `This invitation expires on ${expiration}.`,
    "",
    "If you were not expecting this invitation, you can ignore this email.",
  ].join("\n");
  const html = `
    <p>You have been invited to join <strong>${safeCompanyName}</strong> on ContractAI as a contract reviewer.</p>
    <p><a href="${escapeHtml(invitationUrl)}">Accept your invitation</a></p>
    <p>This invitation expires on ${escapeHtml(expiration)}.</p>
    <p>If you were not expecting this invitation, you can ignore this email.</p>
  `;

  let response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: config.from,
        to: [to],
        subject,
        html,
        text,
      }),
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    const networkMessage = String(
      error?.message || "Network request failed",
    )
      .replaceAll(config.apiKey, "[REDACTED]")
      .replaceAll(token, "[REDACTED]");
    throw new EmailDeliveryError({
      networkError: {
        name: error?.name || "Error",
        code: error?.code || error?.cause?.code,
        message: networkMessage.slice(0, 300),
      },
    });
  }

  if (!response.ok) {
    let providerError;
    try {
      const body = await response.json();
      providerError = JSON.stringify(body).slice(0, 2000);
    } catch {
      try {
        providerError = (await response.text()).slice(0, 2000);
      } catch {
        providerError = "Resend returned a non-success response without a readable body";
      }
    }
    // Guard against a provider or proxy echoing any secret in its diagnostic body.
    providerError = providerError
      .replaceAll(config.apiKey, "[REDACTED]")
      .replaceAll(token, "[REDACTED]")
      .replaceAll(to, "[REDACTED_RECIPIENT]");
    throw new EmailDeliveryError({ statusCode: response.status, providerError });
  }
};

export const emailService = {
  assertConfigured,
  sendReviewerInvitationEmail,
};

export { EmailConfigurationError };
export { EmailDeliveryError };

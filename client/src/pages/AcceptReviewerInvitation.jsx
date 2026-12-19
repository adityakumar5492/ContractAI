import { SignIn, useAuth, useClerk, useUser } from "@clerk/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import api from "../services/api";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PENDING_INVITATION_TOKEN_KEY = "contractai.pendingReviewerInvitationToken";

const readInvitationToken = () => {
  const hash = window.location.hash;
  const urlToken = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash)
    .get("token");
  if (urlToken) return TOKEN_PATTERN.test(urlToken) ? urlToken : null;

  try {
    const savedToken = window.sessionStorage.getItem(PENDING_INVITATION_TOKEN_KEY);
    return savedToken && TOKEN_PATTERN.test(savedToken) ? savedToken : null;
  } catch {
    return null;
  }
};

const clearInvitationHash = () => {
  if (!new URLSearchParams(window.location.hash.slice(1)).has("token")) return;
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${window.location.search}`,
  );
};

const clearSavedToken = () => {
  try {
    window.sessionStorage.removeItem(PENDING_INVITATION_TOKEN_KEY);
  } catch {
    // Storage may be unavailable in restricted browsing contexts.
  }
};

const getAcceptanceErrorState = (error, step) => {
  const status = error.response?.status;
  const message = error.response?.data?.message || "";

  if (status === 403) {
    return {
      status: "email-mismatch",
      message: "This invitation must be accepted with the invited email address after it has been verified in Clerk.",
      terminal: false,
    };
  }
  if (status === 400 || status === 404) {
    return {
      status: "invalid",
      message: "This invitation link is invalid. Ask your company admin for a new invitation.",
      terminal: true,
    };
  }
  if (status === 410 && /expired/i.test(message)) {
    return {
      status: "expired",
      message: "This invitation has expired. Ask your company admin to send a new one.",
      terminal: true,
    };
  }
  if (status === 410) {
    return {
      status: "unavailable",
      message: "This invitation was already accepted or revoked. Ask your company admin if you need access.",
      terminal: true,
    };
  }
  if (status === 401) {
    return {
      status: "session-error",
      message: "Your sign-in session could not be verified. Sign in again to continue.",
      terminal: false,
    };
  }
  if (step === "inspect") {
    return {
      status: "error",
      message: status
        ? `We couldn't check this invitation (HTTP ${status}). Retry once; if it continues, ask your company admin to verify that the invitation is still pending.`
        : "We couldn't reach the invitation check service. Check your connection and try again.",
      terminal: false,
    };
  }
  return {
    status: "error",
    message: status
      ? `The invitation was checked, but acceptance failed (HTTP ${status}). Retry; if it continues, contact your company admin. The invitation may still be pending.`
      : "The invitation was checked, but we couldn't reach the acceptance service. Check your connection and try again.",
    terminal: false,
  };
};

const logInvitationFailure = (step, error) => {
  const providerCode = error.response?.data?.code;
  console.error("Reviewer invitation request failed", {
    step,
    httpStatus: Number.isInteger(error.response?.status) ? error.response.status : null,
    transportCode: /^[A-Z0-9_-]{1,40}$/i.test(error.code || "") ? error.code : null,
    responseCode: typeof providerCode === "string" && /^[A-Z0-9_-]{1,40}$/i.test(providerCode)
      ? providerCode
      : null,
  });
};

function InvitationMessage({ title, message, loading = false, children }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10 text-white sm:px-6">
      <div className="flex w-full max-w-xl flex-col items-center">
        <Link to="/" className="mb-8 text-sm font-semibold tracking-wide text-slate-300">
          Contract<span className="text-indigo-400">AI</span>
        </Link>
        <section className="w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center shadow-xl sm:p-8">
          {loading && (
            <span
              aria-hidden="true"
              className="mx-auto mb-4 block h-7 w-7 animate-spin rounded-full border-2 border-slate-600 border-t-indigo-400"
            />
          )}
          <h1 className="text-xl font-semibold">{title}</h1>
          {message && <p className="mt-3 text-sm leading-6 text-slate-300">{message}</p>}
          {children && <div className="mt-6 flex flex-col items-center gap-3">{children}</div>}
        </section>
      </div>
    </main>
  );
}

const signInAppearance = {
  variables: {
    colorBackground: "#0f172a",
    colorText: "#f8fafc",
    colorTextSecondary: "#cbd5e1",
    colorTextOnPrimaryBackground: "#ffffff",
    colorPrimary: "#6366f1",
    colorNeutral: "#f8fafc",
    colorInputBackground: "#020617",
    colorInputText: "#f8fafc",
    colorInputPlaceholder: "#94a3b8",
    colorDanger: "#fca5a5",
    colorSuccess: "#6ee7b7",
    borderRadius: "0.75rem",
  },
  elements: {
    rootBox: "!w-full",
    cardBox: "!w-full !max-w-none !overflow-visible !border-0 !bg-transparent !shadow-none",
    card: "!w-full !max-w-none !border-0 !bg-transparent !p-0 !shadow-none",
    main: "!gap-5",
    header: "!text-center",
    headerTitle: "!text-xl !font-semibold !text-white",
    headerSubtitle: "!text-sm !text-slate-300",
    socialButtonsBlockButton:
      "!flex !min-h-12 !w-full !items-center !justify-center !rounded-xl !border !border-slate-600 !bg-slate-800 !text-white !shadow-none hover:!border-slate-500 hover:!bg-slate-700 focus-visible:!outline-none focus-visible:!ring-2 focus-visible:!ring-indigo-400",
    socialButtonsBlockButtonText: "!font-medium !text-white",
    socialButtonsProviderIcon: "!h-5 !w-5",
    lastAuthenticationStrategyBadge: "!border !border-indigo-400/50 !bg-indigo-500/20 !text-indigo-100 !shadow-none",
    dividerRow: "!my-1 !flex !items-center !gap-3",
    dividerLine: "!h-px !flex-1 !bg-slate-700",
    dividerText: "!text-xs !font-medium !text-slate-300",
    form: "!gap-4",
    formField: "!gap-2",
    formFieldLabel: "!text-sm !font-medium !text-slate-200",
    formFieldInput:
      "!min-h-12 !w-full !rounded-xl !border !border-slate-600 !bg-slate-950 !px-4 !text-sm !text-white !shadow-none placeholder:!text-slate-400 focus:!border-indigo-400 focus:!ring-2 focus:!ring-indigo-400/40",
    formFieldInputShowPasswordButton: "!text-slate-300 hover:!text-white",
    formFieldAction: "!text-sm !font-medium !text-indigo-300 hover:!text-indigo-200",
    formButtonPrimary:
      "!min-h-12 !w-full !rounded-xl !bg-indigo-600 !text-sm !font-semibold !text-white !shadow-lg !shadow-indigo-950/40 hover:!bg-indigo-500 focus-visible:!outline-none focus-visible:!ring-2 focus-visible:!ring-indigo-300",
    alert: "!rounded-xl !border !border-red-400/40 !bg-red-950/70 !text-red-100",
    alertText: "!text-red-100",
    footer: "!mt-3 !border-0 !bg-transparent !shadow-none",
    footerAction: "!justify-center !bg-transparent",
    footerActionText: "!text-sm !text-slate-300",
    footerActionLink: "!font-semibold !text-indigo-300 hover:!text-indigo-200",
    footerPages: "!bg-transparent",
    formFieldHintText: "!text-slate-300",
    formFieldSuccessText: "!text-emerald-300",
    formFieldErrorText: "!text-red-300",
    otpCodeFieldInput: "!border-slate-600 !bg-slate-950 !text-white focus:!border-indigo-400",
    formResendCodeLink: "!font-medium !text-indigo-300 hover:!text-indigo-200",
    identityPreview: "!border !border-slate-700 !bg-slate-800",
    identityPreviewText: "!text-slate-100",
    identityPreviewEditButton: "!text-indigo-300 hover:!text-indigo-200",
    backLink: "!text-indigo-300 hover:!text-indigo-200",
    alternativeMethodsBlockButton:
      "!rounded-xl !border !border-slate-600 !bg-slate-800 !text-slate-100 hover:!bg-slate-700",
  },
};

export default function AcceptReviewerInvitation() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { isLoaded: isUserLoaded, user } = useUser();
  const { signOut } = useClerk();
  const navigate = useNavigate();
  const [token] = useState(readInvitationToken);
  const [tokenReady, setTokenReady] = useState(false);
  const [tokenStorageAvailable, setTokenStorageAvailable] = useState(true);
  const [startupTimedOut, setStartupTimedOut] = useState(false);
  const [view, setView] = useState({ status: "reading", message: "" });
  const [retryKey, setRetryKey] = useState(0);
  const attemptKey = useRef("");
  const returnUrl = "/accept-reviewer-invitation";
  const verifiedEmails = (user?.emailAddresses || [])
    .filter((address) => address?.verification?.status === "verified")
    .map((address) => address.emailAddress?.trim().toLowerCase())
    .filter(Boolean);
  const verifiedEmailsKey = verifiedEmails.join("\u0000");

  // Save the token before rendering Clerk's hash-routed SignIn. Clerk's hash
  // router owns window.location.hash, so it must never receive the invite token.
  useLayoutEffect(() => {
    let stored = !token;
    if (token) {
      try {
        window.sessionStorage.setItem(PENDING_INVITATION_TOKEN_KEY, token);
        stored = true;
      } catch {
        stored = false;
      }
    }
    if (!isLoaded) return;

    if (stored) clearInvitationHash();
    const readyTimer = window.setTimeout(() => {
      setTokenStorageAvailable(stored);
      setTokenReady(true);
    }, 0);
    return () => window.clearTimeout(readyTimer);
  }, [isLoaded, token]);

  useEffect(() => {
    if (isLoaded && tokenReady && (!isSignedIn || (isUserLoaded && user))) {
      return undefined;
    }

    const timer = window.setTimeout(() => setStartupTimedOut(true), 20_000);
    return () => window.clearTimeout(timer);
  }, [isLoaded, isSignedIn, isUserLoaded, tokenReady, user]);

  useEffect(() => {
    if (!tokenReady || !token || !isLoaded || !isSignedIn || !isUserLoaded || !user) {
      return;
    }

    const key = `${user.id}:${token}:${retryKey}`;
    if (attemptKey.current === key) return;
    attemptKey.current = key;

    setView({ status: "verifying", message: "Checking your signed-in account and invitation." });

    // This request intentionally continues through StrictMode's development
    // effect replay. The attempt key prevents the replay from issuing a second
    // acceptance request after the first effect's cleanup.
    const verifyAndAccept = async () => {
      let step = "session";
      try {
        const clerkToken = await getToken();
        if (!clerkToken) {
          const error = new Error("Authentication required");
          error.response = { status: 401 };
          throw error;
        }

        const authConfig = { headers: { Authorization: `Bearer ${clerkToken}` } };
        step = "inspect";
        const inspection = await api.post("/reviewer-invitations/inspect", { token }, { ...authConfig, timeout: 15_000 });
        const invitedEmail = inspection.data.invitation?.invitedEmail?.trim().toLowerCase();

        setView({ status: "validating", message: "Invitation is valid. Confirming your verified email." });
        if (!invitedEmail || !verifiedEmailsKey.split("\u0000").includes(invitedEmail)) {
          setView({
            status: "email-mismatch",
            message: "Sign in with the invited email address and make sure it is verified in Clerk.",
          });
          return;
        }

        setView({ status: "accepting", message: "Setting up your reviewer access." });
        step = "accept";
        await api.post("/reviewer-invitations/accept", { token }, { ...authConfig, timeout: 15_000 });

        clearSavedToken();
        setView({ status: "success", message: "Your reviewer invitation was accepted. Opening your workspace…" });
        window.setTimeout(() => navigate("/dashboard", { replace: true }), 900);
      } catch (error) {
        logInvitationFailure(step, error);
        const errorState = getAcceptanceErrorState(error, step);
        if (errorState.terminal) clearSavedToken();
        setView(errorState);
      }
    };

    void verifyAndAccept();
  }, [getToken, isLoaded, isSignedIn, isUserLoaded, navigate, retryKey, token, tokenReady, user, verifiedEmailsKey]);

  if (!isLoaded || !tokenReady) {
    return (
      <InvitationMessage
        title={startupTimedOut ? "Sign-in service is taking too long" : "Reading invitation"}
        message={startupTimedOut ? "Refresh this page to retry loading your invitation and account." : "Preparing your secure invitation link."}
        loading={!startupTimedOut}
      >
        {startupTimedOut && (
          <button type="button" onClick={() => window.location.reload()} className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500">
            Refresh page
          </button>
        )}
      </InvitationMessage>
    );
  }

  if (!token) {
    return (
      <InvitationMessage
        title="Invitation link missing or invalid"
        message="This link does not contain a valid invitation token. Ask your company admin to send a new invitation."
      />
    );
  }

  if (!tokenStorageAvailable) {
    return (
      <InvitationMessage
        title="Secure sign-in storage unavailable"
        message="This browser blocked temporary storage needed to carry your invitation through sign-in. Enable session storage or open the invitation in a regular browser window, then try again."
      />
    );
  }

  if (!isSignedIn) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10 text-white sm:px-6">
        <div className="flex w-full max-w-[460px] flex-col items-center">
          <Link to="/" className="mb-6 text-sm font-semibold tracking-wide text-slate-300">
            Contract<span className="text-indigo-400">AI</span>
          </Link>
          <section className="w-full rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl shadow-black/40 sm:p-7">
            <div className="mb-6 text-center">
              <h1 className="text-xl font-semibold text-white">Accept your reviewer invitation</h1>
              <p className="mt-2 text-sm leading-6 text-slate-300">
                Sign in or create an account using the invited email address. That address must be verified before access is granted.
              </p>
            </div>
            <SignIn
              routing="hash"
              oauthFlow="redirect"
              forceRedirectUrl={returnUrl}
              signUpForceRedirectUrl={returnUrl}
              fallbackRedirectUrl={returnUrl}
              signUpFallbackRedirectUrl={returnUrl}
              appearance={signInAppearance}
            />
          </section>
        </div>
      </main>
    );
  }

  if (!isUserLoaded || !user) {
    return (
      <InvitationMessage
        title={startupTimedOut ? "Account verification is taking too long" : "Verifying account"}
        message={startupTimedOut ? "Refresh this page to retry loading your Clerk account." : "Waiting for Clerk to finish loading your account."}
        loading={!startupTimedOut}
      >
        {startupTimedOut && (
          <button type="button" onClick={() => window.location.reload()} className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500">
            Refresh page
          </button>
        )}
      </InvitationMessage>
    );
  }

  const states = {
    verifying: ["Verifying account", view.message, true],
    validating: ["Validating invitation", view.message, true],
    accepting: ["Accepting invitation", view.message, true],
    success: ["Invitation accepted", view.message, true],
    "email-mismatch": ["Use the invited email address", view.message, false],
    "session-error": ["Sign-in needs attention", view.message, false],
    invalid: ["Invalid invitation", view.message, false],
    expired: ["Invitation expired", view.message, false],
    unavailable: ["Invitation unavailable", view.message, false],
    error: ["Unable to verify invitation", view.message, false],
  };
  const [title, message, loading] = states[view.status] || ["Verifying account", "Please wait while we check your invitation.", true];

  return (
    <InvitationMessage title={title} message={message} loading={loading}>
      {["email-mismatch", "session-error"].includes(view.status) && (
        <button
          type="button"
          onClick={() => {
            attemptKey.current = "";
            void signOut({ redirectUrl: returnUrl });
          }}
          className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
        >
          Sign out and sign in with another email
        </button>
      )}
      {view.status === "error" && (
        <button
          type="button"
          onClick={() => {
            attemptKey.current = "";
            setView({ status: "verifying", message: "Retrying invitation check." });
            setRetryKey((value) => value + 1);
          }}
          className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
        >
          Try again
        </button>
      )}
    </InvitationMessage>
  );
}

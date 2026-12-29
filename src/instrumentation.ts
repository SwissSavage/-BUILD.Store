/**
 * Runs once when the server process starts, before the first request.
 *
 * Picks up the notification emails the last process still owed (#356).
 * Between daily sweeps they are retried by a timer that lives in the
 * process, and every push to main replaces the process.
 *
 * Not awaited and never throws: Next holds the first request for this
 * function, and a mail problem must not stop the app from starting.
 */
export async function register(): Promise<void> {
  // Inside the if, so the edge build of this file leaves out `pg`.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("@/lib/writers/notifications")
      .then(({ retryEmailsInBackground }) => retryEmailsInBackground())
      .catch((err) => console.error("NOTIFY_EMAIL_STARTUP_FAILED", err));
  }
}

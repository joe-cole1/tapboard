import type { AdminPageIssue } from "../../src/shared/web/admin.ts";

export function AdminProblem({
  issue,
  retry,
  hasSnapshot = false,
  backToHome = true,
}: {
  issue: AdminPageIssue;
  retry?: (() => void) | undefined;
  hasSnapshot?: boolean;
  backToHome?: boolean;
}) {
  return (
    <>
      {issue.kind === "not-found" ? (
        <p>The Admin page you requested does not exist.</p>
      ) : (
        <p class="error" role="alert">
          {issue.message}
          {hasSnapshot && " Showing the last available information."}
        </p>
      )}
      <div class="cluster">
        {retry && (
          <button class="button button--secondary button--touch" type="button" onClick={retry}>
            Try again
          </button>
        )}
        {backToHome && (
          <a class="button button--secondary button--touch" href="/admin">
            Back to Home
          </a>
        )}
      </div>
    </>
  );
}

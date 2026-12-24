// The problems the app can resolve, each with its options and a Resolve
// button. Nothing changes until the user presses Resolve; then the chosen
// option is applied as one edit (Undo takes it back).
import React, { useState } from "react";
import { Button, Select } from "../ui/Controls.jsx";
import { applyIssueFix } from "../../infra/cellular/issueFixes.js";

function IssueFix({ plan, issue, mutate }) {
  const [choice, setChoice] = useState(issue.options[0]?.id || "");
  const [message, setMessage] = useState("");
  const option = issue.options.find((o) => o.id === choice) || issue.options[0];
  const resolve = () => {
    const r = applyIssueFix(plan, issue.id, option.id);
    if (r.problem) return setMessage(r.problem);
    setMessage("");
    mutate((p) => applyIssueFix(p, issue.id, option.id).plan || p);
  };
  return (
    <li className="grid gap-1 rounded-control border border-border-soft p-1.5" data-issue-fix={issue.kind}>
      <span className={`text-ui-sm ${issue.level === "error" ? "text-error-strong" : issue.level === "improve" ? "text-text-secondary" : "text-warning-strong"}`}>
        {issue.level === "error" ? "Error" : issue.level === "improve" ? "Optional" : "Check"}: {issue.text}
      </span>
      {issue.options.length > 0 ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Select value={option.id} onChange={(e) => setChoice(e.target.value)} aria-label={`How to resolve: ${issue.text}`}>
              {issue.options.map((o) => (
                <option key={o.id} value={o.id}>{o.label}</option>
              ))}
            </Select>
            <Button size="sm" onClick={resolve} data-issue-resolve>Resolve</Button>
          </div>
          {option.detail && <span className="text-ui-xs text-muted">{option.detail}</span>}
        </>
      ) : (
        issue.hint && <span className="text-ui-xs text-muted">{issue.hint}</span>
      )}
      {message && <span role="alert" className="text-ui-sm text-error-strong">{message}</span>}
    </li>
  );
}

/** A list of resolvable problems; nothing is shown when there are none. */
export default function IssueFixes({ plan, issues, mutate, title = "Problems you can resolve", folded = false }) {
  if (!issues?.length) return null;
  const list = (
    <ul className="m-0 grid list-none gap-1 p-0">
      {issues.map((i) => <IssueFix key={i.id} plan={plan} issue={i} mutate={mutate} />)}
    </ul>
  );
  // optional ones stay out of the way until opened
  if (folded)
    return (
      <details className="grid gap-1.5" aria-label={title} data-issue-fixes="folded">
        <summary className="text-ui-sm font-semibold text-text">{title} ({issues.length})</summary>
        {list}
      </details>
    );
  return (
    <section className="grid gap-1.5" aria-label={title} data-issue-fixes>
      <strong className="text-ui-sm text-text">{title}</strong>
      {list}
    </section>
  );
}

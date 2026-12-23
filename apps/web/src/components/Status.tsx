/** A message that screen readers hear when it changes: the live region stays mounted while its text comes and goes. */
export function Status({ msg, className = "" }: { msg: { text: string; bad?: boolean } | null; className?: string }) {
  return <div role="status" className={`status ${msg ? (msg.bad ? "err" : "ok") : ""} ${className}`}>{msg?.text}</div>;
}

const time = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** A failed load or refresh, with a way to retry. Whatever loaded before stays on screen underneath. */
export function LoadError({ error, loadedAt, retry, what = "this page" }: { error: string; loadedAt: number | null; retry: () => Promise<unknown>; what?: string }) {
  return (
    <div className="alertbox loaderror" role="alert">
      <span><b>{loadedAt ? "Couldn't refresh" : "Couldn't load"} {what}.</b> {error.replace(/\.$/, "")}.{loadedAt && ` Showing what loaded at ${time(loadedAt)}.`}</span>
      <button type="button" className="btn" onClick={() => void retry()}>Try again</button>
    </div>
  );
}

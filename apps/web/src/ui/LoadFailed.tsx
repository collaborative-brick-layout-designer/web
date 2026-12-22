// A list that couldn't be fetched (offline, the server restarting). Said as
// that, with a way to try again: an empty list ("You have no layouts yet")
// reads as if everything was gone.

interface Failed {
  error: Error | null;
  isFetching: boolean;
  refetch: () => unknown;
}

/** Whether a query failed with nothing to show (a failed refresh keeps what's there). */
export function failedToLoad(q: { data: unknown; isError: boolean }): boolean {
  return q.isError && q.data === undefined;
}

/** `what` as it starts the sentence: "Your layouts". */
export function LoadFailed({ what, query, className = '' }: { what: string; query: Failed; className?: string }) {
  return (
    <div role="alert" data-testid="load-failed" className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-dashed border-border p-4 text-sm ${className}`}>
      <p className="min-w-0 flex-1">
        {what} couldn’t be loaded. {query.error?.message}
      </p>
      <button
        type="button"
        disabled={query.isFetching}
        onClick={() => void query.refetch()}
        className="tap-target rounded-lg border border-border px-3 py-1.5 font-semibold hover:bg-soft disabled:opacity-50"
      >
        {query.isFetching ? 'Trying…' : 'Try again'}
      </button>
    </div>
  );
}

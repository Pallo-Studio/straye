/**
 * What a navigation that keeps waiting shows: a thin accent bar creeping along the top of the window. The router
 * only shows it once a navigation has taken longer than its pending delay (router.tsx), so quick clicks never see it.
 */
export function PendingBar() {
  return (
    <div
      role="progressbar"
      aria-label="Loading"
      aria-busy
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden"
    >
      <div className="pending-bar h-full w-1/3 bg-accent" />
    </div>
  );
}

import { Button } from "@straye/ui";
import { ConvexError } from "convex/values";
import { Component, type ReactNode } from "react";
import { errorMessage } from "~/lib/format";
import { EmptyState } from "./empty-state";

/** Convex's refusal for a caller who isn't signed in or isn't on the team any more. */
export function isSignedOutError(error: unknown) {
  if (error instanceof ConvexError) return (error.data as { code?: string } | undefined)?.code === "forbidden";
  return error instanceof Error && error.message.includes('"code":"forbidden"');
}

/**
 * Keeps the sidebar when a screen fails: a live query that throws shows this inside the shell instead of taking
 * the whole app down. A new `resetKey` (the path, in the layout) clears it, so navigating away from a failed screen
 * works; it is not a React key, so moving between folders keeps the page mounted with its sort and scroll. A
 * signed-out refusal is not a screen failure, so it goes up to SignedOutBoundary.
 */
export class ScreenErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: unknown }> {
  state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidUpdate(previous: { resetKey?: string }) {
    if (previous.resetKey !== this.props.resetKey && this.state.error !== null) this.setState({ error: null });
  }

  render() {
    if (this.state.error === null) return this.props.children;
    if (isSignedOutError(this.state.error)) throw this.state.error;
    return (
      <div className="flex flex-1 items-center justify-center">
        <EmptyState
          title="This screen didn't load"
          body={errorMessage(this.state.error)}
          action={
            <Button variant="primary" onClick={() => this.setState({ error: null })}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }
}

/**
 * Wraps the signed-in app. Between a session ending and Convex noticing, live queries can be refused; that is the
 * cue to leave for sign-in, never an error screen.
 */
export class SignedOutBoundary extends Component<
  { children: ReactNode; fallback: ReactNode; onSignedOut: () => void },
  { error: unknown }
> {
  state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidCatch(error: unknown) {
    if (isSignedOutError(error)) this.props.onSignedOut();
  }

  render() {
    if (this.state.error === null) return this.props.children;
    if (!isSignedOutError(this.state.error)) throw this.state.error;
    return this.props.fallback;
  }
}

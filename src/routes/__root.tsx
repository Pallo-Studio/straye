import { Tooltip } from "@base-ui/react/tooltip";
import type { ConvexQueryClient } from "@convex-dev/react-query";
import { ToastProvider } from "@straye/ui";
import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Outlet } from "@tanstack/react-router";
import { MotionConfig } from "motion/react";

// The document itself (charset, viewport, icons, the theme script that runs before first paint) is the static
// index.html. Routes still name their tab with head(); HeadContent writes those tags into the document's head.
export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
  convexQueryClient: ConvexQueryClient;
}>()({
  head: () => ({ meta: [{ title: "Straye" }] }),
  component: RootComponent,
});

function RootComponent() {
  return (
    <>
      <HeadContent />
      <MotionConfig reducedMotion="user" transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}>
        <Tooltip.Provider delay={400}>
          <ToastProvider>
            <Outlet />
          </ToastProvider>
        </Tooltip.Provider>
      </MotionConfig>
    </>
  );
}

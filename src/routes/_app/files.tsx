import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/files")({
  head: () => ({ meta: [{ title: "Files | Straye" }] }),
  component: Outlet,
});

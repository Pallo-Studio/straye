import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createAppRouter } from "./router";
import "~/styles/app.css";

// The static app's entry (index.html). There is no server render: the router reads the session in the browser
// (lib/session.ts) and every page renders here.
const router = createAppRouter();

const root = document.getElementById("app");
if (!root) throw new Error("index.html has no #app element.");
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);

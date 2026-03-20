import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./styles.css";

window.addEventListener("error", (event) => {
  void window.electronAPI?.reportRendererError?.({
    type: "renderer-error",
    message: event.message,
    filename: event.filename,
    lineno: event.lineno,
    colno: event.colno,
    stack: event.error instanceof Error ? event.error.stack : undefined
  });
});

window.addEventListener("unhandledrejection", (event) => {
  const reason =
    event.reason instanceof Error
      ? {
          message: event.reason.message,
          stack: event.reason.stack
        }
      : {
          message: String(event.reason)
        };

  void window.electronAPI?.reportRendererError?.({
    type: "renderer-unhandledrejection",
    ...reason
  });
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

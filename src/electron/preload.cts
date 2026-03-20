const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  toggleOverlay: () => ipcRenderer.invoke("overlay:toggle"),
  toggleWriterWindow: () => ipcRenderer.invoke("writer:toggle"),
  closeWriterWindow: () => ipcRenderer.invoke("writer:close"),
  translateOutboundAndCopy: (text: string) => ipcRenderer.invoke("writer:translate-and-copy", text),
  setTranslationEnabled: (translationEnabled: boolean) =>
    ipcRenderer.invoke("translation:set-enabled", translationEnabled),
  setTheme: (theme: "1" | "2") => ipcRenderer.invoke("theme:set", theme),
  setOverlayFontSize: (fontSize: number) => ipcRenderer.invoke("overlay:set-font-size", fontSize),
  setOverlayOpacity: (opacity: number) => ipcRenderer.invoke("overlay:set-opacity", opacity),
  setOverlayMessageCount: (messageCount: number) =>
    ipcRenderer.invoke("overlay:set-message-count", messageCount),
  setOverlayEsoRunningOnly: (enabled: boolean) =>
    ipcRenderer.invoke("overlay:set-eso-running-only", enabled),
  setChatLogPath: (chatLogPath: string) => ipcRenderer.invoke("chatlog:set-path", chatLogPath),
  chooseChatLogPath: () => ipcRenderer.invoke("chatlog:choose-path"),
  getChatLogEntries: () => ipcRenderer.invoke("chatlog:get-entries"),
  getChatLogStatus: () => ipcRenderer.invoke("chatlog:get-status"),
  reparseChatLog: () => ipcRenderer.invoke("chatlog:reparse"),
  getDictionaryItems: () => ipcRenderer.invoke("dictionary:get-items"),
  setEnabledChannels: (enabledChannels: string[]) =>
    ipcRenderer.invoke("chatlog:set-enabled-channels", enabledChannels),
  setDictionaryItems: (dictionaryItems: unknown) =>
    ipcRenderer.invoke("dictionary:set-items", dictionaryItems),
  setApiSettings: (settings: unknown) => ipcRenderer.invoke("api:set-settings", settings),
  testApiSettings: (settings: unknown) => ipcRenderer.invoke("api:test-settings", settings),
  closeApp: () => ipcRenderer.invoke("app:close"),
  reportRendererError: (payload: unknown) => ipcRenderer.invoke("app:report-renderer-error", payload),
  onChatLogEntries: (callback: (entries: unknown) => void) => {
    const listener = (_event: unknown, entries: unknown) => callback(entries);
    ipcRenderer.on("chatlog:entries", listener);
    return () => ipcRenderer.removeListener("chatlog:entries", listener);
  },
  onChatLogStatus: (callback: (status: unknown) => void) => {
    const listener = (_event: unknown, status: unknown) => callback(status);
    ipcRenderer.on("chatlog:status", listener);
    return () => ipcRenderer.removeListener("chatlog:status", listener);
  },
  startOverlayLayoutEdit: () => ipcRenderer.invoke("overlay:start-layout-edit"),
  saveOverlayLayout: () => ipcRenderer.invoke("overlay:save-layout"),
  cancelOverlayLayout: () => ipcRenderer.invoke("overlay:cancel-layout"),
  getOverlayPreferences: () => ipcRenderer.invoke("overlay:get-preferences")
});

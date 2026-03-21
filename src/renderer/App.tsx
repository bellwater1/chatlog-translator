import { useEffect, useMemo, useRef, useState } from "react";

type ChannelKey = "파티" | "귓속말" | "일반" | "존" | "이벤트" | "길드" | "오피서" | "NPC";
type ViewMode = "원문 + 번역" | "번역만" | "원문만";
type PanelName = "settings" | "dictionary" | null;

type ChannelItem = {
  label: ChannelKey;
  enabled: boolean;
};

type ChatLogEntry = {
  timestamp: string;
  time: string;
  channelId: number;
  channel: string;
  speaker: string;
  original: string;
  translated: string;
};

type DictionaryRole = "abbreviation" | "proper_noun" | "game_term" | "pattern" | "expression_fix";

type DictionaryItem = {
  source: string;
  target: string;
  type: string;
  role: DictionaryRole;
};

type TranslationProvider = "azure" | "deepl";

type ApiSettings = {
  translationProvider: TranslationProvider;
  azureApiKey: string;
  azureApiRegion: string;
  deeplApiKey: string;
  deeplApiEndpoint: string;
};

type ChatLogStatus = {
  state: "idle" | "watching" | "connected" | "error";
  label: string;
};

type OverlayPreferences = {
  visible: boolean;
  translationEnabled: boolean;
  theme: "1" | "2";
  fontSize: number;
  opacity: number;
  messageCount: number;
  showOnlyWhenEsoRunning: boolean;
  chatLogPath: string;
  translationProvider: TranslationProvider;
  azureApiKey: string;
  azureApiRegion: string;
  deeplApiKey: string;
  deeplApiEndpoint: string;
  enabledChannels: string[];
  savedBounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
};

const overlayFontSizes = [9, 10, 11, 12, 13, 14, 15];
const overlayMessageCounts = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

const initialChannels: ChannelItem[] = [
  { label: "파티", enabled: true },
  { label: "귓속말", enabled: true },
  { label: "일반", enabled: false },
  { label: "존", enabled: false },
  { label: "이벤트", enabled: true },
  { label: "길드", enabled: false },
  { label: "오피서", enabled: false },
  { label: "NPC", enabled: true }
];

const initialDictionaryItems: DictionaryItem[] = [
  { source: "WTT", target: "교환 구함", type: "채팅", role: "abbreviation" },
  { source: "trial", target: "트라이얼", type: "전투", role: "game_term" },
  { source: "LF tank", target: "탱커 구함", type: "모집", role: "pattern" }
];

const dictionaryRoleLabels: Record<DictionaryRole, string> = {
  abbreviation: "약어",
  proper_noun: "고유명사",
  game_term: "게임 용어",
  pattern: "패턴",
  expression_fix: "표현 보정"
};

declare global {
  interface Window {
    electronAPI?: {
      toggleOverlay: () => Promise<boolean>;
      toggleWriterWindow: () => Promise<boolean>;
      closeWriterWindow: () => Promise<void>;
      translateOutboundAndCopy: (text: string) => Promise<{ ok: boolean; translated: string; message: string }>;
      setTranslationEnabled: (translationEnabled: boolean) => Promise<boolean>;
      setTheme: (theme: "1" | "2") => Promise<"1" | "2">;
      setOverlayFontSize: (fontSize: number) => Promise<number>;
      setOverlayOpacity: (opacity: number) => Promise<number>;
      setOverlayMessageCount: (messageCount: number) => Promise<number>;
      setOverlayEsoRunningOnly: (enabled: boolean) => Promise<boolean>;
      setChatLogPath: (chatLogPath: string) => Promise<string>;
      chooseChatLogPath: () => Promise<string>;
      getChatLogEntries: () => Promise<ChatLogEntry[]>;
      getChatLogStatus: () => Promise<ChatLogStatus>;
      reparseChatLog: () => Promise<{ ok: boolean; message: string }>;
      getDictionaryItems: () => Promise<DictionaryItem[]>;
      setEnabledChannels: (enabledChannels: string[]) => Promise<string[]>;
      setDictionaryItems: (dictionaryItems: DictionaryItem[]) => Promise<DictionaryItem[]>;
      setApiSettings: (settings: ApiSettings) => Promise<OverlayPreferences>;
      testApiSettings: (settings: ApiSettings) => Promise<{ ok: boolean; message: string }>;
      closeApp: () => Promise<void>;
      reportRendererError: (payload: unknown) => Promise<void>;
      onChatLogEntries: (callback: (entries: ChatLogEntry[]) => void) => () => void;
      onChatLogStatus: (callback: (status: ChatLogStatus) => void) => () => void;
      startOverlayLayoutEdit: () => Promise<boolean>;
      saveOverlayLayout: () => Promise<void>;
      cancelOverlayLayout: () => Promise<void>;
      getOverlayPreferences: () => Promise<OverlayPreferences>;
    };
  }
}

function normalizeChannelLabel(label: string): ChannelKey | string {
  switch (label) {
    case "Party":
      return "파티";
    case "Whisper":
      return "귓속말";
    case "General":
      return "일반";
    case "Zone":
      return "존";
    case "Event":
      return "이벤트";
    case "Guild":
      return "길드";
    case "Officer":
      return "오피서";
    default:
      return label;
  }
}

export function App() {
  const [channels, setChannels] = useState(initialChannels);
  const [translationEnabled, setTranslationEnabledState] = useState(false);
  const [theme, setTheme] = useState<"1" | "2">("1");
  const [viewMode, setViewMode] = useState<ViewMode>("원문 + 번역");
  const [hideRepeated, setHideRepeated] = useState(true);
  const [openPanel, setOpenPanel] = useState<PanelName>(null);
  const [overlayVisible, setOverlayVisible] = useState(false);
  const [overlayFontSize, setOverlayFontSize] = useState(12);
  const [overlayOpacity, setOverlayOpacity] = useState(56);
  const [overlayMessageCount, setOverlayMessageCount] = useState(3);
  const [showOnlyWhenEsoRunning, setShowOnlyWhenEsoRunning] = useState(true);
  const [chatLogPath, setChatLogPathState] = useState("");
  const [chatLogItems, setChatLogItems] = useState<ChatLogEntry[]>([]);
  const [chatLogStatus, setChatLogStatus] = useState<ChatLogStatus>({ state: "idle", label: "ChatLog 대기 중" });
  const [dictionaryItems, setDictionaryItemsState] = useState<DictionaryItem[]>(initialDictionaryItems);
  const [dictionarySource, setDictionarySource] = useState("");
  const [dictionaryTarget, setDictionaryTarget] = useState("");
  const [dictionaryType, setDictionaryType] = useState("사용자 정의");
  const [dictionaryRole, setDictionaryRole] = useState<DictionaryRole>("abbreviation");
  const [translationProvider, setTranslationProvider] = useState<TranslationProvider>("azure");
  const [azureApiKey, setAzureApiKey] = useState("");
  const [azureApiRegion, setAzureApiRegion] = useState("");
  const [deeplApiKey, setDeeplApiKey] = useState("");
  const [deeplApiEndpoint, setDeeplApiEndpoint] = useState("https://api-free.deepl.com");
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const feedListRef = useRef<HTMLDivElement | null>(null);
  const toastTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadOverlayPreferences() {
      const preferences = await window.electronAPI?.getOverlayPreferences?.();
      if (!preferences || cancelled) {
        return;
      }

      setOverlayVisible(preferences.visible);
      setTranslationEnabledState(preferences.translationEnabled);
      setTheme(preferences.theme ?? "1");
      setOverlayFontSize(preferences.fontSize);
      setOverlayOpacity(preferences.opacity);
      setOverlayMessageCount(preferences.messageCount ?? 3);
      setShowOnlyWhenEsoRunning(preferences.showOnlyWhenEsoRunning ?? true);
      setChatLogPathState(preferences.chatLogPath);
      setTranslationProvider(preferences.translationProvider);
      setAzureApiKey(preferences.azureApiKey ?? "");
      setAzureApiRegion(preferences.azureApiRegion ?? "");
      setDeeplApiKey(preferences.deeplApiKey ?? "");
      setDeeplApiEndpoint(preferences.deeplApiEndpoint ?? "https://api-free.deepl.com");
      setChannels((current) =>
        current.map((item) => ({
          ...item,
          enabled: preferences.enabledChannels.includes(item.label)
        }))
      );
    }

    void loadOverlayPreferences();

    return () => {
      cancelled = true;
      if (toastTimeoutRef.current) {
        window.clearTimeout(toastTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unsubscribeEntries: (() => void) | undefined;
    let unsubscribeStatus: (() => void) | undefined;

    async function connectChatLog() {
      const initialEntries = await window.electronAPI?.getChatLogEntries?.();
      if (!cancelled && initialEntries) {
        setChatLogItems(
          initialEntries.map((entry) => ({
            ...entry,
            channel: normalizeChannelLabel(entry.channel)
          }))
        );
      }

      const initialStatus = await window.electronAPI?.getChatLogStatus?.();
      if (!cancelled && initialStatus) {
        setChatLogStatus(initialStatus);
      }

      unsubscribeEntries = window.electronAPI?.onChatLogEntries?.((entries) => {
        if (!cancelled) {
          setChatLogItems(
            entries.map((entry) => ({
              ...entry,
              channel: normalizeChannelLabel(entry.channel)
            }))
          );
        }
      });

      unsubscribeStatus = window.electronAPI?.onChatLogStatus?.((status) => {
        if (!cancelled) {
          setChatLogStatus(status);
        }
      });
    }

    void connectChatLog();

    return () => {
      cancelled = true;
      unsubscribeEntries?.();
      unsubscribeStatus?.();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadDictionaryItems() {
      const items = await window.electronAPI?.getDictionaryItems?.();
      if (!cancelled && items) {
        setDictionaryItemsState(items.length > 0 ? items : initialDictionaryItems);
      }
    }

    void loadDictionaryItems();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    document.body.dataset.theme = theme;
    return () => {
      delete document.body.dataset.theme;
    };
  }, [theme]);

  useEffect(() => {
    const feedList = feedListRef.current;
    if (!feedList) {
      return;
    }

    feedList.scrollTop = feedList.scrollHeight;
  }, [chatLogItems, viewMode, hideRepeated]);

  function showToast(message: string) {
    setToastMessage(message);

    if (toastTimeoutRef.current) {
      window.clearTimeout(toastTimeoutRef.current);
    }

    toastTimeoutRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimeoutRef.current = null;
    }, 1800);
  }

  const visibleItems = useMemo(() => {
    if (!hideRepeated) {
      return chatLogItems;
    }

    const seen = new Set<string>();
    const filtered: ChatLogEntry[] = [];

    for (const item of chatLogItems) {
      const key = `${item.channel}|${item.speaker}|${item.original}|${item.translated}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      filtered.push(item);
    }

    return filtered;
  }, [chatLogItems, hideRepeated]);

  async function handleToggleOverlay() {
    const nextVisible = await window.electronAPI?.toggleOverlay?.();
    if (typeof nextVisible === "boolean") {
      setOverlayVisible(nextVisible);
    }
  }

  async function handleToggleWriterWindow() {
    await window.electronAPI?.toggleWriterWindow?.();
  }

  async function handleToggleTranslation() {
    const nextEnabled = !translationEnabled;
    const updated = await window.electronAPI?.setTranslationEnabled?.(nextEnabled);
    if (typeof updated === "boolean") {
      setTranslationEnabledState(updated);
    }
  }

  async function handleToggleChannel(label: ChannelKey) {
    const nextChannels = channels.map((item) =>
      item.label === label ? { ...item, enabled: !item.enabled } : item
    );
    setChannels(nextChannels);

    const enabledLabels = nextChannels.filter((item) => item.enabled).map((item) => item.label);
    const saved = await window.electronAPI?.setEnabledChannels?.(enabledLabels);
    if (saved) {
      setChannels((current) =>
        current.map((item) => ({
          ...item,
          enabled: saved.includes(item.label)
        }))
      );
    }
  }

  async function handleChooseChatLogPath() {
    const selectedPath = await window.electronAPI?.chooseChatLogPath?.();
    if (selectedPath) {
      setChatLogPathState(selectedPath);
    }
  }

  async function handleSaveChatLogPath() {
    const saved = await window.electronAPI?.setChatLogPath?.(chatLogPath.trim());
    if (typeof saved === "string") {
      setChatLogPathState(saved);
      showToast("저장되었습니다.");
    }
  }

  async function handleSaveApiSettings() {
    await window.electronAPI?.setApiSettings?.({
      translationProvider,
      azureApiKey,
      azureApiRegion,
      deeplApiKey,
      deeplApiEndpoint
    });
    showToast("저장되었습니다.");
  }

  async function handleTestApiSettings() {
    const result = await window.electronAPI?.testApiSettings?.({
      translationProvider,
      azureApiKey,
      azureApiRegion,
      deeplApiKey,
      deeplApiEndpoint
    });
    if (result?.message) {
      showToast(result.message);
    }
  }

  async function handleReparse() {
    const result = await window.electronAPI?.reparseChatLog?.();
    showToast(result?.message ?? "재파싱을 완료했습니다.");
  }

  async function handleStartOverlayLayoutEdit() {
    const ok = await window.electronAPI?.startOverlayLayoutEdit?.();
    if (ok) {
      showToast("오버레이 위치 조정을 시작했습니다.");
    }
  }

  async function handleAddDictionaryItem() {
    const source = dictionarySource.trim();
    const target = dictionaryTarget.trim();
    const type = dictionaryType.trim();

    if (!source || !target || !type) {
      showToast("용어사전 항목을 모두 입력해주세요.");
      return;
    }

    const nextItems: DictionaryItem[] = [
      ...dictionaryItems,
      { source, target, type, role: dictionaryRole }
    ];

    const saved = await window.electronAPI?.setDictionaryItems?.(nextItems);
    if (saved) {
      setDictionaryItemsState(saved);
      setDictionarySource("");
      setDictionaryTarget("");
      setDictionaryType("사용자 정의");
      setDictionaryRole("abbreviation");
      showToast("용어사전에 추가했습니다.");
    }
  }

  async function handleDeleteDictionaryItem(item: DictionaryItem) {
    const nextItems = dictionaryItems.filter(
      (entry) =>
        !(
          entry.source === item.source &&
          entry.target === item.target &&
          entry.type === item.type &&
          entry.role === item.role
        )
    );

    const saved = await window.electronAPI?.setDictionaryItems?.(nextItems);
    if (saved) {
      setDictionaryItemsState(saved);
      showToast("용어사전 항목을 삭제했습니다.");
    }
  }

  async function handleCloseApp() {
    await window.electronAPI?.closeApp?.();
  }

  const statusClassName = `status-chip status-chip-${chatLogStatus.state}`;

  return (
    <div className={`app-shell theme-${theme}`}>
      {toastMessage ? (
        <div className="toast-container">
          <div className="toast">{toastMessage}</div>
        </div>
      ) : null}

      <header className="topbar">
        <div className="toolbar-row toolbar-row-top">
          <div className="toolbar-status">
            <span className={statusClassName}>{chatLogStatus.label}</span>
            <span className="status-chip">{viewMode}</span>
          </div>

          <div className="quick-actions">
            <button className="status-action-button" type="button" onClick={handleReparse}>
              재파싱
            </button>
            <button
              className="master-toggle"
              type="button"
              onClick={handleToggleTranslation}
              aria-label="번역 켜기 또는 끄기"
            >
              <span className={`master-toggle-button ${translationEnabled ? "master-toggle-button-on" : ""}`}>
                ON
              </span>
              <span className={`master-toggle-button ${!translationEnabled ? "master-toggle-button-on" : ""}`}>
                OFF
              </span>
            </button>


            <button className="icon-button" type="button" onClick={handleToggleWriterWindow} aria-label="채팅 번역창">
              💬
            </button>
            <button
              className={`icon-button ${overlayVisible ? "icon-button-active" : ""}`}
              type="button"
              onClick={handleToggleOverlay}
              aria-label="오버레이 토글"
            >
              ◫
            </button>
            <button
              className={`icon-button ${openPanel === "dictionary" ? "icon-button-active" : ""}`}
              type="button"
              onClick={() => setOpenPanel((current) => (current === "dictionary" ? null : "dictionary"))}
              aria-label="용어사전 열기"
            >
              📘
            </button>
            <button
              className={`icon-button ${openPanel === "settings" ? "icon-button-active" : ""}`}
              type="button"
              onClick={() => setOpenPanel((current) => (current === "settings" ? null : "settings"))}
              aria-label="설정 열기"
            >
              ⚙
            </button>
            <button className="icon-button icon-button-close" type="button" onClick={handleCloseApp} aria-label="종료">
              ×
            </button>
          </div>
        </div>

        <div className="toolbar-row toolbar-row-bottom">
          <div className="channel-bar">
            {channels.map((item) => (
              <button
                key={item.label}
                className={`channel-toggle ${item.enabled ? "channel-toggle-on" : ""}`}
                type="button"
                onClick={() => handleToggleChannel(item.label)}
              >
                <span>{item.label}</span>
                <strong>{item.enabled ? "ON" : "OFF"}</strong>
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="dashboard-grid">
        <section className="panel panel-preview">
          <div className="panel-header">
            <h2>최근 채팅 로그</h2>
          </div>

          <div className="feed-list" ref={feedListRef}>
            <div className="feed-list-content">
              {visibleItems.length === 0 ? (
                <div className="feed-item">
                  <p className="feed-original">표시할 채팅 로그가 없습니다.</p>
                </div>
              ) : null}

              {visibleItems.map((item, index) => {
                const showOriginal = viewMode !== "번역만";
                const showTranslated = translationEnabled && viewMode !== "원문만";

                return (
                  <article className="feed-item" key={`${item.timestamp}-${item.channel}-${item.speaker}-${index}`}>
                    <div className="feed-meta">
                      <span className="feed-channel">{item.channel}</span>
                      <span className="feed-speaker">{item.speaker || "알 수 없음"}</span>
                      <span className="feed-time">{item.time}</span>
                    </div>

                    {showOriginal ? <p className="feed-original">{item.original}</p> : null}
                    {showTranslated ? <p className="feed-translated">{item.translated || item.original}</p> : null}
                  </article>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {openPanel === "settings" ? (
        <div className="modal-backdrop" onClick={() => setOpenPanel(null)}>
          <section className="modal-panel" onClick={(event) => event.stopPropagation()}>
            <div className="floating-panel-header">
              <h3>설정</h3>
              <button className="close-button" type="button" onClick={() => setOpenPanel(null)}>
                닫기
              </button>
            </div>

            <div className="settings-grid">
              <section className="settings-section">
                <div className="settings-section-header">
                  <strong>ChatLog</strong>
                </div>

                <div className="settings-group">
                  <div className="settings-row settings-row-stack">
                    <div className="setting-copy">
                      <strong>ChatLog 파일 경로</strong>
                      <p>ESO에서 생성된 ChatLog.log 파일 경로를 직접 지정합니다.</p>
                    </div>

                    <div className="path-control">
                      <input
                        type="text"
                        value={chatLogPath}
                        onChange={(event) => setChatLogPathState(event.target.value)}
                        placeholder="ChatLog.log 파일 경로를 입력하세요."
                      />
                      <div className="path-actions">
                        <button className="secondary-button" type="button" onClick={handleChooseChatLogPath}>
                          찾아보기
                        </button>
                        <button className="action-button" type="button" onClick={handleSaveChatLogPath}>
                          저장
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              <section className="settings-section">
                <div className="settings-section-header">
                  <strong>테마</strong>
                </div>

                <div className="settings-group">
                  <div className="settings-row">
                    <div className="setting-copy setting-copy-centered">
                      <strong>대시보드 테마</strong>
                    </div>
                    <div className="segmented-control">
                      <button
                        className={`segmented-button ${theme === "1" ? "segmented-button-active" : ""}`}
                        type="button"
                        aria-label="빨간 테마"
                        onClick={async () => {
                          const next = await window.electronAPI?.setTheme?.("1");
                          if (next) {
                            setTheme(next);
                          }
                        }}
                      >
                        🔴
                      </button>
                      <button
                        className={`segmented-button ${theme === "2" ? "segmented-button-active" : ""}`}
                        type="button"
                        aria-label="흑백 테마"
                        onClick={async () => {
                          const next = await window.electronAPI?.setTheme?.("2");
                          if (next) {
                            setTheme(next);
                          }
                        }}
                      >
                        ⚫
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              <section className="settings-section">
                <div className="settings-section-header">
                  <strong>표시</strong>
                </div>

                <div className="settings-group">
                  <div className="settings-row">
                    <div className="setting-copy">
                      <strong>표시 방식</strong>
                    </div>
                    <div className="segmented-control">
                      {(["원문 + 번역", "번역만", "원문만"] as ViewMode[]).map((mode) => (
                        <button
                          key={mode}
                          className={`segmented-button ${viewMode === mode ? "segmented-button-active" : ""}`}
                          type="button"
                          onClick={() => setViewMode(mode)}
                        >
                          {mode}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row settings-row-divider">
                    <div className="setting-copy">
                      <strong>반복 메시지 처리</strong>
                    </div>
                    <div className="segmented-control">
                      <button
                        className={`segmented-button ${hideRepeated ? "segmented-button-active" : ""}`}
                        type="button"
                        onClick={() => setHideRepeated(true)}
                      >
                        숨기기
                      </button>
                      <button
                        className={`segmented-button ${!hideRepeated ? "segmented-button-active" : ""}`}
                        type="button"
                        onClick={() => setHideRepeated(false)}
                      >
                        모두 보기
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              <section className="settings-section">
                <div className="settings-section-header">
                  <strong>API 연동</strong>
                  <span>저장 후 연결 테스트로 현재 API 상태를 확인합니다.</span>
                </div>

                <div className="settings-group">
                  <div className="settings-row">
                    <div className="setting-copy">
                      <strong>번역 공급자</strong>
                    </div>
                    <div className="select-control">
                        <select
                          value={translationProvider}
                          onChange={(event) => setTranslationProvider(event.target.value as TranslationProvider)}
                        >
                          <option value="azure">Azure Translator</option>
                          <option value="deepl">DeepL</option>
                        </select>
                      </div>
                    </div>

                    {translationProvider === "azure" ? (
                      <>
                        <div className="settings-row settings-row-divider settings-row-stack">
                          <div className="setting-copy">
                            <strong>Azure API Key</strong>
                          </div>
                          <div className="path-control path-control-compact">
                            <input
                              type="password"
                              value={azureApiKey}
                              onChange={(event) => setAzureApiKey(event.target.value)}
                              placeholder="Azure API Key를 입력하세요."
                            />
                          </div>
                        </div>

                        <div className="settings-row settings-row-divider settings-row-stack">
                          <div className="setting-copy">
                            <strong>Azure Region</strong>
                          </div>
                          <div className="path-control path-control-compact">
                            <input
                              type="text"
                              value={azureApiRegion}
                              onChange={(event) => setAzureApiRegion(event.target.value)}
                              placeholder="예: koreacentral"
                            />
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="settings-row settings-row-divider settings-row-stack">
                          <div className="setting-copy">
                            <strong>DeepL API Key</strong>
                          </div>
                          <div className="path-control path-control-compact">
                            <input
                              type="password"
                              value={deeplApiKey}
                              onChange={(event) => setDeeplApiKey(event.target.value)}
                              placeholder="DeepL API Key를 입력하세요."
                            />
                          </div>
                        </div>

                        <div className="settings-row settings-row-divider settings-row-stack">
                          <div className="setting-copy">
                            <strong>DeepL Endpoint</strong>
                          </div>
                          <div className="path-control path-control-compact">
                            <input
                              type="text"
                              value={deeplApiEndpoint}
                              onChange={(event) => setDeeplApiEndpoint(event.target.value)}
                              placeholder="예: https://api-free.deepl.com"
                            />
                          </div>
                        </div>
                      </>
                    )}

                  <div className="settings-row settings-row-divider">
                    <div className="setting-copy">
                      <strong>연결 관리</strong>
                    </div>
                    <div className="setting-actions">
                      <button className="secondary-button" type="button" onClick={handleSaveApiSettings}>
                        저장
                      </button>
                      <button className="action-button" type="button" onClick={handleTestApiSettings}>
                        연결 테스트
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              <section className="settings-section">
                <div className="settings-section-header">
                  <strong>오버레이</strong>
                </div>

                <div className="settings-group">
                  <div className="settings-row">
                    <div className="setting-copy">
                      <strong>폰트 크기</strong>
                    </div>
                    <div className="select-control">
                      <select
                        value={overlayFontSize}
                        onChange={async (event) => {
                          const value = Number(event.target.value);
                          const next = await window.electronAPI?.setOverlayFontSize?.(value);
                          if (typeof next === "number") {
                            setOverlayFontSize(next);
                          }
                        }}
                      >
                        {overlayFontSizes.map((fontSize) => (
                          <option key={fontSize} value={fontSize}>
                            {fontSize}pt
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="settings-row settings-row-divider">
                    <div className="setting-copy">
                      <strong>오버레이 오퍼시티</strong>
                    </div>
                    <div className="range-control">
                      <input
                        type="range"
                        min="0"
                        max="100"
                        step="1"
                        value={overlayOpacity}
                        onChange={async (event) => {
                          const value = Number(event.target.value);
                          const next = await window.electronAPI?.setOverlayOpacity?.(value);
                          if (typeof next === "number") {
                            setOverlayOpacity(next);
                          }
                        }}
                      />
                      <span>{overlayOpacity}</span>
                    </div>
                  </div>

                  <div className="settings-row settings-row-divider">
                    <div className="setting-copy">
                      <strong>표시 채팅 개수</strong>
                    </div>
                    <div className="select-control">
                      <select
                        value={overlayMessageCount}
                        onChange={async (event) => {
                          const value = Number(event.target.value);
                          const next = await window.electronAPI?.setOverlayMessageCount?.(value);
                          if (typeof next === "number") {
                            setOverlayMessageCount(next);
                          }
                        }}
                      >
                        {overlayMessageCounts.map((count) => (
                          <option key={count} value={count}>
                            {count}개
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="settings-row settings-row-divider">
                    <div className="setting-copy">
                      <strong>ESO 실행 중에만 표시</strong>
                      <p>게임이 실행 중일 때만 오버레이를 자동으로 표시합니다.</p>
                    </div>
                    <div className="segmented-control">
                      <button
                        className={`segmented-button ${showOnlyWhenEsoRunning ? "segmented-button-active" : ""}`}
                        type="button"
                        onClick={async () => {
                          const next = await window.electronAPI?.setOverlayEsoRunningOnly?.(true);
                          if (typeof next === "boolean") {
                            setShowOnlyWhenEsoRunning(next);
                          }
                        }}
                      >
                        사용
                      </button>
                      <button
                        className={`segmented-button ${!showOnlyWhenEsoRunning ? "segmented-button-active" : ""}`}
                        type="button"
                        onClick={async () => {
                          const next = await window.electronAPI?.setOverlayEsoRunningOnly?.(false);
                          if (typeof next === "boolean") {
                            setShowOnlyWhenEsoRunning(next);
                          }
                        }}
                      >
                        해제
                      </button>
                    </div>
                  </div>

                  <div className="settings-row settings-row-divider">
                    <div className="setting-copy">
                      <strong>위치와 크기 조정</strong>
                    </div>
                    <div className="setting-actions">
                      <button className="action-button" type="button" onClick={handleStartOverlayLayoutEdit}>
                        위치 조정 시작
                      </button>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </section>
        </div>
      ) : null}

      {openPanel === "dictionary" ? (
        <div className="modal-backdrop" onClick={() => setOpenPanel(null)}>
          <section
            className="modal-panel modal-panel-dictionary"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="floating-panel-header">
              <h3>용어사전</h3>
              <button className="close-button" type="button" onClick={() => setOpenPanel(null)}>
                닫기
              </button>
            </div>

            <div className="dictionary-editor">
              <input
                type="text"
                value={dictionarySource}
                onChange={(event) => setDictionarySource(event.target.value)}
                placeholder="원문"
              />
              <input
                type="text"
                value={dictionaryTarget}
                onChange={(event) => setDictionaryTarget(event.target.value)}
                placeholder="변환값"
              />
              <input
                type="text"
                value={dictionaryType}
                onChange={(event) => setDictionaryType(event.target.value)}
                placeholder="분류"
              />
              <select
                className="dictionary-role-select"
                value={dictionaryRole}
                onChange={(event) => setDictionaryRole(event.target.value as DictionaryRole)}
              >
                {Object.entries(dictionaryRoleLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <button className="action-button" type="button" onClick={handleAddDictionaryItem}>
                추가
              </button>
            </div>

            <div className="dictionary-list">
              {dictionaryItems.map((item) => (
                <div
                  className="dictionary-entry"
                  key={`${item.source}-${item.target}-${item.role}-${item.type}`}
                >
                  <div>
                    <strong>{item.source}</strong>
                    <p>
                      {item.type} · {dictionaryRoleLabels[item.role]}
                    </p>
                  </div>
                  <div className="dictionary-actions">
                    <span>{item.target}</span>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => handleDeleteDictionaryItem(item)}
                    >
                      삭제
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}


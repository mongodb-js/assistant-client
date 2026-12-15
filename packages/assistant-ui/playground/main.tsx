import { StrictMode, useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import {
  Body,
  Button,
  Description,
  Switch,
  ToggleButton,
  ToggleButtonGroup,
  ViaProvider,
} from "@via-ds/components";
import "@via-ds/components/index.css";
import {
  createAssistant,
  createAssistantClient,
  createNavigationTool,
  type Assistant,
  type AssistantTool,
  type McpConnection,
  type NavigationResult,
  type SendMessageInput,
} from "@mongodb-js/assistant-sdk";
import { createFakeAssistantServer } from "@mongodb-js/assistant-sdk/testing";
import { AssistantChat, type NavigationRequest } from "../src/index.js";
import {
  AtlasSignInBanner,
  AtlasSignInProvider,
  AtlasToolCallCard,
  CONNECTION_DEBUGGER_TOOL_NAME,
  connectionErrorDebugger,
  type PlaygroundMetadata,
} from "./atlasSignIn.js";
import { connectDemoMcpServer } from "./mcpServer.js";
import {
  BACKEND_OPTIONS,
  baseUrlFor,
  resolveInitialBackend,
  type BackendChoice,
} from "./backend.js";
import {
  LIST_CLUSTERS_TOOL_NAME,
  NO_RESPONSE_MODES,
  RESPONSE_MODE_OPTIONS,
  SCHEMA_DESIGN_SKILL,
  SCHEMA_DESIGN_SKILL_URL,
  scriptResponse,
  type ResponseModes,
} from "./script.js";

type Shell = "drawer" | "modal" | "fullscreen";
type WindowedShell = Exclude<Shell, "fullscreen">;

const IN_APP_ORIGIN = "https://cloud.mongodb.com";
const IN_APP_URL_PREFIX = `${IN_APP_ORIGIN}/`;
const ACTIVE_CONNECTION = "localhost:27017";
const NAVIGATION_DESTINATIONS = {
  billing: "Billing and invoices",
  "network-access": "The IP access list for this project",
};
type NavigationDestination = keyof typeof NAVIGATION_DESTINATIONS;
const DRAWER_WIDTH = 420;
const SHELL_BORDER =
  "var(--via-border-width-025) solid var(--via-color-border-secondary)";
const EXPLAIN_PLAN_CONFIRMATION =
  "Explain plan metadata, including the original query, may be used to process your request.";

const listClusters: AssistantTool = {
  name: LIST_CLUSTERS_TOOL_NAME,
  description: "Lists clusters in the current Atlas project.",
  inputSchema: {
    type: "object",
    properties: { projectId: { type: "string" } },
    required: ["projectId"],
  },
  strict: false,
  execute: async () => [
    { name: "Cluster0", tier: "M10" },
    { name: "Analytics", tier: "M30" },
  ],
};

async function resolveDestination(
  destination: NavigationDestination
): Promise<NavigationResult> {
  switch (destination) {
    case "billing":
      return {
        kind: "link",
        url: `${IN_APP_ORIGIN}/v2#/billing`,
        title: "Billing",
        description: "Invoices and payment methods",
      };
    case "network-access":
      return {
        kind: "link",
        url: `${IN_APP_ORIGIN}/v2#/security/network/accessList`,
        title: "Network Access",
      };
  }
}

function createPlaygroundAssistant({
  mongodb,
  backend,
  getResponseModes,
}: {
  mongodb: McpConnection;
  backend: BackendChoice;
  getResponseModes: () => ResponseModes;
}): Assistant<PlaygroundMetadata> {
  const baseUrl = baseUrlFor(backend);
  /** Only the mock backend needs a fake server; a real backend uses the real fetch. */
  const fakeServer = baseUrl
    ? undefined
    : createFakeAssistantServer({
        eventDelayMs: 15,
        skillCatalog: [
          {
            name: SCHEMA_DESIGN_SKILL,
            description: "Model data for your access patterns",
            url: SCHEMA_DESIGN_SKILL_URL,
          },
        ],
        respond: ({ body }) =>
          scriptResponse({ input: body.input, modes: getResponseModes() }),
      });
  const client = createAssistantClient<PlaygroundMetadata>({
    surface: "data-explorer",
    ...(fakeServer ? { fetch: fakeServer.fetch } : { baseUrl }),
    analytics: { analyticsId: "playground-visitor" },
    onEvent: (event, { messageMetadata }) =>
      console.debug(event.name, event, messageMetadata),
  });
  const tools = [
    listClusters,
    createNavigationTool({
      destinations: NAVIGATION_DESTINATIONS,
      resolve: resolveDestination,
    }),
    connectionErrorDebugger,
  ];
  return createAssistant({
    client,
    privacy: { store: true },
    prepareTurn: () => ({
      tools,
      mcpServers: [{ type: "client", name: "mongodb", connection: mongodb }],
      context: `The user is on ${window.location.pathname}.`,
      metadata: { connectionName: ACTIVE_CONNECTION },
    }),
  });
}

const TOOL_RENDERERS = {
  [CONNECTION_DEBUGGER_TOOL_NAME]: AtlasToolCallCard,
};
/** Prompts a host page sends from its own buttons. */
const ENTRY_POINTS: readonly {
  label: string;
  message: SendMessageInput<PlaygroundMetadata>;
}[] = [
  {
    label: "Ask the assistant about indexes",
    message: {
      text: "How do I create an index on orders?",
      displayText: "Ask about indexes",
      source: "entry-point",
      entryPointId: "indexes-banner",
    },
  },
  {
    label: "Simulate a connection error",
    message: {
      text: "Connecting to Cluster0 failed with a connection error: Server selection timed out after 30000 ms.",
      displayText: "Diagnose the connection error for Cluster0",
      source: "entry-point",
      entryPointId: "connection-error",
      metadata: { connectionName: "Cluster0" },
    },
  },
  {
    label: "Interpret an explain plan",
    message: {
      text: 'Interpret this explain plan: {"stage":"COLLSCAN","docsExamined":120000}',
      displayText: "Interpret this explain plan",
      source: "entry-point",
      entryPointId: "explain-plan",
      confirmation: { message: EXPLAIN_PLAN_CONFIRMATION },
    },
  },
];
/** A real host would show its own dialog. */
const confirmClearChat = () =>
  window.confirm("Clear this chat? Your current conversation will be lost.");
const STARTER_PROMPTS = [
  { id: "index", label: "How do I create an index?" },
  { id: "clusters", label: "What clusters do I have?" },
  { id: "billing", label: "Take me to billing" },
];

const PAGE_PADDING = 24;
const PAGE_STYLE: CSSProperties = {
  height: "100%",
  background: "var(--via-color-background-secondary)",
  color: "var(--via-color-text-primary)",
  fontFamily: "var(--via-font-family-body)",
};
const MAIN_STYLE: CSSProperties = {
  padding: PAGE_PADDING,
  paddingRight: DRAWER_WIDTH + PAGE_PADDING,
  display: "flex",
  flexDirection: "column",
  gap: 12,
  alignItems: "flex-start",
};
const TITLE_STYLE: CSSProperties = { margin: 0, fontSize: 20 };
const BUTTONS_STYLE: CSSProperties = {
  display: "flex",
  gap: 8,
  flexWrap: "wrap",
};
const SWITCHES_STYLE: CSSProperties = {
  display: "flex",
  gap: 16,
  flexWrap: "wrap",
};
const BACKDROP_STYLE: CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0, 0, 0, 0.4)",
};

function shellStyle(shell: Shell): CSSProperties {
  switch (shell) {
    case "drawer":
      return {
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        width: DRAWER_WIDTH,
        borderLeft: SHELL_BORDER,
      };
    case "modal":
      return {
        position: "fixed",
        top: "50%",
        left: "50%",
        transform: "translate(-50%, -50%)",
        width: "min(640px, 92vw)",
        height: "min(720px, 88vh)",
        border: SHELL_BORDER,
        borderRadius: 12,
        overflow: "hidden",
        boxShadow: "0 12px 40px rgba(0, 0, 0, 0.25)",
      };
    case "fullscreen":
      return { position: "fixed", inset: 0 };
  }
}

function App({ mongodb }: { mongodb: McpConnection }) {
  const [darkMode, setDarkMode] = useState(false);
  const [isOpen, setIsOpen] = useState(true);
  const [shell, setShell] = useState<Shell>("drawer");
  /** Where the chat returns when it leaves fullscreen. */
  const [windowedShell, setWindowedShell] = useState<WindowedShell>("drawer");
  const [lastNavigation, setLastNavigation] = useState<string>();
  const [backend, setBackend] = useState<BackendChoice>(resolveInitialBackend);
  const [showSignInBanner, setShowSignInBanner] = useState(false);
  const [responseModes, setResponseModes] = useState(NO_RESPONSE_MODES);
  /** The fake server reads modes per request, so toggling keeps the conversation. */
  const responseModesRef = useRef(responseModes);
  const getResponseModes = () => responseModesRef.current;
  const [assistant, setAssistant] = useState(() =>
    createPlaygroundAssistant({ mongodb, backend, getResponseModes })
  );
  const isModal = shell === "modal";

  const openWindowed = (next: WindowedShell) => {
    setWindowedShell(next);
    setShell(next);
    setIsOpen(true);
  };

  /** Switching backends starts a fresh assistant, the conversation doesn't carry over. */
  const switchBackend = (next: BackendChoice) => {
    setBackend(next);
    setAssistant(
      createPlaygroundAssistant({ mongodb, backend: next, getResponseModes })
    );
  };

  const setResponseMode = (mode: keyof ResponseModes, isOn: boolean) => {
    const next = { ...responseModes, [mode]: isOn };
    responseModesRef.current = next;
    setResponseModes(next);
  };

  const onNavigate = ({ url, kind }: NavigationRequest) => {
    if (!url.startsWith(IN_APP_URL_PREFIX)) return false;
    setLastNavigation(`${kind}: ${url}`);
    return true;
  };

  return (
    <ViaProvider colorScheme={darkMode ? "dark" : "light"}>
      <AtlasSignInProvider>
        <div style={PAGE_STYLE}>
          <main style={MAIN_STYLE}>
            <h1 style={TITLE_STYLE}>Atlas · Data Explorer (mock host)</h1>
            <Description>
              Try “What clusters do I have?”, “Drop the carts collection”, “Take
              me to billing”, or type / for skills. Switch on response modes to
              test slow, searching, failing, or rejected requests.
            </Description>
            <ToggleButtonGroup
              aria-label="Backend"
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[backend]}
              onSelectionChange={(keys) =>
                switchBackend([...keys][0] as BackendChoice)
              }
            >
              {BACKEND_OPTIONS.map(({ id, label }) => (
                <ToggleButton key={id} id={id}>
                  {label}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
            <div style={SWITCHES_STYLE}>
              {RESPONSE_MODE_OPTIONS.map(({ id, label }) => (
                <Switch
                  key={id}
                  size="small"
                  isSelected={responseModes[id]}
                  isDisabled={backend !== "mock"}
                  onChange={(isOn) => setResponseMode(id, isOn)}
                >
                  {label}
                </Switch>
              ))}
              <Switch
                size="small"
                isSelected={showSignInBanner}
                onChange={setShowSignInBanner}
              >
                Sign-in banner
              </Switch>
            </div>
            <div style={BUTTONS_STYLE}>
              <Button onPress={() => setDarkMode(!darkMode)}>
                {darkMode ? "Light mode" : "Dark mode"}
              </Button>
              <Button onPress={() => setIsOpen(!isOpen)}>
                {isOpen ? "Hide assistant" : "Show assistant"}
              </Button>
              <Button onPress={() => openWindowed("drawer")}>Drawer</Button>
              <Button onPress={() => openWindowed("modal")}>Modal</Button>
              {ENTRY_POINTS.map(({ label, message }) => (
                <Button
                  key={label}
                  onPress={() => {
                    setIsOpen(true);
                    void assistant.sendMessage(message);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
            {lastNavigation ? (
              <Body>Handled in-app navigation: {lastNavigation}</Body>
            ) : null}
          </main>
          {isOpen && isModal ? (
            <div
              aria-hidden
              onClick={() => setIsOpen(false)}
              style={BACKDROP_STYLE}
            />
          ) : null}
          {isOpen ? (
            <div
              role={isModal ? "dialog" : undefined}
              aria-label={isModal ? "Assistant" : undefined}
              data-shell={shell}
              style={shellStyle(shell)}
            >
              <AssistantChat
                assistant={assistant}
                starterPrompts={STARTER_PROMPTS}
                expanded={shell === "fullscreen"}
                onExpandedChange={(expanded) =>
                  setShell(expanded ? "fullscreen" : windowedShell)
                }
                onNavigate={onNavigate}
                confirmClearChat={confirmClearChat}
                toolRenderers={TOOL_RENDERERS}
                banner={showSignInBanner ? <AtlasSignInBanner /> : undefined}
              />
            </div>
          ) : null}
        </div>
      </AtlasSignInProvider>
    </ViaProvider>
  );
}

const root = createRoot(document.getElementById("root") as HTMLElement);
void connectDemoMcpServer().then((mongodb) =>
  root.render(
    <StrictMode>
      <App mongodb={mongodb} />
    </StrictMode>
  )
);

import {
  createContext,
  useContext,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  ActionCard,
  ActionCardContent,
  ActionCardFooter,
  ActionCardHeader,
  Banner,
  Button,
  Chip,
  ChipGroup,
  CodeBlock,
  CodeSnippet,
  Description,
  Text,
} from "@via-ds/components";
import type { AssistantTool } from "@mongodb-js/assistant-sdk";
import type { ToolCallRendererProps } from "../src/index.js";

/** Like Compass, the playground tags each message with its connection. */
export interface PlaygroundMetadata {
  connectionName?: string;
}

export const CONNECTION_DEBUGGER_TOOL_NAME = "atlas-connection-error-debugger";
const SIGN_IN_DELAY_MS = 500;
const JSON_INDENT = 2;
const USER_DECLINED_REASON = "The user declined to connect to Atlas.";

const ACTIONS_STYLE: CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  gap: 8,
};

/** Stands in for Compass's Atlas auth service, which tools read directly. */
const atlasSession = { isSignedIn: false };

const AtlasSignInContext = createContext({
  isSignedIn: false,
  signIn: async (): Promise<void> => undefined,
});

export function AtlasSignInProvider({ children }: { children: ReactNode }) {
  const [isSignedIn, setIsSignedIn] = useState(false);
  const value = useMemo(
    () => ({
      isSignedIn,
      async signIn() {
        await new Promise((resolve) => setTimeout(resolve, SIGN_IN_DELAY_MS));
        atlasSession.isSignedIn = true;
        setIsSignedIn(true);
      },
    }),
    [isSignedIn]
  );
  return (
    <AtlasSignInContext.Provider value={value}>
      {children}
    </AtlasSignInContext.Provider>
  );
}

/** Shows the Atlas sign-in state above the chat, like Compass. */
export function AtlasSignInBanner() {
  const { isSignedIn } = useContext(AtlasSignInContext);
  return isSignedIn ? (
    <Banner variant="success">Signed in to Atlas.</Banner>
  ) : (
    <Banner>Not signed in to Atlas. Some tools ask you to connect.</Banner>
  );
}

export const connectionErrorDebugger: AssistantTool<
  Record<string, never>,
  { connectionName?: string; clusterState: string; ipAccessListed: boolean },
  PlaygroundMetadata
> = {
  name: CONNECTION_DEBUGGER_TOOL_NAME,
  description:
    "Checks the cluster state and IP access list in Atlas for a failed connection.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  strict: true,
  requiresApproval: true,
  async execute(_input, { messageMetadata }) {
    if (!atlasSession.isSignedIn) {
      throw new Error("Atlas sign-in is required to run this tool.");
    }
    return {
      connectionName: messageMetadata?.connectionName,
      clusterState: "IDLE",
      ipAccessListed: false,
    };
  },
};

/** The design's Compass card: approval doubles as the Atlas sign-in prompt. */
export function AtlasToolCallCard({
  toolCall,
  message,
  onApprovalDecision,
}: ToolCallRendererProps<PlaygroundMetadata>) {
  const { isSignedIn, signIn } = useContext(AtlasSignInContext);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const connectionName = message.metadata?.connectionName;
  const signInAndRun = async () => {
    setIsSigningIn(true);
    await signIn();
    setIsSigningIn(false);
    onApprovalDecision({ type: "approve" });
  };

  return (
    <ActionCard aria-label={`Tool call: ${toolCall.name}`} defaultExpanded>
      <ActionCardHeader>
        <Text textStyle="heading6" elementType="h3">
          {isSignedIn
            ? "Check the connection in Atlas"
            : "Connect with Atlas to check the connection?"}
        </Text>
        {isSignedIn ? null : (
          <Description>
            This is read-only and won&apos;t change your cluster.
          </Description>
        )}
      </ActionCardHeader>
      <ActionCardContent>
        {connectionName ? (
          <ChipGroup size="small" aria-label="Connection">
            <Chip id="connection">{connectionName}</Chip>
          </ChipGroup>
        ) : null}
        {toolCall.output !== undefined ? (
          <CodeBlock language="json">
            <CodeSnippet>
              {JSON.stringify(toolCall.output, null, JSON_INDENT)}
            </CodeSnippet>
          </CodeBlock>
        ) : null}
      </ActionCardContent>
      {toolCall.status === "pending-approval" ? (
        <ActionCardFooter>
          <div style={ACTIONS_STYLE}>
            <Button
              isDisabled={isSigningIn}
              onPress={() =>
                onApprovalDecision({
                  type: "reject",
                  reason: USER_DECLINED_REASON,
                })
              }
            >
              {isSignedIn ? "Cancel" : "Skip"}
            </Button>
            <Button
              variant="primary"
              isPending={isSigningIn}
              onPress={
                isSignedIn
                  ? () => onApprovalDecision({ type: "approve" })
                  : () => void signInAndRun()
              }
            >
              {isSignedIn ? "Run" : "Connect to Atlas"}
            </Button>
          </div>
        </ActionCardFooter>
      ) : null}
    </ActionCard>
  );
}

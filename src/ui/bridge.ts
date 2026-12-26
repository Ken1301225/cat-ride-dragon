import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps/app-with-deps';
import type { AppStateSnapshot } from '../shared/types.js';

export type ThemeMode = 'light' | 'dark';

export interface RiderBridgeState {
  connected: boolean;
  hydrated: boolean;
  canTellCat: boolean;
  theme: ThemeMode;
  snapshot: AppStateSnapshot | null;
}

type BridgeListener = (state: RiderBridgeState) => void;

// Lightweight Standard Schema validator avoids bundling Zod into the browser UI.
const TOGGLE_PANE_SCHEMA = {
  '~standard': {
    version: 1 as const,
    vendor: 'cat-ride-dragon',
    validate: (value: unknown) => ({
      value: (value && typeof value === 'object' ? value : {}) as { isError?: boolean },
    }),
  },
};

function isSnapshot(sc: unknown): sc is AppStateSnapshot {
  if (!sc || typeof sc !== 'object') return false;
  return 'runs' in sc || 'activeRun' in sc || 'jobs' in sc;
}

class RiderBridge {
  readonly app: McpApp;
  private state: RiderBridgeState = {
    connected: false,
    hydrated: false,
    canTellCat: false,
    theme: 'light',
    snapshot: null,
  };
  private readonly listeners = new Set<BridgeListener>();
  private receivedInitialSnapshot = false;

  constructor() {
    // autoResize: false eliminates synchronous ResizeObserver IPC reflows in Antigravity aux_pane.
    this.app = new McpApp(
      { name: 'Cat Ride Dragon', version: '1.0.0' },
      {},
      { autoResize: false },
    );

    this.app.ontoolresult = (result) => {
      if (isSnapshot(result.structuredContent)) {
        this.receivedInitialSnapshot = true;
        this.patch({
          hydrated: true,
          snapshot: result.structuredContent,
        });
      }
    };

    this.app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) {
        applyDocumentTheme(ctx.theme);
        const theme: ThemeMode = ctx.theme === 'dark' ? 'dark' : 'light';
        document.documentElement.dataset.theme = theme;
        this.patch({ theme });
      }
      if (ctx.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
    };

    // Start the MCP handshake immediately at module load, in parallel with React mount.
    void this.connect();
  }

  private async connect(): Promise<void> {
    try {
      await this.app.connect();
      const ctx = this.app.getHostContext();
      let theme = this.state.theme;
      if (ctx?.theme) {
        applyDocumentTheme(ctx.theme);
        theme = ctx.theme === 'dark' ? 'dark' : 'light';
        document.documentElement.dataset.theme = theme;
      }
      if (ctx?.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }

      const caps = this.app.getHostCapabilities();
      this.patch({
        connected: true,
        canTellCat: Boolean(caps?.message),
        theme,
      });

      // Avoid duplicate app_get_state calls when Antigravity pushes dragon_ride's ontoolresult
      // shortly after connect(); only fall back if no initial snapshot arrives within 180ms.
      setTimeout(() => {
        if (!this.receivedInitialSnapshot && !this.state.hydrated) {
          void this.fetchInitialState();
        }
      }, 180);
    } catch {
      // Standalone preview outside MCP host.
      this.patch({ hydrated: true });
    }
  }

  private async fetchInitialState(): Promise<void> {
    try {
      const res = await this.app.callServerTool({
        name: 'app_get_state',
        arguments: { maxTurns: 12, slimDetails: true },
      });
      if (isSnapshot(res.structuredContent)) {
        this.receivedInitialSnapshot = true;
        this.patch({
          hydrated: true,
          snapshot: res.structuredContent,
        });
        return;
      }
    } catch {
      // Polling loop will retry.
    }
    this.patch({ hydrated: true });
  }

  async openFileInAuxPane(uri: string): Promise<boolean> {
    try {
      const result = await this.app.request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        } as unknown as Parameters<McpApp['request']>[0],
        TOGGLE_PANE_SCHEMA as unknown as Parameters<McpApp['request']>[1],
      );
      return !(result as { isError?: boolean } | undefined)?.isError;
    } catch {
      return false;
    }
  }

  getState(): RiderBridgeState {
    return this.state;
  }

  subscribe(listener: BridgeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private patch(partial: Partial<RiderBridgeState>): void {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}

export const riderBridge = new RiderBridge();
